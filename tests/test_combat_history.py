"""Derived boss-fight metrics from synthetic combat log rows (no real logs or names)."""
import csv
import json
import time
import unittest
from pathlib import Path

import live
import live_schema
from combat_history import CombatHistory

OWNER = 'Player-1-0000000A'
PET = 'Pet-0-1-2-416-0000000B'
OTHER_A = 'Player-1-0000000C'
OTHER_B = 'Player-1-0000000D'
OTHER_C = 'Player-1-0000000E'
OTHER_PET = 'Pet-0-1-2-417-0000000F'
BOSS = 'Creature-0-1-2-3-1084-00000000AA'
ADD = 'Creature-0-1-2-3-12129-00000000BB'
NOBODY = '0000000000000000'
START = 1000.0
OUTSIDER_FLAGS = '0x518'  # player, player-controlled, friendly, AFFILIATION_OUTSIDER


class Stream:
    name = 'WoWCombatLog-synthetic.txt'


def block(info, owner=NOBODY, power=('0', 0, 0)):
    """The 19-field advanced block: GUIDs, HP, AP, SP, armor, absorb, 2 unidentified, power, position, level."""
    kind, current, maximum = power
    return [info, owner, '100', '100', '0', '0', '0', '0', '0', '0', kind, str(current), str(maximum), '0',
            '1.0', '2.0', '1000', '0.5', '60']


def unit(guid, name, flags='0x511'):
    return [guid, name, flags, '0x0']


def damage_suffix(amount, overkill=0, advanced=True):
    if advanced:
        return [str(amount), str(amount), str(overkill), '1', '0', '0', '0', 'nil', 'nil', 'nil']
    return [str(amount), str(overkill), '1', '0', '0', '0', 'nil', 'nil', 'nil', 'nil']


def spell_damage(src, dst, spell, name, amount, info=None, overkill=0, kind='SPELL_DAMAGE', src_flags='0x511'):
    adv = block(info or dst[0]) if info is not False else []
    return [kind, *unit(*src, flags=src_flags), *dst, str(spell), name, '0x4', *adv,
            *damage_suffix(amount, overkill, info is not False)]


def swing(src, dst, amount, src_flags='0x511'):
    return ['SWING_DAMAGE', *unit(*src, flags=src_flags), *dst, *block(src[0]), *damage_suffix(amount)]


def cast(kind, spell, name, power=None, src=(OWNER, 'Own')):
    row = [kind, *unit(*src), NOBODY, 'nil', '0x80000000', '0x80000000', str(spell), name, '0x4']
    return row + block(src[0], NOBODY, power) if power else row


BOSS_UNIT = [BOSS, 'Onyxia', '0x10a48', '0x0']
ADD_UNIT = [ADD, 'Onyxian Whelp', '0x10a48', '0x0']
OWNER_UNIT = [OWNER, 'Own', '0x511', '0x0']


def history():
    combat = CombatHistory()
    combat.mark(START - 5, OWNER, PET, 'Onyxia’s Lair')
    return combat


def feed(combat, rows, stream=Stream):
    for offset, row in rows:
        # Round-trip through CSV exactly as the companion reads log lines.
        text = ','.join(f'"{v}"' if ' ' in v or '’' in v else v for v in row)
        combat.consume(next(csv.reader([text])), START + offset, stream)


