import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {withPublicMarket} from '../server/public-market-results.mjs'
import {liveQuery} from '../server/live-tools.mjs'
import {dispatchMcp} from '../server/worker.mjs'

const now = Date.parse('2026-12-14T12:00:00Z') / 1000
const day = Math.floor(now / 86400)
const stamp = at => new Date(at * 1000).toISOString()
const capture = data => ({source: 'fixture', eventTime: now - 90, data})
const lot = (item, price, units = 20) => [item, price, units, units, price, [[price, units]]]
const bait = (item, price) => [item, 1, 1, 21, price, [[1, 1], [price, 20]]]
const recipe = (item, mats = [[201, 1]], min = 1) => ({id: item + 500, name: 'Recipe ' + item, item, mats, min, max: min})
const history = (price, units = [80, 60, 40, 20]) =>
  units.map((n, i) => [day - units.length + i + 1, price, price, n])
const outcome = (item, status, quantity, house = 'faction') =>
  ({item, status, quantity, house, at: now - 86400, bidder: 'SyntheticBidder'})
function fixture() {
  const vendor = {101: [0, null, 0], 102: [0, null, 0], 103: [0, null, 0], 201: [1, 95, 0]}
  const char = {id: 'fixture', context: {}}
  const snapshot = {characters: [char], auctionItems: {vendor, itemNames: {101: 'Orchard Tart', 102: 'Berry Bun'}}}
  const faction = [lot(101, 200)], neutral = [], sales = [], nodes = [], recipes = [recipe(101)]
  const sections = {ahScan: capture({market: 'faction', at: now - 120, items: faction}),
    ahScanNeutral: capture({market: 'neutral', at: now - 180, items: neutral}),
    auctionResults: capture({items: sales}), legacy: capture({trees: [{id: 1187, nodes}]})}
  const professions = {Cooking: capture({profession: 'Cooking', recipes})}
  const series = {faction: {101: history(180)}, neutral: {}}
  const live = {currentCharacter: char.id, characters: {fixture: {sections, recipes: professions}},
    priceHistory: {fixture: series}}
  const read = (args = {}) => liveQuery(snapshot, live, 'craft_plan', {lang: 'en', ...args}, now)
  const ranked = () => {
    const block = read().sellRecommendations
    assert.ok(Array.isArray(block?.items), 'unfiltered craft must return sellRecommendations.items')
    return block.items
  }
  return {vendor, snapshot, char, faction, neutral, sales, nodes, sections, recipes, professions, series, live, read, ranked}
}

test('a one-unit bait price changes neither the target price nor the ingredient cost', () => {
  const f = fixture()
  f.recipes[0].mats = [[202, 2], [201, 1]]
  f.faction.splice(0, 1, bait(101, 600), bait(202, 100), lot(201, 500))
  const [row] = f.ranked()
  assert.equal(row.houses.faction.unitPriceCopper, 600)
  assert.equal(row.unitCostCopper, 295)
  assert.ok(row.warnings.includes('bait_listing'))
  assert.ok(row.reagents.find(r => r.item === 202).bait)
  assert.equal(row.reagents.find(r => r.item === 201).source, 'vendor')
  assert.equal(f.read().plans[0].product.auction.copper, 1, 'original observed minimum is preserved')
})

test('a higher neutral price must cover the extra cut and expected deposit losses', () => {
  const f = fixture()
  f.faction[0] = lot(101, 1000)
  f.neutral.push(lot(101, 1100))
  f.series.neutral[101] = history(1100)
  f.vendor[101][0] = 100
  for (const house of ['neutral', 'faction']) f.sales.push(outcome(101, 'sold', 10, house), outcome(101, 'expired', 10, house))
  const [small] = f.ranked()
  assert.equal(small.bestHouse, 'faction')
  assert.equal(small.houses.faction.cutPercent, 5)
  assert.equal(small.houses.neutral.cutPercent, 15)
  assert.ok(small.houses.neutral.expectedDepositLossCopper > small.houses.faction.expectedDepositLossCopper)
  f.neutral[0] = lot(101, 1200)
  assert.equal(f.ranked()[0].bestHouse, 'faction', 'neutral leads after cut alone, loses after deposits')
  f.neutral[0] = lot(101, 1600)
  const [large] = f.ranked()
  assert.equal(large.bestHouse, 'neutral')
  assert.equal(large.netPerUnitCopper, 1360 - large.houses.neutral.expectedDepositLossCopper)
  assert.equal(large.profitPerUnitCopper, large.netPerUnitCopper - large.unitCostCopper)
})

