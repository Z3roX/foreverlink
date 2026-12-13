import {AUCTION_DAY, AUCTION_HOUR, AUCTION_ITEM_LIMIT, AUCTION_MAX_AGE, AUCTION_STALE, readAuctionText,
  validAuctionItem} from './public-auctions.mjs'
import {USER_AGENT} from './reference-prices.mjs'

const origin = 'https://wuxianwow.com'
export const CN_AUCTION_SOURCE = '无限图鉴 wuxianwow.com'
export const CN_AUCTION_CREDIT = 'Auction data from 无限图鉴 wuxianwow.com'
export const CN_AUCTION_STALE = 36 * AUCTION_HOUR
export const CN_AUCTION_MAX_AGE = 7 * AUCTION_DAY
export const CN_MATCH_ITEMS = 24
const refreshInterval = 6 * AUCTION_HOUR
const rulesets = ['pvp', 'normal', 'rp']
const factions = ['alliance', 'horde']
const beijingDay = now => Math.floor((now + 8 * AUCTION_HOUR) / AUCTION_DAY)
const validCount = value => Number.isSafeInteger(value) && value >= 0
const validPrice = value => Number.isFinite(value) && value > 0 && value <= Number.MAX_SAFE_INTEGER
const houseKey = (ruleset, side) => 'cn/' + ruleset + '/' + side
const keys = factions.flatMap(side => rulesets.map(ruleset => houseKey(ruleset, side)))

export function wuxianAuctionSlot(key) {
  if (!keys.includes(key)) return null
  const [, ruleset, side] = key.split('/')
  const vendor = ruleset + '-' + side
  const label = {pvp: 'PvP', normal: 'Normal', rp: 'RP'}[ruleset] + ' · ' + (side === 'alliance' ? 'Alliance' : 'Horde')
  return {key, vendor, side, label, link: origin + '/ah?h=' + vendor}
}

export function wuxianAuctionDemand(faction) {
  const key = houseKey('pvp', typeof faction === 'string' ? faction.toLowerCase() : '')
  return keys.includes(key) ? [key] : []
}

export async function readWuxianAuction(args, fetchImpl = (...input) => fetch(...input)) {
  const response = await fetchImpl(origin + '/mcp', {method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(4500),
    headers: {'User-Agent': USER_AGENT, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name: 'auction_house', arguments: args}})})
  if (!response.ok) {
    await response.body?.cancel()
    throw Object.assign(Error('Auction data request failed'), {status: response.status})
  }
  const text = await readAuctionText(response, 512 << 10)
  let reply
  if (response.headers.get('Content-Type')?.startsWith('text/event-stream')) {
    for (const event of text.split(/\r?\n\r?\n/)) {
      const data = event.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart())
      if (!data.length) continue
      const message = JSON.parse(data.join('\n'))
      if (message.id === 1) { reply = message; break }
    }
  } else reply = JSON.parse(text)
  const part = reply?.result?.content?.find(part => part.type === 'text')
  if (reply?.jsonrpc !== '2.0' || reply.id !== 1 || reply.error || reply.result?.isError || typeof part?.text !== 'string') {
    throw Error('Invalid auction tool response')
  }
  return JSON.parse(part.text)
}

function collectionTime(value) {
  const m = /^北京时间 (\d{4}-\d\d-\d\d) (\d\d:\d\d)$/.exec(value ?? '')
  if (!m) return null
  const at = Date.parse(m[1] + 'T' + m[2] + ':00+08:00')
  if (!Number.isFinite(at) || new Date(at + 8 * AUCTION_HOUR).toISOString().slice(0, 16) !== m[1] + 'T' + m[2]) return null
  return {day: m[1], collected_at: value, observedAt: at}
}

function snapshotOf(payload, slot, now) {
  if (payload?.outcome !== 'ok' || payload.house?.key !== slot.vendor || typeof payload.reliable !== 'boolean') return null
  const stamp = collectionTime(payload.snapshot?.collected_at)
  if (!stamp || payload.house.day !== stamp.day || payload.snapshot.day !== stamp.day ||
      (payload.snapshot_day && payload.snapshot_day !== stamp.day) || stamp.observedAt > now + 60_000) return null
  return {...stamp, fetchedAt: now, reliable: payload.reliable}
}

