// WoW Forever's undocumented Game Data endpoints. Only Normal is used for the URL:
// the ruleset in the path does not filter the house index or identify a listing's ruleset.
export const AUCTION_HOUR = 3600_000
export const AUCTION_DAY = 24 * AUCTION_HOUR
export const AUCTION_STALE = 3 * AUCTION_HOUR
export const AUCTION_MAX_AGE = 48 * AUCTION_HOUR
export const AUCTION_ROW_BYTES = 1_800_000
export const AUCTION_ITEM_LIMIT = 16
// Only the internal sell comparison reads a wider set of cached summaries.
export const SELL_ITEM_LIMIT = 4096
export const AUCTION_MATCH_LIMIT = 96
const minimumOverlap = 15
export const DEFAULT_AUCTION_RULESET = 'normal'
export const PUBLIC_AUCTION_SOURCE = 'Blizzard Game Data API'
export const PUBLIC_AUCTION_CREDIT = 'Auction data from Blizzard Game Data API'
export const publicAuctionTools = new Set(['price', 'price_history', 'craft_plan', 'vendor_flips', 'inventory_lookup'])
const regions = new Set(['us', 'eu', 'kr', 'tw'])
const minimumTimeLeft = new Map([['SHORT', 0], ['MEDIUM', AUCTION_HOUR / 2], ['LONG', 2 * AUCTION_HOUR], ['VERY_LONG', 12 * AUCTION_HOUR]])
const rulesetNames = new Map([['normal', 'normal'], ['pve', 'normal'], ['pvp', 'pvp'], ['hardcore', 'hardcore'],
  ['rp', 'rp'], ['roleplay', 'rp'], ['rp pvp', 'rp-pvp'], ['roleplay pvp', 'rp-pvp']])
// Reported for EU in Blizzard's API discussion #60822. Other hosts use the same
// ID ranges according to the community API notes. Every mapping requires the index name to agree.
const houseSlots = new Map([
  [110, 'pvp/alliance'], [113, 'pvp/horde'], [116, 'pvp/neutral'],
  [111, 'normal/alliance'], [114, 'normal/horde'], [117, 'normal/neutral'],
  [112, 'hardcore/alliance'], [115, 'hardcore/horde'], [118, 'hardcore/neutral'],
  [119, 'rp/alliance'], [120, 'rp/horde'], [121, 'rp/neutral'],
  [123, 'rp-pvp/alliance'], [124, 'rp-pvp/horde'], [125, 'rp-pvp/neutral'],
])
const names = {alliance: 'Alliance', horde: 'Horde', neutral: 'Blackwater (neutral)'}
const rulesets = {normal: 'Normal', pvp: 'PvP', hardcore: 'Hardcore', rp: 'RP', 'rp-pvp': 'RP-PvP'}
const encoder = new TextEncoder()
const validId = n => Number.isSafeInteger(n) && n > 0
export const validAuctionItem = n => validId(n) && n < 1e9
export const hasAuctionCredentials = env => Boolean(env.BLIZZARD_CLIENT_ID && env.BLIZZARD_CLIENT_SECRET)

export async function readAuctionText(response, maxBytes) {
  if (Number(response.headers.get('Content-Length')) > maxBytes) {
    await response.body?.cancel()
    throw Error('Blizzard response too large')
  }
  const reader = response.body?.getReader()
  if (!reader) throw Error('Missing Blizzard response')
  const decoder = new TextDecoder('utf-8', {fatal: true})
  const parts = []
  let size = 0
  try {
    for (;;) {
      const {value, done} = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw Error('Blizzard response too large')
      parts.push(decoder.decode(value, {stream: true}))
    }
    parts.push(decoder.decode())
    return parts.join('')
  } catch {
    await reader.cancel().catch(() => {})
    throw Error('Invalid Blizzard response')
  } finally {
    reader.releaseLock()
  }
}

const readJson = async (response, maxBytes) => JSON.parse(await readAuctionText(response, maxBytes))