test('only purchased Master Chef ranks add expected single items, including multi-output recipes', () => {
  const f = fixture()
  f.faction[0] = lot(101, 100)
  f.sales.push(outcome(101, 'sold', 8))
  f.nodes.push({id: 110289, rank: 0, max: 5, name: '厨师长'}, {name: 'Gourmand', rank: 3})
  f.sections.legacyChallenges = capture({items: [{completed: true, id: 110289}]})
  assert.equal(f.ranked()[0].profitPerUnitCopper, 0)
  f.nodes[0].rank = 1
  const [row] = f.ranked()
  assert.equal(row.masterChef.chancePercent, 10)
  assert.equal(row.masterChef.as_of, stamp(now - 90))
  assert.equal(row.expectedYield, 1.1)
  assert.ok(row.profitPerDayCopper > 0)
  assert.ok(f.read({item: 101}).plans[0].copper.bestProfitBuyingAll > 0)
  f.recipes[0] = recipe(101, [[201, 1]], 2)
  f.nodes[0] = {name: 'Master Chef', rank: 5, max: 5}
  assert.equal(f.ranked()[0].expectedYield, 2.5)
  f.professions.Alchemy = capture({profession: 'Alchemy', recipes: f.recipes})
  delete f.professions.Cooking
  assert.equal(f.ranked()[0].expectedYield, 2)
})

test('same-house prior 14-day medians exclude today, old observations, future days and other houses', () => {
  const f = fixture()
  f.recipes[0].mats = [[202, 1]]
  f.faction.push(lot(202, 50))
  f.series.faction[202] = history(100)
  f.series.faction[101] = [[day - 15, 500, 500, 100], ...history(100), [day + 1, 800, 800, 1]]
  f.series.faction[101][3][1] = 900
  f.series.neutral[101] = history(1000)
  const [row] = f.ranked()
  assert.equal(row.trend.direction, 'up')
  assert.equal(row.trend.medianCopper, 100)
  assert.equal(row.trend.samples, 3)
  assert.equal(row.reagents[0].trend.direction, 'down')
  assert.equal(row.reagents[0].trend.changePercent, -50)
})

test('new liquid crafts beat higher-margin thin, flooded and previously sold weak products', () => {
  const f = fixture()
  f.recipes.push(recipe(102), recipe(103), recipe(104))
  f.vendor[104] = [0, null, 0]
  f.faction.push(lot(102, 110), lot(103, 500, 1), lot(104, 500, 2000))
  f.sales.push(outcome(102, 'sold', 1), outcome(102, 'expired', 6))
  f.series.faction[103] = history(500, [61, 41, 21, 1])
  f.series.faction[104] = history(500, [2060, 2040, 2020, 2000])
  const rows = f.ranked()
  assert.equal(rows[0].item, 101)
  assert.equal(rows[0].source, 'craft')
  assert.equal(rows[0].liquidity.salesBasis, 'market_drops')
  assert.equal(rows[0].previouslySold, false)
  assert.equal(rows.find(r => r.item === 102).previouslySold, true)
  for (const [item, warning] of [[103, 'thin_market'], [104, 'flooded_market']]) {
    const row = rows.find(r => r.item === item)
    assert.ok(row.warnings.includes(warning))
    assert.ok(row.profitPerUnitCopper > rows[0].profitPerUnitCopper)
    assert.ok(row.profitPerDayCopper < rows[0].profitPerDayCopper)
  }
})

