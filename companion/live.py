"""Follow the WoW Forever log files while the game runs and publish live state.

Sources, all written by the game client itself:
  Logs/General.log      ForeverLink records (C_Log.LogMessage) and native skill-up lines
  Logs/WoWCombatLog*.txt ENCOUNTER_START / ENCOUNTER_END (only when combat logging is on)
  SavedVariables/ForeverLink.lua  last record of each kind, written at /reload or logout

Nothing here reads process memory or sends input to the game.
"""
import argparse
import csv
import gzip
import hashlib
import json
import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
import unicodedata
import zlib
from dataclasses import replace
from pathlib import Path
from combat_history import COMBAT_EVENTS, DAMAGE, ENCOUNTERS, RECENT_SECONDS, CombatHistory

from character_context import character_matches, number, split_character_key
from forever_config import (DEFAULT_CONFIG, REGIONS, bag_keys, discover, discover_live, identity, load_config,
                            player_body, saved_body, saved_records)
import processes
from live_schema import DROP, FARM_DAYS, SECTIONS, THREAT, project, project_market, project_upload
from state_files import NoRedirect, read_json, write_json
RECORD = re.compile(r'FLK1 (\S+) (\d+) (\S+) (\d+)/(\d+) (\d+) (.*)$')
PROBE = re.compile(r'FLK1 PROBE (\S+) sink=(\S+) t=(\d+)')
SKILL = re.compile(r'\[Console\] Skill (\d+) increased from (\d+) to (\d+)')
STAMP = re.compile(r'^(\d{1,2})/(\d{1,2})(?:/(\d{4}))? (\d{2}):(\d{2}):(\d{2})\.(\d+)')
EVENT_KINDS = {'loot', 'encounter', 'bosskill', 'moneyLoot', 'death'}
SCAN_SECTIONS = {'faction': 'ahScan', 'neutral': 'ahScanNeutral'}
MAX_EVENTS = 300
MARKET_PUSH_SECONDS = 60
MAX_LINE = 1 << 20
CHECKPOINT_VERSION = 3  # Bump when a change makes old parser state unsafe to resume.
HELPER_RELEASE = Path(__file__).resolve().parents[1] / 'data' / 'helper-release.json'
COMPANION_VERSION = json.loads(HELPER_RELEASE.read_text(encoding='utf-8'))['version']
FARM_BATCH = 1200
COMPANION_SECTIONS = {'actionbars', 'macros', 'spellbook', 'pvp', 'achievements', 'collections'}
OWNER_SECTIONS = {'equip', 'repair', 'stats', 'pet', 'auras', 'played', 'meta', 'auctions', 'auctionResults', 'auctionPending'} | COMPANION_SECTIONS
# Storage seen only while its window is open: the last capture survives sessions and restarts.
OPENED_STORAGE = ('bank', 'mail')


def line_time(line, now):
    """Epoch seconds of a log line's local timestamp, or None. The year is assumed current."""
    m = STAMP.match(line)
    if not m:
        return None
    mon, day, year, hh, mm, ss, frac = m.groups()
    year = int(year) if year else time.localtime(now).tm_year
    try:
        t = time.mktime((year, int(mon), int(day), int(hh), int(mm), int(ss), 0, 0, -1))
    except (OverflowError, ValueError):
        return None
    if t > now + 86400:  # a December line read in January
        t = time.mktime((year - 1, int(mon), int(day), int(hh), int(mm), int(ss), 0, 0, -1))
    return round(t + int(frac) / 10 ** len(frac), 3)


class Tail:
    """Reads complete new lines from a file that may be truncated, replaced or hold NUL holes.

    Follows the pattern of Warcraft Recorder's CombatLogWatcher and Witchcraft's log carrier:
    poll the size, parse only up to the last newline, restart when the file shrinks or is
    replaced, and stop at a NUL byte (a region the client has not written yet).
    """

    NUL_PATIENCE = 20  # polls (~10 s) before a NUL run that never fills is skipped

    def __init__(self, path, from_end=False):
        self.path = Path(path)
        self.offset = None
        self.ident = None
        self.from_end = from_end
        self.resets = 0        # bumps when the file is replaced or truncated
        self.nul_at, self.nul_polls = None, 0
        self.gaps = 0
        self.anchor = b''
        self.started = False
        self.has_more = False

    def read(self):
        try:
            with self.path.open('rb') as f:
                return self._read(f)
        except FileNotFoundError:
            self.has_more = False
            if self.ident is not None:
                self.offset, self.ident = None, None
                self.resets += 1
            return []

    def matches(self, f, stat):
        if self.offset is None or (stat.st_ino, stat.st_dev) != self.ident or stat.st_size < self.offset:
            return False
        if self.anchor:
            f.seek(self.offset - len(self.anchor))
            return f.read(len(self.anchor)) == self.anchor
        return True

    def checkpoint(self):
        return {'identity': list(self.ident), 'offset': self.offset, 'anchor': self.anchor.hex(),
                'gaps': self.gaps, 'nulAt': self.nul_at, 'nulPolls': self.nul_polls}

    @classmethod
    def resume(cls, path, cursor):
        tail = cls(path)
        tail.ident, tail.offset = tuple(cursor['identity']), cursor['offset']
        tail.anchor = bytes.fromhex(cursor['anchor'])
        if type(tail.offset) is not int or tail.offset < 0 or len(tail.anchor) != min(tail.offset, 256):
            raise ValueError('invalid tail cursor')
        with path.open('rb') as f:
            if not tail.matches(f, os.fstat(f.fileno())):
                raise ValueError('log has changed')
        tail.started = True
        tail.gaps, tail.nul_at, tail.nul_polls = cursor['gaps'], cursor['nulAt'], cursor['nulPolls']
        return tail

    def _read(self, f):
        st = os.fstat(f.fileno())
        if not self.matches(f, st):
            if self.started and self.ident is not None:
                self.resets += 1
            self.offset = st.st_size if self.from_end and not self.started else 0
            self.started = True
            self.ident, self.nul_at, self.nul_polls = (st.st_ino, st.st_dev), None, 0
        while True:
            f.seek(self.offset)
            remaining = max(st.st_size - self.offset, 0)
            data = f.read(min(remaining, 8 << 20))
            self.has_more = remaining > len(data)
            nul = data.find(b'\0')
            readable = data if nul < 0 else data[:nul]
            cut = readable.rfind(b'\n') + 1
            if cut or nul < 0:
                if not cut and len(data) > MAX_LINE:
                    self.offset += len(data)
                    self.gaps += 1
                else:
                    self.offset += cut
                break
            hole = self.offset + nul
            if self.nul_at != hole:
                self.nul_at, self.nul_polls = hole, 0
            self.nul_polls += 1
            if self.nul_polls < self.NUL_PATIENCE:
                break
            self.offset = hole
            chunk = data[nul:]
            while chunk:
                zeros = len(chunk) - len(chunk.lstrip(b'\0'))
                self.offset += zeros
                if zeros < len(chunk):
                    break
                chunk = f.read(min(max(st.st_size - self.offset, 0), 8 << 20))
            self.gaps += 1
            self.nul_at, self.nul_polls = None, 0
        start = max(0, self.offset - 256)
        f.seek(start)
        self.anchor = f.read(self.offset - start)
        return [x.decode('utf-8', 'replace').rstrip('\r') for x in readable[:cut].split(b'\n') if x]


