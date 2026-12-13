// node tests/check-gear.mjs: gear_upgrades on synthetic items, equipment and a quest chain.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gearUpgrades, upgradePerGold } from '../server/gear-tools.mjs'
import { projectLive } from '../server/live-schema.mjs'
import { assembleState, callTool, instructions } from '../server/mcp-core.mjs'
import { buildToolResult } from '../server/evidence.mjs'
import { resolveTool, tools } from '../server/tool-query.mjs'

const stampOf = value => ({src: value?.src, as_of: value?.as_of})

// Pack fields: [zhName, quality, ilvl, reqLevel, class (2 weapon / 4 armor), subclass, slot, source, quest, classMask]
const gear = {version: 1, items: {
  100: ['旧项链', 2, 47, 40, 4, 0, 'Neck', '任务奖励|荆棘谷', 0, 0],
  101: ['新项链', 3, 61, 58, 4, 0, 'Neck', '任务奖励|海加尔山', 7, 0],
  102: ['板甲肩', 3, 63, 58, 4, 4, 'Shoulder', '首领掉落|黑石塔下层', 0, 0],
  103: ['锁甲肩', 3, 61, 58, 4, 3, 'Shoulder', '任务奖励|海加尔山', 9, 0],
  104: ['旧肩', 2, 57, 52, 4, 3, 'Shoulder', '', 0, 0],
  105: ['法师饰品', 3, 62, 55, 4, 0, 'Trinket', '任务奖励|厄运之槌', 0, 128],
  106: ['猎人饰品', 3, 59, 55, 4, 0, 'Trinket', '任务奖励|海加尔山', 0, 4],
  107: ['已做任务戒指', 3, 61, 55, 4, 0, 'Finger', '任务奖励|海加尔山', 8, 0],
  108: ['魔杖', 3, 62, 55, 2, 19, 'Ranged', '首领掉落|通灵学院', 0, 0],
  109: ['低装等BiS', 3, 45, 40, 4, 0, 'Trinket', '怪物掉落|海加尔山', 0, 0],
  111: ['部落项链', 4, 70, 55, 4, 0, 'Neck', '任务奖励|海加尔山', 20, 0],
  110: ['60级才能用', 4, 65, 60, 4, 0, 'Neck', '首领掉落|黑石塔上层', 0, 0],
}, rank: {hunter: {bm: {trinket: [[109, 1]], neck: [[100, 2]]}, mm: {trinket2: [[109, 3]]}}}}
const db = {source: 'test', quests: {
  7: {n: 'Horn', zn: '号角', l: 58, rl: 55, s: {npc: [1]}, f: {npc: [1]}, z: 'Hyjal'},
  9: {n: 'Hermit', zn: '隐士', l: 58, rl: 55, p1: [7], s: {npc: [1]}, f: {npc: [1]}, z: 'Hyjal'},
  8: {n: 'Ring', l: 58, rl: 55},
  20: {n: 'Horde Neck', l: 58, rl: 55, r: 178}}, npcs: {1: {n: 'Giver', zn: '给任务的人', at: ['Hyjal', 50, 50]}}, objects: {}, items: {}, zonesZh: {Hyjal: '海加尔山'}}
const snapshot = {savedUTC: {'aaaa1111-BagBrother': '2026-12-05T10:50:00Z'},
  characters: [{id: 'aaaa1111-h', job: 'HUNTER', race: 'NightElf', faction: 'Alliance', level: 59, questieCompleted: [8],
    equipment: [{slot: 2, id: 100}, {slot: 3, id: 104}, {slot: 13, id: 5}, {slot: 14, id: 6}]}]}

const r = gearUpgrades(gear, db, snapshot, null, {}, 1796450005, 'aaaa1111-h')
const slot = n => r.slots.find(s => s.slot === n)
assert.equal(r.maxRequiredLevel, 60)
assert.equal(slot('项链').current[0].bis.bm, 2)
assert.deepEqual(slot('项链').upgrades.map(u => u.name), ['60级才能用', '新项链']) // bigger gain first
assert.equal(slot('项链').upgrades.find(u => u.name === '60级才能用').needsLevel, 60)
assert.ok(!slot('项链').upgrades.some(u => u.name === '部落项链')) // quest closed to this race
const horn = slot('项链').upgrades.find(u => u.name === '新项链')
assert.equal(horn.gain, 14)
assert.equal(horn.chain.next.pickUpFrom[0].npc, '给任务的人')
// Plate is not usable by hunters; mail is.
assert.deepEqual(slot('肩部').upgrades.map(u => [u.name, u.armor]), [['锁甲肩', '锁甲']])
assert.equal(slot('肩部').upgrades[0].chain.steps, 2)
// Class mask skips the mage-only trinket; a BiS-ranked item sorts above a higher item level.
assert.deepEqual(slot('饰品').upgrades.map(u => u.name), ['低装等BiS', '猎人饰品'])
assert.deepEqual(slot('饰品').upgrades[0].bis, {bm: 1, mm: 3})
assert.ok(slot('饰品').upgrades.every(u => u.gain === null && u.current_unknown === true))
// Rewards of quests already turned in are left out unless asked; wands are not hunter weapons.
assert.equal(slot('戒指'), undefined)
assert.equal(gearUpgrades(gear, db, snapshot, null, {includeDoneQuests: true, slot: 'finger'}, 0, 'aaaa1111-h').slots[0].upgrades[0].name, '已做任务戒指')
assert.equal(slot('远程'), undefined)
// Filters.
const hyjal = gearUpgrades(gear, db, snapshot, null, {where: '海加尔山', source: 'quest'}, 0, 'aaaa1111-h')
assert.ok(hyjal.slots.flatMap(s => s.upgrades).every(u => u.source.includes('海加尔山') && u.sourceKind === 'quest'))
assert.equal(gearUpgrades(gear, db, snapshot, null, {maxRequiredLevel: 59}, 0, 'aaaa1111-h').slots.find(s => s.slot === '项链').upgrades.length, 1)