test('stale output and input scans carry their own ages and cannot be actionable', () => {
  const f = fixture()
  f.sections.ahScan.data.at = now - 90000
  const [stale] = f.ranked()
  assert.equal(stale.houses.faction.ageSeconds, 90000)
  assert.equal(stale.houses.faction.as_of, stamp(now - 90000))
  assert.ok(stale.warnings.includes('stale_scan'))
  assert.equal(stale.action, 'verify')
  assert.ok(Number.isFinite(stale.profitPerDayCopper), 'stale rows still rank by daily profit')
  f.neutral.push(lot(101, 300))
  f.series.neutral[101] = history(300)
  f.recipes[0].mats = [[202, 1]]
  f.faction.push(lot(202, 20))
  const [input] = f.ranked()
  assert.equal(input.bestHouse, 'neutral')
  assert.equal(input.reagents[0].ageSeconds, 90000)
  assert.equal(input.action, 'verify')
  assert.ok(input.warnings.includes('stale_scan'))
})

test('missing reagent or turnover evidence stays unknown, with no fabricated returns', () => {
  const f = fixture()
  f.recipes[0].mats = [[202, 1]]
  f.series.faction = {}
  const [row] = f.ranked()
  assert.ok(row.warnings.includes('unpriced_reagent'))
  assert.equal(row.unitCostCopper, null)
  assert.equal(row.profitPerUnitCopper, null)
  assert.equal(row.profitPerDayCopper, null)
  assert.equal(row.action, 'verify')
  f.faction.push(lot(202, 80))
  const [trial] = f.ranked()
  assert.equal(trial.action, 'test_batch')
  assert.equal(trial.liquidity.salesPerDay, null)
})

test('stock excludes bound, expired and COD items, caps sales, and competes with cross-house flips', () => {
  const f = fixture()
  f.recipes.length = 0
  f.sections.bags = capture({items: [[101, 2], [102, 1]]})
  f.sections.bank = capture({items: [[101, 1], [103, 1]]})
  f.sections.mail = capture({mails: [{days: 1, items: [[101, 3]]}, {days: 1, cod: 10, items: [[101, 5]]},
    {days: 0, items: [[101, 6]]}]})
  f.char.context.bindings = {102: {bags: {bound: 1, unbound: 0, unknown: 0}}}
  f.vendor[103][2] = 1
  f.faction.push(lot(102, 500), lot(103, 500), bait(104, 100))
  f.neutral.push(lot(104, 200))
  f.vendor[104] = [1, null, 0]
  f.series.neutral[104] = history(150)
  const rows = f.ranked()
  assert.deepEqual(rows.map(r => r.item).sort(), [101, 104])
  const stock = rows.find(r => r.item === 101), flip = rows.find(r => r.item === 104)
  assert.equal(stock.source, 'own_stock')
  assert.equal(stock.availableUnits, 6)
  assert.ok(stock.liquidity.salesPerDay <= 6)
  assert.deepEqual([flip.source, flip.buyHouse, flip.bestHouse, flip.unitCostCopper], ['flip', 'faction', 'neutral', 100])
})

test('MCP keeps both representations, provenance, first-page bounds and filtered craft behaviour', async () => {
  const f = fixture()
  f.sales.push(outcome(101, 'sold', 3))
  for (let item = 102; item <= 142; item++) {
    f.vendor[item] = [1, null, 0]
    f.faction.push(lot(item, 500))
    f.series.faction[item] = history(400)
    f.recipes.push(recipe(item))
  }
  const response = await dispatchMcp({jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: 'economy', arguments: {view: 'craft'}}}, 'https://fixture.example', {},
  {state: assembleState(f.snapshot, f.live), now})
  const body = await response.text()
  assert.ok(Buffer.byteLength(body) <= 48 * 1024)
  assert.doesNotMatch(body, /SyntheticBidder/)
  const {result} = JSON.parse(body)
  const data = result.structuredContent
  assert.deepEqual(JSON.parse(result.content[0].text), data)
  assert.ok(data.plans.length && data.page.nextOffset === data.plans.length)
  const rows = data.sellRecommendations.items
  assert.ok(rows.length > 0 && rows.length <= 5)
  for (const row of rows) {
    assert.ok(row.src && row.as_of && row.reason && row.liquidity.src && row.liquidity.as_of)
    assert.ok(row.houses.faction.src && row.houses.faction.as_of)
  }
  for (const args of [{offset: 1}, {recipe: 'Recipe 101'}, {item: 101}, {focus: 'cost', item: 101}]) {
    assert.equal(f.read(args).sellRecommendations, undefined)
  }
})

