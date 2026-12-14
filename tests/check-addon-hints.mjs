import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assembleState, callTool, mergeMarket} from '../server/mcp-core.mjs'
import {projectCatalog, projectSnapshot} from '../server/live-schema.mjs'
import {fixture} from './eval/fixture.mjs'

const now = 1796403000
const at = new Date(now * 1000).toISOString()
function sample() {
  const {id, snapshot, live, db, market} = fixture(now)
  const char = snapshot.characters[0], sections = live.characters[id].sections
  snapshot.markets = {}
  char.market = null
  const input = assembleState(snapshot, live, db)
  const read = (name, args = {}) => {
    const result = callTool(name, args, input, now)
    const data = result.structuredContent
    assert.deepEqual(JSON.parse(result.content[0].text).addonHint, data.addonHint)
    return data
  }
  const seen = addon => { snapshot.savedUTC['f00dcafe-' + addon] = at }
  return {char, sections, read, input, snapshot, db, seen, scan: () => mergeMarket(input.live, market)}
}
const price = {item: '2453'}
const cost = {item: '13457', focus: 'cost'}

test('missing prices explain Auctionator once on quotes, recipes and both craft projections', () => {
  const {read, snapshot} = sample()
  snapshot.savedUTC['another-Auctionator'] = at
  for (const [name, args] of [['price', price], ['price_history', price], ['inventory_lookup', price],
    ['craft_plan', {}], ['craft_plan', cost], ['professions', {}], ['vendor_flips', {}]]) {
    const hint = read(name, args).addonHint
    assert.equal(hint?.addon, 'Auctionator', name)
    assert.equal(hint.action, 'install')
    if (hint.src) assert.equal(hint.src, 'ForeverLink/optional addons')
    assert.match(hint.unlocks, /price/i)
    assert.equal(hint.url, 'https://www.curseforge.com/wow/addons/auctionator')
  }
})
test('detected Auctionator needs a scan, even if the live price list is empty', () => {
  const {read, seen, sections} = sample()
  seen('Auctionator')
  for (const hint of [read('price', price).addonHint, read('craft_plan', cost).addonHint]) {
    assert.equal(hint?.action, 'capture')
    assert.match(hint.step, /full scan.*close/i)
    assert.equal(hint.url, undefined)
  }
  const liveOnly = sample()
  liveOnly.sections.prices = {...sections.player, data: {prices: []}}
  assert.equal(liveOnly.read('price_history', price).addonHint.action, 'capture')
})
test('Questie completion is independent of the active log and an observed zero is complete', () => {
  const {read, char, seen, db} = sample()
  char.questieCompleted = null
  db.quests = {}
  assert.equal(read('quests').addonHint?.addon, 'Questie')
  assert.equal(read('quest_chain', {quest: '90001'}).addonHint?.addon, 'Questie')
  seen('Questie')
  assert.match(read('quests').addonHint.step, /reload/)
  char.questieCompleted = []
  assert.equal(read('quests').addonHint, undefined)
  assert.match(read('quest_chain', {quest: '90001'}).addonHint.step, /QuestieDB/)
})
test('uncaptured alt bags need BagBrother, but a bank visit and known empty bags do not need an install', () => {
  const {snapshot, char, sections, read, seen} = sample()
  delete snapshot.savedUTC['f00dcafe-BagBrother']
  delete sections.bags
  char.bags = {}
  char.equipment = []
  const bags = () => read('character', {section: 'bags'})
  assert.equal(bags().addonHint?.addon, 'BagBrother')
  assert.match(bags().addonHint.unlocks, /alt/i)
  assert.equal(read('character', {section: 'bank'}).addonHint?.action, 'capture')
  assert.equal(read('character', {section: 'mail'}).addonHint, undefined)
  seen('BagBrother')
  assert.match(bags().addonHint.step, /log.*alt/i)
  char.bags = {0: []}
  assert.equal(bags().addonHint, undefined)
  delete char.bags
  sections.bags = {...sections.player, data: {items: []}}
  assert.equal(bags().addonHint, undefined)
})
test('sources and status group every supported reader by evidence, including hosted name sources', () => {
  const {input, snapshot, db, read, char} = sample()
  snapshot.staticSources = {'DungeonsForeverFaction/Core/Data/Data_Factions.lua': at}
  db.names = {sources: {EnglishLinks: {'NameData.lua': at}, Leatrix_Maps: {'Leatrix_Maps_Locale.lua': at}}}
  char.context.saved_at.nit = at
  input.snapshot = projectSnapshot(snapshot)
  input.db = projectCatalog(db)
  const summary = read('whoami').sources.optionalAddons
  assert.ok(summary)
  const status = read('live_status').optionalAddons
  for (const addon of ['BagBrother', 'Questie', 'QuestieDB', 'Journalator', 'Syndicator', 'Attune',
    'DungeonsForeverFaction', 'DungeonsForeverClass', 'EnglishLinks', 'Leatrix_Maps', 'NovaInstanceTracker']) {
    assert.ok(summary.detected[addon], addon)
    assert.equal(status.detected[addon], summary.detected[addon])
  }
  for (const addon of ['Auctionator', 'Tamed', 'DungeonsForever', 'DungeonsForeverGear', 'DungeonsForeverSpell',
    'DungeonsForeverQuest', 'AtlasLootClassic_Factions']) assert.ok(summary.missing[addon], addon)
  assert.match(summary.detected.DungeonsForeverProf, /Recipes/)
  assert.ok(summary.detected.DungeonsForeverPvP)
  assert.ok(summary.detected.AtlasLootClassic_DungeonsAndRaids)
})
test('no install on observed prices, an unlisted item, ambiguous input, or an absent companion snapshot', () => {
  const {read, input, scan, seen} = sample()
  seen('Auctionator')
  seen('Questie')
  scan()
  for (const [name, args] of [['price', price], ['price_history', price], ['price', {item: '999999'}],
    ['craft_plan', cost], ['craft_plan', {}], ['quests', {}], ['character', {section: 'bags'}],
    ['price', {item: 'unmatched'}], ['craft_plan', {item: '999999', focus: 'cost'}]]) {
    assert.equal(read(name, args).addonHint, undefined, name)
  }
  input.snapshot = null
  assert.equal(read('quests').addonHint, undefined)
  assert.equal(read('whoami').sources.optionalAddons.missing, undefined)
})

