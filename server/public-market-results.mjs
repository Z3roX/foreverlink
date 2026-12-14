import {fullScan, priceBook, recipeSets} from './live-tools.mjs'
import {sellQuery} from './sell-recommendations.mjs'
import {REFERENCE_CREDIT, REFERENCE_LINK, REFERENCE_SOURCE, referenceLookup} from './reference-prices.mjs'
import {
  AUCTION_HOUR, AUCTION_ITEM_LIMIT, AUCTION_MAX_AGE, AUCTION_STALE, PUBLIC_AUCTION_CREDIT, PUBLIC_AUCTION_SOURCE,
  auctionDemand, auctionScanSample, unpackAuctionSummary, validAuctionItem,
} from './public-auctions.mjs'
import {CN_AUCTION_CREDIT, CN_AUCTION_MAX_AGE, CN_AUCTION_SOURCE, CN_AUCTION_STALE, wuxianAuctionDemand,
  wuxianAuctionSlot} from './wuxian-auctions.mjs'

const estimateNote = 'Prefer a newer own scan for the same house. Otherwise cite the public snapshot and its age. ' +
  'Removed quantity is an estimate of listings removed before possible expiry, including cancellations. It bounds sales among those removals. ' +
  'Days of supply uses TradeSkillMaster region-wide daily sales and is an estimate. Prices are buyout copper per unit.'
const historyColumns = ['observedAtMs', 'minUnitPrice', 'p25', 'median', 'totalQuantity', 'listingCount', 'removedQuantity', 'commodity']
const encoder = new TextEncoder()

function resultItems(name, args, out, live, char) {
  if (['ambiguous', 'not_in_forever', 'truncated'].includes(out.status)) return []
  const reagents = row => (row?.reagents ?? []).map(reagent => reagent.item)
  const items = name === 'craft_plan'
    ? (out.plans ?? [out]).flatMap(row => [row.product?.item, ...reagents(row)])
    : name === 'vendor_flips'
      ? [...(out.buyAndVendor?.items ?? []), ...(out.buyAtNeutralAndVendor?.items ?? []), ...(out.crossHouse ?? [])]
        .map(row => row.item).concat((out.craftAndVendor ?? []).flatMap(reagents))
      : [out.item ?? (/^\d{1,9}$/.test(String(args.item)) ? Number(args.item) : null), ...reagents(out.foreverRecipe)]
  // The compact cost result intentionally omits its reagent rows.
  if (name === 'craft_plan' && args.focus === 'cost' && out.product?.item) {
    for (const set of Object.values(recipeSets(live, char))) {
      for (const recipe of set.data.recipes ?? []) {
        if (recipe.item === out.product.item && (recipe.id ?? recipe.spell ?? null) === out.recipeId) {
          items.push(...(recipe.mats ?? []).map(([item]) => item))
        }
      }
    }
  }
  return [...new Set(items.filter(validAuctionItem))].slice(0, AUCTION_ITEM_LIMIT)
}

function addBlock(result, block) {
  const [content] = result.content
  const data = JSON.parse(content.text)
  const recipe = data.foreverRecipe ?? data.plans?.[0] ?? data
  const marketCosts = recipe.forever_verified ? publicRecipeCosts(recipe, block.houses) : []
  if (marketCosts.length) block = {...block, reagentEstimates: marketCosts}
  const next = {...result, structuredContent: {...result.structuredContent, publicMarket: block},
    content: [{...content, text: JSON.stringify({...data, publicMarket: block})}]}
  return encoder.encode(JSON.stringify(next)).byteLength + 1024 <= 48 * 1024 ? next : null
}

function publicRecipeCosts(recipe, houses) {
  if (!recipe.reagents?.length) return []
  return houses.flatMap(house => {
    const byItem = new Map(house.items?.map(row => [row.item, row]))
    const lines = recipe.reagents.map(({item, need, toBuy}) => {
      const quote = byItem.get(item)
      if (!(quote?.median > 0)) return null
      const supply = quote.totalQuantity ?? quote.quantity
      return {item, unitCopper: quote.median, as_of: quote.as_of ?? house.as_of,
        ...((quote.stale ?? house.stale) ? {stale: true} : {}),
        costForNeed: supply >= need ? need * quote.median : null,
        costForMissing: toBuy === 0 ? 0 : toBuy != null && supply >= toBuy ? toBuy * quote.median : null}
    })
    if (!lines.some(Boolean)) return []
    const total = field => lines.every(line => line?.[field] != null) ? lines.reduce((sum, line) => sum + line[field], 0) : null
    return [{house: house.house, label: house.label, basis: 'public median listing estimate',
      reagentCostCopper: total('costForNeed'), missingReagentCostCopper: total('costForMissing'), reagents: lines.filter(Boolean)}]
  })
}

