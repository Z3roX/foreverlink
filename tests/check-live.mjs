// node tests/check-live.mjs <live-state.json>: exercises the live tools on a synthetic state.
import fs from 'node:fs'
import assert from 'node:assert/strict'
import { liveQuery, feedStatus, characterState } from '../server/live-tools.mjs'
import { assembleState, callTool } from '../server/mcp-core.mjs'
import { resolveTool } from '../server/tool-query.mjs'

const live = JSON.parse(fs.readFileSync(process.argv[2]))
const snapshot = {characters: [{id: 'x-1', market: 'm', context: {}, questieCompleted: [1, 2, 3]}], markets: {m: {'2452': {copper: 70, scanDay: '2020-01-01'}, '9999': {copper: 5, scanDay: '2026-12-01'}}}}
// The harness clock is fixed in 2026-12; pretend we query 10 s after the newest record.
const now = Math.max(...Object.values(live.characters['x-1'].sections).map(s => s.observedAt)) + 10
live.heartbeat.at = now - 5

const state = characterState(live, 'x-1', now)
assert.equal(state.stats.rangedAP.base, 900)
assert.equal(state.equip.items[0][2].cur, 30)
assert.equal(state.repair.copper, 250)
// The harness dismisses the pet last: the summoned pet stays readable as lastSeen, with its age.
assert.equal(state.pet.present, false)
assert.equal(state.pet.lastSeen.name, 'Testcat')
assert.deepEqual(state.pet.lastSeen.abilities.map(a => [a.spell, a.rank]), [[17253, 3], [3009, 4], [4188, 2]])
assert.ok(Number.isInteger(state.pet.lastSeen.ageSeconds) && state.pet.lastSeen.seenAt)
assert.equal(liveQuery(snapshot, live, 'talents', {id: 'x-1'}, now).pet.talents[0].talent, 'Fixture Cobra Reflexes')
assert.equal(state.auras.buffs[0].spellID, 17538)
assert.equal(state.auras.buffs[0].remainingSeconds, 200 - state.auras.ageSeconds)
assert.equal(state.played.totalSeconds, 50000)
assert.equal(state.meta.ridingRank, 75)
assert.ok(state.stats.eventTime)
const input = assembleState(snapshot, structuredClone(live))
const read = (tool, view) => callTool(resolveTool(tool, {view}), {view}, input, now).structuredContent
const stamp = {src: state.meta.source, as_of: state.meta.eventTime}
const currencies = {list: [{id: 7, name: 'Badge', quantity: 3, ...stamp}], source: state.meta.source, ...stamp}
assert.deepEqual(read('economy', 'wealth').currencies, currencies)
assert.deepEqual(read('character', 'overview').characters[0].currencies, currencies)

const q = liveQuery(snapshot, live, 'quests', {}, now)
assert.equal(q.feed.status, 'live')
assert.equal(q.count, 2)
assert.deepEqual(q.readyToTurnIn, ['Bloodscalp Insight'])
assert.equal(q.quests[0].objectives[0].remaining, 7)
assert.equal(read('journal', 'quests').quests[0].objectives[0].text, 'Stranglethorn Raptor slain: 3/10')
assert.equal(read('journal', 'quests').quests[0].objectiveSummary, 'Speak to the marshal to receive a disguise.')
assert.equal(q.questieCompletedCount, 3)

const p = liveQuery(snapshot, live, 'professions', {}, now)
assert.equal(p.recipes['炼金术'].recipes[0].reagents[0].quantity, 1) // Chinese names by default
assert.equal(p.skills.list[0].name, '炼金术')
const pe = liveQuery(snapshot, live, 'professions', {lang: 'en'}, now)
assert.equal(pe.skills.list[0].name, 'Alchemy')
assert.ok(pe.recipes.Alchemy)

const d = liveQuery(snapshot, live, 'dungeon_log', {sinceMinutes: 10 ** 9}, now)
assert.equal(d.events.filter(e => e.kind === 'loot')[0].name, 'Bruiseweed')
assert.equal(d.events.filter(e => e.kind === 'encounter')[0].name, 'Onyxia')

const early = liveQuery(snapshot, live, 'craft_plan', {recipe: 'mana', quantity: 5}, now).plans[0]
assert.equal(early.reagents[1].costForNeed, null)
assert.ok(early.warnings.some(w => w.code === 'unknown_depth'))
const withScan = structuredClone(live)
withScan.characters['x-1'].sections.ahScan = {eventTime: now - 10, data: {
  at: now - 10, market: 'faction', items: [[2453, 120], [2452, 85], [3827, 900]]
    .map(([id, p]) => [id, p, 30, 30, p, [[p, 30]]])}}