def fight_rows():
    mana = lambda current: ('0', current, 5000)
    return [
        (0, ['ENCOUNTER_START', '1084', 'Onyxia', '9', '40']),
        (1, cast('SPELL_CAST_START', 116, 'Frostbolt')),
        (2, ['ENVIRONMENTAL_DAMAGE', NOBODY, 'nil', '0x0', '0x0', *OWNER_UNIT, 'FALLING', '100', '0', '1', '0', '0', '0',
             'nil', 'nil', 'nil']),
        (4, cast('SPELL_CAST_SUCCESS', 116, 'Frostbolt', mana(5000))),
        (4.1, spell_damage((OWNER, 'Own'), BOSS_UNIT, 116, 'Frostbolt', 1000)),
        (5, cast('SPELL_CAST_SUCCESS', 2136, 'Fire Blast', mana(4000))),
        (5.1, spell_damage((OWNER, 'Own'), ADD_UNIT, 2136, 'Fire Blast', 300)),
        (6, swing((PET, 'Wolf'), BOSS_UNIT, 200, src_flags='0x1111')),
        (6.5, cast('SPELL_CAST_SUCCESS', 17253, 'Bite', ('2', 50, 100), src=(PET, 'Wolf'))),
        # Players outside the owner's group (AFFILIATION_OUTSIDER): counted only in the anonymous rank.
        (7, spell_damage((OTHER_A, 'Alpha'), BOSS_UNIT, 11366, 'Pyroblast', 5000, src_flags=OUTSIDER_FLAGS)),
        (7.5, spell_damage((OTHER_B, 'Bravo'), ADD_UNIT, 25294, 'Multi-Shot', 100, src_flags=OUTSIDER_FLAGS)),
        (8, spell_damage((OTHER_PET, 'Charlie Pet'), BOSS_UNIT, 17253, 'Bite', 50, src_flags='0x1112') [:12]
            + block(OTHER_PET, OTHER_C) + damage_suffix(50)),
        (12, cast('SPELL_CAST_SUCCESS', 2136, 'Fire Blast', mana(400))),
        (13, ['SPELL_ENERGIZE', *unit(OWNER, 'Own'), *OWNER_UNIT, '17531', 'Major Mana Potion', '0x1',
              *block(OWNER, NOBODY, mana(2400)), '2000.0000', '0.0000', '0', '5000']),
        (14, cast('SPELL_CAST_SUCCESS', 116, 'Frostbolt', mana(2400))),
        (15, swing((BOSS, 'Onyxia'), OWNER_UNIT, 500, src_flags='0xa48')),
        (16, spell_damage((BOSS, 'Onyxia'), OWNER_UNIT, 18435, 'Flame Breath', 3000, overkill=200, src_flags='0xa48')),
        (16, ['UNIT_DIED', NOBODY, 'nil', '0x0', '0x0', *OWNER_UNIT, '0']),
        (20, ['ENCOUNTER_END', '1084', 'Onyxia', '9', '40', '0']),
    ]