export function auctionClient(env, fetchImpl = (...args) => fetch(...args), clock = Date.now) {
  if (!hasAuctionCredentials(env)) return null
  let held
  const token = async () => {
    if (held?.expires > clock()) return held.value
    const response = await fetchImpl('https://oauth.battle.net/token', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(20_000),
      headers: {Authorization: 'Basic ' + btoa(env.BLIZZARD_CLIENT_ID + ':' + env.BLIZZARD_CLIENT_SECRET),
        'Content-Type': 'application/x-www-form-urlencoded'},
      body: 'grant_type=client_credentials',
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Error('Blizzard authentication failed')
    }
    const data = await readJson(response, 16 * 1024)
    if (typeof data?.access_token !== 'string' || !/^[\w.~+\/-]{1,4096}=*$/.test(data.access_token) ||
        !Number.isFinite(data.expires_in) || data.expires_in <= 0) throw Error('Invalid Blizzard token response')
    const lifetime = Math.min(data.expires_in, 86_400) * 1000
    held = {value: data.access_token, expires: clock() + lifetime - Math.min(60_000, lifetime / 10)}
    return held.value
  }
  return {token, invalidate: () => { held = null }}
}

export async function fetchAuctionData(region, access, {houseId = null, modifiedAt = null, commodity = false} = {},
  fetchImpl = (...args) => fetch(...args)) {
  if (!regions.has(region) || (houseId !== null && !validId(houseId))) throw Error('Unknown auction house')
  const path = houseId === null ? '' : String(houseId) + (commodity ? '/commodities' : '')
  const url = `https://${region}.api.blizzard.com/data/wow/ruleset/2/auctions/${path}?namespace=dynamic-forever-${region}&locale=en_US`
  const response = await fetchImpl(url, {redirect: 'manual', signal: AbortSignal.timeout(25_000),
    headers: {Authorization: 'Bearer ' + access, Accept: 'application/json',
      ...(modifiedAt ? {'If-Modified-Since': new Date(modifiedAt).toUTCString()} : {})}})
  if (response.status === 304 && modifiedAt) return {unchanged: true}
  if (!response.ok) {
    await response.body?.cancel()
    return {status: response.status}
  }
  const modified = Date.parse(response.headers.get('Last-Modified'))
  const doc = await readJson(response, houseId === null ? 256 << 10 : 24 << 20)
  return {...(houseId === null ? {doc} : {rows: parseAuctionListings(doc, houseId, commodity)}),
    modifiedAt: Number.isFinite(modified) && modified > 0 ? modified : null}
}

function indexName(value) {
  const raw = typeof value === 'string' ? value : value?.en_US ?? value?.en_GB
  if (typeof raw !== 'string' || raw.length > 120) return null
  const name = raw.toLowerCase().replace(/[^a-z]+/g, ' ').replace(/\bauction house\b/g, ' ').replace(/ +/g, ' ').trim()
  const match = /\b(alliance|horde|blackwater(?: neutral)?|neutral blackwater)\b/.exec(name)
  if (!match) return null
  const rest = (name.slice(0, match.index) + ' ' + name.slice(match.index + match[0].length)).trim()
  const ruleset = rulesetNames.get(rest)
  if (rest && !ruleset) return null
  const side = match[1].includes('blackwater') ? 'neutral' : match[1]
  return {side, ruleset}
}

export function parseAuctionIndex(region, doc) {
  if (!regions.has(region) || !Array.isArray(doc?.auctions) || !doc.auctions.length || doc.auctions.length > 100) {
    throw Error('Invalid Blizzard auction index')
  }
  const ids = new Set()
  const houses = {}
  let recognized = 0
  for (const entry of doc.auctions) {
    if (!validId(entry?.id) || ids.has(entry.id)) throw Error('Invalid Blizzard auction house ID')
    ids.add(entry.id)
    const name = indexName(entry.name)
    if (!name) continue
    recognized++
    const known = houseSlots.get(entry.id)
    if (!known?.endsWith('/' + name.side) || (name.ruleset && known !== name.ruleset + '/' + name.side)) continue
    houses[known] = entry.id
  }
  if (!recognized) throw Error('Unrecognized Blizzard auction house names')
  return houses
}

export function auctionDemand(region, faction) {
  const area = typeof region === 'string' ? region.toLowerCase() : null
  if (!regions.has(area)) return []
  const side = typeof faction === 'string' ? faction.toLowerCase() : null
  const prefix = area + '/' + DEFAULT_AUCTION_RULESET + '/'
  return [...(side === 'alliance' || side === 'horde' ? [prefix + side] : []), prefix + 'neutral']
}

export function auctionSlot(key) {
  const [region, ruleset, side, extra] = typeof key === 'string' ? key.split('/') : []
  if (extra !== undefined || !regions.has(region) || !Object.hasOwn(rulesets, ruleset) || !Object.hasOwn(names, side)) return null
  return {key, region, ruleset, side, house: side === 'neutral' ? 'neutral' : 'faction',
    label: names[side] + ' · ' + rulesets[ruleset], mapping: region === 'eu' ? 'reported' : 'inferred'}
}