test('a large comparison shrinks by whole rows without hiding a recipe or breaking the wire limit', async () => {
  const f = fixture()
  f.recipes.length = f.faction.length = 0
  const mats = Array.from({length: 6}, (_, i) => [301 + i, 1])
  for (const [item] of mats) {
    f.faction.push(lot(item, 30))
    f.series.faction[item] = history(60)
    f.snapshot.auctionItems.itemNames[item] = 'Synthetic ingredient ' + item
  }
  for (let item = 101; item <= 110; item++) {
    f.vendor[item] = [0, null, 0]
    f.faction.push(lot(item, 500))
    f.neutral.push(lot(item, 800))
    f.series.faction[item] = history(400)
    f.series.neutral[item] = history(600)
    f.recipes.push(recipe(item, mats))
  }
  const response = await dispatchMcp({jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: 'economy', arguments: {view: 'craft'}}}, 'https://fixture.example', {},
  {state: assembleState(f.snapshot, f.live), now})
  const body = await response.text()
  const {result} = JSON.parse(body)
  const data = result.structuredContent
  assert.ok(Buffer.byteLength(body) <= 48 * 1024, 'oversized reply ' + Buffer.byteLength(body))
  assert.ok(data.plans.length && data.plans[0].shoppingList.items.length === mats.length)
  assert.ok(data.sellRecommendations.items.length > 0)
  assert.equal(data.sellRecommendations.items[0].reagents.length, mats.length)
  assert.deepEqual(JSON.parse(result.content[0].text), data)
})

test('a learned intermediate competes with buying it, and known vendor discounts use the purchased rank', () => {
  const f = fixture()
  f.nodes.push({id: 110286, rank: 1, max: 2, name: 'Bartering'})
  f.vendor[201][1] = 100
  f.recipes[0].mats = [[202, 2]]
  f.recipes.push(recipe(202, [[201, 1]], 2))
  f.faction.push(lot(202, 80))
  const row = () => f.ranked().find(r => r.item === 101)
  assert.equal(row().unitCostCopper, 95)
  assert.equal(row().intermediates[0].item, 202)
  f.faction[1] = lot(202, 30)
  assert.equal(row().unitCostCopper, 60)
  assert.equal(row().reagents[0].source, 'auction')
})

test('a fresh house wins over a stale high quote and single-interval flat listings cannot certify a sale', () => {
  const f = fixture()
  f.neutral.push(lot(101, 800))
  f.sections.ahScanNeutral.data.at = now - 50000
  f.series.neutral[101] = history(800)
  const [row] = f.ranked()
  assert.equal(row.bestHouse, 'faction')
  assert.equal(row.houses.neutral.stale, true)
  f.series.faction[101] = history(200, [20, 20])
  f.neutral.length = 0
  const [flat] = f.ranked()
  assert.notEqual(flat.action, 'post')
  assert.equal(flat.liquidity.salesPerDay, 0)
})

test('flat total supply cannot erase actual sales, and repeatable volume respects ingredient depth', () => {
  const f = fixture()
  f.series.faction[101] = history(200, [20, 20, 20])
  f.sales.push(outcome(101, 'sold', 20))
  f.faction.push(lot(202, 40, 6))
  f.recipes[0].mats = [[202, 2]]
  const [row] = f.ranked()
  assert.equal(row.action, 'post')
  assert.equal(row.liquidity.salesBasis, 'own_sales')
  assert.equal(row.liquidity.salesPerDay, 3)
  assert.equal(row.profitPerDayCopper, 330)
})

