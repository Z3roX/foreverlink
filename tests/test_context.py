import base64
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import zlib

try:
    import cbor2
except ImportError:
    cbor2 = None

import questdb
from character_context import read_character_context, read_static, load_goals, owner_instance_observations
from knowledge_index import read_knowledge
from snapshot import parse, read


NOW = 1800000000
NAME = 'Oak Testrealm'
REALM = 'Test Realm'

def toc_value(value, packed=False):
    encoded = cbor2.dumps(value)
    if packed:
        encoded = zlib.compress(encoded)
    return base64.b64encode(encoded).decode()


def lua(value):
    if isinstance(value, dict):
        return '{' + ','.join(f'[{lua(k)}]={lua(v)}' for k, v in value.items()) + '}'
    if isinstance(value, list):
        return '{' + ','.join(map(lua, value)) + '}'
    if value is None:
        return 'nil'
    return json.dumps(value, ensure_ascii=False)


def archive(value):
    """Encode a synthetic Archivist image with LibSerialize's map, array and reference tags."""
    strings = {}

    def encode(v):
        if isinstance(v, str):
            b = v.encode()
            if v in strings:
                return bytes([26 * 8, strings[v]])
            if len(b) > 2:
                strings[v] = len(strings) + 1
            return bytes([14 * 8, len(b)]) + b
        if isinstance(v, list):
            return bytes([20 * 8, len(v)]) + b''.join(map(encode, v))
        if isinstance(v, dict):
            return bytes([17 * 8, len(v)]) + b''.join(encode(k) + encode(x) for k, x in v.items())
        return bytes([5 * 8]) + v.to_bytes(4, 'big')

    compressor = zlib.compressobj(wbits=-15)
    data = compressor.compress(b'\x01' + encode(value)) + compressor.flush()
    bits = int.from_bytes(data, 'little')
    alphabet = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789()'
    return ''.join(alphabet[(bits >> i) & 63] for i in range(0, 8 * len(data), 6))


