// Read-only estimates from the character's two saved full scans. Keep the original
// price books intact for the craft plan, shopping list and exact-price reads.
import {auctionDeposit, saleCutPercent} from './auction-deposits.mjs'
import {craftShopping} from './craft-shopping.mjs'

const DAY = 86400
// Players scan by hand a few times a day. Older scans still rank, but need a recheck before posting.
const STALE = 12 * 3600
const houses = ['faction', 'neutral']
const positive = n => Number.isSafeInteger(n) && n > 0
const round = n => Math.round(n * 100) / 100
const iso = t => t > 0 && t < 1e11 ? new Date(t * 1000).toISOString() : null
const dayOf = t => Math.floor(t / DAY)

// Professions tree 1187, node 110289. The rank curve in client 1.60.1.71346
// gives one extra item (even on a multi-item recipe), never a guaranteed craft.
// https://wuxianwow.com/legacy#n110289 and https://foreverdiff.com/legacy/
export function masterChef(legacy) {
  for (const tree of legacy?.data?.trees ?? []) {
    if (tree.id && tree.id !== 1187) continue
    for (const node of tree.nodes ?? []) {
      if (!positive(node.rank) || node.rank > 5) continue
      if (node.id === 110289 || /^(Master Chef|厨师长)$/i.test(node.name) ||
          /cooking recipes.*chance to create an extra result|烹饪配方.*额外生成一份成品/i.test(node.desc)) {
        return {rank: node.rank, chancePercent: 10 * node.rank,
          src: (legacy.source || 'ForeverLink') + '/legacy/Master Chef', as_of: iso(legacy.eventTime)}
      }
    }
  }
  return null
}

// Use the observed lower quartile, dropping an isolated one/two-unit level
// at half the next price or less. Never extrapolate the unobserved tail.
function depthPrice(p, house) {
  if (p?.house !== house || p.kind !== 'lowest' || p.ageSeconds == null || !positive(p.totalUnits)) return null
  const levels = (p.depth?.length ? p.depth : [[p.copper, p.unitsAtLowest]])
    .filter(([price, units]) => positive(price) && positive(units)).sort((a, b) => a[0] - b[0])
  if (!levels.length) return null
  let observed = levels.reduce((sum, [, units]) => sum + units, 0)
  const bait = levels.length > 1 && levels[0][1] <= 2 && observed - levels[0][1] > levels[0][1] &&
    levels[0][0] * 2 <= levels[1][0]
  if (bait) observed -= levels.shift()[1]
  let left = Math.ceil(observed / 4)
  const [copper] = levels.find(([, units]) => (left -= units) <= 0)
  const warnings = []
  if (bait) warnings.push('bait_listing')
  if (p.ageSeconds > STALE) warnings.push('stale_scan')
  if (observed < Math.min(3, p.totalUnits) && !bait) warnings.push('insufficient_depth')
  // Value purchases at least at the robust price, walking dearer levels for larger orders.
  return {...p, copper, depth: levels.map(([price, units]) => [Math.max(copper, price), units]),
    accessible: levels.reduce((sum, [price, units]) => sum + (price <= copper ? units : 0), 0),
    stale: p.ageSeconds > STALE, bait, warnings}
}

// Companion history has one row per UTC day. Compare only with previous days
// at this house. A scan's reference is not an observed historical buyout.
function historyFor(p, rows = []) {
  const day = dayOf(Date.parse(p.seen) / 1000)
  const prior = rows.filter(([d]) => d < day && d >= day - 14).sort((a, b) => a[0] - b[0])
  const prices = prior.filter(([, low]) => positive(low))
  const sorted = prices.map(([, low]) => low).sort((a, b) => a - b)
  const n = sorted.length
  const medianCopper = n ? (sorted[n >> 1] + sorted[(n - 1) >> 1]) / 2 : null
  const changePercent = n ? round((p.copper / medianCopper - 1) * 100) : null
  const trend = {medianCopper, samples: n, changePercent,
    direction: !n ? 'unknown' : changePercent > 0 ? 'up' : changePercent < 0 ? 'down' : 'flat',
    src: p.house + ' daily lows / prior 14 days', as_of: n ? iso(prices.at(-1)[0] * DAY)?.slice(0, 10) : null}
  const units = prior.filter(row => Number.isFinite(row[3]) && row[3] >= 0)
  const removed = units.reduce((sum, row, i) => sum + Math.max(0, row[3] - (units[i + 1]?.[3] ?? p.totalUnits)), 0)
  return {trend, scans: units.length + 1, dropsPerDay: units.length ? removed / (day - units[0][0]) : null}
}