test('two price snapshots alone do not crowd out a learned recipe with speculative flips', () => {
  const f = fixture()
  f.series.faction = {}
  for (let item = 400; item < 450; item++) {
    f.vendor[item] = [5, null, 0]
    f.faction.push(lot(item, 40))
    f.neutral.push(lot(item, 10000))
  }
  assert.deepEqual(f.ranked().map(row => row.item), [101])
})

test('a saved recipe with Chinese profession and Legacy names uses the manual scan time and expected yield', () => {
  const f = fixture()
  f.nodes.push({name: '厨师长', rank: 2, max: 5})
  f.live.characters.fixture.recipes = {}
  f.char.savedRecipes = {professions: {185: {name: '烹饪', recipes: [recipe(101)], observedAt: now - 600}}}
  f.char.auctionMarket = 'fixture-market'
  f.snapshot.auctionScans = {'fixture-market': {faction: {at: now - 15, prices: {101: lot(101, 150).slice(1)}}}}
  const [row] = f.ranked()
  assert.equal(row.recipe.as_of, stamp(now - 600))
  assert.equal(row.as_of, stamp(now - 15))
  assert.equal(row.expectedYield, 1.2)
  assert.equal(row.masterChef.chancePercent, 20)
})

test('a new product can lead at the neutral house on steady churn without any prior owner sale', () => {
  const f = fixture()
  f.neutral.push(lot(101, 380))
  f.series.neutral[101] = history(350)
  const [row] = f.ranked()
  assert.deepEqual([row.item, row.source, row.bestHouse, row.previouslySold], [101, 'craft', 'neutral', false])
  assert.equal(row.netPerUnitCopper, 322)
  assert.equal(row.profitPerDayCopper, 2270)
  if (process.argv.includes('--example')) console.log(JSON.stringify(row))
})

test('do not recommend a posting whose net is below the immediate vendor sale', () => {
  const f = fixture()
  f.sales.push(outcome(101, 'sold', 6))
  f.sections.prices = capture({prices: [{id: 101, vendor: 195}]})
  const [row] = f.ranked()
  assert.equal(row.action, 'avoid')
  assert.ok(row.warnings.includes('vendor_pays_more'))
  assert.equal(row.vendor.sellCopper, 195)
  assert.equal(row.vendor.as_of, stamp(now - 90))
})

test('the ranking rejects future, house-unknown, reference-only and untradeable offers', () => {
  const f = fixture()
  f.sections.ahScan.data.at = now + 100
  f.sections.ahScanNeutral.data.ref = [[101, 200, 10]]
  f.sections.prices = capture({prices: [{id: 101, min: 350, ageDays: 0}]})
  assert.deepEqual(f.ranked(), [])
  f.sections.ahScan.data.at = now - 60
  f.vendor[101][2] = 1
  assert.deepEqual(f.ranked(), [])
})

const publicLot = (p25, units = 40, removed = 2, low = p25) => [low, p25, p25 + 20, units, 5, removed, false]
function publicHouse(house, current, age = 3600) {
  const observedAt = (now - age) * 1000
  const history = Object.fromEntries(Object.entries(current).map(([id, row]) => [id, {
    hourly: [3, 2, 1, 0].map(hours => [observedAt - hours * 3600000, ...row]), daily: [],
  }]))
  return {house, region: 'eu', selection: 'detected from your scan', mapping: 'reported', label: house,
    observedAt, fetchedAt: observedAt + 1000, current, history}
}

async function publicCraft(f, markets, referencePrices) {
  f.snapshot.region = 'EU'
  f.char.faction = 'Alliance'
  const input = assembleState(f.snapshot, f.live, null, {referencePrices})
  const args = {limit: 1}
  const base = callTool('craft_plan', args, input, now)
  const result = await withPublicMarket(base, 'craft_plan', args, input, null, async request => {
    return markets.map(market => ({...market, ...Object.fromEntries(['current', 'history'].map(field =>
      [field, Object.fromEntries(Object.entries(market[field]).filter(([id]) => request.items.includes(+id)))]))}))
  }, now * 1000)
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
  assert.ok(Buffer.byteLength(JSON.stringify(result)) + 1024 <= 48 * 1024)
  return result.structuredContent
}

