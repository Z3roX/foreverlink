import assert from 'node:assert/strict'
import { liveQuery } from '../server/live-tools.mjs'
import { contextQuery } from '../server/context-tools.mjs'
import { projectLive } from '../server/live-schema.mjs'
import { executeTool, resolveTool, tools } from '../server/tool-query.mjs'

const now = Date.UTC(2026, 11, 5, 1) / 1000
const day = Math.floor(now / 86400)
const faction = {at: now - 3601, market: 'faction', items: [[1, 100, 2, 6, 5000, [[100, 2], [150, 4]]]], ref: [[2, 20, 5]]}
const neutral = {at: now - 5, market: 'neutral', items: [[1, 470, 1, 1, 470, [[470, 1]]]], ref: []}
const snap = {characters: [{id: 'fixture-owner', market: 'm', savedRecipes: {itemNamesZh: {1: '矿石'}, itemNames: {1: 'Ore'},
  vendor: {1: [200, null, 0], 2: [200, null, 0], 3: [2000, null, 0]},
  ahScan: {at: now - 4000, prices: {1: [79, 50], 2: [19, 50]}}}}],
  markets: {m: {1: {copper: 450, scanDay: '2026-12-04'}}}, auctionHistory: {m: {1: [[day, 450, null, 5]]}}}
const live = {currentCharacter: 'fixture-owner', characters: {'fixture-owner': {sections: {ahScan: {data: faction}, ahScanNeutral: {data: neutral}},
  recipes: {Engineering: {data: {recipes: [{id: 1, item: 3, name: 'Craft', min: 1, mats: [[1, 3]]}, {id: 2, item: 3, name: 'Reference', min: 1, mats: [[2, 1]]}]}}}}},
  priceHistory: {'fixture-owner': {faction: {1: [[day - 7, 80, 100, 10], [day, 100, 5000, 6]]}, neutral: {1: [[day, 470, 470, 1]]}}}}