function market(item, p, own, vendorSell, inbox) {
  const {house, totalUnits, copper} = p
  const history = own.live?.priceHistory?.[own.id]?.[house]?.[item]
  const {trend, scans, dropsPerDay} = historyFor(p, history)
  const {sold = 0, expired = 0, cancelled = 0} = own.byHouse[house][item] ?? {}
  const resolved = sold + expired + cancelled
  const salesBasis = resolved ? 'own_sales' : dropsPerDay != null ? 'market_drops' : 'none'
  // Removals include cancellations and expiries. Credit half, with a further
  // discount for fewer than three intervals. No observation means no daily estimate.
  const rate = resolved ? sold / own.observedDays
    : dropsPerDay == null ? null : dropsPerDay * 0.5 * Math.min(1, (scans - 1) / 3)
  const warnings = [...p.warnings]
  const thin = totalUnits < 5 || (!resolved && scans < 2)
  // New listings can replace every sale between two scans. Confirmed owner
  // sales are a floor on movement even when the net change is zero.
  const movement = Math.max(dropsPerDay ?? 0, rate ?? 0)
  const flooded = rate !== null && totalUnits > 14 * movement
  if (thin) warnings.push('thin_market')
  if (flooded) warnings.push('flooded_market')
  const salesPerDay = rate === null ? null : round(rate * (thin ? 0.1 : 1) *
    (flooded ? 14 * movement / totalUnits : 1))
  const liquidity = {salesBasis, salesPerDay, scans, sold, expired, cancelled,
    ...(dropsPerDay != null ? {dropsPerDay: round(dropsPerDay)} : {}),
    src: resolved ? 'ForeverLink/auctionResults + full scan' : 'Full scan + daily units',
    as_of: resolved ? iso(inbox?.eventTime) : p.seen}

  // Expected lost deposits per sale = deposit * failures / successes.
  // Without resolved outcomes use churn / supply as a daily sell-through proxy.
  // With no turnover evidence show a one-relist scenario, never a daily profit.
  const cutPercent = saleCutPercent[house]
  const deposit = auctionDeposit(vendorSell, house)
  const depositCopper = deposit.estimatedCopper?.[deposit.hours.indexOf(24)] ?? null
  const sellThrough = resolved ? sold / resolved : rate == null ? null : Math.min(1, rate / totalUnits)
  const losses = sellThrough > 0 ? (1 - sellThrough) / sellThrough : sellThrough === null ? 1 : null
  const expectedDepositLossCopper = depositCopper == null || losses == null ? null : round(depositCopper * losses)
  if (depositCopper === null) warnings.push('unknown_deposit')
  if (sellThrough === 0) warnings.push('no_turnover')
  const netPerUnitCopper = expectedDepositLossCopper == null ? null :
    round(copper - Math.floor(copper * cutPercent / 100) - expectedDepositLossCopper)
  if (netPerUnitCopper != null && vendorSell > netPerUnitCopper) warnings.push('vendor_pays_more')
  const quote = {unitPriceCopper: copper, totalUnits, cutPercent, depositCopper, expectedDepositLossCopper,
    netPerUnitCopper, salesBasis, salesPerDay, warnings, stale: p.stale, ageSeconds: p.ageSeconds, src: p.source, as_of: p.seen}
  return {house, quote, trend, liquidity}
}