test('new public quartiles reverse an old flip, using discounted timed removals at the destination', async () => {
  const f = fixture()
  f.recipes.length = 0
  f.sections.ahScan.data.at = now - 15 * 3600
  f.sections.ahScanNeutral.data.at = now - 20 * 3600
  f.faction[0] = lot(101, 800)
  f.neutral.push(lot(101, 350))
  assert.equal(f.ranked()[0].buyHouse, 'neutral')
  const data = await publicCraft(f, [publicHouse('faction', {101: publicLot(400, 12, 1, 5)}),
    publicHouse('neutral', {101: publicLot(990)})])
  const [row] = data.sellRecommendations.items
  assert.deepEqual([row.source, row.buyHouse, row.bestHouse, row.unitCostCopper], ['flip', 'faction', 'neutral', 400])
  assert.equal(row.action, 'post')
  assert.ok(row.warnings.includes('bait_listing'))
  assert.equal(row.houses.neutral.totalUnits, 40)
  assert.equal(row.houses.neutral.unitPriceCopper, 990)
  assert.equal(row.liquidity.salesBasis, 'public_removals')
  assert.equal(row.liquidity.dropsPerDay, 48)
  assert.equal(row.liquidity.salesPerDay, 3, 'limited to the first quartile on the buy side')
  for (const quote of Object.values(row.houses)) {
    assert.equal(quote.src, 'Blizzard Game Data API')
    assert.equal(quote.ageSeconds, 3600)
    assert.equal(quote.as_of, stamp(now - 3600))
    assert.equal(quote.stale, false)
  }
  assert.equal(data.publicMarket.houses.length, 2)
})

test('houses select independently, a mixed-age flip requires verification, and zero supply invalidates a buy', async () => {
  const f = fixture()
  f.recipes.length = 0
  f.sections.ahScanNeutral.data.at = now - 22 * 3600
  f.neutral.push(lot(101, 800))
  f.series.neutral[101] = history(800)
  const fresh = publicHouse('faction', {101: publicLot(600)})
  const stale = publicHouse('neutral', {101: publicLot(900)}, 5 * 3600)
  const [row] = (await publicCraft(f, [fresh, stale])).sellRecommendations.items
  assert.equal(row.unitCostCopper, 200)
  assert.match(row.houses.faction.src, /full scan/)
  assert.equal(row.houses.neutral.unitPriceCopper, 900)
  assert.equal(row.houses.neutral.stale, true)
  assert.ok(row.warnings.includes('mixed_age'))
  assert.equal(row.action, 'verify')
  assert.ok(row.profitPerDayCopper > 0)
  const gone = publicHouse('neutral', {101: [null, null, null, 0, 0, 12, false]})
  assert.deepEqual((await publicCraft(f, [fresh, gone])).sellRecommendations.items, [])
})

