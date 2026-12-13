// node tests/check-quests.mjs: quest_chain on a synthetic chain with race/class filtering.
import assert from 'node:assert/strict'
import { questChain } from '../server/quest-tools.mjs'
import { executeTool, resolveTool } from '../server/tool-query.mjs'
import { assembleState, callTool } from '../server/mcp-core.mjs'

const db = {source: 'test', build: 'x',
  quests: {
    1: {n: 'Start', l: 50, rl: 48, r: 77, nx: 2, s: {npc: [10]}, f: {npc: [10]}},
    2: {n: 'Middle', zn: '中段', zo: '找到元帅。', l: 52, rl: 48, r: 77, p1: [1], s: {npc: [10]}, f: {npc: [11]}, o: 'Find the marshal.'},
    3: {n: 'Note', l: 55, rl: 50, r: 77, p1: [2], s: {item: [500]}, f: {npc: [11]}},
    4: {n: 'Finale', l: 60, rl: 58, r: 77, p1: [3]},
    5: {n: 'Horde Only', l: 52, rl: 48, r: 178, p1: [1]},
    6: {n: 'Mage Side Step', l: 52, rl: 48, c: 128, p1: [1]},
    6502: {n: 'Drakefire Amulet', l: 60, rl: 50, r: 77, p1: [4]},
  },
  zonesZh: {'Burning Steppes': '燃烧平原'},
  npcs: {10: {n: 'Marshal Maxwell', zn: '麦克斯韦尔元帅', at: ['Burning Steppes', 84.7, 69]}, 11: {n: 'Marshal Windsor', at: ['Blackrock Depths', null, null]}, 12: {n: 'Warden', at: ['Blackrock Depths', null, null]}},
  objects: {}, items: {500: {n: 'A Crumpled Up Note', d: [12]}},
}
const snapshot = {savedUTC: {'aaaa1111-Questie': '2026-12-04T23:37:00Z'},
  characters: [{id: 'aaaa1111-h', job: 'HUNTER', race: 'NightElf', faction: 'Alliance', level: 54, questieCompleted: [1]}]}
const live = {characters: {'aaaa1111-h': {sections: {quests: {eventTime: 1796450000, data: {quests: [
  {id: 2, title: 'Middle', objectiveSummary: 'Speak to the marshal for a disguise.',
    objectives: [{objectiveText: 'Windsor found', text: 'Legacy untrusted text', done: false, have: 0, need: 1},
      {type: 'player', objectiveText: 'Private player'}]}]}}}}}}

const input = assembleState(snapshot, structuredClone(live), db)
const read = args => callTool(resolveTool('journal', args), args, input, 1796450005).structuredContent
assert.equal(read({view: 'quests'}).quests[0].objectiveSummary, 'Speak to the marshal for a disguise.')
assert.equal(read({view: 'quests'}).quests[0].objectives[0].text, 'Windsor found')
assert.equal(read({view: 'quests'}).quests[0].objectives[1].text, undefined)
const chain = read({view: 'chain', quest: '2'}).next[0]
assert.equal(chain.objectiveSummary, 'Speak to the marshal for a disguise.')
assert.equal(chain.progress[0].text, 'Windsor found')

const r = questChain(db, snapshot, live, {quest: 'finale', lang: 'en'}, 1796450005, 'aaaa1111-h')
assert.deepEqual(r.steps.map(s => [s.name, s.state]), [['Start', 'done'], ['Middle', 'in_log'], ['Note', 'locked'], ['Finale', 'locked'], ['Drakefire Amulet', 'locked']])
assert.equal(r.next[0].name, 'Middle')
assert.equal(r.next[0].turnInTo[0].npc, 'Marshal Windsor')
assert.equal(r.next[0].progress[0].need, 1)
assert.ok(!r.steps.some(s => s.name === 'Horde Only' || s.name === 'Mage Side Step'))