withScan.characters['x-1'].sections.auctionResults = {data: {items: [
  {item: 3827, house: 'faction', status: 'sold', quantity: 5, net: 4275, at: now - 1},
]}}
const c = liveQuery(snapshot, withScan, 'craft_plan', {recipe: 'mana', quantity: 5}, now)
const plan = c.plans[0]
assert.equal(plan.recipe, 'Mana Potion')
assert.deepEqual(plan.reagents.map(r => [r.item, r.need, r.have.total, r.toBuy]), [[2453, 5, 10, 0], [2452, 5, 4, 1]])
assert.equal(plan.canCraftNow, 4)
assert.equal(plan.reagents[1].unitCost.copper, 85)
assert.deepEqual(plan.copper, {buyMissingReagents: 85, allReagentsCost: 1025, sellReagentsInsteadNet: 973,
  sellProductsNet: 4275, vendorProductsNet: 250, bestOutlet: 'auction', profitVsSellingReagents: 3302,
  bestProfitBuyingAll: 3250, profitIfBuyingAllReagents: 3250, vendorProfitBuyingAll: -775})
assert.equal(plan.verdict, 'buy_craft_auction')
assert.equal(plan.vendorBreakEven, false)

// Status transitions.
const c1 = live.characters['x-1']
assert.equal(feedStatus(live, c1, now + 400).status, 'capture_stale')
assert.equal(feedStatus({...live, heartbeat: {at: now + 395, gameRunning: true}}, c1, now + 400).status, 'addon_silent')
assert.equal(feedStatus({...live, heartbeat: {at: now, gameRunning: false}}, c1, now).status, 'game_closed')
// Cloud uploads stop after the game closes, so the last heartbeat ages: it still means the game closed.
const lastClosed = feedStatus({...live, heartbeat: {at: now, gameRunning: false}}, c1, now + 6 * 3600)
assert.equal(lastClosed.status, 'game_closed')
assert.equal(lastClosed.companionHeartbeatAgeSeconds, 6 * 3600)
assert.doesNotMatch(lastClosed.explain, /reconnect|reinstall/)
for (const gameRunning of [true, undefined]) {
  assert.equal(feedStatus({...live, heartbeat: {at: now, gameRunning}}, c1, now + 400).status, 'capture_stale')
}
assert.equal(feedStatus({...live, heartbeat: {gameRunning: false}}, c1, now).status, 'companion_offline')
for (const [version, needsUpdate] of [[undefined, true], ['0.4.9', true], ['0.4.100', false], ['untrusted text', true]]) {
  const feed = feedStatus({...live, heartbeat: {...live.heartbeat, companionVersion: version}}, c1, now)
  assert.equal(feed.companionVersion, version === 'untrusted text' ? null : version ?? null)
  assert.equal(feed.explain.includes('https://wowforeverlink.com'), needsUpdate)
}
assert.equal(liveQuery(snapshot, null, 'quests', {id: 'x-1'}, now).status, 'unknown')

// Game closed, no live recipes: fall back to DungeonsForeverProf recipes and BagBrother bags from the snapshot.
const saved = {savedUTC: {'aaaa1111-BagBrother': '2026-12-04T23:37:00+00:00'}, markets: {m: {'2589': {copper: 10, scanDay: '2020-01-01'}, '2581': {copper: 50, scanDay: '2020-01-01'}}},
  characters: [{id: 'aaaa1111-bbbb2222', level: 59, market: 'm', bags: {0: [{slot: 1, id: 2589, count: 7}], 1: [{slot: 1, id: 2589, count: 3}]},
    savedRecipes: {source: 'DungeonsForeverProf SavedVariables', itemNames: {2589: 'Linen Cloth', 2581: 'Heavy Linen Bandage'},
      itemNamesZh: {2589: '亚麻布', 2581: '厚亚麻绷带'},
      vendor: {2589: [1, null, 0], 2581: [60, null, 0], 9999: [500, null, 1], 3371: [1, 4, 0]},
      ahScan: {at: 1796440000, prices: {2589: [8, 900, 900, 12, [[8, 900]]], 9999: [100000, 2, 2, 100000, [[100000, 2]]]}},
      professions: {'first-aid': {name: 'First Aid', observedAt: 1796440000, learnedCount: 1, windowCount: 3,
        recipes: [{spell: 3276, name: 'Heavy Linen Bandage', nameZh: '厚亚麻绷带', item: 2581, min: 1, max: 1, mats: [[2589, 2]]},
          {spell: 1, name: 'Bound Thing', item: 9999, min: 1, max: 1, mats: [[3371, 1]]}]}}}},
    {id: 'aaaa1111-cccc3333', level: 6, bags: {}}]}