// Live equipment newer than the saved snapshot wins.
const live = {characters: {'aaaa1111-h': {sections: {equip: {eventTime: Date.parse('2026-12-05T12:00:00Z') / 1000, data: {items: [[2, 101]]}}}}}}
const lr = gearUpgrades(gear, db, snapshot, live, {slot: 'neck'}, 0, 'aaaa1111-h')
assert.equal(lr.sources.equipment.from, 'ForeverLink live equipment')
assert.equal(lr.slots[0].current[0].name, '新项链')
assert.deepEqual(lr.slots[0].upgrades.map(u => u.name), ['旧项链', '60级才能用'])

assert.equal(gearUpgrades(null, db, snapshot, null, {}, 0, 'aaaa1111-h').upgradeStatus, 'unknown')

test('Unknown equipped item levels yield null gain and a current_unknown flag', () => {
  const newer = structuredClone(live)
  newer.characters['aaaa1111-h'].sections.equip.data.items = [[2, 280010]]
  const {slots: [neck]} = gearUpgrades(gear, db, snapshot, newer, {slot: 'neck'}, 0, 'aaaa1111-h')
  assert.equal(neck.current[0].itemLevel, null)
  assert.ok(neck.upgrades.length > 0)
  assert.ok(neck.upgrades.every(u => u.gain === null && u.current_unknown === true))
})

test('A live item level supplies the baseline for an uncatalogued equipped item', () => {
  const newer = structuredClone(live)
  newer.characters['aaaa1111-h'].sections.equip.data.items = [[2, 280010, 62]]
  const {slots: [neck]} = gearUpgrades(gear, db, snapshot, newer, {slot: 'neck'}, 0, 'aaaa1111-h')
  assert.equal(neck.current[0].itemLevel, 62)
  const candidate = neck.upgrades.find(u => u.item === 110)
  assert.equal(candidate.gain, 3)
  assert.notEqual(candidate.current_unknown, true)
  assert.ok(!neck.upgrades.some(u => u.item === 101))
})

test('Upgrade per gold ranks a recent lowest faction listing only with positive gain and BoE facts', () => {
  const now = Date.parse(snapshot.savedUTC['aaaa1111-BagBrother']) / 1000 + 60, id = 'aaaa1111-h'
  const snap = structuredClone(snapshot)
  snap.characters[0].level = 60
  snap.auctionItems = {vendor: {101: [0, null, 2], 103: [0, null, 2], 102: [0, null, 2], 110: [0, null, 1]}}
  const sections = {equip: {eventTime: now, data: {items: [[2, 100, {enchant: 99, cur: 40, max: 40}], [3, 104]]}},
    ahScan: {data: {at: now - 15, items: [[101, 50000, 1, 1, 50000], [103, 10000, 1, 1, 10000],
      [102, 2000, 1, 1, 2000], [110, 1000, 1, 1, 1000]]}}}
  const state = {characters: {[id]: {sections}}}
  const result = upgradePerGold(gear, db, snap, state, {}, now, id)
  assert.deepEqual(result.upgrades.map(r => [r.item, r.itemLevelGain, r.gainPerGold]), [[103, 4, 4], [101, 14, 2.8]])
  assert.equal(result.equipment.find(row => row.slot === 2).enchant.id, 99)
  assert.equal(upgradePerGold(gear, db, snap, state, {}, now + 86400, id).status, 'unknown')
})

