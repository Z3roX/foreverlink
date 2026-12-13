"""Reduce the official combat log to owner-only encounter summaries in memory.

Besides owner and pet damage, each encounter keeps compact derived metrics: cast cadence and idle time,
a mana curve from the advanced log block, damage taken, a boss/adds split, and an anonymous raid rank.
Other players' damage is accumulated only under per-encounter salted hashes and discarded at
ENCOUNTER_END; only the owner's rank, player count and share leave this module. The separate raid
section (raid_history.py) names members of the owner's own party or raid only, never outsiders.
"""
import hashlib
import math
import os
from bisect import bisect_right

import raid_history

DAMAGE = {'SWING_DAMAGE', 'RANGE_DAMAGE', 'SPELL_DAMAGE', 'SPELL_PERIODIC_DAMAGE', 'DAMAGE_SHIELD'}
ENCOUNTERS = {'ENCOUNTER_START', 'ENCOUNTER_END'}
CASTS = {'SPELL_CAST_START', 'SPELL_CAST_SUCCESS'}
ENERGIZE = {'SPELL_ENERGIZE', 'SPELL_PERIODIC_ENERGIZE'}
MISSES = {'SWING_MISSED', 'RANGE_MISSED'}
ACTIVITY = CASTS | MISSES | {'SWING_DAMAGE', 'RANGE_DAMAGE'}
TAKEN = DAMAGE | {'ENVIRONMENTAL_DAMAGE'}
COMBAT_EVENTS = (DAMAGE | ENCOUNTERS | CASTS | ENERGIZE | MISSES | raid_history.EVENTS
                 | {'UNIT_DIED', 'ENVIRONMENTAL_DAMAGE'})
MAX_PENDING = 64
MAX_WINDOW = 4 * 3600
AFFILIATION_MINE = 0x0001
TYPE_PET = 0x1000
CAP = 256                # per-encounter dictionaries (abilities, targets, players)
ADVANCED = 19            # Forever's advanced block: see advanced() for the layout
IDLE_GAP = 2.5           # seconds between owner actions that still count as active
CAST_WINDOW = 10         # a cast start covers the time until its own cast success, up to this long
MANA_BUCKET = 10         # seconds per mana sample
MANA_POINTS = 60         # longer fights merge buckets so the curve stays at most this long
NAME_BYTES = 60          # UTF-8 bytes kept per ability name, so the packed record stays under its cap
TOP_CASTS = 12
TOP_TAKEN = 8
MAX_KILLED_BY = 3
RECENT_SECONDS = 600
RECENT_BUCKET = 30
RECENT_ROWS_PER_BUCKET = 24
RECENT_TOP = 12


def damage_amount(row):
    """Read the legacy suffix or Forever's 19-field advanced block; exclude overkill."""
    swing = row[0] == 'SWING_DAMAGE'
    prefix = 9 if swing else 12
    advanced = len(row) > prefix and ('-' in row[prefix] or row[prefix] in ('0000000000000000', 'nil'))
    offset = prefix + (19 if advanced else 0)
    end = len(row) - (row[-1] in ('ST', 'AOE'))
    suffix = end - offset
    if suffix not in (9, 10, 11):
        return None
    if advanced and suffix < 10:
        return None
    amount, overkill = row[offset], row[offset + (2 if advanced else 1)]
    if not amount.isdecimal() or not overkill.lstrip('-').isdecimal():
        return None
    return max(0, int(amount) - max(0, int(overkill)))


def own_pet_flags(source, flags):
    if not source.startswith('Pet-') or not flags.startswith('0x'):
        return False
    try:
        mask = int(flags, 16)
    except ValueError:
        return False
    required = AFFILIATION_MINE | TYPE_PET
    return mask & required == required


def clip(name):
    return name.encode()[:NAME_BYTES].decode('utf-8', 'ignore')


def prefix_length(kind):
    return 9 if kind.startswith('SWING_') or kind == 'ENVIRONMENTAL_DAMAGE' else 12


def guid_like(value):
    return '-' in value or value in ('0000000000000000', 'nil')