// Without the live log, the in-log step reads as available with where to pick it up.
const s = questChain(db, snapshot, null, {quest: 'onyxia'}, 1796450005, 'aaaa1111-h')
assert.equal(s.target.quest, 6502) // 'onyxia' resolves to the Alliance attunement's last quest
const n = questChain(db, snapshot, null, {quest: '2', lang: 'en'}, 1796450005, 'aaaa1111-h')
assert.equal(n.next[0].state, 'available')
assert.deepEqual(n.next[0].pickUpFrom[0], {npc: 'Marshal Maxwell', zone: 'Burning Steppes', x: 84.7, y: 69})
// Default is Chinese: quest, NPC, zone and objective names come from Questie's zhCN data; Chinese search works.
const z = questChain(db, snapshot, null, {quest: '中段'}, 1796450005, 'aaaa1111-h')
assert.equal(z.next[0].name, '中段')
assert.equal(z.next[0].objective, '找到元帅。')
assert.deepEqual(z.next[0].pickUpFrom[0], {npc: '麦克斯韦尔元帅', zone: '燃烧平原', x: 84.7, y: 69})
assert.equal(questChain(db, snapshot, null, {quest: '黑龙门'}, 1796450005, 'aaaa1111-h').target.quest, 6502)
// The item-started step names who drops the item; a level gate is reported, not hidden.
const done2 = {...snapshot, characters: [{...snapshot.characters[0], questieCompleted: [1, 2]}]}
const note = questChain(db, done2, null, {quest: 'note', lang: 'en'}, 1796450005, 'aaaa1111-h')
assert.equal(note.next[0].pickUpFrom[0].droppedBy[0].npc, 'Warden')
const lvl = questChain(db, {...done2, characters: [{...done2.characters[0], level: 49}]}, null, {quest: 'note'}, 1796450005, 'aaaa1111-h')
assert.equal(lvl.steps.find(x => x.name === 'Note').state, 'needs_level')
// With a live position in the same zone: distance and direction; an access note for Haleh-style spots.
db.npcs[10929] = {n: 'Haleh', zn: '哈尔琳', at: ['Winterspring', 54.5, 51.2]}
db.zonesZh.Winterspring = '冬泉谷'
db.quests[6501] = {n: "The Dragon's Eye", zn: '巨龙之眼', l: 60, rl: 50, r: 77, s: {npc: [10929]}, f: {npc: [10929]}}
const here = {characters: {'aaaa1111-h': {sections: {pos: {eventTime: 1796450000, data: {map: '冬泉谷', x: 54.9, y: 51.0}},
  quests: {data: {quests: [{id: 6501, complete: true, objectives: []}]}}}}}}
const h = questChain(db, snapshot, here, {quest: '巨龙之眼'}, 1796450005, 'aaaa1111-h').next[0].turnInTo[0]
assert.equal(h.npc, '哈尔琳')
assert.equal(h.distance, 0.4)
assert.equal(h.direction, '就在你所在位置')
assert.match(h.access, /符文/)
// Turned in but Questie history not saved yet: the next step in the log proves it done.
db.quests[6502] = {n: 'Drakefire Amulet', zn: '龙火护符', l: 60, rl: 50, r: 77, p1: [6501], f: {npc: [10929]}}
const after = {characters: {'aaaa1111-h': {sections: {quests: {data: {quests: [{id: 6502, objectives: []}]}}}}}}
const ac = questChain(db, snapshot, after, {quest: '龙火护符'}, 1796450005, 'aaaa1111-h')
assert.deepEqual(ac.steps.find(x => x.quest === 6501), {quest: 6501, name: '巨龙之眼', level: 60, minLevel: 50,
  state: 'done', zone: null, inferredFrom: 'later step in quest log', origin: 'classic-addon-data', forever_verified: false})
assert.equal(ac.next[0].name, '龙火护符')
here.characters['aaaa1111-h'].sections.pos.data = {map: '冬泉谷', x: 50, y: 60}
assert.equal(questChain(db, snapshot, here, {quest: '巨龙之眼'}, 1796450005, 'aaaa1111-h').next[0].turnInTo[0].direction, '东北')
here.characters['aaaa1111-h'].sections.pos.data = {map: '暴风城', x: 50, y: 60}
assert.equal(questChain(db, snapshot, here, {quest: '巨龙之眼'}, 1796450005, 'aaaa1111-h').next[0].turnInTo[0].distance, undefined)
assert.equal(questChain(null, snapshot, null, {quest: 'x'}).status, 'unknown')
assert.equal(questChain(db, snapshot, null, {quest: 'nothing like this'}, 0, 'aaaa1111-h').status, 'not_found')
console.log('quest chain ok:', r.steps.length, 'steps')

// QuestieDB lists no prerequisite for Return to Jereman (99670); the hand fix chains it after 96931.
const jdb = {source: 't', quests: {96931: {n: 'Heading Up the Mountain', l: 58, rl: 54}, 99670: {n: 'Return to Jereman', zn: '再访杰雷曼', l: 60, rl: 54}},
  npcs: {}, objects: {}, items: {}}