test('Equipment and character views report applied enchants, names and capture provenance', () => {
  const id = snapshot.characters[0].id
  const at = live.characters[id].sections.equip.eventTime
  const seen = new Date(at * 1000).toISOString()
  const state = {characters: {[id]: {sections: {equip: {
    source: 'general.log', eventTime: at, data: {items: [
      [1, 280019], [2, 280009, {name: '试验项链'}], [7, 500, {enchant: 8488, name: 'Fixture Legs', enchantText: '+8 Fixture Power'}],
      [8, 280017, {name: 'Incorrect fallback'}], [9, 501, {enchant: 1887, name: 'Fixture Cuffs', cur: 30, max: 40}],
      [10, 502, {enchant: 8206, name: 'Fixture Gloves'}], [11, 503, {name: 'Fixture Ring'}],
      [15, 10249, {name: 'Fixture Cloak', displayName: 'Fixture Cloak of the Monkey', suffixID: -15, enchantUnknown: true}],
      [17, 504, {name: 'Fixture Held Item', equipLoc: 'INVTYPE_HOLDABLE'}],
      [18, 505, {enchant: 664, name: 'Fixture Bow'}], [19, 506, {name: 'Fixture Tabard', enchantUnknown: true}],
    ]},
  }}}}}
  const catalog = {...db, gear, names: {
    items: {280019: 'Catalog Helm', 280009: 'Catalog Necklace', 280017: 'Catalog Boots', 10249: 'Catalog Cloak'},
    enchants: {
      1887: {name: 'Fixture Glove Agility', spell: 11, slot: 'gloves', variants: {
        bracer: {name: 'Fixture Bracer Agility', nameZh: '试验护腕敏捷', spell: 12, slot: 'bracer'},
      }},
      8206: {name: 'Fixture Greater Agility', spell: 13, slot: 'gloves'},
      664: {name: 'Fixture Scope', spell: 14, slot: 'ranged'},
    },
  }}
  const input = assembleState(snapshot, state, catalog)
  const read = (tool, args, data = input) => callTool(resolveTool(tool, args), args, data, at + 1).structuredContent
  const upgrades = read('equipment', {view: 'upgrades', perSlot: 1})
  assert.deepEqual(upgrades.enchants.enchanted.map(row => row.slot), [7, 9, 10, 18])
  assert.deepEqual(upgrades.enchants.unenchanted.map(row => row.slot), [1, 2, 8])
  const current = upgrades.slots.flatMap(slot => slot.current)
  const assertSuffix = row => {
    assert.equal(row.name, 'Fixture Cloak of the Monkey')
    assert.equal(row.suffixID, -15)
  }
  assertSuffix(current.find(row => row.item === 10249))
  assert.deepEqual(current.find(row => row.item === 501).enchant.name, 'Fixture Bracer Agility')
  assert.equal(current.find(row => row.item === 501).itemLevel, null)
  assert.equal(current.find(row => row.item === 500).enchant.text, '+8 Fixture Power')
  assert.equal(current.find(row => row.item === 500).enchant.name, undefined)
  assert.equal(current.find(row => row.item === 505).enchant.name, 'Fixture Scope')
  assert.equal(current.find(row => row.item === 502).enchant.name, 'Fixture Greater Agility')
  assert.equal(current.find(row => row.item === 506).enchant, undefined)
  assert.equal(current.find(row => row.item === 280017).name, 'Catalog Boots')
  assert.equal(current.find(row => row.item === 280017).enchant, 'none')
  const value = read('equipment', {view: 'value'})
  assertSuffix(value.equipment.find(row => row.id === 10249))
  assert.equal(value.equipment.find(row => row.id === 280019).name, 'Catalog Helm')
  assert.equal(value.equipment.find(row => row.id === 501).enchant.as_of, seen)
  assert.equal(value.equipment.find(row => row.id === 501).enchant.src, 'general.log/equip')
  assert.equal(value.equipment.find(row => row.id === 501).enchant.source, 'ForeverLink live equipment')
  for (const args of [{view: 'detail'}, {view: 'detail', includeLoadout: true, lang: 'zh'}]) {
    const detail = read('character', args)
    assertSuffix(detail.equipment.find(row => row.id === 10249))
    assert.equal(detail.equipment.find(row => row.id === 280009).name, args.lang === 'zh' ? '试验项链' : 'Catalog Necklace')
    assert.equal(detail.live.equip.items.find(row => row.id === 501).enchant.name,
      args.lang === 'zh' ? '试验护腕敏捷' : 'Fixture Bracer Agility')
  }
  assert.equal(read('readiness', {view: 'loadout'}).equipment.find(row => row.id === 505).enchant.name, 'Fixture Scope')

  const saved = structuredClone(snapshot)
  saved.characters[0].equipment = [{slot: 9, id: 501, enchant: 1887}, {slot: 1, id: 280019, enchant: null}, {slot: 8, id: 280017}]
  const savedInput = assembleState(saved, null, catalog)
  const fallback = read('equipment', {view: 'upgrades', perSlot: 1}, savedInput)
  assert.deepEqual(fallback.enchants.unenchanted.map(row => row.slot), [1])
  assert.equal(fallback.enchants.enchanted[0].slot, 9)
  const savedDetail = read('character', {view: 'detail', section: 'equipment'}, savedInput).equipment
  assert.equal(savedDetail[0].enchant.name, 'Fixture Bracer Agility')
  assert.equal(savedDetail[0].enchant.src, 'SavedVariables:BagBrother')
  assert.equal(savedDetail[0].enchant.as_of, snapshot.savedUTC['aaaa1111-BagBrother'])
  assert.equal(savedDetail[2].enchant, undefined)

  const held = structuredClone(input)
  held.db.names.enchantSlots = ['offhand']
  held.live.characters[id].sections.equip.data.items.find(row => row[0] === 18)[2] = {name: 'Fixture Wand', subclass: 19}
  const heldSummary = read('equipment', {view: 'upgrades'}, held).enchants.unenchanted
  assert.deepEqual(heldSummary.map(row => row.slot), [1, 2, 8, 17])
  held.live.characters[id].sections.equip.data.items.find(row => row[0] === 18)[2] = {name: 'Fixture Bow', subclass: 2}
  assert.deepEqual(read('equipment', {view: 'upgrades'}, held).enchants.unenchanted.map(row => row.slot), [1, 2, 8, 17, 18])
})