def advanced(row, prefix):
    """Return the advanced block after the base (and spell) fields, or None.

    Layout (0-based inside the block), as the modern client writes it with advancedCombatLogging:
    0 infoGUID, 1 ownerGUID, 2 currentHP, 3 maxHP, 4 attackPower, 5 spellPower, 6 armor, 7 absorb,
    8-9 unidentified, 10 powerType, 11 currentPower, 12 maxPower, 13 powerCost, 14 positionX,
    15 positionY, 16 uiMapID, 17 facing, 18 level. The block describes infoGUID, which is not always the source.
    """
    if len(row) < prefix + ADVANCED or not guid_like(row[prefix]) or not guid_like(row[prefix + 1]):
        return None
    return row[prefix:prefix + ADVANCED]


def mana_percent(block):
    types, current, maximum = (block[i].split('|') for i in (10, 11, 12))
    if '0' not in types:
        return None
    i = types.index('0')
    if i >= len(current) or i >= len(maximum):
        return None
    try:
        now, top = float(current[i]), float(maximum[i])
    except ValueError:
        return None
    if not (math.isfinite(now) and math.isfinite(top)) or top <= 0 or now < 0:
        return None
    return min(100, round(now * 100 / top))


def number(value):
    try:
        out = float(value)
    except ValueError:
        return None
    return out if math.isfinite(out) else None


def npc_key(guid):
    """Creatures are grouped by NPC ID (Creature-0-server-instance-zone-npc-spawn); other GUIDs are not targets."""
    if not guid.startswith(('Creature-', 'Vehicle-')):
        return None
    parts = guid.split('-')
    return parts[5] if len(parts) >= 7 and parts[5].isdigit() else guid


def fresh_metrics(start):
    """Per-encounter accumulators. Every key is a string so the checkpoint survives a JSON round trip."""
    return {
        'casts': {'total': 0, 'pet': 0, 'spells': {}, 'last': start, 'seen': 0, 'pending': None,
                  'idle': 0.0, 'gap': [0.0, 0.0]},
        'mana': {'buckets': {}, 'min': None, 'below': None, 'gains': [0, 0.0], 'advanced': False},
        'taken': {'total': 0, 'spells': {}, 'last': None, 'killedBy': []},
        'targets': {}, 'bossKeys': [], 'offTarget': [0, 0], 'players': {},
        'salt': os.urandom(8).hex(), 'raid': raid_history.fresh(start),
    }


def top_casts(casts):
    rows = sorted(casts['spells'].items(), key=lambda kv: (-kv[1][1], kv[1][2], kv[0]))[:TOP_CASTS]
    return [{'id': int(spell), 'name': name, 'casts': count, 'firstAt': round(first, 1)}
            for spell, (name, count, first) in rows]