const closed = {version: 1, characters: {}, heartbeat: {at: 1796450000, gameRunning: false}, currentCharacter: null}
const sp = liveQuery(saved, closed, 'professions', {}, 1796450005)
assert.equal(sp.character, 'aaaa1111-bbbb2222')
assert.equal(sp.recipes['急救'].source, 'savedvariables:DungeonsForeverProf')
assert.equal(sp.recipes['急救'].recipes[0].reagents[0].name, '亚麻布')
assert.equal(sp.recipes['急救'].recipes[0].name, '厚亚麻绷带')
assert.equal(liveQuery(saved, closed, 'professions', {lang: 'en'}, 1796450005).recipes['First Aid'].recipes[0].reagents[0].name, 'Linen Cloth')
// A Chinese recipe filter finds the recipe and the plan names it in Chinese.
assert.equal(liveQuery(saved, closed, 'craft_plan', {recipe: '绷带'}, 1796450005).plans[0].recipe, '厚亚麻绷带')
assert.equal(sp.skills.status, 'unknown')
const sc = liveQuery(saved, closed, 'craft_plan', {recipe: 'bandage', quantity: 6}, 1796450005)
assert.equal(sc.bags.source, 'savedvariables:BagBrother')
assert.deepEqual(sc.plans[0].reagents.map(r => [r.need, r.have.bags, r.have.bank, r.have.total, r.toBuy]), [[12, 10, null, 10, 2]])
assert.equal(sc.plans[0].canCraftNow, 5)
assert.equal(sc.plans[0].recipeSource, 'savedvariables:DungeonsForeverProf')
// The full scan (newer, with listing count) beats the 2020 Auctionator price for Linen Cloth.
assert.deepEqual([sc.plans[0].reagents[0].unitCost.copper, sc.plans[0].reagents[0].auction.listed], [8, 900])
// Bandage: 12 cloth at 8 = 96 copper; vendor pays 60 x 6 = 360, so it is a vendor flip; auction 50 x 6 x 0.95 = 285.
assert.equal(sc.plans[0].copper.bestOutlet, 'vendor')
assert.equal(sc.plans[0].verdict, 'verify_prices')
assert.equal(sc.plans[0].vendorBreakEven, true)
// A bind-on-pickup product is never priced at the auction house; a vendor-sold reagent costs its vendor price.
const bound = liveQuery(saved, closed, 'craft_plan', {recipe: 'bound'}, 1796450005).plans[0]
assert.equal(bound.product.bindOnPickup, true)
assert.equal(bound.copper.sellProductsNet, null)
assert.deepEqual(bound.reagents[0].unitCost, {copper: 4, source: 'vendor'})
assert.equal(liveQuery(saved, closed, 'craft_plan', {sort: 'vendor'}, 1796450005).rankedBy, 'vendor')
// A newer live capture of the same profession wins over the saved one.
const withLive = {...live, characters: {...live.characters, 'aaaa1111-bbbb2222': {recipes: {'First Aid': {eventTime: 1796449999, source: 'general.log',
  data: {count: 0, recipes: []}}}}}}
assert.equal(liveQuery(saved, withLive, 'professions', {id: 'aaaa1111-bbbb2222'}, 1796450005).recipes['急救'].count, 0)
// A Chinese client reports '急救'; it must replace the saved 'First Aid' capture, not sit next to it.
const zhLive = {...live, characters: {...live.characters, 'aaaa1111-bbbb2222': {recipes: {'急救': {eventTime: 1796449999, source: 'general.log',
  data: {count: 0, recipes: []}}}}}}
