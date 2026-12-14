// Optional region reference prices from TradeSkillMaster's public data files. A scheduled job downloads each
// region file at most once a day; tools look up single items. The player's own scans always come first.

export const REFERENCE_SOURCE = 'TradeSkillMaster'
export const REFERENCE_CREDIT = 'Pricing data from TradeSkillMaster'
export const REFERENCE_LINK = 'https://tradeskillmaster.com'
export const REFERENCE_NOTE = 'Region-wide TradeSkillMaster market value, not a current listing.'
export const REFERENCE_REGIONS = ['US', 'EU']
export const REFERENCE_OBJECT = 'reference-prices'
export const USER_AGENT = 'ForeverLink (+https://github.com/hubeiqiao/foreverlink)'
export const referenceUrl = region => `https://public-data.tradeskillmaster.com/forever/${region.toLowerCase()}/region/items.csv`

const HOUR = 3600_000
const REFRESH_AFTER = 20 * HOUR // the files change once a day
const RETRY_AFTER = 3 * HOUR // after a failed download
const STALE_AFTER_HOURS = 48
const DROP_AFTER_HOURS = 14 * 24 // a file this old means the source stopped; show nothing
const MAX_CSV_BYTES = 8 << 20
const MAX_STORED_CHARS = 1_800_000 // under the 2 MB Durable Object value limit
const MEMORY_TTL = HOUR
export const MAX_REFERENCES_PER_CALL = 40
export const needsReference = new Set(['price', 'price_history', 'professions', 'craft_plan', 'vendor_flips', 'inventory_lookup'])
const COLUMNS = ['itemId', 'marketValue', 'historical', 'avgSalePrice', 'saleRate', 'soldPerDay', 'updatedAt']

// Same signal as the weekly reset and official news: the uploaded region, else the linked Armory region. US by default.
export const referenceRegion = (...hints) =>
  hints.find(value => typeof value === 'string' && value)?.toUpperCase() === 'EU' ? 'EU' : 'US'

function csvFields(line) {
  const fields = []
  let field = '', quoted = false
  for (let i = 0; i < line.length; i++) {
    const char = line[i]
    if (quoted) {
      if (char !== '"') field += char
      else if (line[i + 1] === '"') { field += '"'; i++ }
      else quoted = false
    } else if (char === '"') quoted = true
    else if (char === ',') { fields.push(field); field = '' }
    else field += char
  }
  fields.push(field)
  return fields
}

const count = value => {
  const n = Number(value)
  return value !== '' && Number.isFinite(n) && n >= 0 ? n : null
}

// itemId -> [marketValue, historical, avgSalePrice, saleRate, soldPerDay] in copper, plus the upstream scan time.
export function parseReferenceCsv(text) {
  if (typeof text !== 'string' || !text) return null
  const lines = text.split(/\r?\n/)
  const header = csvFields(lines[0].replace(/^﻿/, '').trim())
  const at = Object.fromEntries(COLUMNS.map(name => [name, header.indexOf(name)]))
  if (Object.values(at).some(index => index < 0)) return null
  const items = {}
  let updatedAt = null
  for (const line of lines.slice(1)) {
    if (!line.trim()) continue
    const row = csvFields(line)
    const id = row[at.itemId]
    if (!/^\d{1,9}$/.test(id ?? '')) continue
    const values = ['marketValue', 'historical', 'avgSalePrice', 'saleRate', 'soldPerDay'].map(name => count(row[at[name]]))
    if (values.slice(0, 3).every(v => v === null || v === 0)) continue
    items[id] = values.map((v, i) => v === null ? null : i < 3 ? Math.round(v) : Math.round(v * 1000) / 1000)
    const time = Date.parse(row[at.updatedAt])
    if (Number.isFinite(time) && (updatedAt === null || time > Date.parse(updatedAt))) updatedAt = new Date(time).toISOString()
  }
  return updatedAt && Object.keys(items).length ? {updatedAt, items} : null
}