test('first page keeps five recommendations, public prices and a plan across 210 learned recipes', async () => {
  const f = fixture()
  f.live.updatedAt = now - 30
  f.nodes.push({id: 110289, rank: 1})
  f.sections.bags = capture({items: [[301, 1]]})
  f.sections.bank = capture({items: []})
  f.sections.mail = capture({mails: []})
  for (let i = 0; i < 36; i++) f.sections['fixture' + i] = capture({})
  f.sections.ahScan.data.at = f.sections.ahScanNeutral.data.at = now - 7200
  f.recipes.length = f.faction.length = 0
  const mats = [[301, 2], [302, 1]]
  const faction = {}, neutral = {}
  for (let item = 301; item <= 330; item++) {
    f.faction.push(lot(item, 80))
    f.series.faction[item] = history(70)
    faction[item] = publicLot(40)
    f.snapshot.auctionItems.itemNames[item] = 'Synthetic ingredient ' + item
  }
  for (let item = 1001; item <= 1210; item++) {
    f.vendor[item] = [0, null, 0]
    f.faction.push(lot(item, 2000 - item))
    f.neutral.push(lot(item, 2100 - item))
    f.series.faction[item] = history(800)
    f.series.neutral[item] = history(900)
    f.recipes.push(recipe(item, [...mats, [303 + item % 28, 1]]))
    f.snapshot.auctionItems.itemNames[item] = 'Synthetic baked product ' + item
    faction[item] = publicLot(600)
    neutral[item] = publicLot(2 * item - 1200)
  }
  for (const profession of ['Alchemy', 'Tailoring', 'Leatherworking']) {
    f.professions[profession] = capture({profession, recipes: f.recipes.splice(0, 50)})
  }
  const references = Object.fromEntries(Object.keys(faction).map(item => [item, [340, 345, 320, 0.4, 8300]]))
  const data = await publicCraft(f, [publicHouse('faction', faction), publicHouse('neutral', neutral)],
    {region: 'EU', doc: {updatedAt: stamp(now - 3600), items: references}})
  assert.equal(data.counts.recipes, 210)
  assert.equal(data.sellRecommendations.items.length, 5)
  assert.ok(!data.sellRecommendations.truncated)
  assert.ok(data.plans[0].shoppingList.items.length === 3 && data.page.nextOffset === data.plans.length)
  assert.deepEqual(data.sellRecommendations.items.map(row => row.item), [1210, 1209, 1208, 1207, 1206])
  const [top] = data.sellRecommendations.items
  assert.equal(top.unitCostCopper, 145.45)
  assert.equal(top.masterChef.rank, 1)
  assert.equal(data.sellRecommendations.items[1].reagents[0].quoteFromItem, top.item)
  assert.equal(data.sellRecommendations.items[1].reagents[2].unitCopper, 40)
  assert.equal(top.liquidity.salesPerDay, 5.5)
  assert.equal(data.regionReference.source, 'TradeSkillMaster')
  assert.equal(top.reagents[0].ageSeconds, 3600)
  assert.equal(top.reagents[0].src, 'Blizzard Game Data API')
  assert.ok(data.publicMarket.houses.some(h => h.items.some(row => row.item === top.item)))
})

test('unknown and zero public movement stay distinct, and no supply is inferred across sources', async () => {
  const f = fixture()
  f.sections.ahScan.data.at = now - 7200
  f.series.faction[101] = [[day - 1, 170, 170, 200]]
  const single = publicHouse('faction', {101: publicLot(230, 10, 2)})
  single.history[101].hourly = single.history[101].hourly.slice(-1)
  const [unknown] = (await publicCraft(f, [single])).sellRecommendations.items
  assert.equal(unknown.liquidity.salesPerDay, null)
  assert.equal(unknown.action, 'test_batch')
  const zero = publicHouse('faction', {101: publicLot(230, 10, 0)})
  const [flat] = (await publicCraft(f, [zero])).sellRecommendations.items
  assert.equal(flat.liquidity.salesPerDay, 0)
  assert.equal(flat.action, 'avoid')
  const old = publicHouse('faction', {101: publicLot(300)}, 50 * 3600)
  const [local] = (await publicCraft(f, [old])).sellRecommendations.items
  assert.equal(local.houses.faction.unitPriceCopper, 200)
})

test('a more recent full scan with no listing supersedes the old public quote', async () => {
  const f = fixture()
  f.faction.length = 0
  const data = await publicCraft(f, [publicHouse('faction', {101: publicLot(420)})])
  assert.deepEqual(data.sellRecommendations.items, [])
})

test('public removals alone can establish turnover for an observed cross-house item', async () => {
  const f = fixture()
  f.recipes.length = 0
  delete f.series.faction[101]
  f.sections.ahScan.data.at = f.sections.ahScanNeutral.data.at = now - 8000
  f.neutral.push(lot(101, 350))
  const data = await publicCraft(f, [publicHouse('faction', {101: publicLot(200, 160)}),
    publicHouse('neutral', {101: publicLot(350)})])
  const [row] = data.sellRecommendations.items
  assert.equal(row.source, 'flip')
  assert.equal(row.liquidity.salesPerDay, 24)
  assert.equal(row.liquidity.salesBasis, 'public_removals')
})