function craftCost(plan, ctx, book) {
  const {facts, makers, itemName, recipeName, discount, auctionCost, own} = ctx
  const {item, perCraft, masterChef, expectedPerCraft: expectedYield = perCraft} = plan.product
  // Price the whole replacement cart, even when stock covers the cash purchase.
  // Reuse the shared-depth solver to compare merchant, AH and learned intermediates.
  const {shoppingList, craftSteps} = craftShopping({
    mats: plan.reagents.filter(r => r.quantityKnown !== false).map(r => [r.item, r.need / plan.quantity]),
    quantity: plan.quantity, product: item, recipe: plan.recipe, makes: perCraft, incomplete: !plan.reagentsComplete,
    makers, stock: () => ({total: 0}), itemName, recipeName, book, auctionCost,
    recipeStamp: r => ({src: r.source, as_of: iso(r.eventTime)}),
    vendorPrice: id => facts[id]?.buy, vendorStamp: {src: 'DungeonsForeverProf vendor catalog', as_of: null}})
  const warnings = new Set()
  if (shoppingList.totalCopper == null) warnings.add('unpriced_reagent')
  if (!expectedYield) warnings.add('unknown_yield')
  if (shoppingList.comparisonLimitReached) warnings.add('craft_comparison_limit')
  let batches = Infinity
  const reagents = shoppingList.items.map(({item, name, quantity, totalCopper, source, src, as_of}) => {
    const line = {item, name, quantity, unitCopper: round(totalCopper / quantity), source, src, as_of}
    if (source === 'vendor') return {...line, ...(discount ? {discount} : {})}
    const p = book[item]
    // The priced cart already fits once. Beyond it, only count whole repeats
    // at the same price, never assume the cheapest supply refills all day.
    batches = Math.min(batches, Math.max(1, Math.floor(p.accessible / quantity)))
    for (const warning of p.warnings) warnings.add(warning)
    return {...line, house: p.house, ageSeconds: p.ageSeconds, stale: p.stale, bait: p.bait,
      trend: historyFor(p, own.live?.priceHistory?.[own.id]?.[p.house]?.[item]).trend}
  })
  const unitCostCopper = shoppingList.totalCopper == null || !expectedYield ? null :
    round(shoppingList.totalCopper / (expectedYield * plan.quantity))
  const intermediates = craftSteps.filter(step => step.item !== item).map(({item, crafts, src, as_of}) => ({item, crafts, src, as_of}))
  return {source: 'craft', unitCostCopper, expectedYield, ...(masterChef ? {masterChef} : {}),
    ...(Number.isFinite(batches) && expectedYield ? {availableUnits: round(batches * expectedYield * plan.quantity)} : {}),
    recipe: {id: plan.recipeId, name: plan.recipe, crafts: plan.quantity, src: plan.recipeSource, as_of: plan.as_of},
    reagents, ...(intermediates.length ? {intermediates} : {}),
    ...(shoppingList.unpriced ? {unpriced: shoppingList.unpriced} : {}), warnings: [...warnings]}
}

function stockCosts(captures, saved, facts) {
  const stock = new Map()
  for (const [location, capture] of Object.entries(captures)) {
    for (const [item, count] of capture?.counts ?? []) {
      const binding = saved?.context?.bindings?.[item]?.[location]
      const units = binding ? Math.min(count, binding.unbound ?? 0) : count
      if (!units) continue
      const row = stock.get(item) ?? {source: 'own_stock', unitCostCopper: facts[item]?.sell ?? null,
        availableUnits: 0, stock: [], warnings: []}
      row.stock.push({location, units, src: capture.meta.src, as_of: capture.meta.as_of})
      row.availableUnits += units
      if (!binding && facts[item]?.bind !== 0) row.warnings.push('check_binding')
      if (capture.uncertain) row.warnings.push('check_mail')
      stock.set(item, row)
    }
  }
  return stock
}

const unsafe = ['stale_scan', 'insufficient_depth', 'check_binding', 'check_mail', 'unknown_deposit',
  'unpriced_reagent', 'unknown_yield', 'craft_comparison_limit']
const priority = {post: 3, test_batch: 2, verify: 1, avoid: 0}
const compare = (a, b) => priority[b.action] - priority[a.action] ||
  (b.profitPerDayCopper ?? -Infinity) - (a.profitPerDayCopper ?? -Infinity) ||
  (b.profitPerUnitCopper ?? -Infinity) - (a.profitPerUnitCopper ?? -Infinity) || a.item - b.item

function candidate(item, cost, market, quotes, previouslySold, name) {
  const {house, quote, trend, liquidity} = market
  const {unitCostCopper, source} = cost
  const {netPerUnitCopper} = quote
  const warnings = [...new Set([...cost.warnings, ...quote.warnings])]
  const profitPerUnitCopper = unitCostCopper == null || netPerUnitCopper == null ? null : round(netPerUnitCopper - unitCostCopper)
  const salesPerDay = liquidity.salesPerDay == null ? null : Math.min(liquidity.salesPerDay, cost.availableUnits ?? Infinity)
  const verify = warnings.some(code => unsafe.includes(code))
  const profitPerDayCopper = salesPerDay == null || profitPerUnitCopper == null ? null : round(salesPerDay * profitPerUnitCopper)
  const action = verify ? 'verify' : !(profitPerUnitCopper > 0) || salesPerDay === 0 || warnings.includes('vendor_pays_more') ? 'avoid'
    : salesPerDay == null ? 'test_batch' : 'post'
  const reason = action === 'verify' ? 'Recheck ' + warnings.filter(code => unsafe.includes(code)).join(', ').replaceAll('_', ' ') + ' before posting.'
    : warnings.includes('vendor_pays_more') ? 'The vendor pays more than the expected auction proceeds.'
    : action === 'avoid' ? 'No positive return with observed turnover and listing costs.'
    : action === 'test_batch' ? 'Try a small batch at ' + house + ' first. Turnover is unknown.'
    : (previouslySold ? 'Recent seller' : 'New idea') + ' at the ' + house + ' house, about ' +
      profitPerDayCopper + ' copper/day after fees based on ' +
      (liquidity.salesBasis === 'own_sales' ? 'your sales.' : 'listing churn.')
  return {item, name, ...cost, bestHouse: house, netPerUnitCopper, profitPerUnitCopper,
    marginPercent: netPerUnitCopper > 0 && profitPerUnitCopper != null ? round(100 * profitPerUnitCopper / netPerUnitCopper) : null,
    trend, liquidity: {...liquidity, salesPerDay}, profitPerDayCopper, previouslySold, action, warnings, reason, houses: quotes,
    src: 'ForeverLink/' + source + ' + ' + house + ' scan', as_of: quote.as_of}
}