function quoteOf(row, item, supply) {
  if (row?.item_id !== item || !validPrice(row?.guidance) || !validPrice(row.min) ||
      !validPrice(row.q1) || !validPrice(row.q3) || !validCount(row.listings) || !validCount(row.quantity)) return null
  return {median: row.guidance, q1: row.q1, q3: row.q3, min: row.min, listings: row.listings, quantity: row.quantity,
    ...(typeof supply === 'number' && Number.isFinite(supply) && supply >= 0 ? {sourceTurnover: {source: CN_AUCTION_SOURCE,
      daysOfSupply: supply, estimated: true}} : {})}
}

const publicSnapshot = stamp => ({day: stamp.day, collected_at: stamp.collected_at})
const inWindow = (stamp, now) => stamp && now - stamp.observedAt <= CN_AUCTION_MAX_AGE

// Used by a single named Durable Object. Reservations, demand and cache writes are synchronous KV operations,
// so concurrent requests share one Beijing-day budget without holding an input gate over vendor I/O.
export class WuxianAuctionCache {
  #cooldown = new Map()

  constructor(kv, fetchAuction = readWuxianAuction, clock = Date.now) {
    this.kv = kv
    this.fetchAuction = fetchAuction
    this.clock = clock
  }

  #meta(key) { return this.kv.get('house:' + key) ?? {good: [], rejected: {}} }

  #mark(key, fields) { this.kv.put('house:' + key, {...this.#meta(key), ...fields}) }

