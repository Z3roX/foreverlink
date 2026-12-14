import {DurableObject} from 'cloudflare:workers'
import {
  AUCTION_DAY, AUCTION_HOUR, AUCTION_ITEM_LIMIT, AUCTION_MATCH_LIMIT, AUCTION_MAX_AGE, AUCTION_STALE, SELL_ITEM_LIMIT,
  auctionCandidateKeys, auctionClient, auctionSlot, auctionTargets,
  fetchAuctionData, hasAuctionCredentials, packAuctionRows, parseAuctionIndex,
  summarizeAuctions, validAuctionItem,
} from '../server/public-auctions.mjs'
import {WuxianAuctionCache} from '../server/wuxian-auctions.mjs'
import {WuxianRecipeCache} from '../server/wuxian-recipes.mjs'

const indexInterval = AUCTION_DAY
const historyHours = 24
const indexKey = region => 'market-index:' + region
const emptyRun = () => ({attempted: 0, refreshed: 0, unchanged: 0, failed: 0, unmapped: 0,
  oldestAgeMinutes: null, newestAgeMinutes: null})
export const cnAuctionsEnabled = env => env.CLOUD_ENABLED === '1' && Boolean(env.PUBLIC_AUCTIONS)
export const publicAuctionsEnabled = env => cnAuctionsEnabled(env) && hasAuctionCredentials(env)
export const auctionCoordinator = env => env.PUBLIC_AUCTIONS.get(env.PUBLIC_AUCTIONS.idFromName('demand'))
export const cnAuctionCoordinator = env => env.PUBLIC_AUCTIONS.get(env.PUBLIC_AUCTIONS.idFromName('wuxian-auctions'))

// One coordinator holds only shared demand and discovery state. Each region/house has an independent
// object so reading or refreshing one large house does not read another's history.
export class PublicAuctionMarket extends DurableObject {
  #client
  #cron
  #cn
  #recipes

  #wuxian() { return this.#cn ??= new WuxianAuctionCache(this.ctx.storage.kv) }

  foreverRecipe(request) {
    this.#recipes ??= new WuxianRecipeCache(this.ctx.storage.kv)
    return this.#recipes.resolve(request)
  }

  cnMarket(key, items, scan) {
    return cnAuctionsEnabled(this.env) ? this.#wuxian().market(key, items, scan) : null
  }

  cnCachedMarket(key, items, selected = false) {
    if (!cnAuctionsEnabled(this.env)) return null
    const provider = this.#wuxian()
    return selected ? provider.selectMarket(key, items) : provider.cachedMarket(key, items)
  }

  runCnCron(now = Date.now()) {
    return cnAuctionsEnabled(this.env) ? this.#wuxian().runCron(now) : null
  }