class CombatMetricsTest(unittest.TestCase):
    def report(self, rows=None, combat=None):
        combat = combat or history()
        feed(combat, rows or fight_rows())
        record, = combat.pending.values()
        return record

    def test_casts_and_idle(self):
        casts = self.report()['casts']
        self.assertEqual((casts['total'], casts['perMinute'], casts['petTotal']), (4, 12.0, 1))
        # Gaps: 1 s to the Frostbolt start, the 3 s cast is active, 1, 7 and 2 s, then 6 s to the end.
        self.assertEqual((casts['idleSeconds'], casts['activePct']), (8.0, 60.0))
        self.assertEqual((casts['longestGapSeconds'], casts['longestGapAt']), (7.0, 5.0))
        self.assertEqual(casts['abilities'], [{'id': 116, 'name': 'Frostbolt', 'casts': 2, 'firstAt': 4.0},
                                              {'id': 2136, 'name': 'Fire Blast', 'casts': 2, 'firstAt': 5.0}])

    def test_mana_curve_and_energize(self):
        record = self.report()
        self.assertEqual(record['mana'], {'bucketSeconds': 10, 'pct': [80, 48], 'minPct': 8, 'below10At': 12.0,
                                          'gains': {'count': 1, 'total': 2000}})
        self.assertNotIn('manaReason', record)

    def test_mana_needs_advanced_log_and_mana_power(self):
        plain = [(t, row) for t, row in fight_rows() if 'SPELL_CAST' in row[0] or row[0].startswith('ENCOUNTER')]
        plain = [(t, row[:12] if 'SPELL_CAST' in row[0] else row) for t, row in plain]
        record = self.report(plain)
        self.assertEqual((record['mana'], record['manaReason']), (None, 'advanced_log_off'))
        rage = [(t, cast(row[0], int(row[10 - 1]), row[10], ('1', 50, 100)) if row[0] == 'SPELL_CAST_SUCCESS'
                 and row[1] == OWNER else row) for t, row in plain]
        record = self.report(rage)
        self.assertEqual((record['mana'], record['manaReason']), (None, 'no_mana_samples'))

    def test_damage_taken_and_killing_blow(self):
        taken = self.report()['taken']
        self.assertEqual(taken['total'], 100 + 500 + 2800)
        self.assertEqual(taken['abilities'], [
            {'id': 18435, 'name': 'Flame Breath', 'damage': 2800, 'hits': 1},
            {'id': 0, 'name': 'Melee', 'damage': 500, 'hits': 1},
            {'id': -1, 'name': 'Falling', 'damage': 100, 'hits': 1}])
        self.assertEqual(taken['killedBy'], [{'id': 18435, 'name': 'Flame Breath', 'at': 16.0}])

    def test_boss_and_adds_split(self):
        record = self.report()
        self.assertEqual(record['split'], {'owner': {'boss': 1000, 'adds': 300}, 'pet': {'boss': 200, 'adds': 0}})
        self.assertEqual((record['damage'], record['petDamage']), (1300, 200))

    def test_name_matched_creature_counts_as_boss(self):
        # The add takes the most damage, but a creature named like the encounter is still the boss.
        rows = fight_rows()
        rows.insert(-1, (19, spell_damage((OTHER_B, 'Bravo'), ADD_UNIT, 25294, 'Multi-Shot', 99999, src_flags=OUTSIDER_FLAGS)))
        split = self.report(rows)['split']
        self.assertEqual(split['owner'], {'boss': 1300, 'adds': 0})

    def test_anonymous_rank(self):
        record = self.report()
        # Owner 1300 + pet 200 against 5000, 100 and another player's pet 50 (attributed to its owner).
        self.assertEqual(record['rank'], {'rank': 2, 'players': 4, 'sharePct': 22.6})
        text = json.dumps(record, ensure_ascii=False)
        for secret in ('Player-', 'Pet-', 'Creature-', 'Alpha', 'Bravo', 'Charlie', '5000', 'Pyroblast', 'Multi-Shot', 'Whelp'):
            self.assertNotIn(secret, text)

    def test_checkpoint_round_trip_mid_fight(self):
        rows = fight_rows()
        whole = self.report(rows)
        combat = history()
        feed(combat, rows[:10])
        saved = json.loads(json.dumps(combat.checkpoint()))
        for secret in (OTHER_A, OTHER_B, OTHER_C, 'Alpha', 'Bravo'):
            self.assertNotIn(secret, json.dumps(saved))
        resumed = CombatHistory()
        resumed.restore(saved, {Stream.name: Stream})
        feed(resumed, rows[10:])
        record, = resumed.pending.values()
        self.assertEqual(record, whole)

    def test_old_checkpoint_restores_without_metrics(self):
        combat = history()
        feed(combat, fight_rows()[:5])
        saved = json.loads(json.dumps(combat.checkpoint()))
        for encounter in saved['active'].values():
            for key in ('casts', 'mana', 'taken', 'targets', 'bossKeys', 'offTarget', 'players', 'salt'):
                del encounter[key]
        resumed = CombatHistory()
        resumed.restore(saved, {Stream.name: Stream})
        feed(resumed, fight_rows()[5:])
        record, = resumed.pending.values()
        self.assertEqual(record['damage'], 1300)

    def test_long_fight_merges_mana_buckets(self):
        rows = [(0, ['ENCOUNTER_START', '1084', 'Onyxia', '9', '40'])]
        rows += [(t, cast('SPELL_CAST_SUCCESS', 116, 'Frostbolt', ('0', 5000 - t * 5, 5000))) for t in range(1, 900, 2)]
        rows.append((900, ['ENCOUNTER_END', '1084', 'Onyxia', '9', '40', '1']))
        mana = self.report(rows)['mana']
        self.assertEqual((mana['bucketSeconds'], len(mana['pct'])), (20, 45))
        self.assertEqual(mana['pct'][0], 100 - round(19 * 5 * 100 / 5000) + 0)

    def test_worst_case_packed_size(self):
        """Every list full, every name at its cap, wide numbers: the upload must stay under the DO row cap."""
        long = lambda i: '雪' * 40 + str(i)  # 3-byte characters, longer than the name cap
        rows = [(0, ['ENCOUNTER_START', '1084', '雪' * 130, '9', '40'])]
        t = 0.5
        for i in range(300):
            t += 0.01
            rows.append((t, cast('SPELL_CAST_SUCCESS', 1000000 + i, long(i), ('0', 4999999, 5000000))))
            rows.append((t, spell_damage((OWNER, 'Own'), BOSS_UNIT, 2000000 + i, '雪' * 200, 999999999)))
            rows.append((t, spell_damage((PET, 'Wolf'), BOSS_UNIT, 3000000 + i, '雪' * 200, 999999999, src_flags='0x1111')))
            rows.append((t, spell_damage((BOSS, 'Boss'), OWNER_UNIT, 4000000 + i, long(i), 999999999, src_flags='0xa48')))
            if i % 50 == 0:
                rows.append((t, ['UNIT_DIED', NOBODY, 'nil', '0x0', '0x0', *OWNER_UNIT, '0']))
        for second in range(5, 4 * 3600 - 10, 9):
            rows.append((second + 0.123, cast('SPELL_CAST_SUCCESS', 1000000, long(0), ('0', 1234567, 5000000))))
        rows.append((4 * 3600 - 1, ['ENCOUNTER_END', '1084', '雪' * 130, '9', '40', '1']))
        record = self.report(rows)
        record['instance'] = '雪' * 120
        record['threat'] = {'maxPct': 99.9, 'aggroCount': 999, 'samples': 28800}
        clean = live_schema.project(record, live_schema.COMBAT)
        size = len(json.dumps(clean, ensure_ascii=False, separators=(',', ':')).encode())
        self.assertEqual(len(clean['casts']['abilities']), 12)
        self.assertEqual(len(clean['mana']['pct']), 60)
        self.assertEqual(len(clean['taken']['killedBy']), 3)
        limit = int(next(line for line in (Path(__file__).parents[1] / 'server/live-schema.mjs').read_text().splitlines()
                         if line.startswith('export const COMBAT_RECORD_BYTES')).split('=')[1])
        self.assertLessEqual(size, limit, size)
        print(f'\nworst-case combat record: {size} bytes (cap {limit})')

    def test_companion_reads_new_events_from_log_lines(self):
        at = 1796400000
        st = live.State(lambda name, realm: 'id-' + name, now=lambda: at + 120, farm_owner='id-Fixture')
        st.feed_general('FLK1 fake 1 player 1/1 %s {"name":"Fixture","realm":"R"}' % at)
        st.feed_general('FLK1 fake 2 combatIdentity 1/1 %s {"player":"%s","pet":"%s","instance":"Lair"}' % (at, OWNER, PET))
        for offset, row in fight_rows():
            stamp = time.strftime('%-m/%-d/%Y %H:%M:%S.000', time.localtime(at + 1 + int(offset)))
            text = ','.join(f'"{v}"' if ' ' in v or not v or v in ('Onyxia', 'Own') else v for v in row)
            st.feed_combat(f'{stamp}  {text}')
        record, = st.snapshot()['combat']['encounters']
        self.assertEqual((record['casts']['total'], record['taken']['killedBy'][0]['id']), (4, 18435))
        self.assertEqual(record['rank']['players'], 4)
        self.assertIsNotNone(record['mana'])

    def test_recent_npc_damage_keeps_only_the_selected_player_outside_bosses(self):
        at = 1796400000
        now = at + 30
        st = live.State(lambda name, realm: 'id-' + name, now=lambda: now, farm_owner='id-Fixture')
        st.feed_general(f'FLK1 fake 1 player 1/1 {at} {{"name":"Fixture","realm":"R"}}')
        st.feed_general(f'FLK1 fake 2 combatIdentity 1/1 {at} {{"player":"{OWNER}","pet":"{PET}"}}')
        hit = lambda target, amount: spell_damage((ADD, 'Fixture Whelp'), target, 42, 'Fixture Fire', amount,
                                                 overkill=2, src_flags='0xa48')
        rows = [(1, hit(OWNER_UNIT, 42)), (2, hit(OWNER_UNIT, 52)), (3, hit(unit(PET, 'Fixture Pet'), 602)),
                (4, hit(unit(OTHER_A, 'Another Fixture'), 702)),
                (5, swing((OTHER_B, 'Other Attacker'), OWNER_UNIT, 800)),
                (6, ['ENCOUNTER_START', '1084', 'Fixture Boss', '9', '5']), (7, hit(OWNER_UNIT, 902)),
                (8, ['ENCOUNTER_END', '1084', 'Fixture Boss', '9', '5', '1'])]
        for offset, row in rows:
            stamp = time.strftime('%m/%d/%Y %H:%M:%S.000', time.localtime(at + offset))
            st.feed_combat(stamp + '  ' + ','.join(row))
        projected = live.project_upload(st.snapshot())
        taken = projected['characters']['id-Fixture']['sections']['recentDamageTaken']
        self.assertEqual(taken['data']['rows'], [dict(npc='Fixture Whelp', spell='Fixture Fire', total=90, hits=2, lastAt=at+2)])
        self.assertEqual(taken['source'], 'combatlog')
        now = at + 631
        self.assertNotIn('recentDamageTaken', st.snapshot()['characters']['id-Fixture']['sections'])

    def test_addon_threat_joins_its_encounter_in_either_order(self):
        summary = {'id': 1084, 'at': START + 21, 'maxPct': 100, 'aggroCount': 2, 'samples': 40}
        early = history()
        self.assertFalse(early.add_threat(dict(summary)))
        saved = json.loads(json.dumps(early.checkpoint()))
        resumed = CombatHistory()
        resumed.restore(saved, {})
        resumed.mark(START - 5, OWNER, PET, 'Onyxia’s Lair')
        self.assertEqual(self.report(combat=resumed)['threat'], {'maxPct': 100, 'aggroCount': 2, 'samples': 40})
        late = history()
        record = self.report(combat=late)
        self.assertIsNone(record['threat'])
        self.assertTrue(late.add_threat(dict(summary)))
        self.assertEqual(record['threat']['aggroCount'], 2)
        other = history()
        other.add_threat({**summary, 'id': 1085})
        self.assertIsNone(self.report(combat=other)['threat'])
        clean = live_schema.project(record, live_schema.COMBAT)
        self.assertEqual(clean['threat'], {'maxPct': 100, 'aggroCount': 2, 'samples': 40})

    def test_companion_takes_threat_from_the_addon_log(self):
        at = 1796400000
        st = live.State(lambda name, realm: 'id-' + name, now=lambda: at + 120, farm_owner='id-Fixture')
        st.feed_general('FLK1 fake 1 player 1/1 %s {"name":"Fixture","realm":"R"}' % at)
        st.feed_general('FLK1 fake 2 combatIdentity 1/1 %s {"player":"%s","pet":"%s","instance":"Lair"}' % (at, OWNER, PET))
        st.feed_general('FLK1 fake 3 threat 1/1 %s {"aggroCount":2,"at":%s,"id":1084,"maxPct":97.5,"samples":40}'
                        % (at + 21, at + 21))
        self.assertNotIn('threat', st.snapshot()['characters']['id-Fixture']['sections'])
        for offset, row in fight_rows():
            stamp = time.strftime('%-m/%-d/%Y %H:%M:%S.000', time.localtime(at + 1 + int(offset)))
            text = ','.join(f'"{v}"' if ' ' in v or not v or v in ('Onyxia', 'Own') else v for v in row)
            st.feed_combat(f'{stamp}  {text}')
        record, = st.snapshot()['combat']['encounters']
        self.assertEqual(record['threat'], {'maxPct': 97.5, 'aggroCount': 2, 'samples': 40})


if __name__ == '__main__':
    unittest.main()