test('Enchant effects come from the effect table, never from the enchant name', () => {
  const id = snapshot.characters[0].id
  const at = live.characters[id].sections.equip.eventTime
  // Minor Agility (+1) and Lesser Agility (+3) on the cloak, Lesser Agility (+4) on boots: the names do not fix the amount.
  const agility = amount => ({verified: true, effect: {stat: 'agility', amount}, text: `+${amount} Agility`, source: 'fixture'})
  const enchantEffects = {
    enchants: {247: agility(1), 849: agility(3), 8204: agility(4), 77: {verified: false, effect: null, text: null}},
    spells: {
      13419: {enchant: 247, slot: 'cloak', profession: 'enchanting', name: 'Enchant Cloak - Minor Agility', learnedAt: 110, reagents: [[10998, 1]]},
      13882: {enchant: 849, slot: 'cloak', profession: 'enchanting', name: 'Enchant Cloak - Lesser Agility', learnedAt: 225, reagents: [[11174, 1]]},
      13637: {enchant: 8204, slot: 'boots', profession: 'enchanting', name: 'Enchant Boots - Lesser Agility', learnedAt: 225, reagents: [[11083, 1]]},
      99001: {enchant: 77, slot: 'boots', profession: 'enchanting', name: 'Fixture Unverified Boots'},
    }}
  const equip = items => ({characters: {[id]: {sections: {equip: {source: 'general.log', eventTime: at, data: {items}}}}}})
  const catalog = {...db, gear, enchantEffects, names: {items: {10998: 'Lesser Astral Essence', 11174: 'Lesser Nether Essence'},
    enchants: {247: {name: 'Enchant Cloak - Minor Agility', spell: 13419, slot: 'cloak'}, 77: {name: 'Fixture Unverified', spell: 99001, slot: 'boots'}}}}
  const read = (tool, args, items) => callTool(resolveTool(tool, args), args, assembleState(snapshot, equip(items), catalog), at + 1).structuredContent
  const minor = read('equipment', {view: 'upgrades', perSlot: 1}, [[15, 10249, {enchant: 247}], [8, 280017, {enchant: 77}]])
  const cloak = minor.enchants.enchanted.find(row => row.slot === 15).enchant
  assert.deepEqual([cloak.name, cloak.effect, cloak.effectText], ['Enchant Cloak - Minor Agility', {stat: 'agility', amount: 1, ...stampOf(cloak.effect)}, '+1 Agility'])
  const boots = minor.enchants.enchanted.find(row => row.slot === 8).enchant
  assert.equal(boots.effect, undefined)
  assert.equal(boots.effectText, 'effect unknown — check in game')
  assert.match(minor.enchants.rule, /Never infer an enchant's stat amount from its name; use effect\./)

  const bare = read('equipment', {view: 'upgrades', perSlot: 1}, [[15, 10249, {enchant: null}], [8, 280017, {enchant: null}]])
  const options = slot => bare.enchants.unenchanted.find(row => row.slot === slot)
  assert.deepEqual(options(15).options.map(o => [o.spell, o.effect.amount, o.effectText, o.reagents.map(r => [r.item, r.count, r.name])]), [
    [13882, 3, '+3 Agility', [[11174, 1, 'Lesser Nether Essence']]],
    [13419, 1, '+1 Agility', [[10998, 1, 'Lesser Astral Essence']]],
  ])
  assert.deepEqual(options(8).options.map(o => [o.spell, o.effectText]), [[13637, '+4 Agility']])
  assert.equal(options(8).unverifiedOptions, 1)
  assert.deepEqual(read('readiness', {view: 'loadout'}, [[15, 10249, {enchant: 849}]]).equipment[0].enchant.effectText, '+3 Agility')

  // Shipped Forever data, without the fixture table.
  const shipped = {...catalog}
  delete shipped.enchantEffects
  const real = callTool('gear_upgrades', {perSlot: 1}, assembleState(snapshot, equip([[15, 10249, {enchant: 849}], [8, 280017, {enchant: 8204}],
    [5, 280019, {enchant: 928}], [9, 501, {enchant: 247}]]), shipped), at + 1).structuredContent.enchants.enchanted
  assert.deepEqual(Object.fromEntries(real.map(row => [row.enchant.id, row.enchant.effectText])),
    {849: '+3 Agility', 8204: '+4 Agility', 928: '+3 All Stats', 247: 'effect unknown — check in game'})
})

test('Owned gear compares exact variants, including a lower-level piece and gear without a catalog entry', () => {
  const id = snapshot.characters[0].id, at = live.characters[id].sections.equip.eventTime
  const cloak = (suffixID, suffixName, agility) => ({equipLoc: 'INVTYPE_CLOAK', itemLevel: 45,
    name: 'Fixture Cape', displayName: 'Fixture Cape ' + suffixName, suffixID, suffixName, stats: {agility, intellect: 6}})
  const sections = {
    equip: {eventTime: at, data: {items: [[15, 800, cloak(-1, 'of the Falcon', 10)]]}},
    bags: {eventTime: at, data: {items: [[800, 1], [801, 1]], gear: [[800, 1, cloak(-2, 'of the Monkey', 15)],
      [801, 1, {...cloak(-3, 'of the Eagle', 3), itemLevel: 40}]]}},
    bank: {eventTime: at, data: {items: [[800, 1]], gear: [[800, 1, cloak(-4, 'of the Tiger', 18)]]}},
  }
  const input = assembleState(snapshot, projectLive({characters: {[id]: {sections}}}), db)
  const read = (tool, args) => callTool(resolveTool(tool, args), args, input, at + 1).structuredContent
  const {slots: [back]} = read('equipment', {view: 'upgrades', slot: 'back'})
  assert.deepEqual(back.current[0].stats, {agility: 10, intellect: 6})
  assert.equal(back.current[0].suffixName, 'of the Falcon')
  assert.deepEqual(back.owned.map(row => [row.item, row.location, row.stats.agility, row.suffixName]), [
    [800, 'bags', 15, 'of the Monkey'], [801, 'bags', 3, 'of the Eagle'], [800, 'bank', 18, 'of the Tiger'],
  ])
  const {equipment: [row]} = read('character', {view: 'detail', section: 'equipment'})
  assert.equal(row.suffixID, -1)
  assert.equal(row.suffixName, 'of the Falcon')
  assert.deepEqual(row.stats, {agility: 10, intellect: 6})
})

test('Owned sets count distinct pieces across equipped, bags and bank and show only verified effects', () => {
  const id = snapshot.characters[0].id, at = live.characters[id].sections.equip.eventTime
  const sections = {
    equip: {eventTime: at, data: {items: [[1, 901, {setID: 9991}]]}},
    bags: {eventTime: at, data: {items: [[902, 2], [950, 1]], gear: [[950, 1, {setID: 9992, setName: 'Fixture Unknown'}]]}},
    bank: {eventTime: at - 20, data: {items: [[901, 1], [903, 1]]}},
  }
  const itemSets = {9991: {name: 'Fixture Set', items: [901, 902, 903],
    verified: true, source: 'Fixture catalog', bonuses: [[2, '+7 Agility'], [3, '+2% Hit']]},
  9992: {name: 'Fixture Unknown', items: [950], verified: false, bonuses: [[2, '+99 Agility']]}}
  const input = assembleState(snapshot, projectLive({characters: {[id]: {sections}}}), {...db, itemSets})
  const {sets} = callTool('gear_upgrades', {slot: 'head'}, input, at + 1).structuredContent
  const [known, unknown] = sets
  assert.deepEqual([known.name, known.ownedCount, known.equippedCount], ['Fixture Set', 3, 1])
  assert.deepEqual(known.pieces.map(row => [row.item, row.locations]), [[901, ['equipped', 'bank']], [902, ['bags']], [903, ['bank']]])
  assert.deepEqual(known.bonuses.map(row => [row.threshold, row.effect, row.active]), [[2, '+7 Agility', false], [3, '+2% Hit', false]])
  assert.equal(unknown.verified, false)
  assert.equal(unknown.bonuses[0].effect, undefined)
})

test('A newer BagBrother save keeps bank stats for matching variants with their original timestamp', () => {
  const id = snapshot.characters[0].id, at = live.characters[id].sections.equip.eventTime
  const saved = structuredClone(snapshot)
  delete saved.characters[0].equipment
  saved.savedUTC['aaaa1111-BagBrother'] = new Date((at + 20) * 1000).toISOString()
  saved.characters[0].bank = {6: [{id: 801, count: 1, suffixID: -2}, {id: 802, count: 1, suffixID: -2}]}
  const bank = {eventTime: at, source: 'general.log', data: {items: [[801, 1], [802, 1]], gear: [
    [801, 1, {equipLoc: 'INVTYPE_CLOAK', suffixID: -2, stats: {agility: 12}}],
    [802, 1, {equipLoc: 'INVTYPE_CLOAK', suffixID: -3, stats: {agility: 15}}],
  ]}}
  const input = assembleState(saved, projectLive({characters: {[id]: {sections: {bank}}}}), db)
  const {slots: [back]} = callTool('gear_upgrades', {slot: 'back'}, input, at + 30).structuredContent
  assert.deepEqual(back.current, [])
  assert.deepEqual(back.owned.map(row => [row.item, row.stats.agility, row.as_of]), [[801, 12, new Date(at * 1000).toISOString()]])
})

test('Enchant priority uses the active spec and ranks primary stats by amount', () => {
  const id = snapshot.characters[0].id, at = live.characters[id].sections.equip.eventTime
  const effects = [['resistance', 15], ['agility', 1], ['intellect', 6], ['agility', 3]]
  const enchantEffects = {
    enchants: Object.fromEntries(effects.map(([stat, amount], i) => [i + 1, {effect: {stat, amount}, text: stat, verified: true}])),
    spells: Object.fromEntries(effects.map((row, i) => [10 + i, {enchant: i + 1, slot: 'cloak', profession: 'enchanting', learnedAt: 45 + i * 50}])),
  }
  const sections = {equip: {eventTime: at, data: {items: [[15, 800, {enchant: null}]]}},
    talents: {eventTime: at, data: {active: 2, groups: [{group: 1, trees: [{points: 0}, {points: 31}, {points: 0}]},
      {group: 2, trees: [{points: 0}, {points: 0}, {points: 31}]}]}}}
  const options = job => gearUpgrades(null, {...db, enchantEffects}, {...snapshot,
    characters: [{...snapshot.characters[0], job}]}, {characters: {[id]: {sections}}}, {slot: 'back'}, at + 1, id)
    .enchants.unenchanted[0].options.map(row => row.spell)
  assert.deepEqual(options('HUNTER'), [13, 11, 12, 10])
  assert.deepEqual(options('DRUID'), [12, 13, 11, 10])
  sections.talents.data.active = 1
  assert.deepEqual(options('DRUID'), [13, 11, 12, 10])
})

test('The enchant no-inference rule lives in the server instructions, not in tool descriptions', () => {
  assert.match(instructions, /never infer a stat amount from the enchant name/)
  for (const tool of tools) assert.doesNotMatch(tool.description, /never|always|infer|Start with/i, tool.name)
})

test('Live item levels fill the card and loadout without a gear catalog', () => {
  const id = 'aaaa1111-h', at = 1796450000
  // The upload a packaged companion sends: addon item levels, no gear catalog. Invalid levels are dropped.
  const state = projectLive({characters: {[id]: {sections: {equip: {source: 'general.log', eventTime: at, data: {items: [
    [1, 900, {name: 'Fixture Helm', itemLevel: 63}], [2, 901, {name: 'Fixture Neck', itemLevel: 60}],
    [3, 902, {name: 'Fixture Shoulders'}], [5, 904, {name: 'Fixture Chest', itemLevel: 0}],
    [6, 905, {name: 'Fixture Belt', itemLevel: '62'}], [19, 903, {name: 'Fixture Tabard', itemLevel: 1}],
  ]}}}}}})
  const input = assembleState({characters: [{id, job: 'HUNTER', level: 60}]}, state,
    {source: 'test', quests: {}, npcs: {}, objects: {}, items: {}})
  assert.equal(input.gear, undefined)
  for (const [tool, args] of [['character', {view: 'detail'}], ['readiness', {view: 'loadout'}]]) {
    const result = callTool(resolveTool(tool, args), args, input, at + 1).structuredContent
    assert.deepEqual(result.equipment.map(row => row.itemLevel), [63, 60, undefined, undefined, undefined, 1])
  }
  const args = {view: 'overview'}
  const {card} = callTool(resolveTool('character_card', args), args, input, at + 1, {renderCard: true}).structuredContent
  assert.equal(card.itemLevel, 61.5)
  assert.deepEqual(card.equipment.slice(0, 3).map(row => row.itemLevel), [63, 60, null])
})

test('A BagBrother save written after the last live equip record keeps live item levels for the same items', () => {
  const id = 'aaaa1111-h'
  // Logout: the live equip record is ~50 s older than the BagBrother save, so the saved equipment wins.
  const savedUTC = '2026-12-11T05:08:33Z', liveAt = Date.parse('2026-12-11T05:07:46Z') / 1000
  const snap = {savedUTC: {'aaaa1111-BagBrother': savedUTC}, characters: [{id, job: 'HUNTER', level: 60,
    equipment: [{slot: 1, id: 900, count: 1, enchant: 1503}, {slot: 2, id: 901, count: 1}, {slot: 3, id: 999, count: 1},
      {slot: 5, id: 904, count: 1, enchant: null}]}]}
  const state = projectLive({characters: {[id]: {sections: {equip: {source: 'general.log', eventTime: liveAt, data: {items: [
    [1, 900, {name: 'Fixture Helm', itemLevel: 63, enchant: 1503, enchantText: 'Fixture Arcanum', cur: 50, max: 60}],
    [2, 901, {name: 'Fixture Neck', itemLevel: 60, enchant: 0}],
    [3, 902, {name: 'Fixture Shoulders', itemLevel: 58}],
    [5, 904, {name: 'Fixture Chest', itemLevel: 61, enchant: 1891}],
  ]}}}}}})
  const input = assembleState(snap, state, {source: 'test', quests: {}, npcs: {}, objects: {}, items: {}})
  assert.equal(input.gear, undefined)
  for (const [tool, args] of [['character', {view: 'detail'}], ['readiness', {view: 'loadout'}]]) {
    const result = callTool(resolveTool(tool, args), args, input, liveAt + 120).structuredContent
    const rows = Object.fromEntries(result.equipment.map(row => [row.slot, row]))
    assert.equal(rows[1].src, 'SavedVariables:BagBrother', tool)
    assert.deepEqual([rows[1].itemLevel, rows[1].name, rows[1].enchant.id, rows[1].enchant.text], [63, 'Fixture Helm', 1503, 'Fixture Arcanum'])
    assert.equal(rows[1].cur, undefined) // durability can change after the live record
    assert.deepEqual([rows[2].itemLevel, rows[2].name, rows[2].enchant], [60, 'Fixture Neck', 'none'])
    // A different item in the slot: nothing is carried over.
    assert.equal(rows[3].itemLevel, undefined)
    assert.notEqual(rows[3].name, 'Fixture Shoulders')
    // The saved link said no enchant: the live enchant does not override it.
    assert.deepEqual([rows[5].itemLevel, rows[5].enchant], [61, 'none'])
  }
  const args = {view: 'overview'}
  const {card} = callTool(resolveTool('character_card', args), args, input, liveAt + 120, {renderCard: true}).structuredContent
  assert.deepEqual(card.equipment.map(row => row.itemLevel), [63, 61, 60, null])
  assert.equal(card.itemLevel, 61.3)
  const upgrades = callTool('gear_upgrades', {}, input, liveAt + 120).structuredContent
  assert.deepEqual(Object.fromEntries(upgrades.slots.flatMap(slot => slot.current).map(row => [row.item, row.itemLevel])),
    {900: 63, 901: 60, 999: null, 904: 61})
})

test('A full equipment response retains all physical slots when upgrade lists hit the response budget', () => {
  const id = snapshot.characters[0].id
  const at = live.characters[id].sections.equip.eventTime
  const stats = {agility: 24, stamina: 20, intellect: 12, spirit: 7, hit_rating: 10, crit_rating: 14, armor: 200}
  const equipment = Array.from({length: 19}, (_, i) => [i + 1, 600 + i, {name: 'Fixture Gear ' + i, enchant: 51, stats}])
  const candidates = ['Head', 'Neck', 'Shoulder', 'Chest', 'Waist', 'Legs', 'Feet', 'Wrist', 'Hands',
    'Finger', 'Trinket', 'Back', 'Main Hand', 'Off Hand', 'Ranged'].flatMap((slot, i) => Array.from({length: 10}, (_, j) =>
    [700 + 10 * i + j, ['Fixture Candidate ' + j, 3, 61, 1, 4, 0, slot, 'Fixture boss with a long tooltip source']]))
  const owned = candidates.filter(([id]) => id % 10 === 0)
  const state = {characters: {[id]: {sections: {equip: {eventTime: at, data: {items: equipment}},
    bags: {eventTime: at, data: {items: owned.map(([id]) => [id, 1]),
      gear: owned.map(([id]) => [id, 1, {itemLevel: 61, stats}])}}}}}}
  const catalog = {...db, gear: {items: Object.fromEntries(candidates)},
    names: {enchants: {51: {name: 'Fixture Enchant'}}}}
  const input = assembleState(snapshot, state, catalog)
  const first = callTool('gear_upgrades', {perSlot: 10}, input, at + 1)
  const result = first.structuredContent
  assert.ok(result.grounding)
  const wire = JSON.stringify({jsonrpc: '2.0', id: '\0'.repeat(128), result: first})
  assert.ok(Buffer.byteLength(wire) <= 48 * 1024)
  assert.equal(result.slots.flatMap(slot => slot.current).length, equipment.length)
  assert.equal(result.enchants.enchanted.length, equipment.length)
  assert.ok(result.slots.flatMap(slot => slot.current).every(row => row.stats.agility === 24))
  assert.ok(result.slots.flatMap(slot => slot.current).every(row => row.name && row.enchant.name === 'Fixture Enchant'))
  const records = page => page.slots.flatMap(slot => slot.upgrades.map(row => row.item))
  const ownedRecords = page => page.slots.flatMap(slot => slot.owned ?? []).map(row => [row.item, row.stats.agility])
  assert.ok(records(result).length > 0)
  assert.ok(result.page?.nextOffset > 0, 'budget must leave candidates for a second page')
  let page = result
  const seen = new Set(records(result))
  const seenOwned = ownedRecords(result)
  const sizes = [Buffer.byteLength(wire)]
  while (page.page?.nextOffset != null) {
    const offset = page.page.nextOffset
    const next = callTool('gear_upgrades', {perSlot: 10, offset}, input, at + 1)
    const bytes = Buffer.byteLength(JSON.stringify({jsonrpc: '2.0', id: '\0'.repeat(128), result: next}))
    assert.ok(bytes <= 48 * 1024)
    sizes.push(bytes)
    page = next.structuredContent
    assert.ok(records(page).length + ownedRecords(page).length > 0, 'continuation advances the gear lists')
    assert.ok(records(page).every(item => !seen.has(item)), 'upgrade rows are not repeated')
    assert.deepEqual(page.slots.map(slot => slot.current), result.slots.map(slot => slot.current))
    assert.ok(page.page?.nextOffset == null || page.page.nextOffset > offset)
    for (const item of records(page)) seen.add(item)
    seenOwned.push(...ownedRecords(page))
  }
  assert.deepEqual(seen, new Set(candidates.map(([id]) => id)))
  assert.deepEqual(seenOwned, owned.map(([id]) => [id, 24]))
  const rankTwo = callTool('gear_upgrades', {perSlot: 10, offset: 1}, input, at + 1).structuredContent
  assert.ok(records(rankTwo).length > 0 && records(rankTwo).every(id => id % 10 !== 0))
  console.log('full gear response: ' + sizes.join(', ') + ' bytes (budget 49152)')
})

test('A response with clipped fields alone offers no continuation', () => {
  const evidence = {src: 'fixture', as_of: null, observations: []}
  const {structuredContent} = buildToolResult({note: 'x'.repeat(2049), rows: [{id: 1}]}, evidence)
  assert.equal(structuredContent.page.truncated, true)
  assert.equal(structuredContent.page.nextOffset, undefined)
})

console.log('gear_upgrades: slot comparison, class and armor filters, BiS rank, quest chains, live equipment passed.')

test('Without a gear catalog, recorded equipment is known and the upgrade gap is reported separately', () => {
  const id = 'aaaa1111-h'
  const snap = {savedUTC: {'aaaa1111-BagBrother': '2026-12-05T10:50:00Z'}, characters: [{id, job: 'HUNTER', level: 60,
    equipment: [{slot: 2, id: 100, enchant: 'none'}, {slot: 9, id: 920, enchant: 'none'}, {slot: 11, id: 921}, {slot: 12, id: 922}]}]}
  const out = gearUpgrades(null, db, snap, null, {lang: 'en'}, 0, id)
  assert.equal(out.status, 'known')
  assert.equal(out.reason, undefined)
  assert.equal(out.upgradeStatus, 'unknown')
  assert.match(out.upgradeReason, /gear catalog/i)
  assert.deepEqual(out.slots.map(s => s.slot), ['neck', 'wrist', 'finger'])
  assert.equal(out.slots.find(s => s.slot === 'finger').current.length, 2)
  // Neither equipment nor a catalog: still unknown.
  assert.equal(gearUpgrades(null, db, {characters: [{id}]}, null, {}, 0, id).status, 'unknown')
  // The auction view keeps the same split.
  const value = gearUpgrades(null, db, snap, null, {lang: 'en'}, 0, id, null, {101: {copper: 100, seen: 0}})
  assert.equal(value.status, 'known')
  assert.equal(value.upgradeStatus, 'unknown')
  assert.equal(value.equipment.length, 4)
})

test('The slot filter applies without a gear catalog', () => {
  const id = 'aaaa1111-h'
  const snap = {characters: [{id, job: 'HUNTER', level: 60,
    equipment: [{slot: 2, id: 100, enchant: 1503}, {slot: 9, id: 920, enchant: 1503}, {slot: 11, id: 921}, {slot: 12, id: 922}]}]}
  assert.equal(gearUpgrades(null, db, snap, null, {lang: 'en'}, 0, id).enchants.enchanted.length, 2)
  const wrist = gearUpgrades(null, db, snap, null, {lang: 'en', slot: 'wrist'}, 0, id)
  assert.deepEqual(wrist.slots.map(s => s.slot), ['wrist'])
  assert.deepEqual(wrist.slots[0].current.map(x => x.item), [920])
  assert.deepEqual([...wrist.enchants.enchanted, ...wrist.enchants.unenchanted].map(x => x.slot), [9])
  const ring = gearUpgrades(null, db, snap, null, {lang: 'en', slot: 'ring'}, 0, id)
  assert.deepEqual(ring.slots.map(s => s.slot), ['finger'])
  const value = gearUpgrades(null, db, snap, null, {lang: 'en', slot: 'wrist'}, 0, id, null, {101: {copper: 100, seen: 0}})
  assert.deepEqual(value.equipment.map(x => x.slot), [9])
})