def summarize(encounter, end, duration):
    """Turn the in-memory accumulators into the compact record fields. Nothing per-player survives."""
    start = encounter['start']
    casts = encounter['casts']
    idle, (longest, longest_at) = casts['idle'], casts['gap']
    tail = end - casts['last']
    if tail > longest:
        longest, longest_at = tail, casts['last'] - start
    if tail > IDLE_GAP:
        idle += tail - IDLE_GAP
    idle = min(idle, duration)
    activity = None
    if casts['seen']:
        activity = {'activePct': round(100 * (1 - idle / duration), 1), 'idleSeconds': round(idle, 1),
                    'longestGapSeconds': round(longest, 1), 'longestGapAt': round(max(0, longest_at), 1)}
    cast_summary = {'total': casts['total'], 'perMinute': round(casts['total'] * 60 / duration, 1),
                    'petTotal': casts['pet'], **(activity or {'activePct': None}),
                    'abilities': top_casts(casts)}

    mana = encounter['mana']
    mana_summary, mana_reason = None, None
    if mana['buckets']:
        count = max(map(int, mana['buckets'])) + 1
        group = max(1, math.ceil(count / MANA_POINTS))
        curve = []
        for g in range(math.ceil(count / group)):
            values = [mana['buckets'][str(i)] for i in range(g * group, min(count, (g + 1) * group))
                      if str(i) in mana['buckets']]
            curve.append(values[-1] if values else None)
        mana_summary = {'bucketSeconds': MANA_BUCKET * group, 'pct': curve, 'minPct': mana['min'],
                        'below10At': None if mana['below'] is None else round(mana['below'], 1),
                        'gains': {'count': mana['gains'][0], 'total': round(mana['gains'][1])}}
    else:
        mana_reason = 'no_mana_samples' if mana['advanced'] else 'advanced_log_off'

    taken = encounter['taken']
    taken_rows = sorted(taken['spells'].values(), key=lambda r: (-r[2], r[0]))[:TOP_TAKEN]
    taken_summary = {'total': taken['total'],
                     'abilities': [{'id': spell, 'name': name, 'damage': amount, 'hits': hits}
                                   for spell, name, amount, hits in taken_rows],
                     'killedBy': [{'id': spell, 'name': name, 'at': round(at, 1)}
                                  for spell, name, at in taken['killedBy']]}

    targets = encounter['targets']
    boss = set(encounter['bossKeys'])
    if targets:
        boss.add(max(targets, key=lambda k: (targets[k][0], k)))
    split = {'owner': {'boss': 0, 'adds': encounter['offTarget'][0]},
             'pet': {'boss': 0, 'adds': encounter['offTarget'][1]}}
    for key, (_, own, pet) in targets.items():
        side = 'boss' if key in boss else 'adds'
        split['owner'][side] += own
        split['pet'][side] += pet

    own_total = encounter['damage'] + encounter['petDamage']
    rank = None
    if own_total > 0:
        others = list(encounter['players'].values())
        everyone = own_total + sum(others)
        rank = {'rank': 1 + sum(1 for total in others if total > own_total), 'players': len(others) + 1,
                'sharePct': round(own_total * 100 / everyone, 1)}
    return {'casts': cast_summary, 'mana': mana_summary, **({'manaReason': mana_reason} if mana_reason else {}),
            'taken': taken_summary, 'split': split, 'rank': rank}


RECORD_FIELDS = ('id', 'encounter', 'difficulty', 'instance', 'start', 'damage', 'petDamage', 'petDamageObserved',
                 'deaths', 'petDeaths', 'ownerEvents')
MAX_THREAT = 16