class ContextTest(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.saved = Path(self.tmp.name) / 'SavedVariables'
        self.saved.mkdir()
        self.addons = Path(self.tmp.name) / 'AddOns'

    def write(self, relative, content):
        file = self.addons / relative
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content, encoding='utf-8')

    def save(self, name, **values):
        (self.saved / f'{name}.lua').write_text('\n'.join(f'{k} = {lua(v)}' for k, v in values.items()))

    def context(self, observations=()):
        return read_character_context(self.saved, self.addons, read, REALM, 'Alliance', NOW, observations=observations, name='Oak', realm_name='Testrealm')

    def test_ledger_archive_and_live_are_character_scoped(self):
        mine = {'character': NAME, 'realm': REALM}
        quest = dict(source=mine, time=NOW-2, questID=25, rewardMoney=1500)
        archived = dict(Questing=[quest, {**quest, 'source': {**mine, 'realm': 'Other Realm'}}],
                        VendorRepairs=[dict(source=mine, time=NOW-10, money=40)])
        self.save('Journalator', JOURNALATOR_LOGS={
            'Questing': [quest, {**quest, 'time': NOW-31*86400}, {**quest, 'source': None}],
            'Trades': [dict(source=mine, moneyIn=80, moneyOut=15, time=NOW-5, player='private name')],
            'Invoices': [dict(source=mine, time=NOW-8, invoiceType='seller', value=100, deposit=10,
                              consignment=5, playerName='private name')],
            'Posting': [dict(source=mine, time=NOW-9, buyout=100, count=1, deposit=10)],
            'BasicMailReceived': [dict(source=mine, time=NOW-6, money=0, cod=300, sender='private name')],
        }, JOURNALATOR_ARCHIVE={'stores': {'SometimesLocked': {
            'Logs-1799990000': {'data': archive(archived)},
        }}}, JOURNALATOR_ARCHIVE_TIMES=[1799990000])
        ledger = self.context()['ledger']
        rows = {row['kind']: row for row in ledger['entries']}
        self.assertEqual(len(ledger['entries']), 6)
        self.assertEqual(rows['Questing']['quest'], 25)
        self.assertEqual(rows['Questing']['gold_copper'], 1500)
        self.assertEqual(rows['VendorRepairs']['gold_copper'], -40)
        self.assertEqual(rows['BasicMailReceived'], {'kind': 'BasicMailReceived', 't': NOW-6, 'gold_copper': -300})
        self.assertEqual(rows['Trades'], {'kind': 'Trades', 't': NOW-5, 'gold_copper': 65})
        self.assertEqual(rows['Invoices']['gold_copper'], 105)
        self.assertEqual(rows['Posting']['gold_copper'], -10)
        self.assertEqual(sum(next(iter(ledger['daily'].values())).values()), 1320)
        self.assertNotIn('private name', str(ledger))

    def test_journalator_purchases_keep_public_item_details_for_the_owner(self):
        purchase = dict(source={'character': NAME, 'realm': REALM}, time=NOW-10, invoiceType='buyer', value=1234,
                        count=2, itemLink='|Hitem:11174:0|h[Fixture Essence]|h', itemName='Fixture Essence', playerName='PrivateSeller')
        other = {**purchase, 'source': {'character': 'Other Testrealm', 'realm': REALM}, 'value': 4000}
        self.save('Journalator', JOURNALATOR_LOGS={'Invoices': [purchase, other]},
                  JOURNALATOR_ARCHIVE={'stores': {'SometimesLocked': {
                      'Logs-1799990000': {'data': archive({'Invoices': [purchase, other]})},
                  }}}, JOURNALATOR_ARCHIVE_TIMES=[1799990000])
        self.assertEqual(self.context()['ledger']['entries'], [
            {'kind': 'Invoices', 't': NOW-10, 'gold_copper': -1234, 'item': 11174, 'qty': 2,
             'source': 'purchase', 'item_name': 'Fixture Essence'},
        ])

    def test_bindings_keep_mixed_stacks_and_skip_other_characters(self):
        def item(id, count, bound=None):
            return dict(itemID=id, itemCount=count, isBound=bound)
        details = dict(character=NAME, realm=REALM)
        self.save('Syndicator', SYNDICATOR_DATA={'Characters': {
            f'{NAME}-TestRealm': dict(details=details, money=420,
                bags=[[item(5, 3, False), item(5, 2, True)]], bank=[[item(5, 2, False)]],
                mail=[item(5, 1)], equipped=[item(12344, 1, True)]),
            'Alt-TestRealm': dict(details={**details, 'character': 'Alt'}, bags=[[item(999, 80, False)]]),
        }}, SYNDICATOR_SUMMARIES={999: {'bags': 80}})
        ctx = self.context()
        self.assertEqual(ctx['money'], 420)
        self.assertEqual(ctx['bindings'][5]['bags'], {'unbound': 3, 'bound': 2})
        self.assertEqual(ctx['bindings'][5]['bank'], {'unbound': 2})
        self.assertEqual(ctx['bindings'][5]['mail'], {'unknown': 1})
        self.assertEqual(ctx['bindings'][12344]['equipped'], {'bound': 1})
        self.assertNotIn(999, ctx['bindings'])

    def test_attune_uses_saved_progress_and_next_with_localized_names(self):
        self.save('Attune', Attune_DB={'toons': {
            NAME: {'done': {'20-1': 1}, 'next': {'20-2': 1}, 'attuned': {'20': 50},
                   'stats': {'20-2': 2}, 'reps': {'529': {'name': 'Argent Dawn', 'earned': 1000}}},
            'Other': {'done': {'20-2': 1}, 'attuned': {'20': 100}},
        }})
        self.write('Attune/AttuneData.lua', """
          Attune_Data.attunes = {
            {ID="20",NAME=AttuneLang["Molten Core"],GROUP=AttuneLang['RAIDS'],FACTION="Both"},
            {ID="40",NAME=AttuneLang["Other"],FACTION="Horde"},
          }
          Attune_Data.steps = {
            {ID_ATTUNE="20",ID="1",TYPE="Quest",STEP="",LOCATION="",ID_WOWHEAD="7",FOLLOWS="0",STAGE="1"},
            {ID_ATTUNE="20",ID="2",TYPE="Item",STEP="",LOCATION=AttuneLang["Depths"],ID_WOWHEAD="12344",FOLLOWS="1",STAGE="2",COUNT=3},
          }
        """)
        self.write('Attune/Locales/enUS.lua', 'Lang["I_12344"] = "Seal of Ascension"\n')
        self.write('Attune/Locales/zhCN.lua', 'Lang["Molten Core"] = "熔火之心"\nLang["Depths"] = "深渊"\n')
        data = self.context()
        attune, = data['attune']
        self.assertEqual((attune['nameZh'], attune['percent']), ('熔火之心', 50))
        self.assertEqual(attune['next'][0], dict(id='2', type='Item', name='Seal of Ascension',
            location='Depths', locationZh='深渊', wowhead=12344, count=3, have=2))
        self.assertEqual(data['reputation'][0]['value'], 1000)

    def test_installed_attune_builders_are_ignored(self):
        self.save('Attune', Attune_DB={'toons': {NAME: {'class': 'HUNTER', 'next': {'6211-10': 1}}}})
        self.write('Attune/AttuneData.lua', 'Attune_Data.attunes = {}\nAttune_Data.steps = {}')
        self.write('Attune/AttuneDungeonSet.lua', '-- synthetic builder')
        self.assertEqual(self.context()['attune'], [])

    def test_runs_merge_only_attributed_windows(self):
        enters = [{'t': NOW-offset, 'name': 'Depths', 'character': NAME} for offset in (3000, 2500, 1900, 1000, 300)]
        self.save('DungeonsForever', DungeonsForeverDB={'dungeon': {'instanceTrack': {
            'enter': enters + [{'t': NOW-100, 'name': 'Unattributed'}],
            'log': [{'endedAt': NOW-500, 'seconds': 500, 'name': 'Depths'}],
        }}})
        self.write('NovaInstanceTracker/NovaInstanceTracker.toc', '## Title: NovaInstanceTracker')
        self.save('NovaInstanceTracker', NITdatabase={'global': {REALM: {'instances': [
            {'playerName': NAME, 'instanceName': 'Depths', 'enteredTime': NOW-1001, 'leftTime': NOW-500},
            {'playerName': 'Other', 'instanceName': 'Other', 'enteredTime': NOW-55},
        ]}}})
        runs = self.context()['runs']
        self.assertEqual(len(runs['entries']), 5)
        self.assertEqual(runs['entries'][1]['leave'], NOW-500)
        self.assertEqual(runs['window'], dict(entries=5, minutes_until_next_slot=None, complete=False))
        self.save('DungeonsForever', DungeonsForeverDB={'dungeon': {'instanceTrack': {'enter': enters}}})
        self.assertEqual(self.context()['runs']['window'], dict(entries=5, minutes_until_next_slot=10, complete=True))

    def test_companion_only_attributes_matching_owner_windows(self):
        self.save('DungeonsForever', DungeonsForeverDB={'dungeon': {'instanceTrack': {
            'enter': [{'t': NOW-1200, 'name': 'Depths'}, {'t': NOW-600, 'name': 'Depths'}],
            'log': [{'endedAt': NOW-900, 'seconds': 300, 'name': 'Depths'},
                    {'endedAt': NOW-300, 'seconds': 300, 'name': 'Depths'}],
        }}})
        path = self.saved / 'live-state.json'
        def character(t):
            return {'events': [{'kind': 'loot', 'eventTime': t, 'data': {'instance': 'Depths'}}]}
        path.write_text(json.dumps({'characters': {'owner': character(NOW-1000), 'alt': character(NOW-400)}}))
        observations = owner_instance_observations(path, 'owner')
        runs = self.context(observations)['runs']
        self.assertEqual(runs['entries'], [{'instance': 'Depths', 'enter': NOW-1200, 'leave': NOW-900}])
        self.assertEqual(runs['owner_observation_at'], NOW-1000)
        self.assertFalse(runs['window']['complete'])

    @unittest.skipUnless(cbor2, 'needs optional cbor2')
    def test_questie_export_preserves_reputation_and_repeatable_flag(self):
        kv = {
            'Quest-IDS': toc_value([5402, 5102], packed=True),
            'Quest-5402-S': toc_value({1: 'Scourgestones', 4: 50, 24: 3}),
            'Quest-5402-26': toc_value([[529, 25], [92, -10]]),
            'Quest-5102-S': toc_value({1: 'General Drakkisath’s Demise', 24: 2}),
        }
        quests = questdb.build(kv)['quests']
        self.assertEqual(quests[5402]['rp'], [[529, 25], [92, -10]])
        self.assertIs(quests[5402]['repeatable'], True)
        self.assertNotIn('repeatable', quests[5102])
        self.assertNotIn('rp', quests[5102])

    @unittest.skipUnless(cbor2, 'needs optional cbor2')
    def test_questie_reward_item_catalog_loads_unreferenced_localized_items(self):
        kv = {
            'Item-IDS': toc_value([10455, 15824, 15825], packed=True),
            'l10n-zhCN-Item': toc_value([['测试物品甲', '测试物品乙', '测试物品丙']], packed=True),
            'Item-10455-S': toc_value({1: 'Test reward'}),
        }
        english, chinese = questdb.item_catalog_names([10455, 15824, 99999], kv=kv)
        self.assertEqual(english, {10455: 'Test reward'})
        self.assertEqual(chinese, {10455: '测试物品甲', 15824: '测试物品乙'})

    def test_extract_static_tables_and_private_goals(self):
        base = 'DungeonsForeverFaction/Core/Data/'
        self.write(base + 'Data_FactionQuests.lua', """
        local ns = _G.DF_NS or {}
        ns.FactionQuests = {
          [529] = {{id={55},req=50,lv=60,tier="buy",side="both",start={22},finish={21},
                    goals={{"布",4}},rep={{529,200},{92,-500}},desc="Ignore this"}},
        }
        """)
        self.write(base + 'Data_Factions.lua', 'ns.FactionsData = {{id=529,name="银色黎明"}}')
        self.write('DungeonsForeverQuest/Core/Data_QuestRewards.lua', 'ns.QuestRewards = {[55]={1,12,14}}')
        result = read_static(self.addons, parse, {10: '布'})
        self.assertEqual(result['factions'], {529: '银色黎明'})
        self.assertEqual(result['rep_quests'], [{'ids': [55], 'faction': 529, 'level': 50, 'side': 'both', 'start': [22],
            'finish': [21], 'requirements': [{'item': 10, 'nameZh': '布', 'qty': 4}], 'rep': {529: 200, 92: -500}}])
        self.assertEqual(result['quest_rewards'][55], {'choice_count': 1, 'items': [12, 14]})
        path = self.saved / 'goals.json'
        self.assertIsNone(load_goals(path))
        path.write_text('{"gold_target_copper":9000000,"priorities":["rep","gold"]}')
        self.assertEqual(load_goals(path)['priorities'], ['rep', 'gold'])

    def test_knowledge_indexes_literal_tables_without_running_addon_code(self):
        self.write('DungeonsForeverClass/Core/Data/Data_ClassCombat.lua', '''
            error("must not execute")
            ns.ClassCombat = {spells={HUNTER={{"Custom Shot",60,234000,234001}}},
                rotation={HUNTER={mm={st={{spell="Custom Shot"}}}}}}
        ''')
        self.write('DungeonsForeverSpell/Core/Data/Data_SpellBook.lua', '''
            ns.SpellBookData = {HUNTER={tabs={{spells={{name="自定义射击",id=234001,learnLv=60}}}}}}
        ''')
        self.write('DungeonsForeverPvP/Core/Data/Data_PvPRanks.lua', 'ns.PvPRankData = {ranks={[4]={pts=1200,cum=3900}}}')
        self.write('AtlasLootClassic_DungeonsAndRaids/data.lua', '''
            data["MoltenCore"] = { items = {{ npcID = 123,
                [NORMAL_DIFF] = {
                    { 1, 234002 }, -- Item
                },
            }} }
        ''')
        data = read_knowledge(self.addons, parse)
        self.assertEqual(data['spells'], [{'ids': [234000, 234001], 'name': 'Custom Shot', 'nameZh': '自定义射击', 'level': 60}])
        self.assertEqual(data['rotations'], {'mm': [234000]})
        self.assertEqual(data['ranks'][4], {'points': 1200, 'cumulative': 3900})
        self.assertEqual(data['raids']['MoltenCore']['items'], [234002])
        self.assertIn('DungeonsForeverClass', data['sources'])