class State:
    def __init__(self, alias_fn, now=time.time, history_path=None, farm_owner=None, saved_state=None,
                 checkpoint=None, combat_streams=None, reliable_history=False):
        self.now = now
        self.alias_fn = alias_fn          # (name, realm) -> character id
        self.data = {'version': 1, 'region': None, 'characters': {}, 'probe': {}, 'sources': {}}
        self.parts = {}                   # (session, seq) -> {part: text}
        self.session_char = {}            # session -> character id
        self.pending = {}                 # session -> [record] waiting for a player record
        self.seen = {}                 # (session, seq) already applied
        self.current = None               # character id of the newest session
        self.active_at = float("-inf")
        self.active_session = None
        self.live_identity = None
        self.farm_owner = farm_owner
        self.region_override = None
        self.farm_events = {}
        self.reliable_history = reliable_history
        self.combat = CombatHistory(reliable_history)
        self.farm_location = None
        self.players = []                # recent live identity/instance changes, for combat-log attribution
        self.changed = False
        self.history_path = history_path
        self.history = {}
        self.history_dirty = False
        self.history_expires = None
        self.history_coverage = {}
        self.market = self.market_inputs = None
        if checkpoint is not None:
            self.restore(checkpoint, combat_streams)
            return
        characters = saved_state.get('characters') if isinstance(saved_state, dict) else None
        if isinstance(characters, dict):
            for cid, character in characters.items():
                if farm_owner and cid != farm_owner:
                    continue
                sections = character.get('sections') if isinstance(character, dict) else None
                for kind, rows in zip(OPENED_STORAGE, ('items', 'mails')):
                    sec = sections.get(kind) if isinstance(sections, dict) else None
                    if (isinstance(sec, dict) and type(sec.get('eventTime')) in (int, float)
                            and isinstance(sec.get('data'), dict) and isinstance(sec['data'].get(rows), list)):
                        self.char(cid)['sections'][kind] = sec
                        if saved_state.get('currentCharacter') == cid:
                            self.current = cid
        if history_path:
            try:
                with gzip.open(history_path, 'rt') as f:
                    picture = json.load(f)
                    if not isinstance(picture, dict):
                        raise ValueError('invalid history')
                    self.history = {
                        cid: {house: slot for house, slot in houses.items()
                              if house in SCAN_SECTIONS and isinstance(slot, dict)
                              and isinstance(slot.get('days'), dict) and isinstance(slot.get('latest'), dict)
                              and isinstance(slot['latest'].get('eventTime'), (int, float))}
                        for cid, houses in picture.items() if isinstance(houses, dict)
                        and (not self.farm_owner or cid == self.farm_owner)
                    }
                    for houses in self.history.values():
                        for slot in houses.values():
                            slot['days'] = {
                                day: {i: row for i, row in rows.items() if i.isascii() and i.isdigit()
                                      and isinstance(row, list) and len(row) == 4
                                      and type(row[0]) is int and type(row[3]) is int}
                                for day, rows in slot['days'].items() if day.isascii() and day.isdigit()
                                and isinstance(rows, dict)
                            }
            except FileNotFoundError:
                pass
            except (OSError, EOFError, ValueError):
                print('could not read local auction history', file=sys.stderr)
        newest = 0
        for cid, houses in self.history.items():
            self.char(cid)
            for slot in houses.values():
                sec = slot['latest']
                if sec['eventTime'] > newest:
                    newest, self.current = sec['eventTime'], cid

    def checkpoint(self):
        return {
            'data': {key: value for key, value in self.data.items() if key != 'probe'}, 'current': self.current, 'activeSession': self.active_session,
            'activeAt': None if self.active_at == float('-inf') else self.active_at,
            'parts': [[*key, started, header, list(parts.items())]
                      for key, (started, header, parts) in self.parts.items()],
            'seen': list(self.seen), 'sessionCharacters': self.session_char, 'pending': self.pending,
            'farmEvents': self.farm_events, 'farmLocation': self.farm_location, 'players': self.players,
            'combat': self.combat.checkpoint(), 'history': self.history, 'historyDirty': self.history_dirty,
        }

    def restore(self, checkpoint, combat_streams):
        self.data = {**checkpoint['data'], 'probe': {}}
        self.current, self.active_session = checkpoint['current'], checkpoint['activeSession']
        at = checkpoint['activeAt']
        self.active_at = float('-inf') if at is None else at
        self.parts = {(session, seq): (started, tuple(header), dict(parts))
                      for session, seq, started, header, parts in checkpoint['parts']}
        self.seen = dict.fromkeys(tuple(key) for key in checkpoint['seen'])
        self.session_char, self.pending = checkpoint['sessionCharacters'], checkpoint['pending']
        self.farm_events, self.farm_location = checkpoint['farmEvents'], checkpoint['farmLocation']
        self.players = [tuple(player) for player in checkpoint['players']]
        self.combat.restore(checkpoint['combat'], combat_streams)
        self.history, self.history_dirty = checkpoint['history'], checkpoint['historyDirty']

    def scan(self, cid, body, meta):
        house, at = body.get('market'), body.get('at')
        if house not in SCAN_SECTIONS or type(at) is not int or at <= 0:
            return
        if at > self.now() + 60:
            return
        slot = self.history.setdefault(cid, {}).setdefault(house, {'days': {}})
        sec = {'data': body, **meta}
        if at > slot.get('latest', {}).get('data', {}).get('at', 0):
            slot['latest'] = sec
            self.history_dirty = True
            self.market_inputs = None
        if not int(self.now()) // 86400 - 59 <= at // 86400 <= int(self.now()) // 86400:
            return
        rows = slot['days'].setdefault(str(at // 86400), {})
        quotes = [(i, None, p, q) for i, p, q in body['ref']]
        quotes.extend((i, low, p, q) for i, low, _, q, p, _ in body['items'])
        for i, low, ref, units in quotes:
            k = str(i)
            old = rows.get(k, [0, None])
            if at > old[0] or (at == old[0] and low is not None and old[1] is None):
                rows[k] = [at, low, ref, units]  # last observation per item per UTC day
                self.history_dirty = True
                self.market_inputs = None

    def price_history(self, wanted, day_now):
        cutoff = day_now - 59
        self.history_expires = None
        self.history_coverage = {}
        for houses in self.history.values():
            for slot in houses.values():
                for key in list(slot['days']):
                    day = int(key)
                    if day < cutoff or day > day_now:
                        del slot['days'][key]
                        self.history_dirty = True
                    elif self.history_expires is None or day + 60 < self.history_expires:
                        self.history_expires = day + 60
        out = {}
        for house, slot in self.history.get(self.current, {}).items():
            eligible = {int(i) for rows in slot['days'].values() for i, row in rows.items() if row[3] > 0}
            series = {}
            limit = min(512, max(128, len(eligible & wanted)))
            selected = sorted(eligible, key=lambda i: (i not in wanted, i))[:limit]
            self.history_coverage[house] = {'limit': limit, 'wanted': len(eligible & wanted),
                                            'missingWanted': len((eligible & wanted) - set(selected))}
            for i in selected:
                series[i] = [[int(d), *rows[str(i)][1:]] for d, rows in sorted(slot['days'].items()) if str(i) in rows]
            if series:
                out[house] = series
        return {self.current: out} if out else {}

    def market_snapshot(self):
        c = self.data['characters'].get(self.current, {})
        sections = c.get('sections', {})
        wanted = {i for i, _ in sections.get('bags', {}).get('data', {}).get('items', [])}
        for house in sections.get('auctions', {}).get('data', {}).get('houses', {}).values():
            wanted.update(row['item'] for row in house['items'])
        wanted.update(row.get('item') for row in sections.get('auctionResults', {}).get('data', {}).get('items', []))
        for prof in c.get('recipes', {}).values():
            for recipe in prof['data'].get('recipes', []):
                wanted.update(m[0] for m in recipe.get('mats', []) if isinstance(m, list) and m)
                wanted.add(recipe.get('item'))
        day = int(self.now()) // 86400
        # Character and bag/recipe inputs determine which items fit the history limit.
        inputs = (self.current, wanted)
        if self.market_inputs != inputs or (self.history_expires is not None and day >= self.history_expires):
            market = {'version': 1, 'scans': {
                cid: {SCAN_SECTIONS[house]: slot['latest'] for house, slot in houses.items()}
                for cid, houses in self.history.items()
            }, 'priceHistory': self.price_history(wanted, day)}
            if self.history_coverage:
                market['historyCoverage'] = {self.current: self.history_coverage}
            if market != {k: v for k, v in (self.market or {}).items() if k != 'generation'}:
                self.market = {**market, 'generation': time.time_ns() // 1_000_000}
            self.market_inputs = inputs
        if self.history_dirty and self.history_path:
            tmp = self.history_path.with_suffix('.tmp')
            try:
                with gzip.open(tmp, 'wt', compresslevel=3) as f:
                    json.dump(self.history, f, separators=(',', ':'))
                tmp.replace(self.history_path)
                self.history_dirty = False
            except OSError:
                print('could not save local auction history; will retry', file=sys.stderr)
        return self.market

    def reset_sessions(self):
        """The client restarted (General.log emptied): forget per-session bookkeeping."""
        self.parts.clear()
        self.session_char.clear()
        self.pending.clear()
        self.seen.clear()
        self.players.clear()
        self.combat.reset()
        self.current = self.active_session = None
        self.live_identity = None
        self.active_at = float('-inf')
        self.farm_location = None

    def char(self, cid):
        return self.data['characters'].setdefault(cid, {'sections': {}, 'recipes': {}, 'events': [], 'errors': [], 'unavailable': {}})

    def touch_source(self, name, when):
        self.data['sources'].setdefault(name, {})['lastLineAt'] = when

    def feed_general(self, line):
        now = self.now()
        lt = line_time(line, now)
        m = PROBE.search(line)
        if m:
            self.probe_seen('general.log', m, lt, now)
            return
        m = RECORD.search(line)
        if m:
            self.touch_source('general.log', lt or now)
            self.record_part(m, 'general.log', lt, now)
            return
        m = SKILL.search(line)
        if m and self.current:
            skill, before, after = map(int, m.groups())
            self.add_event(self.current, {'kind': 'skillup', 'data': {'skillId': skill, 'from': before, 'to': after},
                                          'eventTime': lt, 'observedAt': now, 'source': 'general.log:console',
                                          'key': f'skill:{skill}:{after}:{lt}'})

    def feed_combat(self, line, stream=None):
        now = self.now()
        parts = line.split('  ', 1)
        if len(parts) != 2:
            return
        kind = parts[1].partition(',')[0]
        encounter = kind in ENCOUNTERS or stream in self.combat.active
        if kind not in COMBAT_EVENTS or (not encounter and (kind not in DAMAGE or not self.farm_owner or self.current != self.farm_owner)):
            return
        lt = line_time(line, now)
        if not encounter and (lt is None or not now - RECENT_SECONDS < lt <= now):
            return
        f = next(csv_reader(parts[1]))
        if lt and now - FARM_DAYS * 86400 <= lt <= now + 60:
            if not encounter:
                if self.combat.record_recent_hit(f, lt, now, stream):
                    self.touch_source('combatlog', lt)
                    self.changed = True
            elif self.combat.consume(f, lt, stream):
                self.changed = True
        if kind not in ENCOUNTERS:
            return
        self.touch_source('combatlog', lt or now)
        if len(f) < 5:
            return
        phase = 'start' if f[0] == 'ENCOUNTER_START' else 'end'
        data = {'phase': phase, 'id': int(f[1]), 'name': f[2], 'difficulty': int(f[3]), 'size': int(f[4])}
        if phase == 'end' and len(f) > 5:
            data['success'] = f[5] == '1'
        player = next((p for p in reversed(self.players) if lt and p[0] <= lt), None)
        if player and player[2]:
            data['instance'] = player[2]
        cid = player[1] if player else self.current
        if cid is None:
            return
        self.add_event(cid, {'kind': 'encounter', 'data': data, 'eventTime': lt, 'observedAt': now,
                             'source': 'combatlog', 'key': f'enc:{phase}:{data["id"]}:{int(lt or now)}'},
                       farm=bool(data.get('instance')))

    def probe_seen(self, source, m, lt, now):
        token, sink, sent = m.group(1), m.group(2), int(m.group(3))
        p = self.data['probe']
        if p.get('token') != token:
            p.clear()
            p.update({'token': token, 'sentAt': sent, 'seen': {}})
        p['seen'][f'{sink}@{source}'] = {'lineTime': lt, 'observedAt': round(now, 3),
                                          'secondsToDisk': round(now - sent, 1)}
        self.changed = True

    def record_part(self, m, source, lt, now):
        session, seq, kind, part, total, t, chunk = m.groups()
        part, total = int(part), int(total)
        max_parts = 4096 if kind == 'ahScan' else 768
        if not 1 <= part <= total <= max_parts or len(chunk) > 1600 or len(session) > 64 or len(kind) > 40:
            return
        key = (session, int(seq))
        if key in self.seen:
            return
        cutoff = now - 60
        self.parts = {k: r for k, r in self.parts.items() if r[0] >= cutoff}
        # Bound simultaneous claims on the input buffer, including interrupted scan batches.
        reserved = sum(r[1][1] * 1600 for r in self.parts.values())
        while key not in self.parts and (len(self.parts) >= 64 or reserved + total * 1600 > 8 << 20):
            _, old, _ = self.parts.pop(next(iter(self.parts)))
            reserved -= old[1] * 1600
        _, header, parts = self.parts.setdefault(key, (now, (kind, total, t), {}))
        if header != (kind, total, t) or (part in parts and parts[part] != chunk):
            self.parts.pop(key)
            self.seen[key] = None
            if len(self.seen) > 16384:
                del self.seen[next(iter(self.seen))]
            return
        parts[part] = chunk
        if len(parts) < total:
            return
        del self.parts[key]
        self.seen[key] = None
        if len(self.seen) > 16384:
            del self.seen[next(iter(self.seen))]
        try:
            body = json.loads(''.join(parts[i] for i in range(1, int(total) + 1)))
        except (ValueError, KeyError):
            return
        rec = {'session': session, 'seq': int(seq), 'kind': kind, 'eventTime': int(t), 'lineTime': lt,
               'observedAt': round(now, 3), 'source': source, 'data': body}
        self.apply(rec)

    def apply(self, rec):
        session, kind, body = rec['session'], rec['kind'], rec['data']
        if not isinstance(body, dict):
            return
        at = rec['eventTime']
        if kind == 'player' and isinstance(body.get('name'), str) and body['name']:
            name, realm = body['name'], body.get('realm') or ''
            if not isinstance(realm, str):
                return
            cid = self.alias_fn(name, realm)
            live = rec['source'] == 'general.log'
            newest = (at >= self.active_at or live and self.active_session is None) and (
                live or self.active_session is None)
            if newest and live:
                self.active_session = session
                self.live_identity = (name, realm)
            self.session_char[session] = cid
            if len(self.session_char) > 128:
                del self.session_char[next(iter(self.session_char))]
            if self.farm_owner and cid != self.farm_owner:
                self.pending.pop(session, None)
                if newest and live:
                    self.active_at, self.current = at, None
                    self.combat.mark(at)
                    self.players.append((at, None, None))
                    del self.players[:-MAX_EVENTS]
                    self.changed = True
                return
            if newest:
                self.active_at, self.current = at, cid
            self.data['region'] = self.region_override or REGIONS.get(body.get('region')) or self.data['region']
            body = {k: v for k, v in body.items() if k not in ('realm', 'guid')}
            if rec['source'] != 'savedvariables':
                if cid != self.farm_owner:
                    self.combat.mark(rec['eventTime'])
                inst = body.get('instance', {})
                identity = (cid, inst.get('name') if inst.get('type') in ('party', 'raid') else None)
                if not self.players or self.players[-1][1:] != identity:
                    self.players.append((rec['eventTime'], *identity))
                    del self.players[:-MAX_EVENTS]
            for queued in self.pending.pop(session, []):
                self.apply(queued)
        cid = self.session_char.get(session)
        if cid is None:
            queue = self.pending.setdefault(session, [])
            queue.append(rec)
            del queue[:-200]
            if len(self.pending) > 32:
                del self.pending[next(iter(self.pending))]
            return
        if kind == 'combatIdentity':
            if cid == self.farm_owner and rec['source'] != 'savedvariables':
                self.combat.mark(rec['eventTime'], body.get('player'), body.get('pet'), body.get('instance'))
            return
        if kind == 'threat':
            # The addon's own threat summary for one encounter; it joins that encounter's combat-log record.
            if cid == self.farm_owner and rec['source'] != 'savedvariables':
                summary = project(body, THREAT)
                if summary is not DROP and all(k in summary for k in THREAT):
                    self.combat.add_threat(summary)
                    self.changed = True
            return
        if self.farm_owner and cid != self.farm_owner:
            return
        c = self.char(cid)
        if kind in ('bank.unavailable', 'mail.unavailable'):  # A failed read leaves the last capture usable.
            return
        if kind == 'mail':
            if not isinstance(body.get('mails'), list):
                return
            body = project(body, SECTIONS['mail'])  # the upload allowlist also governs local state
        if kind in OPENED_STORAGE:
            if not isinstance(body.get('items' if kind == 'bank' else 'mails'), list):
                return
            previous = c['sections'].get(kind)
            if previous:
                # Log timestamps can distinguish changes within the same addon second.
                recorded = previous['eventTime']
                before, after = previous.get('lineTime'), rec['lineTime']
                if at < recorded or (at == recorded and (before is None or after is None or after <= before)):
                    return
        if kind == 'quests':
            for quest in body.get('quests', []):
                for obj in quest.get('objectives', []):
                    obj.pop('text', None)  # Only objectiveText comes from the addon quest APIs.
                    if obj.get('type') not in ('monster', 'item', 'object', 'event', 'log', 'spell', 'player', 'money', 'progressbar', 'reputation'):
                        obj.pop('type', None)
        if kind == 'macros' and self.farm_owner:
            body = {'items': [{k: m[k] for k in ('id', 'scope', 'icon', 'spells', 'unresolved') if k in m and
                              (k not in ('icon',) or type(m[k]) is int)} for m in body.get('items', [])]}
        if kind == 'actionbars' and self.farm_owner:
            for slot in body.get('slots', []):
                if slot.get('type') == 'macro':
                    slot.pop('name', None)
        meta = {k: rec[k] for k in ('eventTime', 'lineTime', 'observedAt', 'source')}
        def newer(previous):
            if not previous:
                return False
            recorded = previous.get('eventTime', 0)
            return recorded > at or (recorded == at and rec['source'] == 'savedvariables'
                                     and previous.get('source') != 'savedvariables')

        if kind in EVENT_KINDS:
            self.add_event(cid, {'kind': kind, 'data': body, **meta, 'key': f'{session}:{rec["seq"]}'})
        elif kind == 'error':
            c['errors'] = (c['errors'] + [{'data': {'err': 'collector_failed'}, **meta}])[-20:]
        elif kind.endswith('.unavailable'):
            section = kind[:-12]
            if newer(c['sections'].get(section)) or newer(c['unavailable'].get(section)):
                return
            c['sections'].pop(section, None)
            c['unavailable'][section] = {'reason': 'collector_unavailable', **meta}
        elif kind == 'recipes' and body.get('profession'):
            key = str(body['profession'])
            if newer(c['recipes'].get(key)):
                return
            c['recipes'][key] = {'data': body, **meta}
        elif kind == 'hello':
            if newer(c.get('client')):
                return
            c['client'] = {'data': body, **meta}
        elif kind == 'ahScan':
            self.scan(cid, body, meta)
        else:
            if kind == 'prices' and body.get('market') != 'faction':
                # Neutral house reads stay apart from the faction house; reads made before any auction house
                # was opened (or by addons older than 0.2.1) may mix both houses.
                kind = 'pricesNeutral' if body.get('market') == 'neutral' else 'pricesSaved'
            prev = c['sections'].get(kind)
            if newer(prev) or newer(c['unavailable'].get(kind)):
                return
            # Keep the complete equip details for character tools in both capture paths.
            c['sections'][kind] = {'data': body, **meta}
            c['unavailable'].pop(kind, None)
            if kind in ('player', 'pos', 'equip', 'repair') and rec['source'] != 'savedvariables':
                self.add_farm_event(cid, kind, body, rec['eventTime'], f'{session}:{rec["seq"]}')
        self.changed = True

    def add_event(self, cid, ev, farm=True):
        events = self.char(cid)['events']
        if any(e.get('key') == ev['key'] for e in events):
            return
        # The combat log and the addon can both report one encounter: keep the first.
        if ev['kind'] == 'encounter':
            for e in events:
                if (e['kind'] == 'encounter' and e['data'].get('id') == ev['data'].get('id')
                        and e['data'].get('phase') == ev['data'].get('phase')
                        and abs((e.get('eventTime') or 0) - (ev.get('eventTime') or 0)) < 30):
                    if ev['source'] == e['source']:
                        continue
                    seen = e.setdefault('alsoSeenIn', [])
                    if ev['source'] not in seen:
                        seen.append(ev['source'])
                    self.changed = True
                    return
        events.append(ev)
        del events[:-MAX_EVENTS]
        if farm:
            self.add_farm_event(cid, ev['kind'], ev['data'], ev['eventTime'], ev['key'])
        if self.reliable_history and cid == self.farm_owner:
            row = self.farm_events.setdefault(ev['key'], {'kind': 'timeline', 'key': ev['key'],
                                                           'eventTime': ev['eventTime'], 'data': {}})
            row['recent'] = ev
        self.changed = True

    def add_farm_event(self, cid, kind, body, at, key):
        if cid != self.farm_owner or not at or not self.now() - FARM_DAYS * 86400 <= at <= self.now() + 60:
            return
        if kind in ('player', 'pos'):
            prior = self.farm_location or {}
            zone = body.get('zone') or body.get('map')
            if not zone:
                return
            loc = {'zone': zone}
            if kind == 'pos':
                loc['mapID'] = body.get('mapID')
                if body.get('instanceType') in ('party', 'raid'):
                    loc.update(instance=body.get('instance'), instanceID=body.get('instanceID'))
                elif 'instanceType' not in body and zone == prior.get('zone'):
                    loc.update({k: prior[k] for k in ('instance', 'instanceID') if k in prior})
            else:
                inst = body.get('instance', {})
                if inst.get('type') in ('party', 'raid'):
                    loc.update(instance=inst.get('name'), instanceID=inst.get('instanceID'))
                if zone == prior.get('zone') and loc.get('instance') == prior.get('instance') and loc.get('instanceID') == prior.get('instanceID'):
                    loc['mapID'] = prior.get('mapID')
            loc = {k: v for k, v in loc.items() if v is not None}
            if loc == prior:
                return
            self.farm_location = loc
            kind, body = 'location', loc
        elif kind == 'equip':
            # The farm timeline needs only durability samples. The equipment section keeps names and enchant text.
            items = []
            for slot, item, *extra in body.get('items', []):
                detail = extra[0] if extra else None
                if isinstance(detail, dict) and 'cur' in detail and 'max' in detail:
                    items.append([slot, item, detail.get('enchant'), detail['cur'], detail['max']])
            body = {'items': items}
        elif kind == 'loot':
            if body.get('origin', 'loot') != 'loot':
                return
            body = {k: body[k] for k in ('id', 'count', 'name', 'instance', 'vendor', 'bind') if k in body}
        elif kind in ('encounter', 'bosskill'):
            kind = 'encounter'
            body = {k: body[k] for k in ('instance',) if k in body}
        elif kind in ('moneyLoot', 'repair', 'death'):
            body = {k: body[k] for k in ('copper', 'missing') if k in body}
        else:
            return
        self.farm_events[key] = {'key': key, 'kind': kind, 'eventTime': at, 'data': body}
        if not self.reliable_history and len(self.farm_events) > FARM_BATCH:
            del self.farm_events[next(iter(self.farm_events))]

    def trim(self):
        """Shrink an upload the server refused as too large: drop the oldest history first."""
        for c in self.data['characters'].values():
            del c['events'][:-100]
            del c['errors'][:-5]
        for key in list(self.farm_events)[:-100]:
            del self.farm_events[key]
        self.changed = True

    def snapshot(self, include_market=True):
        now = self.now()
        self.data['updatedAt'] = round(now, 3)
        self.data['currentCharacter'] = self.current
        snap = {key: value for key, value in self.data.items() if key != 'probe'}
        if self.farm_events:
            snap = {**snap, 'farm': {'id': self.farm_owner, 'events': list(self.farm_events.values())}}
        if self.combat.pending:
            snap = {**snap, 'combat': {'id': self.farm_owner, 'encounters': list(self.combat.pending.values())}}
        if self.farm_owner and self.current == self.farm_owner and (taken := self.combat.recent_damage_taken(now)):
            owner = snap['characters'][self.current]
            snap['characters'] = {**snap['characters'], self.current: {**owner,
                'sections': {**owner['sections'], 'recentDamageTaken': taken}}}
        if not include_market:
            return snap
        market = self.market_snapshot()
        characters = snap['characters'].copy()
        for cid, scans in market['scans'].items():
            c = characters[cid]
            characters[cid] = {**c, 'sections': {**c['sections'], **scans}}
        return {**snap, 'characters': characters, 'priceHistory': market['priceHistory'],
                'historyCoverage': market.get('historyCoverage', {})}


def apply_saved(state, path):
    """Fallback when the live channel is not reaching disk: ForeverLink keeps the newest record
    of each kind in SavedVariables, which the client writes at /reload, logout or exit."""
    from snapshot import read_saved
    last = saved_records(read_saved(path))
    session = 'sv-%d' % int(path.stat().st_mtime)
    player = player_body(last.get('player'))
    if not player:
        return
    name = unicodedata.normalize('NFC', player['name'])
    kinds = sorted(last, key=lambda k: (k != 'player', k))  # player first: it names the character
    for seq, kind in enumerate(kinds, 1):
        if kind in EVENT_KINDS or kind == 'combatIdentity':
            continue
        entry = last[kind]
        if kind != 'player' and (not isinstance(entry, dict) or
                                 not character_matches(entry.get('owner'), name, player['realm'])):
            continue
        body = player if kind == 'player' else saved_body(entry)
        if body is None:
            continue
        t = number(entry.get('t'))
        state.apply({'session': session, 'seq': seq, 'kind': kind, 'eventTime': int(t), 'lineTime': None,
                     'observedAt': round(state.now(), 3), 'source': 'savedvariables', 'data': body})


def csv_reader(text):
    return csv.reader([text])


def make_alias(game, player=None):
    """Use the same key as snapshot.py across live logs and addon save formats."""
    from snapshot import read_saved
    from character_context import character_id, realm_key
    from forever_config import Config

    player = player or discover(Config(game, game))
    saved = player.saved
    keys = bag_keys(saved, read_saved)

    def alias(name, realm):
        if player.matches(name, realm):
            return player.id
        name = unicodedata.normalize('NFC', name)
        for key, bucket, _ in keys:
            char, member = split_character_key(unicodedata.normalize('NFC', key))
            if char == name and realm_key(realm) == realm_key(member or bucket):
                return character_id(saved, key, bucket)
        return character_id(saved, name, realm)

    return alias, saved


class Uploader:
    def __init__(self, origin, get_token, market_ack, min_interval=2.0, *, attempts=1):
        if not re.fullmatch(r'https://[a-z0-9.-]+', origin):
            raise ValueError('Use the canonical HTTPS origin without a trailing slash')
        self.origin, self.get_token, self.min_interval = origin, get_token, min_interval
        self.last_sent, self.last_body, self.token = 0.0, None, None
        self.attempts = attempts
        self.market_ack = market_ack
        self.open = urllib.request.build_opener(NoRedirect).open
        try:
            self.last_market_digest = market_ack.read_text().strip()
        except OSError:
            self.last_market_digest = None

    def send(self, state, market_body, market_digest):
        body = json.dumps(project_upload(state), sort_keys=True, separators=(',', ':')).encode()
        market_changed = market_digest != self.last_market_digest
        if body == self.last_body and not market_changed:
            return True
        if time.time() - self.last_sent < self.min_interval:
            return False
        if body != self.last_body:
            self.put('/live', body)
            self.last_sent, self.last_body = time.time(), body
        if market_changed:
            self.send_market(market_body, market_digest)
        return True

    def send_market(self, market_body, market_digest):
        if market_digest != self.last_market_digest:
            clean_market = project_market(json.loads(market_body))
            self.put('/live/market', json.dumps(clean_market, separators=(',', ':')).encode())
            self.last_market_digest = market_digest
            self.last_market_sent = time.monotonic()
            tmp = self.market_ack.with_suffix('.sent.tmp')
            try:
                tmp.write_text(market_digest)
                tmp.replace(self.market_ack)
            except OSError:
                print('could not save local market upload receipt', file=sys.stderr, flush=True)

    def put(self, path, body, *, on_success=None, headers=None, pause=None):
        from sync import send_upload

        if not self.token:
            self.token = self.get_token()
        req = urllib.request.Request(self.origin + path, body, {
            'Authorization': 'Bearer ' + self.token, 'Content-Type': 'application/json',
            'User-Agent': 'ForeverLink-live/1.0', **(headers or {})}, method='PUT')
        try:
            send_upload(self.open, req, timeout=15, attempts=self.attempts, on_success=on_success, pause=pause)
        except urllib.error.HTTPError as e:
            if e.code in (401, 403):
                self.token = None  # rotated token: read the Keychain again next time
            raise


HEARTBEAT_UPLOAD = 90  # Compatibility with older Workers before they advertise the fallback policy.
LIVE_SOFT_BYTES = 6 << 20  # after this much in a UTC day, upload at most every SLOW_INTERVAL
LIVE_HARD_BYTES = 12 << 20  # then stop until midnight UTC, leaving room for snapshot uploads
SLOW_INTERVAL = 120


def without_clock(state):
    """The live document without the fields that change on every heartbeat."""
    heartbeat = {k: v for k, v in (state.get('heartbeat') or {}).items() if k != 'at'}
    return json.dumps({**state, 'heartbeat': heartbeat, 'updatedAt': None}, sort_keys=True, separators=(',', ':'))


class CloudUploader(Uploader):
    def __init__(self, origin, get_token, market_ack, interval, *, usage=None, gzip_marker=None, pause=None, socket=None, renew=None, force_checkpoint=False):
        super().__init__(origin, get_token, market_ack, min_interval=0)
        self.interval = interval
        self.socket, self.renew = socket, renew
        self.adaptive = False
        self.closing = False
        self.rejected_close = None
        self.force_checkpoint = force_checkpoint
        self.checkpoint_due = False
        self.checkpoint_by = 0
        self.status_poll_at = 0
        self.status_supported = True
        self.status_forbidden = 0
        self.status_degraded = False
        self.fallback_upload_at = None
        self.live_receipt = 0
        self.history_excluded = 0
        self.next_attempt = 0
        self.retry_at = 0
        self.was_active = False
        self.disabled = False
        self.usage_path, self.gzip_marker, self.pause = usage, gzip_marker, pause
        self.gzip = bool(gzip_marker and gzip_marker.exists())
        self.last_content, self.last_upload = None, float('-inf')
        self.stopped_day = None
        self.last_market_sent = float('-inf')
        try:
            saved = json.loads(usage.read_text()) if usage else None
        except (OSError, ValueError):
            saved = None
        self.usage = saved if isinstance(saved, dict) and type(saved.get('day')) is int and \
            type(saved.get('bytes')) is int else {'day': 0, 'bytes': 0}

    def used_today(self):
        day = int(time.time() // 86400)
        if self.usage['day'] != day:
            self.usage = {'day': day, 'bytes': 0}
        return self.usage['bytes']

    def poll_due(self, now):
        from sync import retry_after

        if self.fallback_upload_at is not None and now >= self.fallback_upload_at:
            self.fallback_upload_at = None
            return True
        if not self.socket or not self.status_supported or now < self.status_poll_at:
            return False
        self.status_poll_at = now + 120
        token = self.get_token()
        # Cloudflare's Browser Integrity Check blocks urllib's default User-Agent, so name the companion.
        request = urllib.request.Request(self.origin + '/live/status', headers={
            'Authorization': 'Bearer ' + token, 'User-Agent': 'ForeverLink-live/1.0', 'Accept': 'application/json'})
        try:
            with self.open(request, timeout=4) as response:
                status = json.loads(response.read(512))
            self.status_forbidden = 0
            if not isinstance(status, dict):
                return False
            if self.status_degraded:
                self.status_degraded = False
                print('ForeverLink Cloud fallback sync restored.', file=sys.stderr, flush=True)
            retry = status.get('retry')
            self.fallback_upload_at = now + retry + 0.25 if type(retry) is int and 0 < retry <= 30 else None
            return status.get('due') is True
        except urllib.error.HTTPError as error:
            if error.code == 403:
                self.status_forbidden = min(2, self.status_forbidden + 1)
                if self.status_forbidden == 2:
                    self.status_poll_at = now + 600
                    if not self.status_degraded:
                        self.status_degraded = True
                        print('ForeverLink Cloud fallback sync degraded: status checks returned HTTP 403. '
                              'Background uploads continue, but answers may use an older capture.',
                              file=sys.stderr, flush=True)
            else:
                self.status_forbidden = 0
            wait = retry_after(error)
            error.close()
            if error.code in (404, 405):
                self.status_supported = False
                return False
            if wait:
                self.status_poll_at = max(self.status_poll_at, now + wait)
        except (OSError, ValueError):
            self.status_forbidden = 0
        return False

    def send(self, state, market_body, market_digest):
        from sync import http_detail, paused_for, retry_after

        running = state.get('heartbeat', {}).get('gameRunning')
        active = running is True
        history_pending = any(state.get(key, {}).get(rows) for key, rows in (
            ('farm', 'events'), ('combat', 'encounters')))
        if self.disabled or not (active or self.was_active or history_pending):
            return None
        # Unknown process status can happen during a handoff or when detection is unavailable.
        # Cloud only accepts the expedited close path when the body explicitly says false.
        self.closing = running is False and (self.was_active or history_pending)
        if active:
            self.rejected_close = None
        self.was_active = self.was_active or active
        now = time.monotonic()
        if now < self.retry_at or paused_for(self.pause):
            return False
        connected = bool(active and self.socket and self.socket.connected)
        if connected:
            self.fallback_upload_at = None
        self.checkpoint_due = self.force_checkpoint or (self.socket is not None and (
            self.checkpoint_by == 0 or not connected and now >= self.checkpoint_by))
        requested = active and not connected and not self.checkpoint_due and self.poll_due(now)
        urgent = requested or self.checkpoint_due or (self.closing and (history_pending or self.adaptive or self.socket))
        # A finished auction scan is what the player asks about next: send it without waiting for the
        # pull interval (up to 10 minutes), at most once a minute while prices keep changing.
        if (connected and market_digest != self.last_market_digest and market_body
                and now - self.last_market_sent >= MARKET_PUSH_SECONDS):
            urgent = True
        if now < self.next_attempt and not urgent:
            return False
        used = self.used_today()
        if used >= LIVE_HARD_BYTES:
            if self.stopped_day != self.usage['day']:
                self.stopped_day = self.usage['day']
                print(f'Live uploads paused until 00:00 UTC: {used >> 20} MiB sent to ForeverLink Cloud today.',
                      file=sys.stderr, flush=True)
            return None
        market_changed = market_digest != self.last_market_digest
        slow = used >= LIVE_SOFT_BYTES
        try:
            if connected and not self.checkpoint_due:
                self.next_attempt = now + self.interval
                if market_changed:
                    self.send_market(market_body, market_digest)
                return None
            content = without_clock(state)
            if self.closing and content == self.rejected_close:
                return None
            if not (requested or self.closing) and content == self.last_content and not market_changed and (
                    self.adaptive or time.time() - self.last_upload < HEARTBEAT_UPLOAD):
                if self.checkpoint_due:
                    self.checkpoint_by = now + 60
                return None
            self.next_attempt = now + (max(self.interval, SLOW_INTERVAL) if slow else self.interval)
            if urgent or not self.adaptive or content != self.last_content:
                sent = super().send(state, market_body, market_digest)
            else:
                self.send_market(market_body, market_digest)
                return None
        except urllib.error.HTTPError as error:
            if self.closing and error.code == 409 and error.url == self.origin + '/live':
                http_detail(error)
                if error.cloud_code == 'outdated_upload':
                    self.rejected_close = content
                    error.close()
                    print('Cloud skipped an outdated game-close capture. Pending history is kept locally.',
                          file=sys.stderr, flush=True)
                    return None
            self.disabled = error.code == 401
            if error.code in (400, 415) and self.gzip:
                self.gzip = False
                if self.gzip_marker:
                    self.gzip_marker.unlink(missing_ok=True)
            wait = paused_for(self.pause)
            if not wait and error.code in (429, 503):
                wait = retry_after(error)
                if wait is None:
                    wait = 2  # First backoff when the shared pause file could not be written.
            if wait > 0 or error.code in (429, 503):
                self.retry_at = time.monotonic() + wait
                self.next_attempt = self.retry_at
            raise
        self.next_attempt = now + (max(self.interval, SLOW_INTERVAL) if slow else self.interval)
        if sent:
            if running is not None:
                self.was_active = active
            self.last_content = content
        return sent

    def put(self, path, body):
        def from_server(headers):
            value = headers.get('X-ForeverLink-Live-Interval', '')
            if path == '/live':
                if value.isascii() and value.isdigit() and len(value) <= 3 and 30 <= int(value) <= 600:
                    self.interval = int(value)
                self.adaptive = headers.get('X-ForeverLink-Pull') == '1'
                if headers.get('X-ForeverLink-Live-Checkpoint') == '1' or self.checkpoint_due:
                    self.checkpoint_by = time.monotonic() + 595
                self.force_checkpoint = False
                self.live_receipt += 1
                excluded = headers.get('X-ForeverLink-History-Excluded') or '0'
                self.history_excluded = int(excluded) if excluded.isascii() and excluded.isdigit() and len(excluded) < 6 else 0
            if self.renew:
                self.renew(self.token, headers.get('X-ForeverLink-Upload-Token'))
                self.token = self.get_token()
            if headers.get('X-ForeverLink-Accept-Encoding') == 'gzip' and not self.gzip:
                self.gzip = True
                if self.gzip_marker:
                    try:
                        self.gzip_marker.touch()
                    except OSError:
                        pass

        data, headers = body, {}
        if self.renew:
            headers['X-ForeverLink-Key-Renewal'] = '1'
        if path == '/live' and self.closing:
            headers['X-ForeverLink-Game-Closed'] = '1'
        if path == '/live' and self.checkpoint_due:
            headers['X-ForeverLink-Live-Checkpoint'] = '1'
        if self.gzip:
            data = gzip.compress(body, 6)
            headers['Content-Encoding'] = 'gzip'
        super().put(path, data, on_success=from_server, headers=headers, pause=self.pause)
        if path == '/live':
            self.last_upload = time.time()
        self.used_today()
        self.usage['bytes'] += len(data)
        if self.usage_path:
            temporary = self.usage_path.with_name(self.usage_path.name + '.tmp')
            try:
                temporary.write_text(json.dumps(self.usage))
                temporary.replace(self.usage_path)
            except OSError:
                print('could not save the Cloud upload tally', file=sys.stderr, flush=True)


WINDOWS_CLIENTS = {'wow.exe', 'wowclassic.exe', 'wowforever.exe', 'wowclassicforever.exe'}
RECENT_RECORD = 120  # seconds: an addon record this fresh shows the client is running


def windows_clients(game):
    """Image names that run the client: the known names plus the executables in the game folder."""
    try:
        found = {path.name.lower() for path in Path(game).glob('*.exe')}
    except OSError:
        found = set()
    return WINDOWS_CLIENTS | found


def game_running(game, observed_at=None):
    """Use the client process when visible, and allow unknown when detection is unavailable."""
    recent = bool(observed_at) and time.time() - observed_at < RECENT_RECORD
    try:
        if sys.platform == 'win32':
            # tasklist writes in the OEM code page; image names of interest are ASCII.
            response = processes.run([processes.windows_utility('tasklist'), '/NH', '/FO', 'CSV'], capture_output=True, text=True,
                                     errors='replace', timeout=5)
            if response.returncode == 0:
                clients = windows_clients(game)
                return recent or any(row and row[0].lower() in clients
                                     for row in csv.reader(response.stdout.splitlines()))
        else:
            response = processes.run(['ps', '-ax', '-o', 'command='], capture_output=True, text=True, timeout=5)
            if response.returncode == 0 and any(line.lstrip().startswith(str(game) + os.sep)
                                                 for line in response.stdout.splitlines()):
                return True
            if sys.platform == 'darwin' and response.returncode == 0:
                return False
    except (OSError, subprocess.SubprocessError):
        pass
    return True if recent else None


def local_history(snap, prior, owner, now):
    """Keep the same owner, time window and record caps as the Worker."""
    for field, rows, limit in [('farm', 'events', 8192), ('combat', 'encounters', 256)]:
        merged = {}
        for doc in (prior, snap):
            history = (doc or {}).get(field) or {}
            if history.get('id') == owner:
                for row in history.get(rows, []):
                    if now - FARM_DAYS * 86400 <= row['eventTime'] <= now + 60:
                        known = merged.get(row['key'])
                        # A re-read encounter that gained its group breakdown replaces the copy without one.
                        if known is None or ('raid' in row and 'raid' not in known):
                            merged[row['key']] = row
        if merged:
            snap[field] = {'id': owner, rows: sorted(merged.values(), key=lambda row: row['eventTime'])[-limit:]}
        else:
            snap.pop(field, None)
    return snap


def feed(fn, lines):
    for line in lines:
        try:
            fn(line)
        except Exception as e:  # one malformed line must not stop the follower
            print(f'skipped a log line ({type(e).__name__})', file=sys.stderr, flush=True)


def restore_checkpoint(path, scope, logs, alias, options):
    try:
        checkpoint = read_json(path, compressed=True)
        if checkpoint is None or checkpoint['version'] != CHECKPOINT_VERSION or checkpoint['scope'] != scope:
            return None
        tails, combat = {}, {}
        for name, cursor in checkpoint['tails'].items():
            is_combat = name.startswith('WoWCombatLog') and name.endswith('.txt')
            if name != Path(name).name or not (is_combat or name == 'General.log'):
                return None
            tails[name] = Tail.resume(logs / name, cursor)
            if is_combat:
                combat[name] = tails[name].path
        if not isinstance(checkpoint['state'], dict):
            return None
        state = State(alias, **options, checkpoint=checkpoint['state'], combat_streams=combat)
        if checkpoint.get('companionVersion') != COMPANION_VERSION:
            # A different companion parsed the combat logs so far, possibly without newer sections such as the
            # group breakdown. Read the newest combat log again (the run loop's usual first-read rule) so its
            # encounters are rebuilt. Encounter keys are stable, so the outbox and the Worker deduplicate them.
            for name in combat:
                tails.pop(name)
            state.combat.active.clear()
            state.combat.boss_streams.clear()
            state.combat.recent_hits.clear()
        return state, tails, checkpoint['tails'], checkpoint['savedMtime']
    except (OSError, EOFError, ValueError, KeyError, TypeError, AttributeError, zlib.error):
        return None  # Missing/invalid checkpoint or a log that was rotated, truncated or rewritten.


def run(game, origin, state_file, interval=0.5, once=False, *, player=None, token=None, region=None,
        cloud_interval=None, config=None, config_path=None, stop_capture=None):
    from forever_config import Config
    from snapshot import read_saved
    from sync import UPLOAD_ERRORS, http_detail, upload_token

    player = player or discover(Config(game, state_file.parent, origin=origin))
    if config and not once:
        saved = player.saved
        config = replace(config, account=config.account or saved.parent.name)

        def alias(name, realm):
            return player.id if player.matches(name, realm) else ''
    else:
        config = None
        alias, saved = make_alias(game, player)
    try:
        saved_state = read_json(state_file)
    except (OSError, ValueError):
        print('could not read prior live state', file=sys.stderr)
        saved_state = None
    logs = game / 'Logs'
    scope = [str(logs.resolve()), str(saved.resolve()), player.id, origin, region, player.region,
             player.realm if config else None]
    checkpoint_path = state_file.with_name(state_file.name + '.checkpoint.gz')
    options = {'history_path': state_file.with_name('ah-history.json.gz'), 'farm_owner': player.id,
               'saved_state': saved_state, 'reliable_history': cloud_interval is not None}
    restored = restore_checkpoint(checkpoint_path, scope, logs, alias, options) if isinstance(saved_state, dict) else None
    if restored:
        state, tails, last_cursors, saved_mtime = restored
    else:
        state, tails, last_cursors, saved_mtime = State(alias, **options), {}, None, None
        state.data['region'] = region or player.region
    state.region_override = region
    general = tails.pop('General.log', None) or Tail(logs / 'General.log')
    combat = {tail.path: tail for tail in tails.values()}
    market_file = state_file.with_name(state_file.stem.removesuffix('-state') + '-market.json')
    uploader = Uploader(origin, lambda: upload_token(origin, token), market_file.with_suffix('.sent'),
                        attempts=3 if once else 1) if origin and cloud_interval is None else None
    live_socket = None
    outbox = None
    if origin and cloud_interval is not None:
        from cloud_client import cloud_token_reader, store_renewed_token
        from live_socket import LiveSocket
        from history_outbox import HistoryOutbox
        from sync import cloud_files, cloud_target

        target = cloud_target(origin, token)
        files = cloud_files(state_file.parent, target)
        outbox = HistoryOutbox(state_file.with_name(f'cloud-history.{target}.{player.id}.sqlite3'), player.id)
        def get_token():
            return cloud_token_reader(config_path, token)

        renew = (lambda old, new: store_renewed_token(config_path, old, new)) if config_path else None
        if not once:
            live_socket = LiveSocket(origin, get_token, state_file.with_name(f'cloud-socket-pause.{target}'), renew)
        uploader = CloudUploader(origin, get_token, market_file.with_suffix(f'.{target}-market.sent'), cloud_interval,
                                 usage=state_file.with_name(f'cloud-usage.{target}.json'),
                                 socket=live_socket, renew=renew, force_checkpoint=once, **files)
    last_market = None
    local_picture = saved_state if not uploader and isinstance(saved_state, dict) else None
    try:
        market_body = market_file.read_bytes()
    except OSError:
        market_body = None
    backoff = 0.0
    next_beat = 0.0
    saved_file = saved / 'ForeverLink.lua'
    selected_mtime = None
    saved_player_at = 0
    checked_identity = None
    try:
        while True:
            if stop_capture and stop_capture():
                return None
            resets = general.resets
            lines = general.read()
            if general.resets != resets:
                state.reset_sessions()
                checked_identity = None
            if general.gaps:
                state.data['sources'].setdefault('general.log', {})['gaps'] = general.gaps
            feed(state.feed_general, lines)
            if config:
                # Choose after reaching the end of the backlog, or replay could bounce between old logins.
                if general.has_more:
                    if not lines:
                        time.sleep(interval)
                    continue
                try:
                    modified = saved_file.stat().st_mtime_ns if saved_file.is_file() else None
                    save_changed = modified != selected_mtime
                    if save_changed:
                        saved_player_at = identity(saved, read_saved)[1] if modified is not None else 0
                    selected = None
                    # Compare two player records. BagBrother and folder mtimes only rank the disk fallback.
                    if state.active_session is not None and state.active_at >= saved_player_at:
                        claim = (state.active_session, state.live_identity, modified)
                        if state.current is None and state.live_identity and claim != checked_identity:
                            selected = discover_live(config, *state.live_identity)
                            checked_identity = claim
                    elif save_changed and modified is not None:
                        selected = discover(config)
                    if selected and (selected.id, selected.realm) != (player.id, player.realm):
                        return selected
                    selected_mtime = modified
                except (OSError, ValueError):
                    pass  # A save can briefly disappear while the game replaces it.
            # Heartbeat: lets the server tell "game closed" from "companion offline". Check again as soon as
            # addon records arrive while the game is not known to be running: Cloud uploads wait for it.
            heartbeat = time.time() >= next_beat or bool(lines) and state.data.get('heartbeat', {}).get('gameRunning') is not True
            if heartbeat:
                last_line = state.data['sources'].get('general.log', {}).get('lastLineAt')
                state.data['heartbeat'] = {'at': round(time.time(), 3), 'gameRunning': game_running(game, last_line),
                                           'companionVersion': COMPANION_VERSION}
                state.changed = True
                next_beat = time.time() + 60
            previous_mtime = saved_mtime
            try:
                m = saved_file.stat().st_mtime
                if m != saved_mtime:
                    saved_mtime = m
                    apply_saved(state, saved_file)
            except FileNotFoundError:
                pass
            except Exception as e:
                print(f'could not read ForeverLink SavedVariables ({type(e).__name__})', file=sys.stderr, flush=True)
            initial = not combat
            fresh = []
            for p in logs.glob('WoWCombatLog*.txt'):
                if p not in combat:
                    try:
                        fresh.append((p.stat().st_mtime, p))
                    except OSError:
                        continue
            for i, (modified, p) in enumerate(sorted(fresh, reverse=True)):
                combat[p] = Tail(p, from_end=(initial and i > 0) or time.time() - modified > 3600)
            for p, tail in list(combat.items()):
                resets = tail.resets
                lines = tail.read()
                if tail.resets != resets:
                    state.combat.active.pop(p, None)
                    state.combat.boss_streams.pop(p, None)
                feed(lambda line: state.feed_combat(line, p), lines)
            if outbox:
                outbox.capture(state.farm_events, state.combat.pending)
            if live_socket:
                live_socket.set_running(state.data.get('heartbeat', {}).get('gameRunning') is True)
                while not live_socket.acks.empty():
                    watermark, checkpoint, excluded = live_socket.acks.get_nowait()
                    outbox.acknowledge(watermark, excluded)
                    if checkpoint:
                        uploader.checkpoint_by = time.monotonic() + 595
                capture_id = live_socket.requested()
                if capture_id is not None:
                    capture, watermark = outbox.attach(state.snapshot(include_market=False))
                    # The event outbox carries history deltas. Only the checkpoint needs the full recent ring.
                    capture['characters'] = {cid: {k: v for k, v in rows.items() if k != 'events'}
                                             for cid, rows in capture['characters'].items()}
                    live_socket.respond(capture_id, project_upload(capture), watermark)
            if state.changed:
                snap = state.snapshot(include_market=False)
                market = state.market_snapshot()
                if market is not last_market:
                    body = json.dumps(market, ensure_ascii=False, separators=(',', ':'), sort_keys=True).encode()
                    if last_market is None and market_body:
                        try:
                            prior = json.loads(market_body)
                            current = json.loads(body)
                            if isinstance(prior, dict) and 'generation' in prior and {
                                k: v for k, v in prior.items() if k != 'generation'
                            } == {k: v for k, v in current.items() if k != 'generation'}:
                                market['generation'] = prior['generation']
                                body = market_body
                        except (ValueError, UnicodeError):
                            pass
                    if body != market_body:
                        tmp = market_file.with_suffix('.tmp')
                        tmp.write_bytes(body)
                        tmp.replace(market_file)
                        market_body = body
                    market_digest = hashlib.sha256((origin or '').encode() + b'\0' + market_body).hexdigest()
                    last_market = market
                if not uploader:
                    snap = local_history(dict(snap), local_picture, player.id, state.now())
                    local_picture = snap
                    state.farm_events.clear()
                    state.combat.pending.clear()
                write_json(state_file, snap)
            cursors = {tail.path.name: tail.checkpoint() for tail in (general, *combat.values())
                       if tail.ident is not None}
            if cursors != last_cursors or saved_mtime != previous_mtime or heartbeat:
                # Store parser state with its cursors before uploading. A retry can resend unacknowledged
                # farm/combat rows because the Worker deduplicates them by owner and event key.
                write_json(checkpoint_path, {'version': CHECKPOINT_VERSION, 'companionVersion': COMPANION_VERSION,
                                             'scope': scope, 'tails': cursors, 'state': state.checkpoint(),
                                             'savedMtime': saved_mtime}, compressed=True)
                last_cursors = cursors
            if state.changed or (outbox and not once):
                if uploader and time.time() >= backoff:
                    try:
                        if outbox:
                            capture, watermark = outbox.attach(state.snapshot(include_market=False))
                            receipt = uploader.live_receipt
                            try:
                                sent = uploader.send(capture, market_body, market_digest)
                            finally:
                                if uploader.live_receipt != receipt:
                                    outbox.acknowledge(watermark, uploader.history_excluded)
                        else:
                            sent = uploader.send(snap, market_body, market_digest)
                        if sent:
                            state.farm_events.clear()
                            state.combat.pending.clear()
                        if sent or (cloud_interval is not None and sent is None):
                            state.changed = False
                    except (*UPLOAD_ERRORS, OSError, ValueError, subprocess.CalledProcessError) as e:
                        if once:
                            raise
                        code = getattr(e, 'code', None)
                        detail = http_detail(e)
                        print(f'Live upload failed ({detail})' + ('' if ', retry in ' in detail else '. Retrying.'),
                              file=sys.stderr, flush=True)
                        if code == 413 and e.url == origin + '/live':
                            state.trim()
                        if cloud_interval is not None and isinstance(e, urllib.error.HTTPError):
                            e.close()
                        if cloud_interval is None or code not in (429, 503):
                            backoff = time.time() + 15  # CloudUploader already waits for the Worker's Retry-After
                elif not uploader:
                    state.changed = False
            if once:
                return state
            if live_socket:
                live_socket.wait_for_capture(interval)
            else:
                time.sleep(interval)
    finally:
        if live_socket:
            live_socket.stop()
        if outbox:
            outbox.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('origin', nargs='?', help='Legacy override for the HTTPS Worker origin')
    ap.add_argument('--config', type=Path, default=DEFAULT_CONFIG)
    ap.add_argument('--game', type=Path)
    ap.add_argument('--state', type=Path)
    ap.add_argument('--local', action='store_true')
    ap.add_argument('--once', action='store_true')
    args = ap.parse_args()
    os.umask(0o077)
    config = load_config(args.config, local=args.local, game=args.game, origin=args.origin, legacy=bool(args.origin))
    path = args.state or config.state_dir / 'live-state.json'
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    from sync import UPLOAD_ERRORS, upload_status

    try:
        cloud = {'cloud_interval': config.cloud_live_interval, 'config_path': config.config_path} if config.cloud else {}
        player = discover(config)
        while player is not None:
            player = run(config.game, config.origin, path, once=args.once, player=player, token=config.write_token,
                         region=config.region, config=config, **cloud)
            if args.once:
                break
    except (*UPLOAD_ERRORS, OSError, ValueError, subprocess.SubprocessError) as error:
        print(f'Live capture failed ({upload_status(error)})', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
