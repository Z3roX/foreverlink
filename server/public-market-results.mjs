import {fullScan, priceBook, recipeSets} from './live-tools.mjs'
import {REFERENCE_CREDIT, REFERENCE_LINK, REFERENCE_SOURCE, referenceLookup} from './reference-prices.mjs'
import {
  AUCTION_HOUR, AUCTION_ITEM_LIMIT, AUCTION_MAX_AGE, AUCTION_STALE, PUBLIC_AUCTION_CREDIT, PUBLIC_AUCTION_SOURCE,
  auctionDemand, auctionScanSample, unpackAuctionSummary, validAuctionItem,
} from './public-auctions.mjs'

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
      : [out.item ?? (/^\d{1,9}$/.test(String(args.item)) ? Number(args.item) : null)]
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
  const next = {...result, structuredContent: {...result.structuredContent, publicMarket: block},
    content: [{...content, text: JSON.stringify({...data, publicMarket: block})}]}
  return encoder.encode(JSON.stringify(next)).byteLength + 1024 <= 48 * 1024 ? next : null
}

export async function withPublicMarket(result, name, args, input, armory, load, now = Date.now()) {
  const char = input.snapshot?.characters?.[0]
  const live = input.live?.characters?.[input.owner]
  const region = input.snapshot?.region || input.live?.region || armory?.link?.region
  const faction = live?.sections?.player?.data?.faction ?? char?.faction ?? armory?.result?.data?.faction
  const keys = auctionDemand(region, faction)
  if (!keys.length) return result

  const items = resultItems(name, args, result.structuredContent, live, char)
  const days = name === 'price_history' ? Math.max(1, Math.min(60, Number.isFinite(args.days) ? Math.floor(args.days) : 14)) : 0
  const scans = Object.fromEntries(['faction', 'neutral'].map(house => [house, fullScan(live, input.snapshot, char, house)]))
  const quotes = await load({keys, items, days, owner: input.owner,
    scans: Object.fromEntries(Object.entries(scans).map(([house, scan]) => [house, auctionScanSample(scan, now)]))})
  const sources = []
  const tsm = referenceLookup(input.referencePrices, now / 1000)
  let tsmUsed = false, historyUsed = false
  for (const market of quotes) {
    if (['faction', 'neutral'].includes(args.house) && args.house !== market.house) continue
    const age = Math.max(0, now - market.observedAt)
    if (!Number.isFinite(age) || age >= AUCTION_MAX_AGE) continue
    const scan = scans[market.house]
    const scanAt = Number.isFinite(scan?.at) && scan.at * 1000 <= now ? scan.at * 1000 : 0
    const book = scanAt < market.observedAt ? priceBook(live, input.snapshot, char, now / 1000, market.house, items) : {}
    const rows = []
    for (const item of items) {
      const summary = market.current[item]
      const history = market.history[item]
      if (!summary && !history) continue
      const ownQuote = book[item]
      const ownAt = Math.max(scanAt, ownQuote?.house === market.house && ownQuote.kind !== 'last_seen' ?
        Date.parse(ownQuote.seen ?? ownQuote.day) || 0 : 0)
      const values = summary ? unpackAuctionSummary(summary) : null
      const soldPerDay = market.region.toUpperCase() === input.referencePrices?.region ? tsm.soldPerDay(item, true) : null
      const daysOfSupply = values && soldPerDay > 0 ? Math.round(values.totalQuantity / soldPerDay * 100) / 100 : null
      tsmUsed ||= daysOfSupply !== null
      historyUsed ||= Boolean(history)
      rows.push({item, ...values,
        preferred: ownAt >= market.observedAt && ownAt <= now ? 'ownScan' : 'publicMarket',
        ...(ownAt > 0 && ownAt <= now ? {ownObservedAt: new Date(ownAt).toISOString()} : {}),
        ...(daysOfSupply !== null ? {daysOfSupply} : {}), ...(history ? {history} : {})})
    }
    if (rows.length) sources.push({house: market.house, label: market.label + ' (' + market.selection + ')',
      mapping: market.mapping, selection: market.selection, region: market.region.toUpperCase(),
      fetchedAt: new Date(market.fetchedAt).toISOString(), as_of: new Date(market.observedAt).toISOString(),
      ageHours: Math.round(age / AUCTION_HOUR * 100) / 100, stale: age >= AUCTION_STALE, items: rows})
  }
  if (!sources.length) return result
  const header = {source: PUBLIC_AUCTION_SOURCE, credit: PUBLIC_AUCTION_CREDIT, estimates: true, note: estimateNote,
    ...(tsmUsed ? {daysOfSupplyReference: {source: REFERENCE_SOURCE, credit: REFERENCE_CREDIT,
      link: REFERENCE_LINK, as_of: tsm.updatedAt}} : {})}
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