class CombatHistory:
    def __init__(self, reliable=False):
        self.reliable = reliable
        self.times = []
        self.identity = []
        self.active = {}
        self.boss_streams = {}
        self.recent_hits = {}
        self.pending = {}
        self.threat = []  # addon threat summaries waiting for their combat-log encounter

    def checkpoint(self):
        return {'times': self.times, 'identity': self.identity, 'pending': self.pending, 'threat': self.threat,
                'recentHits': self.recent_hits,
                'bossStreams': {stream.name: row for stream, row in self.boss_streams.items() if stream is not None},
                'active': {stream.name: {**encounter, 'abilities': list(encounter['abilities'].values())}
                           for stream, encounter in self.active.items()}}

    def restore(self, checkpoint, streams):
        self.times = checkpoint['times']
        self.identity = [tuple(mark) for mark in checkpoint['identity']]
        self.pending = checkpoint['pending']
        self.threat = checkpoint.get('threat', [])
        self.recent_hits = {int(at): row for at, row in checkpoint.get('recentHits', {}).items()}
        self.boss_streams = {streams[name]: row for name, row in checkpoint.get('bossStreams', {}).items() if name in streams}
        self.active = {
            # Checkpoints from before the derived metrics start those metrics empty.
            streams[name]: {**fresh_metrics(encounter['start']), **encounter,
                            'abilities': {(ability['pet'], ability['id']): ability
                                          for ability in encounter['abilities']}}
            for name, encounter in checkpoint['active'].items()
        }

    def mark(self, at, player=None, pet=None, instance=None):
        # A combat file can flush later than the general log, so match identity at event time.
        values = (player, pet, instance)
        if self.identity and values == self.identity[-1]:
            return
        i = bisect_right(self.times, at)
        self.times.insert(i, at)
        self.identity.insert(i, values)
        del self.times[:-600]
        del self.identity[:-600]

    def reset(self):
        self.times.clear()
        self.identity.clear()
        self.active.clear()
        self.boss_streams.clear()
        self.recent_hits.clear()

    def prune_recent_hits(self, now):
        for bucket in list(self.recent_hits):
            if bucket + RECENT_BUCKET <= now - RECENT_SECONDS:
                del self.recent_hits[bucket]

    def record_recent_hit(self, row, at, now, stream):
        if not now - RECENT_SECONDS < at <= now or len(row) < prefix_length(row[0]) + 1:
            return False
        boss = self.boss_streams.get(stream)
        if boss and at - boss[1] <= MAX_WINDOW:
            return False
        identity = bisect_right(self.times, at) - 1
        if identity < 0 or row[5] != self.identity[identity][0]:
            return False
        guid, name, flags = row[1:4]
        if not raid_history.is_creature(guid, flags) or raid_history.mask(flags) & raid_history.CONTROL_PLAYER:
            return False
        amount = damage_amount(row)
        if not amount or amount < 0 or name in ('', 'nil'):
            return False
        self.prune_recent_hits(now)
        npc = clip(name)
        spell = 'Melee' if row[0] == 'SWING_DAMAGE' else clip(row[10])
        key = npc + '\0' + spell
        bucket = self.recent_hits.setdefault(int(at) // RECENT_BUCKET * RECENT_BUCKET, {})
        if key not in bucket and len(bucket) >= RECENT_ROWS_PER_BUCKET:
            return False
        entry = bucket.setdefault(key, {'npc': npc, 'spell': spell, 'total': 0, 'hits': 0, 'lastAt': at})
        entry['total'] += amount
        entry['hits'] += 1
        entry['lastAt'] = max(entry['lastAt'], at)
        return True

    def recent_damage_taken(self, now):
        self.prune_recent_hits(now)
        totals = {}
        for bucket in self.recent_hits.values():
            for key, row in bucket.items():
                if row['lastAt'] <= now - RECENT_SECONDS:
                    continue
                entry = totals.setdefault(key, {**row, 'total': 0, 'hits': 0})
                entry['total'] += row['total']
                entry['hits'] += row['hits']
                entry['lastAt'] = max(entry['lastAt'], row['lastAt'])
        if not totals:
            return None
        rows = sorted(totals.values(), key=lambda row: (-row['total'], -row['lastAt'], row['npc'], row['spell']))
        return {'eventTime': max(row['lastAt'] for row in rows), 'source': 'combatlog',
                'data': {'rows': rows[:RECENT_TOP]}}

    def add_threat(self, summary):
        """Attach an addon threat summary to its encounter (same id, ended within a minute), now or later."""
        for record in self.pending.values():
            if record['id'] == summary['id'] and abs(record['eventTime'] - summary['at']) <= 60:
                record['threat'] = {k: summary[k] for k in ('maxPct', 'aggroCount', 'samples')}
                return True
        self.threat = [t for t in self.threat if t['id'] != summary['id'] or abs(t['at'] - summary['at']) > 60]
        self.threat.append(summary)
        del self.threat[:-MAX_THREAT]
        return False

    def take_threat(self, encounter_id, at):
        for i, summary in enumerate(self.threat):
            if summary['id'] == encounter_id and abs(summary['at'] - at) <= 60:
                del self.threat[i]
                return {k: summary[k] for k in ('maxPct', 'aggroCount', 'samples')}
        return None

    def consume(self, row, at, stream):
        kind = row[0]
        if kind == 'ENCOUNTER_START' and len(row) >= 5:
            self.boss_streams[stream] = (row[1], at)
        elif kind == 'ENCOUNTER_END' and len(row) >= 6 and self.boss_streams.get(stream, [None])[0] == row[1]:
            self.boss_streams.pop(stream, None)
        i = bisect_right(self.times, at) - 1
        if i < 0:
            return False
        player, pet, instance = self.identity[i]
        if kind == 'ENCOUNTER_START':
            self.active.pop(stream, None)
            if player and instance and len(row) >= 5 and row[1].isdigit() and row[3].isdigit():
                self.active[stream] = {'id': int(row[1]), 'encounter': row[2][:120], 'difficulty': int(row[3]),
                                       'instance': instance[:120], 'start': at, 'damage': 0, 'petDamage': 0,
                                       'petDamageObserved': False,
                                       'deaths': 0, 'petDeaths': 0, 'abilities': {}, 'ownerEvents': 0,
                                       **fresh_metrics(at)}
            return False

        encounter = self.active.get(stream)
        if not encounter:
            return False
        if not player or instance != encounter['instance'] or at - encounter['start'] > MAX_WINDOW:
            self.active.pop(stream, None)
            return False
        if kind == 'ENCOUNTER_END':
            if len(row) < 6 or row[1] != str(encounter['id']) or row[3] != str(encounter['difficulty']):
                return False
            self.active.pop(stream)
            duration = round(at - encounter['start'], 3)
            if duration <= 0 or not encounter['ownerEvents']:
                return False
            abilities = sorted(encounter['abilities'].values(), key=lambda r: (-r['damage'], r['id']))[:8]
            key = f"{encounter['id']}:{encounter['difficulty']}:{round(encounter['start'] * 1000)}"
            self.pending[key] = {**{k: encounter[k] for k in RECORD_FIELDS}, 'key': key, 'eventTime': at,
                                 'duration': duration, 'success': row[5] == '1', 'abilities': abilities,
                                 **summarize(encounter, at, duration),
                                 'threat': self.take_threat(encounter['id'], at)}
            raid = raid_history.summarize(encounter['raid'], at, duration)
            if raid:
                self.pending[key]['raid'] = raid
            if not self.reliable and len(self.pending) > MAX_PENDING:
                del self.pending[next(iter(self.pending))]
            return True

        if len(row) < 9 or at < encounter['start']:
            return False
        amount = damage_amount(row) if kind in DAMAGE else None
        raid_history.RaidHistory(encounter['raid'], player, pet).consume(row, kind, at, amount)
        if kind == 'UNIT_DIED':
            if row[5] == player:
                encounter['deaths'] += 1
                taken = encounter['taken']
                if taken['last'] and len(taken['killedBy']) < MAX_KILLED_BY:
                    spell, name, _ = taken['last']
                    taken['killedBy'].append([spell, name, at - encounter['start']])
                taken['last'] = None
            elif pet and row[5] == pet:
                encounter['petDeaths'] += 1
            else:
                return False
            encounter['ownerEvents'] += 1
            return False

        source, dest = row[1], row[5]
        p = prefix_length(kind)
        block = advanced(row, p)
        if block:
            self.sample_mana(encounter, block, player, at)
        # The advanced block often describes the target. The source flags can still identify our pet.
        pet_source = bool(pet and source == pet) or (
            block is not None and source.startswith(('Pet-', 'Creature-')) and block[:2] == [source, player]
        ) or own_pet_flags(source, row[3])
        owner = source == player
        if amount is not None:
            self.raid_damage(encounter, row, amount, owner, pet_source, block, player)
        if dest == player and kind in TAKEN:
            self.damage_taken(encounter, row, kind, amount, at)
        if kind in ENERGIZE:
            if dest == player:
                self.energize(encounter, row, block)
            return False
        if not owner and not pet_source:
            return False
        if owner and kind in ACTIVITY:
            self.activity(encounter, kind, row, at)
        if kind in CASTS or kind in MISSES:
            if kind == 'SPELL_CAST_SUCCESS' and row[9].isdigit():
                casts = encounter['casts']
                if pet_source:
                    casts['pet'] += 1
                else:
                    casts['total'] += 1
                    spells = casts['spells']
                    if row[9] in spells or len(spells) < CAP:
                        spell = spells.setdefault(row[9], [clip(row[10]), 0, at - encounter['start']])
                        spell[1] += 1
                encounter['ownerEvents'] += 1
            return False
        if kind not in DAMAGE:
            return False
        swing = kind == 'SWING_DAMAGE'
        if amount is None or (not swing and not row[9].isdigit()):
            return False
        encounter['petDamage' if pet_source else 'damage'] += amount
        if pet_source:
            encounter['petDamageObserved'] = True
        spell = 0 if swing else int(row[9])
        group = (pet_source, spell)
        counts = encounter['abilities']
        if group in counts or len(counts) < CAP:
            ability = counts.setdefault(group, {'id': spell, 'name': 'Melee' if swing else clip(row[10]),
                                                 'pet': pet_source, 'damage': 0})
            ability['damage'] += amount
        encounter['ownerEvents'] += 1
        return False

    @staticmethod
    def activity(encounter, kind, row, at):
        """Idle time is the part of each gap between owner actions (casts, swings, shots) beyond IDLE_GAP.
        A cast start followed by its own cast success within CAST_WINDOW counts as active casting."""
        casts = encounter['casts']
        spell = row[9] if kind in CASTS else None
        gap = at - casts['last']
        pending = casts['pending']
        casting = (kind == 'SPELL_CAST_SUCCESS' and pending and pending[0] == spell and at - pending[1] <= CAST_WINDOW)
        if not casting:
            if gap > casts['gap'][0]:
                casts['gap'] = [gap, casts['last'] - encounter['start']]
            if gap > IDLE_GAP:
                casts['idle'] += gap - IDLE_GAP
        if kind == 'SPELL_CAST_START':
            casts['pending'] = [spell, at]
        elif kind == 'SPELL_CAST_SUCCESS':
            casts['pending'] = None
        casts['last'] = max(casts['last'], at)
        casts['seen'] += 1

    @staticmethod
    def sample_mana(encounter, block, player, at):
        mana = encounter['mana']
        mana['advanced'] = True
        if block[0] != player:
            return
        pct = mana_percent(block)
        if pct is None:
            return
        offset = at - encounter['start']
        mana['buckets'][str(int(offset // MANA_BUCKET))] = pct
        mana['min'] = pct if mana['min'] is None else min(mana['min'], pct)
        if pct < 10 and mana['below'] is None:
            mana['below'] = offset

    @staticmethod
    def energize(encounter, row, block):
        offset = 12 + (ADVANCED if block else 0)
        if len(row) < offset + 3 or row[offset + 2] != '0':
            return
        amount, over = number(row[offset]), number(row[offset + 1])
        if amount is None or amount <= 0:
            return
        gains = encounter['mana']['gains']
        gains[0] += 1
        gains[1] += max(0.0, amount - max(0.0, over or 0.0))

    @staticmethod
    def damage_taken(encounter, row, kind, amount, at):
        if kind == 'ENVIRONMENTAL_DAMAGE':
            offset = 9 + (ADVANCED if advanced(row, 9) else 0)
            if len(row) < offset + 2 or not row[offset + 1].isdecimal():
                return
            amount, spell, name, key = int(row[offset + 1]), -1, clip(row[offset].title()), 'env:' + row[offset][:20]
        elif amount is None:
            return
        elif kind == 'SWING_DAMAGE':
            spell, name, key = 0, 'Melee', '0'
        elif row[9].isdigit():
            spell, name, key = int(row[9]), clip(row[10]), row[9]
        else:
            return
        taken = encounter['taken']
        taken['total'] += amount
        spells = taken['spells']
        if key in spells or len(spells) < CAP:
            entry = spells.setdefault(key, [spell, name, 0, 0])
            entry[2] += amount
            entry[3] += 1
        taken['last'] = [spell, name, at]

    @staticmethod
    def raid_damage(encounter, row, amount, owner, pet_source, block, player):
        """Whole-raid damage per creature (to find the boss) and per player (for the anonymous rank)."""
        source = row[1]
        raid = owner or pet_source or source.startswith(('Player-', 'Pet-'))
        if not raid:
            return
        key = npc_key(row[5])
        targets = encounter['targets']
        if key is not None and (key in targets or len(targets) < CAP):
            target = targets.setdefault(key, [0, 0, 0])
            target[0] += amount
            if owner:
                target[1] += amount
            elif pet_source:
                target[2] += amount
            if row[6] == encounter['encounter'] and key not in encounter['bossKeys'] and len(encounter['bossKeys']) < 16:
                encounter['bossKeys'].append(key)
        elif owner or pet_source:
            encounter['offTarget'][0 if owner else 1] += amount
        if owner or pet_source:
            return
        if source.startswith('Player-'):
            other = source
        elif block is not None and block[0] == source and block[1].startswith('Player-') and block[1] != player:
            other = block[1]  # another player's pet, attributed through the advanced block's owner GUID
        else:
            return
        # Keys are salted per encounter so neither memory nor the checkpoint holds another player's GUID.
        digest = hashlib.blake2b((encounter['salt'] + other).encode(), digest_size=8).hexdigest()
        players = encounter['players']
        if digest in players or len(players) < CAP:
            players[digest] = players.get(digest, 0) + amount