export function sellRecommendations(ctx) {
  const {plans, books, facts, captures, saved, own, itemName, inbox} = ctx
  const stock = stockCosts(captures, saved, facts)
  const recipes = new Map(), inputs = {}
  for (const plan of plans) {
    const item = plan.product.item
    if (!positive(item) || plan.onlyAt) continue
    if (!recipes.has(item)) recipes.set(item, [])
    recipes.get(item).push(plan)
    for (const r of plan.reagents) {
      if (r.item in inputs || facts[r.item]?.buy > 0) continue
      inputs[r.item] = depthPrice(books.faction[r.item], 'faction')
    }
  }
  const sold = new Set(own.results.filter(r => r.status === 'sold').map(r => r.item))
  const items = new Set([...stock.keys(), ...recipes.keys()])
  // The existing flips view covers speculative spreads. For this shortlist
  // only consider buying to resell when the destination has turnover evidence.
  const histories = own.live?.priceHistory?.[own.id]
  for (const house of houses) {
    for (const key of [...Object.keys(histories?.[house] ?? {}), ...Object.keys(own.byHouse[house])]) {
      if (books.faction[key] && books.neutral[key]) items.add(Number(key))
    }
  }
  const ranked = []
  for (const item of items) {
    if (facts[item]?.bop || facts[item]?.bind === 4) continue
    const prices = {}, markets = {}, quotes = {}
    for (const house of houses) {
      const p = depthPrice(books[house][item], house)
      if (!p) continue
      prices[house] = p
      markets[house] = market(item, p, own, facts[item]?.sell, inbox)
      quotes[house] = markets[house].quote
    }
    if (!Object.keys(markets).length) continue
    const costs = (recipes.get(item) ?? []).map(plan => craftCost(plan, ctx, inputs))
    if (stock.has(item)) costs.push(stock.get(item))
    if (prices.faction && prices.neutral) {
      for (const buyHouse of houses) {
        const buy = prices[buyHouse], sell = quotes[buyHouse === 'faction' ? 'neutral' : 'faction']
        if (!(sell.salesPerDay > 0 && sell.netPerUnitCopper > buy.copper)) continue
        costs.push({source: 'flip', unitCostCopper: buy.copper, buyHouse, availableUnits: buy.accessible,
          warnings: buy.warnings})
      }
    }
    let best
    for (const cost of costs) for (const market of Object.values(markets)) {
      if (cost.buyHouse === market.house) continue
      const row = candidate(item, cost, market, quotes, sold.has(item), itemName(item) ?? cost.recipe?.name ?? null)
      if (!best || compare(row, best) < 0) best = row
    }
    if (best) {
      best.vendor = {sellCopper: facts[item]?.sell ?? null, src: 'DungeonsForeverProf vendor catalog', as_of: null,
        ...facts[item]?.sellStamp}
      ranked.push(best)
    }
  }
  ranked.sort(compare)
  const shortlist = ranked.slice(0, 5)
  return {src: 'ForeverLink/saved sell estimates', as_of: shortlist.map(row => row.as_of).sort().at(-1) ?? null,
    guidance: 'Prefer these estimates for sell advice. Compare new ideas with sales recorded in the last 30 days. Check prices before posting. An empty list means no eligible products with a priced house scan.',
    basis: 'Copper per unit. Stock gain is over vendoring. Craft cost replaces all inputs. Prices use the lower quartile of captured depth after bait removal. Trends compare prior 14-day daily lows. Scans over 12 hours old still rank but require a price check before posting.',
    turnover: 'Own sales first, otherwise half of daily unit drops discounted for sparse scans, thin supply or over 14 days of supply. Drops include cancellations and expiries. Each sale allows for lost 24h single-unit deposits using failures per sale or churn relative to supply. Unknown turnover assumes one failure for comparison only.',
    items: shortlist}
}