test('depth comes from an Auctionator full scan and a missing recipe capture just needs a window visit', () => {
  const {read, char, snapshot, seen, input} = sample()
  snapshot.auctionItems.vendor = {}
  char.market = 'm'
  snapshot.markets.m = {2453: {copper: 20, scanDay: at.slice(0, 10)}}
  for (const args of [cost, {}]) {
    const hint = read('craft_plan', args).addonHint
    assert.equal(hint?.addon, 'Auctionator')
    assert.equal(hint.action, 'capture')
    assert.match(hint.step, /full scan/)
  }
  seen('DungeonsForeverProf')
  assert.equal(read('craft_plan', cost).addonHint.action, 'capture')
  input.live.characters[char.id].recipes = {}
  assert.equal(read('professions').addonHint?.action, 'capture')
  assert.match(read('craft_plan', cost).addonHint.step, /profession window/i)
})
test('missing context readers, static modules and Hunter reference data are specific to their views', () => {
  const {read, char, snapshot, sections} = sample()
  char.context = {saved_at: {}}
  snapshot.knowledge = {}
  sections.pet.data.family = 'Cat'
  for (const [view, addon] of [['income', 'Journalator'], ['net_worth', 'Syndicator'], ['attunements', 'Attune'],
    ['reputation_plan', 'DungeonsForeverFaction'], ['next_steps', 'DungeonsForeverQuest'], ['raid_ready', 'Tamed'],
    ['loadout_audit', 'DungeonsForeverClass'], ['pvp_status', 'DungeonsForeverPvP']]) {
    assert.equal(read(view).addonHint?.addon, addon, view)
  }
  assert.equal(read('income').additionalAddonHints[0].addon, 'NovaInstanceTracker')
  assert.equal(read('loadout_audit').additionalAddonHints[0].addon, 'DungeonsForeverSpell')
  sections.player.data.class = 'MAGE'
  assert.equal(read('loadout_audit').addonHint, undefined)
  assert.equal(read('net_worth', {focus: 'cash'}).addonHint, undefined)
  delete sections.pvp
  assert.equal(read('pvp_status').addonHint, undefined)
})
test('a populated catalog alone cannot prove that this character saved Questie history', () => {
  const {read, char, db} = sample()
  char.questieCompleted = null
  assert.equal(read('quests').addonHint?.action, 'install')
  db.names = {sources: {Questie: {'Localization/lookups/lookupZones.lua': at}}}
  assert.equal(read('quests').addonHint.action, 'capture')
})
test('complete addon evidence and observations suppress install and capture advice', () => {
  const {read, snapshot, db, scan, seen, char} = sample()
  seen('Auctionator')
  seen('Questie')
  scan()
  snapshot.knowledge.sources.DungeonsForeverSpell = {book: at}
  snapshot.knowledge.petAbilities = {cat: []}
  snapshot.staticSources = {'DungeonsForeverFaction/file.lua': at, 'DungeonsForeverQuest/file.lua': at}
  char.context.saved_at.runs = at
  char.context.saved_at.nit = at
  db.names = {sources: Object.fromEntries(['EnglishLinks', 'Leatrix_Maps', 'DungeonsForeverGear',
    'AtlasLootClassic_Factions'].map(name => [name, {file: at}]))}
  const summary = read('whoami').sources.optionalAddons
  assert.deepEqual(Object.keys(summary.missing).filter(key => !['src', 'as_of', 'why'].includes(key)), [])
  for (const view of ['quests', 'quest_chain', 'income', 'net_worth', 'attunements', 'reputation_plan',
    'next_steps', 'raid_ready', 'loadout_audit', 'pvp_status', 'professions', 'craft_plan', 'price', 'price_history']) {
    const out = read(view, {item: '2453', quest: '90001'})
    assert.equal(out.addonHint, undefined, view)
    assert.equal(out.additionalAddonHints, undefined, view)
  }
})