  #recordStamp(key, stamp) {
    const state = this.#meta(key)
    const rejected = Object.fromEntries(Object.entries(state.rejected).filter(([, at]) => this.clock() - at <= CN_AUCTION_MAX_AGE))
    let good = state.good
    if (stamp.reliable) {
      if (rejected[stamp.day] >= stamp.observedAt) return false
      delete rejected[stamp.day]
      const sameDay = good.find(row => row.day === stamp.day)
      if (!sameDay || sameDay.observedAt < stamp.observedAt) {
        good = [stamp, ...good.filter(row => row.day !== stamp.day)].sort((a, b) => b.observedAt - a.observedAt).slice(0, 2)
      }
    } else rejected[stamp.day] = Math.max(rejected[stamp.day] ?? 0, stamp.observedAt)
    const seen = !state.seen || stamp.observedAt >= state.seen.observedAt ? stamp : state.seen
    this.#mark(key, {seen, good, rejected})
    return stamp.reliable
  }

  #good(key, stamp, now) {
    return inWindow(stamp, now) && !(this.#meta(key).rejected[stamp.day] >= stamp.observedAt)
  }

  #itemKey(key, item) { return `quote:${key}:${item}` }

  #records(key, item) { return this.kv.get(this.#itemKey(key, item)) ?? [] }

  #saveItem(key, item, stamp, quote) {
    if (!this.#good(key, stamp, this.clock())) return
    const old = this.#records(key, item)
    const sameDay = old.find(row => row.stamp.day === stamp.day)
    if (sameDay?.stamp.observedAt > stamp.observedAt || (sameDay?.quote?.sourceTurnover &&
        sameDay.stamp.observedAt === stamp.observedAt && !quote?.sourceTurnover)) return
    const next = [{stamp, quote}, ...old.filter(row => row.stamp.day !== stamp.day)]
      .sort((a, b) => b.stamp.observedAt - a.stamp.observedAt).slice(0, 2)
    this.kv.put(this.#itemKey(key, item), next)
  }

  #active(key, now) {
    const {seen} = this.#meta(key)
    return seen?.reliable && this.#good(key, seen, now) ? seen : null
  }

  async #request(lock, permit, work) {
    const now = this.clock()
    const used = this.kv.get('budget')
    const day = beijingDay(now)
    const count = used?.day === day ? used.count : 0
    if (!permit.remaining || count >= 300 || (this.#cooldown.get(lock) ?? 0) > now ||
        (this.kv.get('retryAt') ?? 0) > now) return false
    if (this.#cooldown.size >= 512) for (const [key, expiry] of this.#cooldown) if (expiry <= now) this.#cooldown.delete(key)
    this.#cooldown.set(lock, Infinity)
    permit.remaining--
    this.kv.put('budget', {day, count: count + 1})
    try {
      await work()
      this.#cooldown.delete(lock)
    } catch (error) {
      const retryAt = this.clock() + 15 * 60_000
      this.#cooldown.set(lock, retryAt)
      if (error?.status === 429) this.kv.put('retryAt', retryAt)
    }
    return true
  }

  async #refresh(slot, permit) {
    const now = this.clock()
    if (this.#meta(slot.key).checkedAt > now - refreshInterval) return false
    return this.#request('house:' + slot.key, permit, async () => {
      this.#mark(slot.key, {checkedAt: now})
      const payload = await this.fetchAuction({house: slot.vendor, view: 'prices', limit: 1})
      const stamp = snapshotOf(payload, slot, this.clock())
      if (!stamp || payload.view !== 'prices' || (stamp.reliable && !Array.isArray(payload.results))) return
      if (!this.#recordStamp(slot.key, stamp)) return
      const top = payload.results?.[0]
      if (validAuctionItem(top?.item_id)) {
        const quote = quoteOf(top, top.item_id)
        if (quote) this.#saveItem(slot.key, top.item_id, stamp, quote)
      }
    })
  }

  async #readItem(slot, item, permit) {
    const stamp = this.#active(slot.key, this.clock())
    if (!stamp || this.#records(slot.key, item).some(row => row.stamp.observedAt === stamp.observedAt)) return
    await this.#request(this.#itemKey(slot.key, item), permit, async () => {
      const payload = await this.fetchAuction({house: slot.vendor, view: 'item', item_id: item})
      // The provider omits its reliability flag on this explicit no-data shape.
      if (payload?.outcome === 'no_data' && payload.reason === 'none' && payload.house?.key === slot.vendor &&
          payload.house.day === stamp.day) return this.#saveItem(slot.key, item, stamp, null)
      const updated = snapshotOf(payload, slot, this.clock())
      if (!updated || payload.view !== 'item' || payload.item_id !== item) throw Error('Unrecognized auction item')
      if (!updated.reliable) { this.#recordStamp(slot.key, updated); return }
      const quote = quoteOf(payload.today, item, payload.sell?.days_of_supply)
      if (!quote && payload.today !== null) throw Error('Unrecognized auction price')
      if (this.#recordStamp(slot.key, updated)) this.#saveItem(slot.key, item, updated, quote)
    })
  }

  async #sample(item, houses, permit) {
    await this.#request('sample:' + item, permit, async () => {
      const payload = await this.fetchAuction({house: 'all', view: 'item', item_id: item})
      // This explicit response means the item has never been observed in any house.
      if (payload?.outcome === 'no_data' && payload.reason === 'none') {
        for (const {slot, stamp} of houses) {
          if (!this.#records(slot.key, item).some(row => row.stamp.observedAt === stamp.observedAt)) {
            this.#saveItem(slot.key, item, stamp, null)
          }
        }
        return
      }
      if (payload?.outcome !== 'ok' || payload.view !== 'item' || payload.item_id !== item ||
          !Array.isArray(payload.houses) || !Array.isArray(payload.freshness)) throw Error('Unrecognized auction comparisons')
      for (const {slot, stamp} of houses) {
        const source = payload.freshness.find(row => row.key === slot.vendor)
        const row = payload.houses.find(row => row.house?.key === slot.vendor)
        // The all-houses view has no reliability flag. Use only an independently approved collection.
        if (collectionTime(source?.collected_at)?.observedAt !== stamp.observedAt || row?.house?.day !== stamp.day) continue
        if (this.#records(slot.key, item).some(entry => entry.stamp.observedAt === stamp.observedAt)) continue
        const quote = row.on_sale === true && row.day === stamp.day ? quoteOf({...row, item_id: item}, item) : null
        if (quote || row.on_sale === false) this.#saveItem(slot.key, item, stamp, quote)
      }
    })
  }

  #matchSlots(slot, scan, now) {
    if (!(scan?.at <= now && scan.at > now - AUCTION_STALE)) return []
    const houses = rulesets.map(ruleset => wuxianAuctionSlot(houseKey(ruleset, slot.side)))
    for (const candidate of houses) if (!(this.#meta(candidate.key).probeAt >= scan.at)) this.#mark(candidate.key, {probeAt: scan.at})
    // Wait for metadata on each candidate, then compare the reliable snapshots in the same time window.
    if (houses.some(candidate => !this.#meta(candidate.key).seen)) return []
    return houses.flatMap(candidate => {
      const stamp = this.#active(candidate.key, now)
      return stamp && Math.abs(stamp.observedAt - scan.at) <= AUCTION_STALE ? [{slot: candidate, stamp}] : []
    })
  }

  #sampleRecord(house, item) {
    return this.#records(house.slot.key, item).find(row => row.stamp.observedAt === house.stamp.observedAt)
  }

  async market(key, items, scan) {
    const slot = wuxianAuctionSlot(key)
    if (!slot) return {}
    const now = this.clock()
    this.#mark(key, {demandAt: now})
    const permit = {remaining: 10}
    await this.#refresh(slot, permit)
    const wanted = [...new Set(items.filter(validAuctionItem))].slice(0, AUCTION_ITEM_LIMIT)
    const sample = [...new Set((scan?.ids ?? []).filter(validAuctionItem))].slice(0, CN_MATCH_ITEMS)
    const houses = sample.length >= 15 ? this.#matchSlots(slot, scan, now) : []
    const missing = houses.length >= 2 ? sample.filter(item => houses.some(house => !this.#sampleRecord(house, item))) : []
    const sampleLimit = Math.min(missing.length, 5, wanted.length ? Math.max(0, permit.remaining - 4) : permit.remaining)
    const sampling = missing.slice(0, sampleLimit)
    const direct = houses.some(house => house.slot.key === key) ? wanted.filter(item => !sampling.includes(item)) : wanted
    // Drain requested items and a small set of comparisons concurrently. All reservations share the same cap.
    await Promise.all([
      ...sampling.map(item => this.#sample(item, houses, permit)),
      ...direct.map(item => this.#readItem(slot, item, permit)),
    ])
    const candidates = houses.length >= 2 && sample.every(item => houses.every(house => this.#sampleRecord(house, item)))
      ? houses.map(house => ({key: house.slot.key, observedAt: house.stamp.observedAt,
        prices: sample.flatMap(item => {
          const quote = this.#sampleRecord(house, item)?.quote
          return quote ? [[item, quote.min]] : []
        })})) : null
    return {market: this.cachedMarket(key, wanted), candidates}
  }

  cachedMarket(key, items, now = this.clock()) {
    const slot = wuxianAuctionSlot(key)
    if (!slot) return null
    const current = {}, pendingItems = [], unlistedItems = []
    const latest = this.#meta(key).good.find(stamp => this.#good(key, stamp, now))
    const active = this.#active(key, now)
    for (const item of [...new Set(items.filter(validAuctionItem))].slice(0, AUCTION_ITEM_LIMIT)) {
      const found = this.#records(key, item).find(row => this.#good(key, row.stamp, now))
      if (found?.quote) current[item] = {...found.quote, observedAt: found.stamp.observedAt, fetchedAt: found.stamp.fetchedAt,
        snapshot: publicSnapshot(found.stamp)}
      if (!found || (active && found.stamp.observedAt !== active.observedAt)) pendingItems.push(item)
      else if (!found.quote) unlistedItems.push(item)
    }
    return {...slot, house: 'faction', region: 'cn', current, pendingItems, unlistedItems,
      ...(latest ? {observedAt: latest.observedAt, fetchedAt: latest.fetchedAt, snapshot: publicSnapshot(latest)} : {})}
  }

  selectMarket(key, items) {
    if (!wuxianAuctionSlot(key)) return null
    this.#mark(key, {demandAt: this.clock()})
    return this.cachedMarket(key, items)
  }

  async runCron(now = this.clock()) {
    const today = beijingDay(now)
    if (this.kv.get('pruned') !== today) {
      for (const [key, rows] of this.kv.list({prefix: 'quote:'})) {
        if (rows.every(row => !inWindow(row.stamp, now))) this.kv.delete(key)
      }
      this.kv.put('pruned', today)
    }
    let requested = 0
    const ages = [], permit = {remaining: keys.length}
    for (const key of keys) {
      const {demandAt, probeAt} = this.#meta(key)
      if (!(demandAt > now - AUCTION_MAX_AGE || probeAt > now - AUCTION_STALE)) continue
      if (await this.#refresh(wuxianAuctionSlot(key), permit)) requested++
      const newest = this.#meta(key).good.find(stamp => this.#good(key, stamp, now))
      if (newest) ages.push(Math.max(0, Math.round((now - newest.observedAt) / 60_000)))
    }
    return {requested, cachedHouses: ages.length, oldestAgeMinutes: ages.length ? Math.max(...ages) : null}
  }
}
