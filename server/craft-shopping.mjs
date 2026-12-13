// A cash plan uses one inventory and one auction-depth ledger for the entire batch.
// The callers keep their separate, market-valued cost estimates for profit calculations.
const MAX_COMPARISONS = 2048

function prepend(event, next, copper = 0, unpriced = 0) {
  return {event, next, copper: next.copper + copper, unpriced: next.unpriced + unpriced}
}

function cheaper(a, b) {
  return a.unpriced < b.unpriced || a.unpriced === b.unpriced && a.copper < b.copper
}

export function craftShopping({mats, quantity, product, recipe, makes, onlyAt, incomplete, stockIncomplete,
  makers, stock, itemName, recipeName, recipeStamp, book, vendorPrice, vendorStamp, auctionCost, compact}) {
  const owned = new Map(), surplus = new Map(), auctions = new Map()
  const end = {copper: 0, unpriced: 0}
  const memo = new WeakMap(), dependencies = new Map()
  let comparisons = MAX_COMPARISONS, limited = false
  const name = item => itemName(item) ?? null
  const step = (item, via, crafts, produced, stamp, place) =>
    ({item, name: name(item), recipe: via, crafts, produces: produced,
      ...stamp, ...(place ? {onlyAt: place} : {})})
  const use = (ledger, item, change, run) => {
    if (!change) return run()
    const before = ledger.get(item) ?? 0
    ledger.set(item, before + change)
    const result = run()
    ledger.set(item, before)
    return result
  }
  const buys = (item, need) => {
    const price = book[item], vendor = vendorPrice(item)
    const reserved = auctions.get(item) ?? 0
    const combined = auctionCost(price, reserved + need)
    const options = []
    if (vendor > 0) options.push({source: 'vendor', total: vendor * need, stamp: vendorStamp})
    if (combined !== null) options.push({source: 'auction', total: combined - auctionCost(price, reserved),
      stamp: {src: price.source, house: price.house, as_of: price.seen ?? price.day ?? null,
        ...(price.stale ? {stale: true} : {})}})
    return options.sort((a, b) => a.total - b.total)
  }
  const needs = (mats, count, depth, path, next) => mats.reduceRight((tail, [item, need]) =>
    ({item, need: need * count, depth, path, next: tail}), next)

  // Cache a suffix by only the resources it can still use. Disjoint recipe branches
  // then share the same suffix even when their hypothetical purchases differ.
  const reachable = (item, depth) => {
    const key = item + ':' + depth
    if (!dependencies.has(key)) {
      const items = new Set([item])
      if (depth < 4) for (const maker of makers[item] ?? []) {
        for (const [part] of maker.mats) for (const id of reachable(part, depth + 1)) items.add(id)
      }
      dependencies.set(key, items)
    }
    return dependencies.get(key)
  }
  const relevant = task => {
    if (task.relevant) return task.relevant
    const ids = new Set(task.finish ? [task.item] : reachable(task.item, task.depth))
    if (task.next) for (const id of relevant(task.next)) ids.add(id)
    return (task.relevant = ids)
  }

  function solve(task) {
    if (!task) return end
    if (task.finish) return use(surplus, task.item, task.extra, () => prepend(task, solve(task.next)))
    const {item, need, depth, path, next} = task
    const key = [...relevant(task)].map(id => [owned.get(id) || 0, surplus.get(id) || 0, auctions.get(id) || 0].join(',')).join(';')
    const cached = memo.get(task) ?? new Map()
    if (cached.has(key)) return cached.get(key)
    const fromSurplus = Math.min(need, surplus.get(item) ?? 0)
    const fromStock = Math.min(need - fromSurplus, (stock(item).total ?? 0) - (owned.get(item) ?? 0))
    const rest = need - fromSurplus - fromStock
    const recipes = depth < 4 && !path.has(item) ? (makers[item] ?? []).filter(maker => maker.complete) : []
    const result = use(surplus, item, -fromSurplus, () => use(owned, item, fromStock, () => {
      if (!rest && !recipes.length) return solve(next)
      const quotedNeed = rest || need
      const quotes = buys(item, quotedNeed)
      const chooseBuy = quote => {
        const order = {item, need: rest, quote}
        return use(auctions, item, quote?.source === 'auction' ? rest : 0, () =>
          prepend({order}, solve(next), quote?.total ?? 0, quote ? 0 : 1))
      }
      let buy
      if (rest) {
        buy = {quote: quotes[0], result: chooseBuy(quotes[0])}
        if (quotes.length > 1 && compareMore()) {
          const alternate = chooseBuy(quotes[1])
          if (cheaper(alternate, buy.result)) buy = {quote: quotes[1], result: alternate}
        }
      }
      let make
      for (const maker of recipes) {
        if ((buy?.quote || make) && !compareMore()) break
        // A variable-yield recipe may produce only its minimum. Budget enough crafts for that result.
        const crafts = Math.ceil(quotedNeed / maker.x.min)
        const produces = crafts * maker.x.min
        const via = recipeName(maker.x)
        const finish = {finish: step(item, via, crafts, produces, recipeStamp(maker.r), maker.onlyAt),
          item, extra: produces - quotedNeed, next: rest ? next : null}
        const parts = solve(needs(maker.mats, crafts, depth + 1, new Set(path).add(item), finish))
        // Compare the full remaining cart, but quote only the cost of this recipe's inputs.
        let after = parts
        while (after.event !== finish) after = after.next
        const total = parts.unpriced === after.unpriced ? parts.copper - after.copper : null
        const candidate = {via, total, result: parts}
        if (!make || cheaper(parts, make.result)) make = candidate
      }
      const useRecipe = rest && make && cheaper(make.result, buy.result)
      const selected = rest ? (useRecipe ? make.result : buy.result) : solve(next)
      if ((!recipes.length && depth > 0) || (rest && !useRecipe && !buy.quote)) return selected
      const quote = (useRecipe ? quotes[0] : buy?.quote) ?? quotes[0]
      const other = useRecipe ? buy.result : make?.result
      const paidAlternative = Math.min(quote?.total ?? Infinity, make?.total ?? Infinity)
      const pricedComparison = other?.unpriced === 0 && selected.unpriced === 0
      const saving = pricedComparison ? other.copper - selected.copper : null
      const decision = {item, name: name(item), need, fromStock, ...(fromSurplus ? {fromSurplus} : {}),
        buyUnitCopper: quote ? quote.total / quotedNeed : null, ...(quote ? {buySource: quote.source, ...quote.stamp} : {}),
        makeUnitCopper: make?.total == null ? null : make.total / quotedNeed,
        chosen: rest ? (useRecipe ? 'craft' : buy.quote?.source ?? null) : fromStock ? 'stock' : 'craft',
        via: make?.via ?? null, savingCopper: rest ? saving : Number.isFinite(paidAlternative) ? paidAlternative : null}
      return prepend({decision}, selected)
    }))
    const resolved = fromSurplus ? prepend({usedSurplus: {item, quantity: fromSurplus}}, result) : result
    cached.set(key, resolved)
    memo.set(task, cached)
    return resolved
  }

  function compareMore() {
    if (comparisons > 0) {
      comparisons -= 1
      return true
    }
    limited = true
    return false
  }

  const result = solve(needs(mats, quantity, 0, new Set(product > 0 ? [product] : []), null))
  const decisions = [], craftSteps = [], bought = new Map(), leftover = new Map(), unpriced = new Map()
  for (let row = result; row.event; row = row.next) {
    const {decision, finish, order, usedSurplus} = row.event
    if (decision) {
      decisions.push(decision)
    } else if (usedSurplus) {
      leftover.set(usedSurplus.item, (leftover.get(usedSurplus.item) ?? 0) - usedSurplus.quantity)
    } else if (finish) {
      craftSteps.push(finish)
      leftover.set(finish.item, (leftover.get(finish.item) ?? 0) + row.event.extra)
    } else if (order?.quote) {
      const {item, need, quote} = order
      const key = item + ':' + quote.source
      const line = bought.get(key) ?? {item, name: name(item), quantity: 0, totalCopper: 0, source: quote.source, ...quote.stamp}
      line.quantity += need
      line.totalCopper += quote.total
      bought.set(key, line)
    } else if (order) {
      unpriced.set(order.item, (unpriced.get(order.item) ?? 0) + order.need)
    }
  }
  if (!incomplete) craftSteps.push(step(product, recipe, quantity, makes == null ? null : makes * quantity, null, onlyAt))
  const quantities = counts => [...counts].filter(([, quantity]) => quantity > 0)
    .map(([item, quantity]) => ({item, name: name(item), quantity}))
  const items = [...bought.values()]
  const shoppingList = {totalCopper: incomplete || unpriced.size ? null : result.copper, items,
    ...(unpriced.size ? {unpriced: quantities(unpriced)} : {}), ...(stockIncomplete ? {stockIncomplete: true} : {}),
    ...(limited ? {comparisonLimitReached: true} : {})}
  if (compact) return {shoppingList: {...shoppingList, items: items.map(({item, name, quantity, totalCopper, source}) =>
    ({item, name, quantity, totalCopper, source}))}, decisions: decisions.filter(row => row.via).map(row => {
    const {item, name, need, fromStock, fromSurplus, buyUnitCopper, buySource, house, as_of, makeUnitCopper, chosen, via, savingCopper} = row
    return {item, name, need, fromStock, ...(fromSurplus ? {fromSurplus} : {}), buyUnitCopper,
      ...(buySource ? {buySource, ...(house ? {house} : {}), as_of} : {}), makeUnitCopper, chosen, via, savingCopper}
  })}
  return {shoppingList, decisions, craftSteps, leftovers: quantities(leftover)}
}