test('untranslated catalog labels get targeted hints only when English labels were requested', () => {
  const {read, char, sections, db, input} = sample()
  sections.player.data.zone = '测试地区'
  delete input.snapshot.knowledge.raids
  sections.rep.data.factions[0].name = '测试阵营'
  input.live.characters[char.id].events = [{kind: 'bosskill', eventTime: now, data: {name: '首领'}}]
  sections.bags.data.itemNames = {2453: '草药'}
  delete input.snapshot.auctionItems.itemNames[2453]
  db.gear.items[101][7] = '测试来源'
  for (const [view, args, addon] of [['character', {section: 'location'}, 'Leatrix_Maps'],
    ['reputation', {}, 'AtlasLootClassic_Factions'], ['character', {section: 'bags'}, 'EnglishLinks'],
    ['dungeon_log', {}, 'AtlasLootClassic_DungeonsAndRaids'], ['gear_upgrades', {}, 'DungeonsForeverGear']]) {
    assert.equal(read(view, {...args, lang: 'en'}).addonHint?.addon, addon, view)
    assert.equal(read(view, {...args, lang: 'zh'}).addonHint, undefined, view)
  }
})

test('an empty ledger needs a capture and a missing run tracker has a free alternative', () => {
  const {read, char} = sample()
  char.context.ledger = {entries: []}
  delete char.context.runs
  char.context.saved_at.runs = at
  const income = read('income')
  assert.equal(income.addonHint?.action, 'capture')
  assert.equal(income.addonHint.addon, 'Journalator')
  assert.equal(income.additionalAddonHints?.[0].addon, 'DungeonsForever')
  assert.equal(income.additionalAddonHints[0].action, 'capture')
  char.context.ledger.unreadable_archives = 1
  assert.notEqual(read('income').addonHint?.addon, 'Journalator')
})

test('an unrelated price does not prove a multi-unit reagent is missing depth', () => {
  const {read, char, snapshot} = sample()
  char.market = 'm'
  snapshot.markets.m = {445: {copper: 24, scanDay: at.slice(0, 10)}}
  assert.equal(read('craft_plan', cost).addonHint, undefined)
})