function ownObservation(scanAt, quote, house, observed, now) {
  const own = Math.max(scanAt, quote?.house === house && quote.kind !== 'last_seen' ? Date.parse(quote.seen ?? quote.day) || 0 : 0)
  return {preferred: own >= observed && own <= now ? 'ownScan' : 'publicMarket',
    ...(own > 0 && own <= now ? {ownObservedAt: new Date(own).toISOString()} : {})}
}

function cnFreshness({observedAt, fetchedAt, snapshot}, now) {
  if (!snapshot || !Number.isFinite(observedAt) || now - observedAt > CN_AUCTION_MAX_AGE) return null
  const age = Math.max(0, now - observedAt)
  return {snapshot, fetchedAt: new Date(fetchedAt).toISOString(), as_of: new Date(observedAt).toISOString(),
    ageHours: Math.round(age / AUCTION_HOUR * 100) / 100, stale: age > CN_AUCTION_STALE}
}

async function withWuxianMarket(result, args, input, load, char, live, faction, items, now) {
  const houses = [], keys = wuxianAuctionDemand(faction)
  if (args.house !== 'neutral' && keys.length) {
    const scan = fullScan(live, input.snapshot, char, 'faction')
    const [market] = await load({region: 'cn', keys, items, owner: input.owner,
      scans: {faction: auctionScanSample(scan, now)}}).catch(() => [])
    const slot = market ?? wuxianAuctionSlot(keys[0])
    const selection = market?.selection ?? 'assumed'
    const scanAt = scan?.at > 0 && scan.at * 1000 <= now ? scan.at * 1000 : 0
    const book = scanAt < market?.observedAt ? priceBook(live, input.snapshot, char, now / 1000, 'faction', items) : {}
    const rows = []
    for (const item of items) {
      const row = market?.current?.[item]
      if (!row) continue
      const {observedAt, fetchedAt, snapshot, ...values} = row
      const stamp = cnFreshness(row, now)
      if (stamp) rows.push({item, ...values, ...stamp, ...ownObservation(scanAt, book[item], 'faction', observedAt, now)})
    }
    const pendingItems = market?.pendingItems ?? items
    houses.push({house: 'faction', label: slot.label + ' (' + selection + ')', selection, region: 'CN', link: slot.link,
      ...(market ? cnFreshness(market, now) : {}), items: rows,
      ...(pendingItems.length ? {pendingItems} : {}),
      ...(market?.unlistedItems?.length ? {unlistedItems: market.unlistedItems} : {})})
  }
  if (args.house !== 'faction') {
    houses.push({house: 'neutral', region: 'CN', status: 'unavailable', reason: 'Not available from public source'})
  }
  if (!houses.length) return result
  const header = {source: CN_AUCTION_SOURCE, credit: CN_AUCTION_CREDIT, link: houses[0].link ?? 'https://wuxianwow.com/ah',
    unofficial: true, estimates: true,
    note: 'Daily recorded listings in copper per unit. Median is the source’s quantity-weighted guidance price. Cite the source and collection time. Prefer a newer own scan for the same house.'}
  const complete = addBlock(result, {...header, houses})
  if (complete) return complete
  const bounded = houses.map(house => house.items ? {...house, items: house.items.slice(0, 1)} : house)
  return addBlock(result, {...header, houses: bounded, truncated: true}) ?? result
}