const query = (name, args) => liveQuery(snap, live, name, args, now)
const craft = () => query('craft_plan', {recipe: 'Craft'}).plans[0]
const checks = {
  depth() {
    const p = craft()
    assert.equal(p.reagents[0].auction.kind, 'lowest')
    assert.equal(p.reagents[0].auction.copper, 100)
    assert.equal(p.reagents[0].auction.unitsAtLowest, 2)
    assert.equal(p.reagents[0].costForNeed, 350)
    assert.equal(p.copper.allReagentsCost, 350)
    assert.equal(query('craft_plan', {recipe: 'Craft', quantity: 3}).plans[0].reagents[0].costForNeed, null)
  },
  reference() {
    const p = query('craft_plan', {recipe: 'Reference'}).plans[0]
    assert.equal(p.reagents[0].auction.kind, 'reference')
    assert.equal(p.reagents[0].unitCost, null)
    assert.ok(!p.copper)
    assert.ok(!query('vendor_flips', {}).buyAndVendor.items.some(x => x.item === 2))
    const fallback = structuredClone(snap)
    fallback.markets.m[2] = {copper: 21, scanDay: '2026-12-05'}
    const quote = liveQuery(fallback, live, 'craft_plan', {recipe: 'Reference'}, now).plans[0].reagents[0].auction
    assert.deepEqual([quote.kind, quote.house, quote.copper], ['lowest', 'house-unknown', 21])
  },
  history() {
    const h = query('price_history', {item: '矿石'})
    assert.equal(h.item, 1)
    assert.equal(query('price_history', {item: 'Ore'}).item, 1)
    assert.deepEqual(Object.keys(h.series), ['faction', 'neutral', 'house-unknown'])
    assert.deepEqual(h.series.faction.days.map(x => x.lowest), [80, 100])
    assert.equal(h.series.faction.change7dCopper, 20)
    assert.equal(h.series['house-unknown'].days[0].units, 5)
    assert.equal(h.series.neutral.latest.depth[0][0], 470)
    assert.ok(h.warnings.some(w => w.code === 'source_disagreement'))
  },
  guard() {
    assert.deepEqual(craft().warnings.map(w => w.code).sort(), ['insufficient_at_lowest', 'sell_through_unknown', 'source_disagreement', 'stale_price'])
    assert.equal(craft().verdict, 'verify_prices')
    const flip = query('vendor_flips', {}).buyAndVendor.items.find(x => x.item === 1)
    assert.equal(flip.recommendBuy, false)
    assert.ok(flip.warnings.some(w => w.code === 'stale_price'))
    assert.equal(query('vendor_flips', {}).crossHouse[0].recommendBuy, false)
  },
  myAuctions() {
    const own = structuredClone(live)
    const sections = own.characters['fixture-owner'].sections
    sections.auctions = {data: {houses: {faction: {at: now, items: [{item: 1, quantity: 2, unitBuyout: 150, timeLeft: 3}]}}}}
    sections.auctionResults = {data: {items: [
      {item: 1, house: 'faction', status: 'sold', quantity: 2, gross: 300, net: 290, at: now - 100, seenListedAt: now - 1000},
      {item: 1, house: 'faction', status: 'expired', quantity: 4, depositLost: 25, at: now - 50},
      {item: 1, house: 'faction', status: 'cancelled', quantity: 2, at: now - 50},
      {item: 1, house: 'house-unknown', status: 'sold', quantity: 6, net: 2000, at: now},
    ]}}
    const saved = {...snap, characters: [{...snap.characters[0], postingAccount: 'a'}],
      auctionPostings: {a: {1: [[now - 3700, 150, 2]]}}}
    const r = liveQuery(saved, own, 'my_auctions', {lang: 'en'}, now)
    assert.equal(r.listings[0].vsLowestCopper, 50)
    assert.equal(r.recentResults.length, 4)
    const m = r.sellThrough.find(x => x.house === 'faction')
    assert.deepEqual([m.listed, m.sold, m.expired, m.cancelled, m.sellThroughRate], [10, 2, 4, 2, 0.25])
    assert.deepEqual([m.medianTimeToSellSeconds, m.netCopper, m.knownDepositsLostCopper, m.marketUnitsDropped], [3600, 290, 25, 4])
    assert.equal(r.sellThrough.find(x => x.house === 'house-unknown').sellThroughRate, null)
  },
  pendingSales() {
    const own = structuredClone(live)
    const sections = own.characters['fixture-owner'].sections
    const saved = {...snap, characters: [{...snap.characters[0], context: {}}]}
    const iso = t => new Date(t * 1000).toISOString()
    const sale = now - 3700
    const seen = sale + 10
    const observed = {item: 1, name: '矿石', quantity: 2, gross: 1000, house: 'faction', seenAt: seen}
    const listing = {item: 2, name: 'Herb', quantity: 3, buyout: 600, house: 'faction', at: sale - 500}
    sections.auctionPending = {eventTime: seen, source: 'general.log', data: {
      notices: [{item: 1, name: '矿石', at: sale, message: 'PrivateText'}, {name: 'Herb', at: sale + 200}, {name: 'Unpriced', at: sale + 300}],
      owned: [{...observed, bidder: 'PrivateBidder'}, {...observed, seenAt: seen + 60}], lots: [listing],
    }}
    sections.auctionResults = {data: {items: [
      {status: 'sold', item: 1, name: '矿石', house: 'faction', quantity: 2, gross: 1000, net: 970, at: now, deliveredAt: sale - 100},
    ], pendingDeposits: [{item: 1, name: '矿石', quantity: 2, gross: 1000, depositReturned: 20, at: seen + 15}]}}
    const listings = () => liveQuery(saved, own, 'my_auctions', {lang: 'en'}, now)
    const income = () => contextQuery(saved, own, 'income', {id: 'fixture-owner', lang: 'en'}, now)
    const first = listings()
    assert.deepEqual(income().pendingSales, first.pendingSales)
    assert.equal(contextQuery(null, own, 'income', {lang: 'en'}, now).pendingSales.count, 4)
    const projected = projectLive(own)
    assert.doesNotMatch(JSON.stringify(projected), /PrivateText|PrivateBidder/)
    for (const view of ['listings', 'income']) {
      const args = {view, lang: 'en'}
      assert.deepEqual(executeTool(resolveTool('economy', args), args, {snapshot: saved, live: projected}, now).pendingSales, first.pendingSales)
    }
    assert.match(JSON.stringify(tools.find(tool => tool.name === 'economy')), /how much auction gold is on the way/)
    const sales = first.pendingSales
    assert.deepEqual([sales.count, sales.estimatedProceedsCopper, sales.unpricedCount, sales.unknownDepositCount], [4, 2490, 1, 2])
    const priced = sales.items.find(row => row.expectedMailAt === iso(sale + 3600))
    assert.deepEqual([priced.quantity, priced.grossCopper, priced.estimatedProceedsCopper, priced.basis], [2, 1000, 970, 'owned-list amount'])
    const ownedOnly = sales.items.find(row => row.seenAt === iso(seen + 60))
    assert.equal(ownedOnly.expectedMailAt, null)
    assert.equal(ownedOnly.expectedMailBy, iso(seen + 60 + 3600))
    const listed = sales.items.find(row => row.name === 'Herb')
    assert.deepEqual([listed.item, listed.estimatedProceedsCopper, listed.basis, listed.depositReturnedCopper], [2, 570, 'listing price', null])
    assert.equal(first.recentResults.length, 1)
    sections.auctionResults.data.items.push({status: 'sold', item: 1, name: '矿石', house: 'faction', quantity: 2, gross: 1000, net: 970,
      at: now, deliveredAt: sale + 3600})
    assert.equal(listings().pendingSales.count, 3, 'one invoice resolves one sale across both signals')
    assert.equal(listings().recentResults.length, 2)
    assert.equal(income().net_copper, null)
  },
  craftSellThrough() {
    assert.ok(craft().warnings.some(w => w.code === 'sell_through_unknown'))
    const own = structuredClone(live)
    own.characters['fixture-owner'].sections.auctionResults = {data: {items: [
      {item: 3, house: 'faction', status: 'expired', quantity: 3, at: now},
      {item: 3, house: 'faction', status: 'sold', quantity: 1, net: 200, at: now},
    ]}}
    const p = liveQuery(snap, own, 'craft_plan', {recipe: 'Craft'}, now).plans[0]
    assert.equal(p.product.sellThrough.faction.sellThroughRate, 0.25)
    assert.ok(p.warnings.some(w => w.code === 'sell_through_low'))
  },
  turnover() {
    // Synthetic fixture: a fast seller with small margins, a slow pet with a large margin and mostly expiries, a gizmo whose
    // only evidence is units leaving the faction listings, and a gadget with no sales evidence at all.
    const fresh = {at: now - 5, market: 'faction', items: [[21, 200, 50, 50, 200, [[200, 50]]], [22, 50000, 5, 5, 50000, [[50000, 5]]],
      [23, 100000, 5, 5, 100000, [[100000, 5]]], [24, 2000, 20, 20, 2000, [[2000, 20]]]], ref: []}
    const results = [
      ...Array.from({length: 10}, (_, i) => ({item: 21, house: 'faction', status: 'sold', quantity: 30, net: 5700, at: now - (i + 1) * 86400})),
      {item: 22, house: 'faction', status: 'sold', quantity: 1, net: 47500, at: now - 600},
      {item: 22, house: 'faction', status: 'expired', quantity: 3, depositLost: 100, at: now - 900},
    ]
    const tsnap = {characters: [{id: 'fixture-owner', market: 'm', savedRecipes: {itemNames: {21: 'Fast Widget', 22: 'Slow Pet', 23: 'Unknown Gadget', 24: 'Market Gizmo'},
      vendor: {10: [1, 10, 0], 21: [1, null, 0], 22: [1, null, 0], 23: [1, null, 0], 24: [1, null, 0], 25: [5000, null, 0]}}}], markets: {}}
    const tlive = {currentCharacter: 'fixture-owner', characters: {'fixture-owner': {sections: {ahScan: {data: fresh}, auctionResults: {data: {items: results}}},
      recipes: {Engineering: {data: {recipes: [21, 22, 23, 24, 25].map(item => ({id: item, item, name: 'Make ' + item, min: 1, mats: [[10, 1]]}))}}}}},
      priceHistory: {'fixture-owner': {faction: {24: [[day - 4, 2000, 2000, 40], [day, 2000, 2000, 20]]}}}}
    const plans = args => Object.fromEntries(liveQuery(tsnap, tlive, 'craft_plan', {lang: 'en', ...args}, now).plans.map(p => [p.product.item, p]))
    const order = args => liveQuery(tsnap, tlive, 'craft_plan', {lang: 'en', ...args}, now).plans.map(p => p.product.item)
    const out = liveQuery(tsnap, tlive, 'craft_plan', {lang: 'en'}, now)
    assert.equal(out.rankedBy, 'turnover')
    const byItem = plans({})
    // Own sales: 300 units over the 10 days since the first recorded outcome.
    assert.deepEqual([byItem[21].salesPerDay, byItem[21].salesBasis, byItem[21].profitPerUnitCopper, byItem[21].profitPerDayCopper], [30, 'own_sales', 180, 5400])
    assert.equal(byItem[21].product.sellThrough.faction.sellThroughRate, 1)
    assert.deepEqual([byItem[22].salesPerDay, byItem[22].salesBasis, byItem[22].profitPerUnitCopper, byItem[22].profitPerDayCopper], [0.1, 'own_sales', 47490, 4749])
    // Market drops: 20 units left the listings over 4 days, an upper bound on sales.
    assert.deepEqual([byItem[24].salesPerDay, byItem[24].salesBasis, byItem[24].profitPerDayCopper], [5, 'market_drops', 9450])
    // No evidence: unknown stays null and labelled; per-item profit is still shown.
    assert.deepEqual([byItem[23].salesPerDay, byItem[23].salesBasis, byItem[23].profitPerDayCopper, byItem[23].profitPerUnitCopper], [null, 'none', null, 94990])
    // A vendor buys the whole batch at once.
    assert.deepEqual([byItem[25].salesPerDay, byItem[25].salesBasis, byItem[25].profitPerDayCopper], [null, 'vendor_sale', 4990])
    // Turnover: the fast seller first, then evidence-backed profit per day, then the gadget with no evidence despite its margin.
    assert.deepEqual(order({}), [21, 24, 25, 22, 23])
    assert.deepEqual(order({sort: 'turnover'}), [21, 24, 25, 22, 23])
    // The per-craft ranking still works and puts the large margins first after the recommended plan.
    assert.deepEqual(order({sort: 'profit'}), [21, 23, 22, 25, 24])
    assert.equal(liveQuery(tsnap, tlive, 'craft_plan', {sort: 'profit'}, now).rankedBy, 'profit')
    // Cross-house resale rows carry the same estimate for the selling house.
    const both = structuredClone(tlive)
    both.characters['fixture-owner'].sections.ahScanNeutral = {data: {at: now - 5, market: 'neutral', items: [[21, 100, 50, 50, 100, [[100, 50]]], [23, 20000, 5, 5, 20000, [[20000, 5]]]], ref: []}}
    const resale = liveQuery(tsnap, both, 'vendor_flips', {}, now).crossHouse
    assert.deepEqual(resale.map(r => [r.item, r.sell.house, r.salesBasis, r.profitPerDayCopper]), [[21, 'faction', 'own_sales', 2700], [23, 'faction', 'none', null]])
    assert.equal(resale[1].profitEach, 75000)
  },
  postingPrices() {
    const own = structuredClone(live)
    own.characters['fixture-owner'].sections.auctions = {data: {houses: {faction: {at: now, items: [{item: 1, quantity: 2, unitBuyout: 150, timeLeft: 3}]}}}}
    own.characters['fixture-owner'].sections.auctionResults = {data: {items: [
      {item: 2, house: 'neutral', status: 'sold', quantity: 4, gross: 400, net: 340, at: now - 10},
    ]}}
    const saved = {...snap, characters: [{...snap.characters[0], postingAccount: 'a'}],
      auctionPostings: {a: {1: [[now - 9000, 140, 5], [now - 3700, 150, 2], [now - 40 * 86400, 90, 1]], 2: [[now - 7200, 100, 4], [now - 100, 120, 1]]}}}
    const r = liveQuery(saved, own, 'my_auctions', {lang: 'en'}, now)
    // Newest posted item first, newest post first; older than 30 days is left out.
    assert.deepEqual(r.recentPostings.map(x => x.item), [2, 1])
    assert.deepEqual(r.recentPostings[1].posts, [
      {at: new Date((now - 3700) * 1000).toISOString(), unitPrice: 150, units: 2, house: 'faction'},
      {at: new Date((now - 9000) * 1000).toISOString(), unitPrice: 140, units: 5, house: null},
    ])
    assert.equal(r.recentPostings[1].name, 'Ore')
    assert.deepEqual(r.recentPostings[0].posts.map(p => [p.unitPrice, p.house]), [[120, null], [100, 'neutral']])
    assert.deepEqual(r.accountPostingUnits, {1: 7, 2: 5})
  },
}
for (const key of process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(checks)) {
  checks[key]()
  console.log('auction', key, 'passed')
}