export function auctionCandidateKeys(fallback) {
  const slot = auctionSlot(fallback)
  return slot ? [...houseSlots.values()].filter(key => key.endsWith('/' + slot.side)).map(key => slot.region + '/' + key) : []
}

export function auctionScanSample(scan, now) {
  const at = scan?.at * 1000
  if (!(at > 0 && at <= now && now - at < AUCTION_STALE)) return null
  const prices = new Map()
  const add = (item, price) => {
    if (validAuctionItem(item) && Number.isFinite(price) && price > 0) prices.set(item, price)
  }
  for (const [item, row] of Object.entries(scan.prices ?? {})) if (row.length > 2) add(Number(item), row[0])
  for (const [item, price] of scan.items ?? []) add(item, price)
  if (prices.size < minimumOverlap) return null
  const sorted = [...prices].sort(([a], [b]) => a - b)
  const count = Math.min(sorted.length, AUCTION_MATCH_LIMIT)
  return {at, prices: Array.from({length: count}, (_, i) => sorted[Math.floor(i * sorted.length / count)])}
}

export function detectAuctionHouse(scan, candidates) {
  if (candidates.length < 2 || candidates.some(row => !(Math.abs(scan.at - row?.observedAt) <= AUCTION_STALE))) return null
  const own = new Map(scan.prices)
  const ranks = candidates.flatMap(({key, prices}) => {
    const overlaps = prices.filter(([item, price]) => own.has(item) && price > 0)
    if (overlaps.length < minimumOverlap) return []
    const matched = overlaps.filter(([item, price]) => Math.abs(price - own.get(item)) <= own.get(item) * .02).length
    return [{key, share: matched / overlaps.length}]
  }).sort((a, b) => b.share - a.share)
  const [best, next] = ranks
  return best?.share >= .60 && best.share - (next?.share ?? 0) + 1e-12 >= .15 ? best.key : null
}

export function auctionTargets(rows, now) {
  return rows.filter(row => (row.demandAt > now - AUCTION_MAX_AGE ||
    (row.probeAt > now - AUCTION_STALE && !(Math.abs(row.probeAt - row.observedAt) <= AUCTION_STALE))) &&
    (row.retryAt ?? 0) <= now && (row.triedAt ?? 0) <= now - AUCTION_HOUR)
    .sort((a, b) => (a.triedAt ?? 0) - (b.triedAt ?? 0) ||
      (b.demandAt ?? b.probeAt) - (a.demandAt ?? a.probeAt) || a.key.localeCompare(b.key)).slice(0, 8)
}

export function parseAuctionListings(doc, houseId, commodity = false) {
  const matches = doc?.id === houseId
  const validHouse = matches || (commodity && doc && typeof doc === 'object' && !Object.hasOwn(doc, 'id'))
  const emptyHardcore = houseSlots.get(houseId)?.startsWith('hardcore/') && doc?.auctions === undefined &&
    (matches || (commodity && typeof doc?._links?.self?.href === 'string' &&
      doc._links.self.href.split('?')[0].endsWith('/auctions/' + houseId + '/commodities')))
  if (validHouse && emptyHardcore) return new Float64Array(0)
  if (!validHouse || !Array.isArray(doc.auctions) || doc.auctions.length > 160_000) {
    throw Error('Invalid Blizzard auction snapshot')
  }
  const seen = new Set()
  // One feed can be released before parsing the next. Five packed numbers use 40 bytes per listing.
  const rows = new Float64Array(doc.auctions.length * 5)
  for (const [i, row] of doc.auctions.entries()) {
    const {id, item, quantity, unit_price, buyout, bid, time_left} = row ?? {}
    if (!validId(id) || seen.has(id) || !validAuctionItem(item?.id) || !validId(quantity) || quantity > 1e9 ||
        !minimumTimeLeft.has(time_left)) throw Error('Invalid Blizzard auction row')
    const unitPrice = validId(unit_price) ? unit_price : !commodity && validId(buyout) ? buyout / quantity : 0
    if (!unitPrice && (commodity || !validId(bid))) throw Error('Invalid Blizzard auction price')
    seen.add(id)
    const start = i * 5
    rows[start] = id
    rows[start + 1] = item.id
    rows[start + 2] = quantity
    rows[start + 3] = unitPrice
    rows[start + 4] = minimumTimeLeft.get(time_left)
  }
  return rows
}