export async function withPublicMarket(result, name, args, input, armory, load, now = Date.now()) {
  const char = input.snapshot?.characters?.[0]
  const live = input.live?.characters?.[input.owner]
  const region = input.snapshot?.region || input.live?.region || armory?.link?.region
  const faction = live?.sections?.player?.data?.faction ?? char?.faction ?? armory?.result?.data?.faction
  let items = resultItems(name, args, result.structuredContent, live, char)
  if (region?.toLowerCase?.() === 'cn') return withWuxianMarket(result, args, input, load, char, live, faction, items, now)
  const keys = auctionDemand(region, faction)
  if (!keys.length) return result

  const days = name === 'price_history' ? Math.max(1, Math.min(60, Number.isFinite(args.days) ? Math.floor(args.days) : 14)) : 0
  const scans = Object.fromEntries(['faction', 'neutral'].map(house => [house, fullScan(live, input.snapshot, char, house)]))
  // Rank every eligible item before selecting the small public display block.
  const query = sellQuery(result)
  const quotes = await load({keys, items: query?.ids ?? items, days, owner: input.owner, market: char?.auctionMarket,
    ...(query ? {sell: true} : {}),
    scans: Object.fromEntries(Object.entries(scans).map(([house, scan]) => [house, auctionScanSample(scan, now)]))})
  const sell = query && quotes.length ? query.rank(quotes, now) : null
  if (sell) items = [...new Set([...sell.items.map(row => row.item), ...items])].slice(0, AUCTION_ITEM_LIMIT)
  const sources = []
  const tsm = referenceLookup(input.referencePrices, now / 1000)
  let tsmUsed = false, historyUsed = false
  for (const market of quotes) {
    if (['faction', 'neutral'].includes(args.house) && args.house !== market.house) continue
    const age = Math.max(0, now - market.observedAt)
    if (!Number.isFinite(age) || market.observedAt > now || age >= AUCTION_MAX_AGE) continue
    const scan = scans[market.house]
    const scanAt = Number.isFinite(scan?.at) && scan.at * 1000 <= now ? scan.at * 1000 : 0
    const book = scanAt < market.observedAt ? priceBook(live, input.snapshot, char, now / 1000, market.house, items) : {}
    const rows = []
    for (const item of items) {
      const summary = market.current[item]
      const history = !sell && market.history?.[item]
      if (!summary && !history) continue
      const values = summary ? unpackAuctionSummary(summary) : null
      const soldPerDay = market.region.toUpperCase() === input.referencePrices?.region ? tsm.soldPerDay(item, true) : null
      const daysOfSupply = values && soldPerDay > 0 ? Math.round(values.totalQuantity / soldPerDay * 100) / 100 : null
      tsmUsed ||= daysOfSupply !== null
      historyUsed ||= Boolean(history)
      rows.push({item, ...values, ...ownObservation(scanAt, book[item], market.house, market.observedAt, now),
        ...(daysOfSupply !== null ? {daysOfSupply} : {}), ...(history ? {history} : {})})
    }
    if (rows.length) sources.push({house: market.house, label: market.label + ' (' + market.selection + ')',
      mapping: market.mapping, selection: market.selection, region: market.region.toUpperCase(),
      fetchedAt: new Date(market.fetchedAt).toISOString(), as_of: new Date(market.observedAt).toISOString(),
      ageHours: Math.round(age / AUCTION_HOUR * 100) / 100, stale: age >= AUCTION_STALE, items: rows})
  }
  if (!sources.length) return sell ? query.render(sell) : result
  const header = {source: PUBLIC_AUCTION_SOURCE, credit: PUBLIC_AUCTION_CREDIT, estimates: true, note: estimateNote,
    ...(tsmUsed ? {daysOfSupplyReference: {source: REFERENCE_SOURCE, credit: REFERENCE_CREDIT,
      link: REFERENCE_LINK, as_of: tsm.updatedAt}} : {})}
  if (sell) return query.render(sell, {...header, houses: sources})
  const enriched = addBlock(result, {...header, ...(historyUsed ? {historyColumns} : {}), houses: sources})
  if (enriched) return enriched
  // Make room without removing original facts or changing the pagination cursor.
  for (const count of [AUCTION_ITEM_LIMIT, 8, 4, 2, 1]) {
    const houses = sources.map(house => ({...house, items: house.items.slice(0, count).map(({history, ...item}) => item)}))
    const bounded = addBlock(result, {...header, houses, truncated: true})
    if (bounded) return bounded
  }
  return result
}
