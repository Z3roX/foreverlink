"""Durable per-account queue for history awaiting a Cloud acknowledgement."""
import json
import sqlite3
import sys
import time

from live_schema import FARM_DAYS

BATCH_ROWS = 160
BATCH_BYTES = 192 * 1024


class HistoryOutbox:
    def __init__(self, path, owner):
        self.owner = owner
        self.db = sqlite3.connect(path)
        self.db.execute('''CREATE TABLE IF NOT EXISTS events (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, key TEXT NOT NULL,
            body TEXT NOT NULL, UNIQUE(kind, key)
        )''')
        self.batch = None
        self.next_expiry = 0
        self._expire_groups()

    def _expire_groups(self):
        now = time.time()
        if now <= self.next_expiry:
            return
        # Scan on open and at the oldest group's deadline, never on every retry.
        next_expiry = float('inf')
        with self.db:
            for seq, body in self.db.execute(
                    """SELECT seq, body FROM events WHERE kind = 'combat' AND instr(body, '"raid":') > 0"""):
                row = json.loads(body)
                expiry = row['eventTime'] + FARM_DAYS * 86400
                if expiry >= now:
                    next_expiry = min(next_expiry, expiry)
                    continue
                del row['raid']
                self.db.execute('UPDATE events SET body = ? WHERE seq = ?',
                                (json.dumps(row, ensure_ascii=False, separators=(',', ':')), seq))
                self.batch = None
        self.next_expiry = next_expiry

    def capture(self, farm, combat):
        self._expire_groups()
        if not (farm or combat):
            return
        now = time.time()
        for key, row in combat.items():
            if 'raid' in row:
                expiry = row['eventTime'] + FARM_DAYS * 86400
                if expiry < now:
                    combat[key] = {k: v for k, v in row.items() if k != 'raid'}
                else:
                    self.next_expiry = min(self.next_expiry, expiry)
        with self.db:
            # A re-read encounter that gained its group breakdown replaces a queued copy without one. The copy
            # gets a new sequence number, so an acknowledgement of a batch that held the old copy keeps it.
            self.db.executemany("DELETE FROM events WHERE kind = 'combat' AND key = ? AND instr(body, '\"raid\":') = 0",
                                ((key,) for key, row in combat.items() if 'raid' in row))
            self.db.executemany('INSERT OR IGNORE INTO events(kind, key, body) VALUES (?, ?, ?)',
                                ((kind, key, json.dumps(row, ensure_ascii=False, separators=(',', ':')))
                                 for kind, rows in (('farm', farm), ('combat', combat))
                                 for key, row in rows.items()))
        farm.clear()
        combat.clear()
        if self.batch is not None and self.batch[1] == 0:
            self.batch = None

    def attach(self, state):
        self._expire_groups()
        if self.batch is None:
            groups = {}
            size, watermark = 0, 0
            for seq, kind, body in self.db.execute(
                    'SELECT seq, kind, body FROM events ORDER BY seq LIMIT ?', (BATCH_ROWS,)):
                size += len(body.encode('utf-8'))
                if size > BATCH_BYTES and watermark:
                    break
                groups.setdefault(kind, {'id': self.owner, 'events' if kind == 'farm' else 'encounters': []})
                key = 'events' if kind == 'farm' else 'encounters'
                groups[kind][key].append(json.loads(body))
                watermark = seq
            self.batch = groups, watermark
        groups, watermark = self.batch
        if state.get('currentCharacter') == self.owner:
            return {**state, **groups}, watermark
        return state, 0

    def acknowledge(self, watermark, excluded=0):
        if excluded:
            # The Worker counts activity events, encounter summaries and group breakdowns alike.
            print(f'Cloud history excluded {excluded} records (activity, encounters or group breakdowns) outside its '
                  f'schema, size limit or retention window. '
                  f'云历史记录有 {excluded} 条（活动、战斗或团队明细）超出格式、大小上限或保存期限。',
                  file=sys.stderr, flush=True)
        if watermark:
            with self.db:
                self.db.execute('DELETE FROM events WHERE seq <= ?', (watermark,))
            self.batch = None

    def close(self):
        self.db.close()
