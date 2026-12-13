import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {resolveTool} from '../server/tool-query.mjs'
import {projectCatalog, projectSnapshot} from '../server/live-schema.mjs'
import {auctionDeposit} from '../server/auction-deposits.mjs'

const id = 'fixture-owner'
const now = 1796402000
const iso = offset => new Date((now + offset) * 1000).toISOString()
const sec = (data, offset = -1) => ({data, eventTime: now + offset, source: 'general.log'})
const state = sections => ({currentCharacter: id, characters: {[id]: {sections}}})
const call = (group, args, snapshot, live, db, options) => {
  const resolved = resolveTool(group, args)
  return callTool(resolved, args, assembleState(snapshot, live, db), now, options).structuredContent
}
const scan = (market, prices) => sec({at: now - 1, market, items: prices.map(([id, price]) => [id, price, 10, 10, price, [[price, 10]]])})

test('flips expose the chosen buy and sell sides and apply the selling house cut and expiry cost', () => {
  const snapshot = {characters: [{id, savedRecipes: {vendor: {21: [120, null, 0], 23: [800, null, 0]}}}]}
  const sections = {ahScan: scan('faction', [[21, 198], [22, 100], [23, 100]]),
    ahScanNeutral: scan('neutral', [[21, 100], [22, 199], [23, 300]])}
  const data = call('economy', {view: 'flips'}, snapshot, state(sections))
  const buyNeutral = data.crossHouse.find(row => row.item === 21)
  const buyFaction = data.crossHouse.find(row => row.item === 22)
  assert.deepEqual([buyNeutral.direction, buyNeutral.buyHouse, buyNeutral.sellHouse, buyNeutral.buyPrice, buyNeutral.sellPrice,
    buyNeutral.saleCutPercent, buyNeutral.saleCutCopper, buyNeutral.profitEach], ['neutral_to_faction', 'neutral', 'faction', 100, 198, 5, 9, 89])
  assert.deepEqual([buyFaction.direction, buyFaction.buyPrice, buyFaction.sellPrice, buyFaction.saleCutCopper, buyFaction.profitEach],
    ['faction_to_neutral', 100, 199, 29, 70])
  assert.deepEqual(buyNeutral.deposit.estimatedCopper, [6, 24, 72])
  assert.deepEqual(buyNeutral.deposit.worstCaseIfExpiresCopper, [14, -4, -52])
  assert.equal(buyFaction.deposit.estimatedCopper, null)
  assert.match(buyFaction.deposit.reason, /Vendor sell price/)
  const vendor = data.buyAtNeutralAndVendor.items.find(row => row.item === 23)
  assert.deepEqual([vendor.buyHouse, vendor.sellHouse, vendor.buyPrice, vendor.sellPrice, vendor.depositCopper], ['neutral', 'vendor', 300, 800, 0])
  assert.match(data.directionNote, /only if.*Never swap/)
})

test('price and listings show deposits by house and duration, including rounding and stack size', () => {
  assert.deepEqual(auctionDeposit(0, 'neutral').estimatedCopper, [1, 1, 1])
  assert.deepEqual(auctionDeposit(13, 'neutral', 2).estimatedCopper, [6, 26, 78])
  assert.deepEqual(auctionDeposit(13, 'faction', 2).worstCaseIfExpiresCopper, [-1, -5, -15])
  const snapshot = {characters: [{id, market: 'fixture'}], markets: {fixture: {21: {copper: 198}}},
    auctionItems: {vendor: {21: [13, null, 0]}}}
  const live = state({ahScan: scan('faction', [[21, 198]]), auctions: sec({houses: {neutral: {at: now, items: [
    {item: 21, quantity: 2, unitBuyout: 199, timeLeft: 3},
  ]}}})})
  const prices = call('economy', {view: 'price', item: '21'}, snapshot, live)
  assert.deepEqual(prices.deposits.faction.estimatedCopper, [1, 2, 7])
  assert.deepEqual(prices.deposits.neutral.estimatedCopper, [3, 13, 39])
  const listings = call('economy', {view: 'listings'}, snapshot, live)
  assert.deepEqual(listings.listings[0].deposit.estimatedCopper, [6, 26, 78])
  assert.match(listings.depositNote, /returned when the auction sells/)
})

test('standing joins QuestieDB vendor spawns by faction and keeps open-world and instance sites distinct', () => {
  const live = state({rep: sec({factions: [{id: 2819, name: '守望者', standing: 5}, {id: 59, name: 'Thorium Brotherhood', standing: 5},
    {id: 529, name: 'Argent Dawn', standing: 5}, {id: 99999, name: 'Fixture Only', standing: 5}]})})
  const db = projectCatalog({as_of: iso(-100), zonesZh: {Winterspring: '冬泉谷'}, npcs: {
    266861: {n: 'Nelanna Keeneye', zn: '测试军需官', at: ['Winterspring', 53, 40]},
    12944: {n: 'Lokhtos Darkbargainer', at: ['Blackrock Depths', null, null]},
  }})
  const standing = call('journal', {view: 'standing', lang: 'zh'}, null, live, db)
  const [watchers, thorium, argent, unmapped] = standing.factions.map(row => row.vendors)
  assert.deepEqual([watchers[0].name, watchers[0].zone, watchers[0].x, watchers[0].y, watchers[0].setting, watchers[0].locationSource],
    ['测试军需官', '冬泉谷', 53, 40, 'open_world', 'QuestieDB'])
  assert.equal(thorium[0].instance, 'Blackrock Depths')
  assert.equal(thorium[0].setting, 'instance')
  assert.equal(thorium[0].x, undefined)
  assert.equal(argent[0].id, 11536)
  assert.equal(unmapped, undefined)
})

test('overview and wealth agree on the newest cash source, including newer zero and absent context', () => {
  const snapshot = projectSnapshot({version: 1, savedUTC: {'fixture-BagBrother': iso(-20)},
    characters: [{id, copper: 169700, context: {}}]})
  const live = state({player: sec({money: 460000}, -5), bags: sec({money: 100}, -30)})
  const get = (group, args, save = snapshot) => call(group, args, save, live)
  const overview = get('character', {view: 'overview'}).characters[0]
  const wealth = get('economy', {view: 'wealth'})
  const compact = get('economy', {view: 'wealth', focus: 'cash'})
  assert.deepEqual([overview.copper, overview.cash_source, overview.cash_as_of], [460000, 'general.log/player', iso(-5)])
  const {card} = call('character_card', {view: 'overview'}, snapshot, live, null, {renderCard: true})
  assert.deepEqual([card.copper, card.cash_source, card.cash_as_of], [460000, 'general.log/player', iso(-5)])
  assert.deepEqual([wealth.cash_copper, wealth.cash_source, wealth.cash_as_of], [460000, 'general.log/player', iso(-5)])
  assert.deepEqual([compact.cash_copper, compact.src, compact.as_of], [460000, 'general.log/player', iso(-5)])
  assert.equal(get('economy', {view: 'wealth'}, null).cash_copper, 460000)
  snapshot.savedUTC['fixture-BagBrother'] = iso(-2)
  snapshot.characters[0].copper = 0
  const saved = get('character', {view: 'overview'}).characters[0]
  assert.deepEqual([saved.copper, saved.cash_source, saved.cash_as_of], [0, 'SavedVariables:BagBrother', iso(-2)])
  snapshot.characters[0].cashSource = 'SavedVariables:ForeverLink identity'
  assert.equal(get('economy', {view: 'wealth'}).cash_copper, 460000)
})