// Downloads each region file at most once per daily update. store: {meta(region), save(region, doc, meta), mark(region, meta)}.
// Failures are logged and ignored; the previous copy stays in use.
export async function refreshReferencePrices({store, fetchImpl = (...args) => fetch(...args), now = Date.now(),
  regions = REFERENCE_REGIONS, log = (...args) => console.warn(...args)}) {
  const outcome = {}
  for (const region of regions) {
    try {
      const meta = await store.meta(region) ?? {}
      const wait = meta.ok === false ? RETRY_AFTER : REFRESH_AFTER
      if (Number.isFinite(meta.checkedAt) && now - meta.checkedAt < wait) { outcome[region] = 'fresh'; continue }
      let doc = null
      try {
        const response = await fetchImpl(referenceUrl(region), {headers: {'User-Agent': USER_AGENT, Accept: 'text/csv'}})
        if (!response.ok) throw Error('HTTP ' + response.status)
        if (Number(response.headers.get('Content-Length')) > MAX_CSV_BYTES) throw Error('file too large')
        const text = await response.text()
        if (text.length > MAX_CSV_BYTES) throw Error('file too large')
        doc = parseReferenceCsv(text)
        if (!doc) throw Error('unexpected file format')
      } catch (error) {
        log(`Reference prices ${region}: download failed (${error?.message ?? error})`)
        await store.mark(region, {...meta, checkedAt: now, ok: false})
        outcome[region] = 'failed'
        continue
      }
      const next = {checkedAt: now, ok: true, updatedAt: doc.updatedAt}
      if (doc.updatedAt === meta.updatedAt) {
        await store.mark(region, next)
        outcome[region] = 'unchanged'
        continue
      }
      const json = JSON.stringify({...doc, region, fetchedAt: new Date(now).toISOString()})
      if (json.length > MAX_STORED_CHARS) {
        log(`Reference prices ${region}: file too large to store`)
        await store.mark(region, {...meta, checkedAt: now, ok: false})
        outcome[region] = 'failed'
        continue
      }
      await store.save(region, json, next)
      outcome[region] = 'stored'
    } catch (error) {
      log(`Reference prices ${region}: ${error?.message ?? error}`)
      outcome[region] = 'failed'
    }
  }
  return outcome
}

// One parsed copy per region per isolate, re-read from storage at most once an hour.
const memory = new Map()
export async function cachedReference(region, load, now = Date.now()) {
  const held = memory.get(region)
  if (held && now - held.at < MEMORY_TTL) return held.doc
  let doc = held?.doc ?? null
  try {
    const raw = await load(region)
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
    doc = parsed?.items && parsed.updatedAt ? parsed : null
  } catch {
    // Keep the copy already in memory, if any.
  }
  memory.set(region, {at: now, doc})
  return doc
}
export const clearReferenceCache = () => memory.clear()

const fresh = quote => quote && quote.kind !== 'last_seen' && quote.current !== false && quote.stale !== true

// Per call: single-item lookups, capped so no answer lists a large share of the table.
export function referenceLookup(source, now = Date.now() / 1000, limit = MAX_REFERENCES_PER_CALL) {
  const doc = source?.doc
  const updated = Date.parse(doc?.updatedAt)
  const ageHours = Number.isFinite(updated) ? Math.max(0, Math.round((now * 1000 - updated) / HOUR * 10) / 10) : null
  const usable = Boolean(doc?.items) && ageHours !== null && ageHours <= DROP_AFTER_HOURS
  const region = referenceRegion(source?.region)
  const shown = new Set()
  const row = item => {
    const key = String(item)
    if (!usable || !/^\d{1,9}$/.test(key) || !Object.hasOwn(doc.items, key)) return null
    if (!shown.has(key)) {
      if (shown.size >= limit) return null
      shown.add(key)
    }
    const [marketValue, historical, avgSalePrice, saleRate, soldPerDay] = doc.items[key]
    return {marketValue, historical, avgSalePrice, saleRate, soldPerDay}
  }
  const header = () => ({source: REFERENCE_SOURCE, region, updatedAt: doc.updatedAt, as_of: doc.updatedAt, ageHours,
    ...(ageHours > STALE_AFTER_HOURS ? {stale: true} : {}), credit: REFERENCE_CREDIT, link: REFERENCE_LINK})
  return {
    get used() { return shown.size > 0 },
    get updatedAt() { return usable ? doc.updatedAt : null },
    // Full object for one item, beside the player's own quote(s).
    full(item, quotes = []) {
      const values = row(item)
      if (!values) return null
      const note = [quotes].flat().some(fresh) ? {} : {note: REFERENCE_NOTE}
      return {...header(), ...values, ...note}
    },
    // Compact line for reagent lists; the response carries one summary with the credit.
    line(item, quote) {
      const values = row(item)
      if (!values) return null
      const {historical, ...rest} = values
      return {source: REFERENCE_SOURCE, ...rest, ...(fresh(quote) ? {} : {note: REFERENCE_NOTE})}
    },
    // Region-wide units sold per day, for turnover estimates. peek reads it for ranking without counting it as shown;
    // anything returned to the player must be read without peek so it counts toward the per-call cap.
    soldPerDay(item, peek = false) {
      if (peek) {
        const key = String(item)
        return usable && /^\d{1,9}$/.test(key) && Object.hasOwn(doc.items, key) ? doc.items[key][4] ?? null : null
      }
      return row(item)?.soldPerDay ?? null
    },
    summary() {
      return shown.size ? {...header(), items: shown.size,
        about: 'Region-wide TradeSkillMaster market values for comparison. They are not current listings and are never used in costs or profit. Craft plans cap the region_reference fallback at 3 units per day per seller when local evidence is missing. Sell recommendations exclude region rates.'} : null
    },
  }
}