const zr = liveQuery(saved, zhLive, 'professions', {id: 'aaaa1111-bbbb2222'}, 1796450005).recipes
assert.deepEqual(Object.keys(zr), ['急救'])
assert.equal(zr['急救'].count, 0)
console.log('saved fallback ok');
{
  const rl = {currentCharacter: 'r1', heartbeat: {at: 100}, characters: {r1: {sections: {rep: {eventTime: 90, source: 'general.log', data: {
    factions: [{name: '暴风城', group: '联盟', label: '尊敬', value: 15000, min: 9000, max: 21000}, {name: '海加尔山', label: '友善', value: 4200, min: 3000, max: 9000}],
    collapsed: ['其他']}}}, recipes: {}, events: [], errors: [], unavailable: {}}}}
  const rr = liveQuery(null, rl, 'reputation', {faction: '海加尔'}, 100)
  assert.deepEqual(rr.factions, [{faction: '海加尔山', standing: '友善', progress: {have: 1200, need: 6000, toNext: 4800}}])
  assert.deepEqual(rr.collapsedGroups, ['其他'])
  assert.equal(liveQuery(null, {characters: {r1: {sections: {}}}, currentCharacter: 'r1'}, 'reputation', {}, 100).status, 'unknown')
}
{
  const tl = {currentCharacter: 't1', characters: {t1: {sections: {talents: {eventTime: 90, source: 'general.log', data: {active: 1, unspent: 0, groups: [
    {group: 1, trees: [{name: '野兽控制', points: 39, talents: [{name: '狂野怒火', tier: 7, col: 2, rank: 1, max: 1}]}, {name: '射击', points: 12, talents: []}, {name: '生存', points: 0, talents: []}]},
    {group: 2, trees: [{name: '野兽控制', points: 0, talents: []}, {name: '射击', points: 0, talents: []}, {name: '生存', points: 0, talents: []}]}]}}}}}}
  const tr = liveQuery(null, tl, 'talents', {}, 100)
  assert.equal(tr.groups[0].build, '39/12/0')
  assert.equal(tr.groups[0].active, true)
  assert.equal(tr.groups[0].trees[0].talents[0].talent, '狂野怒火')
  assert.equal(tr.legacy.status, 'unknown')
  const tn = structuredClone(tl)
  tn.characters.t1.sections.player = {eventTime: 90, data: {class: 'HUNTER'}}
  tn.characters.t1.sections.talents.data.groups[0].trees.forEach(t => { t.name = null })
  assert.deepEqual(liveQuery(null, tn, 'talents', {}, 100).groups[0].trees.map(t => t.tree), ['野兽控制', '射击', '生存'])
  // Combined tree with every talent in the first bucket: names sort them back into their trees.
  const tc = structuredClone(tn)
  tc.characters.t1.sections.talents.data.groups[0].trees = [{name: null, points: 6, talents: [
    {name: '狂野怒火', tier: 7, col: 9, rank: 1, max: 1}, {name: '致命攻击', tier: 1, col: 7, rank: 5, max: 5}]}, {name: null, points: 0, talents: []}, {name: null, points: 0, talents: []}]
  const snapT = {characters: [], talentTrees: {HUNTER: [{name: '野兽控制', nameEn: 'Beast Mastery', nodes: {'狂野怒火': [7, 2, 1]}},
    {name: '射击', nameEn: 'Marksmanship', nodes: {'致命攻击': [1, 3, 5]}}, {name: '生存', nameEn: 'Survival', nodes: {}}]}}
  const rg = liveQuery(snapT, tc, 'talents', {}, 100).groups[0]
  assert.equal(rg.build, '1/5/0')
  assert.deepEqual(rg.trees[1].talents.map(x => [x.talent, x.row, x.column]), [['致命攻击', 1, 3]])
  tl.characters.t1.sections.legacy = {eventTime: 95, source: 'general.log', data: {available: 8, total: 8, trees: [{name: '专业', spent: 0, nodes: [
    {name: 'A', rank: 0, max: 5, x: 2400, y: 1750, desc: '效果A'}, {name: 'B', rank: 0, max: 2, x: 3300, y: 1750, needSpent: 5}, {name: 'C', rank: 0, max: 5, x: 3300, y: 850}]}]}}
  const lg = liveQuery(null, tl, 'talents', {}, 100).legacy
  assert.equal(lg.availablePoints, 8)
  assert.deepEqual(lg.trees[0].nodes.map(n => [n.name, n.row, n.column]), [['A', 2, 1], ['B', 2, 2], ['C', 1, 2]])
  assert.equal(lg.trees[0].nodes[1].needsPointsInTree, 5)
}
{
  const any = liveQuery(snapshot, live, 'craft_plan', {}, now)
  const prof = any.plans[0]?.profession
  const only = liveQuery(snapshot, live, 'craft_plan', {profession: 'zzz-none'}, now)
  assert.equal(only.plans.length, 0)
  if (prof) assert.ok(liveQuery(snapshot, live, 'craft_plan', {profession: prof}, now).plans.every(p => p.profession === prof))
}
{
  const fs2 = structuredClone(snapshot)
  const ch = fs2.characters[0]
  fs2.auctionItems = {itemNamesZh: {8202: '巫毒短裤'}, vendor: {8202: [9022, null, 0]}}
  ch.savedRecipes = {ahScan: {at: now - 5, prices: {8202: [9011, 7, 7, 9011, [[9011, 7]]]}}}
  const vf = liveQuery(fs2, live, 'vendor_flips', {id: ch.id}, now)
  assert.equal(vf.buyAndVendor.items[0].name, '巫毒短裤')
  assert.equal(vf.buyAndVendor.items[0].profitEach, 11)
  assert.ok(Array.isArray(vf.craftAndVendor))
  assert.equal(vf.buyAndVendor.items[0].recommendBuy, true)
}
console.log('live tools ok:', q.count, 'quests,', c.plans.length, 'plan, profit', plan.copper.profitVsSellingReagents)