  #house(region, id) {
    const binding = this.env.PUBLIC_AUCTIONS
    return binding.get(binding.idFromName(`house:${region}:${id}`))
  }

  async market(keys, items, days, sell = false) {
    if (!publicAuctionsEnabled(this.env)) return []
    const {kv} = this.ctx.storage
    const now = Date.now()
    const reads = []
    for (const key of new Set(keys.slice(0, 2))) {
      const slot = auctionSlot(key)
      if (!slot) continue
      const stored = 'd:' + key
      const old = kv.get(stored)
      const mapping = kv.get(indexKey(slot.region))?.houses
      const id = mapping?.[slot.ruleset + '/' + slot.side] ?? null
      if (!old || old.id !== id || old.demandAt !== now) kv.put(stored, {...old, demandAt: now, id})
      if (id && items.length) reads.push(this.#house(slot.region, id).quotes(items, days, now, sell)
        .then(quotes => quotes && {...slot, ...quotes}))
    }
    return (await Promise.allSettled(reads)).flatMap(row => row.status === 'fulfilled' && row.value ? [row.value] : [])
  }

  async candidates(fallback, items, at) {
    const now = Date.now()
    const slot = auctionSlot(fallback)
    if (!slot || !publicAuctionsEnabled(this.env) || !(at <= now && at > now - AUCTION_STALE)) return null
    const {kv} = this.ctx.storage
    const mapping = kv.get(indexKey(slot.region))?.houses
    const probes = []
    for (const key of auctionCandidateKeys(fallback)) {
      const id = mapping?.[key.slice(slot.region.length + 1)]
      if (mapping && !id) continue
      const name = 'd:' + key
      const old = kv.get(name)
      // Probe each candidate for this scan window. Only the selected house gets ongoing demand.
      if (!(old?.probeAt >= at)) kv.put(name, {...old, probeAt: at})
      if (id) probes.push(this.#house(slot.region, id).sample(items, at).then(row => row && {...row, key}))
    }
    if (!mapping) return null
    const results = await Promise.allSettled(probes)
    return results.every(row => row.status === 'fulfilled' && row.value) ? results.map(row => row.value) : null
  }

  runCron(now = Date.now()) {
    if (!publicAuctionsEnabled(this.env)) return emptyRun()
    if (this.#cron) return emptyRun()
    this.#cron = this.#refreshDemand(now).finally(() => { this.#cron = undefined })
    return this.#cron
  }

  async #refreshDemand(now) {
    const {kv} = this.ctx.storage
    const demand = []
    for (const [name, row] of kv.list({prefix: 'd:'})) {
      if (!(row.demandAt > now - AUCTION_MAX_AGE || row.probeAt > now - AUCTION_STALE)) kv.delete(name)
      else demand.push({...row, key: name.slice(2)})
    }
    const metrics = emptyRun()
    const selected = auctionTargets(demand, now)
    if (!selected.length) return metrics

    this.#client ??= auctionClient(this.env)
    let access
    const indexes = new Map(), seen = new Set(), ages = []
    for (const row of selected) {
      const slot = auctionSlot(row.key)
      if (!slot) continue
      const name = 'd:' + row.key
      const record = updates => kv.put(name, {...row, ...kv.get(name), ...updates, triedAt: now})
      let id = row.id
      try {
        if (!indexes.has(slot.region)) {
          const index = indexKey(slot.region)
          const cached = kv.get(index)
          if (cached?.at > now - indexInterval) indexes.set(slot.region, cached.houses)
          else {
            // One index fetch per region per run, even when it fails.
            indexes.set(slot.region, null)
            access ??= await this.#client.token()
            const result = await fetchAuctionData(slot.region, access)
            if (result.status === 401) { this.#client.invalidate(); access = undefined }
            const houses = parseAuctionIndex(slot.region, result.doc)
            kv.put(index, {at: now, houses})
            indexes.set(slot.region, houses)
          }
        }
        const index = indexes.get(slot.region)
        if (!index) throw Error('Auction index unavailable')
        id = index[slot.ruleset + '/' + slot.side] ?? null
        if (!id) {
          metrics.unmapped++
          record({id, failures: 0, retryAt: now + indexInterval})
          continue
        }
        const house = slot.region + '/' + id
        if (seen.has(house)) continue
        seen.add(house)
        access ??= await this.#client.token()
        metrics.attempted++
        const outcome = await this.#house(slot.region, id).refresh(slot.region, id, access)
        if (outcome.status === 401) { this.#client.invalidate(); access = undefined }
        if (Number.isFinite(outcome.ageMinutes)) ages.push(outcome.ageMinutes)
        if (!outcome.ok) throw Error('Auction snapshot unavailable')
        if (outcome.unchanged) metrics.unchanged++
        else metrics.refreshed++
        record({id, failures: 0, retryAt: 0, observedAt: outcome.observedAt})
      } catch {
        // No vendor errors, response bodies, request headers or tokens are emitted.
        metrics.failed++
        const failures = Math.min((row.failures ?? 0) + 1, 4)
        record({id, failures, retryAt: now + Math.min(12, 2 ** failures) * AUCTION_HOUR})
      }
    }
    metrics.oldestAgeMinutes = ages.length ? Math.max(...ages) : null
    metrics.newestAgeMinutes = ages.length ? Math.min(...ages) : null
    return metrics
  }

  #initHistory() {
    const {sql} = this.ctx.storage
    sql.exec(`CREATE TABLE IF NOT EXISTS auction_snapshots (
      observed INTEGER PRIMARY KEY, fetched INTEGER NOT NULL, modified INTEGER, daily INTEGER NOT NULL)`)
    sql.exec(`CREATE TABLE IF NOT EXISTS auction_summaries (
      observed INTEGER NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY (observed, first)) WITHOUT ROWID`)
    return sql
  }

  #prune(now) {
    const {kv, sql} = this.ctx.storage
    const remove = 'observed <= ? AND (daily = 0 OR observed < ?)'
    const startDaily = Math.floor(now / AUCTION_DAY) * AUCTION_DAY - 89 * AUCTION_DAY
    const hourly = now - 7 * AUCTION_DAY
    sql.exec(`DELETE FROM auction_summaries WHERE observed IN (SELECT observed FROM auction_snapshots WHERE ${remove})`, hourly, startDaily)
    sql.exec(`DELETE FROM auction_snapshots WHERE ${remove}`, hourly, startDaily)
    const cached = kv.get('diff')
    if (cached?.at <= now - AUCTION_MAX_AGE) {
      for (let i = 0; i < cached.shards; i++) kv.delete('diff:' + i)
      kv.delete('diff')
    }
  }

  async alarm() {
    const sql = this.#initHistory()
    this.ctx.storage.transactionSync(() => this.#prune(Date.now()))
    if (sql.exec('SELECT 1 FROM auction_snapshots LIMIT 1').toArray().length) {
      await this.ctx.storage.setAlarm(Date.now() + AUCTION_DAY)
    }
  }

  async refresh(region, id, access) {
    const storage = this.ctx.storage
    const {kv} = storage
    const sql = this.#initHistory()
    const last = sql.exec('SELECT * FROM auction_snapshots ORDER BY observed DESC LIMIT 1').toArray()[0]
    const feeds = kv.get('feeds')
    const previousAt = feeds ? Math.min(...feeds.map(feed => feed.at)) : last?.observed
    const ageOf = observed => Number.isFinite(observed) ? Math.max(0, Math.floor((Date.now() - observed) / 60_000)) : null
    const ageMinutes = ageOf(previousAt)
    try {
      const read = (feed, modifiedAt) => fetchAuctionData(region, access, {houseId: id, commodity: feed === 1, modifiedAt})
      const results = [await read(0, feeds?.[0].modified), await read(1, feeds?.[1].modified)]
      const unchanged = {ok: true, unchanged: true, ageMinutes, observedAt: previousAt}
      const failure = results.find(result => result.status)
      if (failure) return {ok: false, status: failure.status, ageMinutes}
      if (results.every(result => result.unchanged)) return unchanged
      for (const [i, result] of results.entries()) {
        // If feeds roll over at different instants, rebuild from both without retaining raw auction rows.
        if (result.unchanged) {
          results[i] = await read(i)
          if (results[i].status) return {ok: false, status: results[i].status, ageMinutes}
        }
      }
      const fetched = Date.now()
      const next = results.map(({modifiedAt}) => ({at: modifiedAt ?? fetched, modified: modifiedAt}))
      if (next.some(({at}, i) => at < fetched - AUCTION_MAX_AGE || at > fetched + 60_000 || at < feeds?.[i].at)) {
        return {ok: false, ageMinutes}
      }
      const observedAt = Math.min(...next.map(feed => feed.at))
      const observed = Math.max(...next.map(feed => feed.at))
      if (observed < last?.observed) return {ok: false, ageMinutes}
      const elapsed = feeds ? next.map((feed, i) => feed.at - feeds[i].at) : []
      if (elapsed.length && elapsed.every(gap => gap === 0)) return unchanged
      const slot = Math.floor(observed / AUCTION_DAY) * AUCTION_DAY

      const cached = kv.get('diff')
      function* previous() {
        for (let i = 0; i < (cached?.shards ?? 0); i++) yield* JSON.parse(kv.get('diff:' + i))
      }
      const salt = kv.get('salt') ?? crypto.randomUUID()
      const {items, diffRows} = await summarizeAuctions(results.map(result => result.rows), previous(), elapsed, salt)
      const summary = packAuctionRows([...items].sort(([a], [b]) => a - b), 256)
      const diff = packAuctionRows(diffRows, 12_000)
      if (await storage.getAlarm() === null) await storage.setAlarm(fetched + AUCTION_DAY)
      storage.transactionSync(() => {
        this.#prune(fetched)
        sql.exec('UPDATE auction_snapshots SET daily = 0 WHERE observed >= ? AND daily = 1', slot)
        sql.exec('INSERT OR REPLACE INTO auction_snapshots VALUES (?, ?, ?, 1)', observed, fetched, next[0].modified)
        if (last?.observed === observed) sql.exec('DELETE FROM auction_summaries WHERE observed = ?', observed)
        for (const {first, last, json} of summary) sql.exec('INSERT INTO auction_summaries VALUES (?, ?, ?, ?)', observed, first, last, json)
        for (const [i, shard] of diff.entries()) kv.put('diff:' + i, shard.json)
        for (let i = diff.length; i < (cached?.shards ?? 0); i++) kv.delete('diff:' + i)
        kv.put('diff', {at: observed, shards: diff.length})
        kv.put('salt', salt)
        kv.put('feeds', next)
      })
      return {ok: true, observedAt, ageMinutes: ageOf(observedAt)}
    } catch {
      return {ok: false, ageMinutes}
    }
  }

  quotes(items, days, now = Date.now(), sell = false) {
    return this.#quotes(items, days, now, sell ? SELL_ITEM_LIMIT : AUCTION_ITEM_LIMIT, sell)
  }

  sample(items, at) {
    if (!this.ctx.storage.kv.get('feeds')) return null
    const snapshot = this.#quotes(items, 0, Date.now(), AUCTION_MATCH_LIMIT)
    if (!snapshot || Math.abs(at - snapshot.observedAt) > AUCTION_STALE) return null
    return {observedAt: snapshot.observedAt, prices: Object.entries(snapshot.current).map(([id, values]) => [Number(id), values[0]])}
  }

  #quotes(items, days, now, limit, sell = false) {
    const sql = this.#initHistory()
    const latest = sql.exec('SELECT * FROM auction_snapshots ORDER BY observed DESC LIMIT 1').toArray()[0]
    const feeds = this.ctx.storage.kv.get('feeds')
    const observedAt = feeds ? Math.min(...feeds.map(feed => feed.at)) : latest?.observed
    if (!latest || now - observedAt >= AUCTION_MAX_AGE) return null
    const wanted = [...new Set(items.filter(validAuctionItem))].slice(0, limit)
    const current = {}, history = {}
    if (sell) {
      // A whole recipe book would otherwise issue a SQL query per product and
      // reagent. Read each cached shard once for the last three hourly intervals.
      const ids = new Set(wanted)
      for (const {observed, data} of sql.exec(`SELECT observed, data FROM auction_summaries
          WHERE observed IN (SELECT observed FROM auction_snapshots ORDER BY observed DESC LIMIT 4)
          ORDER BY observed`)) {
        for (const [id, summary] of JSON.parse(data)) {
          if (!ids.has(id)) continue
          if (observed === latest.observed) current[id] = summary
          const series = history[id] ??= {hourly: []}
          series.hourly.push([observed, ...summary])
        }
      }
      return {observedAt, fetchedAt: latest.fetched, current, history, complete: true}
    }
    const dailySince = Math.floor(now / AUCTION_DAY) * AUCTION_DAY - (days - 1) * AUCTION_DAY
    const hourlySince = now - historyHours * AUCTION_HOUR
    const byShard = new Map()
    for (const item of wanted) {
      const rows = days > 0
        ? sql.exec(`SELECT s.observed, s.daily, v.first, v.last, v.data FROM auction_snapshots s
            JOIN auction_summaries v ON v.observed = s.observed AND v.first = (
              SELECT first FROM auction_summaries WHERE observed = s.observed AND first <= ? ORDER BY first DESC LIMIT 1)
            WHERE s.observed > ? OR (s.daily = 1 AND s.observed >= ?) ORDER BY s.observed`, item, hourlySince, dailySince)
        : sql.exec(`SELECT observed, first, last, data FROM auction_summaries
            WHERE observed = ? AND first <= ? ORDER BY first DESC LIMIT 1`, latest.observed, item)
      for (const row of rows) {
        if (row.last < item) continue
        const key = row.observed + ':' + row.first
        if (!byShard.has(key)) byShard.set(key, new Map(JSON.parse(row.data)))
        const summary = byShard.get(key).get(item)
        if (!summary) continue
        if (row.observed === latest.observed) current[item] = summary
        if (days > 0) {
          const series = history[item] ??= {hourly: [], daily: []}
          const quote = [row.observed, ...summary, ...(summary.length === 6 ? [null] : [])]
          if (row.observed > hourlySince) series.hourly.push(quote)
          if (row.daily && row.observed >= dailySince) series.daily.push(quote)
        }
      }
    }
    return {observedAt, fetchedAt: latest.fetched, current, history}
  }
}