// The diff cache retains an opaque join key, item, quantity and lower bound on time left.
// The salt is private to a house object. Raw auction IDs and seller fields never reach storage.
async function auctionFingerprint(salt, id) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(salt + ':' + id))
  return btoa(String.fromCharCode(...new Uint8Array(digest, 0, 12)))
}

export async function summarizeAuctions(sources, previous, elapsed, salt) {
  const comparable = elapsed.length === sources.length && elapsed.some(gap => gap > 0) &&
    elapsed.every(gap => gap >= 0 && gap <= 2 * AUCTION_HOUR)
  const items = new Map(), active = new Set(), diffRows = []
  for (const [feed, rows] of sources.entries()) {
    const feedSalt = salt + ':' + feed
    const trackRemovals = comparable && elapsed[feed] > 0
    for (let start = 0; start < rows.length; start += 512 * 5) {
      const end = Math.min(rows.length, start + 512 * 5)
      const fingerprints = []
      for (let at = start; at < end; at += 5) {
        fingerprints.push(trackRemovals || rows[at + 4] ? auctionFingerprint(feedSalt, rows[at]) : null)
      }
      const keys = await Promise.all(fingerprints)
      for (let at = start; at < end; at += 5) {
        const item = rows[at + 1], quantity = rows[at + 2], price = rows[at + 3], expiry = rows[at + 4]
        const key = keys[(at - start) / 5]
        if (trackRemovals) active.add(key)
        if (expiry > 0) diffRows.push([key, item, quantity, expiry, feed])
        if (!items.has(item)) items.set(item, {quantity: 0, count: 0, priced: new Map(), commodity: false})
        const summary = items.get(item)
        summary.quantity += quantity
        summary.count++
        summary.commodity ||= feed === 1
        if (price) summary.priced.set(price, (summary.priced.get(price) ?? 0) + quantity)
      }
    }
  }
  const removed = new Map()
  if (comparable) for (const [key, item, quantity, expiry, feed] of previous) {
    const gap = elapsed[feed]
    if (gap > 0 && expiry > gap && !active.has(key)) {
      const row = removed.get(item) ?? {quantity: 0, commodity: false}
      row.quantity += quantity
      row.commodity ||= feed === 1
      removed.set(item, row)
    }
  }
  const summaries = new Map()
  for (const [item, {quantity, count, priced, commodity}] of items) {
    const prices = [...priced].sort((a, b) => a[0] - b[0])
    const volume = prices.reduce((sum, [, amount]) => sum + amount, 0)
    let cumulative = 0, p25 = null, median = null
    for (const [price, amount] of prices) {
      cumulative += amount
      if (p25 === null && cumulative >= volume / 4) p25 = price
      if (cumulative >= volume / 2) { median = price; break }
    }
    summaries.set(item, [prices[0]?.[0] ?? null, p25, median, quantity, count,
      comparable ? removed.get(item)?.quantity ?? 0 : null, commodity])
  }
  for (const [item, {quantity, commodity}] of removed) {
    if (!summaries.has(item)) summaries.set(item, [null, null, null, 0, 0, quantity, commodity])
  }
  return {items: summaries, diffRows}
}

export function unpackAuctionSummary([minUnitPrice, p25, median, totalQuantity, listingCount, removedQuantity, commodity]) {
  return {minUnitPrice, p25, median, totalQuantity, listingCount, removedQuantity, ...(commodity !== undefined ? {commodity} : {})}
}

// Only normalized numbers, null and ASCII fingerprints enter these rows, so chars equal UTF-8 bytes.
export function packAuctionRows(rows, maxRows) {
  const shards = []
  let chunk = [], size = 2, first, last
  const finish = () => { shards.push({first, last, json: '[' + chunk.join(',') + ']'}) }
  for (const row of rows) {
    const packed = JSON.stringify(row)
    const bytes = packed.length + 1
    if (bytes + 2 > AUCTION_ROW_BYTES) throw Error('Auction row exceeds storage limit')
    if (chunk.length >= maxRows || size + bytes > AUCTION_ROW_BYTES) {
      finish()
      chunk = []
      size = 2
    }
    if (!chunk.length) first = row[0]
    last = row[0]
    chunk.push(packed)
    size += bytes
  }
  if (chunk.length) finish()
  return shards
}