const j = questChain(jdb, snapshot, null, {quest: '99670'}, 1796450005, 'aaaa1111-h')
assert.deepEqual(j.steps.map(s => [s.quest, s.state]), [[96931, 'available'], [99670, 'locked']])
assert.match(j.steps[1].note, /手动/)
console.log('prerequisite fix ok')

// Learning from NPC dialogs: a giver that listed its quests without this one marks it not_offered;
// a giver that offered it overrides missing data.
const odb = {source: 't', quests: {
  10: {n: 'Shown Missing', l: 59, rl: 54, s: {npc: [700]}},
  11: {n: 'Locked In Data', l: 59, rl: 54, p1: [99], s: {npc: [701]}},
  99: {n: 'Unknown Pre', l: 59, rl: 54},
  12: {n: 'Old Look', l: 60, rl: 54, s: {npc: [702]}}},
  npcs: {700: {n: 'Giver', zn: '给任务的人'}}, objects: {}, items: {}}
const ochar = {id: 'aaaa1111-h', job: 'HUNTER', race: 'NightElf', faction: 'Alliance', level: 59, questieCompleted: []}
const olive = {characters: {'aaaa1111-h': {sections: {offers: {eventTime: 1796450000, data: {npcs: [
  {npc: 700, t: 1796450000, lvl: 59, q: [5], full: true},
  {npc: 701, t: 1796450000, lvl: 59, q: [11], full: false},
  {npc: 702, t: 1796440000, lvl: 58, q: [], full: true}]}}}}}}
const st = name => questChain(odb, {characters: [ochar]}, olive, {quest: name}, 1796450005, 'aaaa1111-h').steps.find(s => s.name === name)
assert.equal(st('Shown Missing').state, 'not_offered')
assert.match(st('Shown Missing').note, /给任务的人/)
assert.equal(st('Locked In Data').state, 'available')
assert.equal(st('Old Look').state, 'available') // looked at level 58, now 59
assert.match(st('Old Look').note, /再去试试/)
console.log('npc offers ok')

function standaloneQuestThroughJournal() {
  const standalone = {n: 'Field Dispatch', l: 40, s: {npc: [80]}, f: {npc: [81]}}
  const catalog = {quests: {701: standalone}, npcs: {
    80: {n: 'Courier', at: ['Test Meadow', 22, 33]}, 81: {n: 'Scout', at: ['Test Ridge', 44, 55]},
  }}
  const owner = snapshot.characters[0].id
  const journal = {characters: {[owner]: {sections: {quests: {data: {quests: [
    {id: 701, title: 'Field Dispatch', readyForTurnIn: true,
      objectives: [{objectiveText: 'Report collected', done: true, have: 1, need: 1}]},
  ]}}}}}}
  for (const quest of ['701', 'Field Dispatch']) {
    const args = {view: 'chain', quest}
    const query = db => executeTool(resolveTool('journal', args), args, {owner, snapshot, live: journal, db})
    const result = query(catalog)
    assert.equal(result.stepCount, 1)
    assert.equal(result.steps[0].state, 'ready_to_turn_in')
    assert.deepEqual(result.steps[0].pickUpFrom, [{npc: 'Courier', zone: 'Test Meadow', x: 22, y: 33}])
    assert.deepEqual(result.next[0].turnInTo, [{npc: 'Scout', zone: 'Test Ridge', x: 44, y: 55}])
    const uncatalogued = query({quests: {}})
    assert.equal(uncatalogued.steps[0].quest, 701)
    assert.equal(uncatalogued.steps[0].turnInTo, null)
    assert.equal(uncatalogued.steps[0].state, 'ready_to_turn_in')
    assert.deepEqual(uncatalogued.next[0].progress, [{text: 'Report collected', done: true, have: 1, need: 1}])
    assert.match(uncatalogued.sources.chain.note, /update.*ForeverLink helper/i)
  }
  const partial = {view: 'chain', quest: 'dispatch'}
  const withoutDb = args => executeTool(resolveTool('journal', args), args, {owner, snapshot, live: journal, db: null})
  assert.equal(withoutDb(partial).target.quest, 701)
  const unobserved = withoutDb({...partial, quest: 'Absent quest'})
  assert.equal(unobserved.status, 'unknown')
  assert.deepEqual(unobserved.activeQuests.map(row => [row.quest, row.state]), [[701, 'ready_to_turn_in']])
}
standaloneQuestThroughJournal()
