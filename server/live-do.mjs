import { DurableObject } from 'cloudflare:workers'
import { FARM_DAYS } from './farm-tools.mjs'
import {assembleState, callTool, cleanLive, mergeMarket, needsMarket} from './mcp-core.mjs'
import {characterCard} from './character-card.mjs'
import {compactScalar, loadCatalog, needsNews} from './tool-query.mjs'
import {newsRegion, refreshNews} from './forever-news.mjs'
import {primeQuestIndex} from './quest-tools.mjs'
import {primeGearIndex} from './gear-tools.mjs'
import {ArmoryCache, loadArmory, migrateArmoryRecord} from './armory.mjs'
import {COMBAT_RECORD_BYTES, RAID_RECORD_BYTES, combatRecord, projectMarket, raidRecord} from './live-schema.mjs'
import {REFERENCE_OBJECT, cachedReference, needsReference, referenceRegion, refreshReferencePrices} from './reference-prices.mjs'
import {publicAuctionTools} from './public-auctions.mjs'
import {withPublicMarket} from './public-market-results.mjs'
import {withForeverRecipe} from './forever-recipe-result.mjs'
import {WuxianRecipeCache} from './wuxian-recipes.mjs'
import {reserveFeedback, UsageStore} from './usage-store.mjs'
import {accountHash, background, utcDay} from './usage-metrics.mjs'
import {feedStatus} from './live-tools.mjs'

const generation = (d, kind) => Number.isSafeInteger(d?.generation) ? (d.generation < 1e11 ? d.generation * 1000 : d.generation)
  : Date.parse(kind === 'catalog' ? d?.as_of : Object.values(d?.savedUTC || {}).sort().at(-1)) || 0
const checkpointInterval = 2 * 60 * 60_000
const secondsPerDay = 86_400
const latestAt = d => d?.updatedAt ?? d?.heartbeat?.at ?? 0
const farmKinds = new Set(['location', 'loot', 'moneyLoot', 'encounter', 'death', 'equip', 'repair', 'timeline'])
const utf8 = new TextEncoder()
// The projection's own event key shape (server/live-schema.mjs eventKey). Companion skill-up keys end in a
// fractional log-line time, so the dot is part of the shape.
const HISTORY_KEY = /^[\w:.-]{1,96}$/
const farmFields = {location: ['zone', 'mapID', 'instance', 'instanceID'], loot: ['id', 'count', 'name', 'instance', 'vendor', 'bind'],
  timeline: [], moneyLoot: ['copper'], encounter: ['instance'], death: [], equip: ['items'], repair: ['copper', 'missing']}
const farmRecord = e => farmKinds.has(e.kind) ? {kind: e.kind, eventTime: e.eventTime, ...(e.recent ? {recent: e.recent} : {}),
  data: Object.fromEntries(farmFields[e.kind].filter(k => Object.hasOwn(e.data ?? {}, k)).map(k => [k, e.data[k]]))} : null
const histories = [
  {field: 'farm', rows: 'events', table: 'farm_event', limit: 8192, bytes: 768, pack: farmRecord},
  {field: 'combat', rows: 'encounters', table: 'combat_event', limit: 256, bytes: COMBAT_RECORD_BYTES, pack: combatRecord},
  // The group breakdown arrives inside each combat encounter and is kept apart, keyed by the same encounter key,
  // so owner-only reads never load it. Same owner, retention window and row count as the combat history.
  {field: 'raid', source: 'combat', rows: 'encounters', table: 'raid_event', limit: 256, bytes: RAID_RECORD_BYTES, pack: raidRecord},
]

// Previous companions sent both documents together on /live.
function takeMarket(state) {
  const scans = Object.create(null)
  for (const [id, c] of Object.entries(state.characters)) {
    const sections = c?.sections
    if (!sections) continue
    for (const key of ['ahScan', 'ahScanNeutral']) {
      if (!Object.hasOwn(sections, key)) continue
      const matching = scans[id] ??= {}
      matching[key] = sections[key]
      delete sections[key]
    }
  }
  const {priceHistory, historyCoverage} = state
  delete state.priceHistory
  delete state.historyCoverage
  return priceHistory !== undefined || historyCoverage !== undefined || Object.keys(scans).length
    ? {version: 1, scans, priceHistory: priceHistory ?? {}, historyCoverage} : null
}

// A delta is relative to the last checkpoint, so a cold read only needs two documents.
function captureDelta(base, next) {
  const operations = []
  function compare(before, after, path) {
    if (before === after) return
    if (before && after && typeof before === 'object' && typeof after === 'object' &&
        !Array.isArray(before) && !Array.isArray(after)) {
      for (const key of Object.keys(before)) {
        if (!Object.hasOwn(after, key)) operations.push([path.concat(key)])
      }
      for (const [key, value] of Object.entries(after)) {
        compare(Object.hasOwn(before, key) ? before[key] : undefined, value, path.concat(key))
      }
    } else if (path.at(-1) === 'events' && Array.isArray(before) && Array.isArray(after) && after.length) {
      // The recent timeline is a rolling ring. Keep its overlapping suffix and store the new events.
      const offset = before.findIndex(event => event.key === after[0].key)
      const overlap = Math.min(before.length - offset, after.length)
      if (offset >= 0 && JSON.stringify(before.slice(offset, offset + overlap)) === JSON.stringify(after.slice(0, overlap))) {
        if (offset || overlap !== before.length || overlap !== after.length) {
          operations.push([path, after.slice(overlap), [offset, offset + overlap]])
        }
      } else operations.push([path, after])
    } else if (JSON.stringify(before) !== JSON.stringify(after)) {
      operations.push([path, after])
    }
  }
  compare(base, next, [])
  return operations
}

function applyCaptureDelta(content, delta) {
  for (const [path, value, overlap] of delta) {
    const key = path.at(-1)
    const row = path.slice(0, -1).reduce((node, part) => node[part], content)
    if (value === undefined) delete row[key]
    else Object.defineProperty(row, key, {value: overlap ? row[key].slice(...overlap).concat(value) : value,
      enumerable: true, writable: true, configurable: true})
  }
  return content
}

// One strongly consistent copy of the live state. Workers KV can lag up to 60 s between
// locations and allows 1,000 writes a day on the Free plan, so live state lives here.
export class LiveState extends DurableObject {
  #usageStore
  #usageDay
  #recipes

  #foreverRecipe(request) {
    this.#recipes ??= new WuxianRecipeCache(this.ctx.storage.kv)
    return this.#recipes.resolve(request)
  }

  #usage() { return this.#usageStore ??= new UsageStore(this.ctx.storage) }

  #pruneUsage() {
    const day = utcDay()
    if (this.#usageDay === day) return
    this.#usage().prune()
    this.#usageDay = day
  }

  recordCallMetric(row, hash) {
    this.#pruneUsage()
    this.#usage().record(row, hash)
  }

  queueFeedback(row) {
    if (!reserveFeedback(this.ctx.storage.kv)) return false
    background(pending => this.ctx.waitUntil(pending), async () => {
      const hash = await accountHash(this.env.USAGE_SALT ?? this.env.WRITE_TOKEN, this.env.OAUTH_OWNER_ID ?? 'owner', 'feedback')
      this.#pruneUsage()
      this.#usage().save(row, hash)
    })
    return true
  }

  pendingFeedback() { this.#pruneUsage(); return this.#usage().pending() }
  acknowledgeFeedback(ids) { this.#usage().acknowledge(ids) }

  constructor(ctx, env) {
    super(ctx, env)
    this.documents = new Map()
    this.liveCache = new Map()
    ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS live (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
    // Additive migration. Older Worker versions can still read the live and history tables.
    ctx.storage.transactionSync(() => {
      const {sql} = ctx.storage
      sql.exec('CREATE TABLE IF NOT EXISTS live_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID')

    })
    const armory = JSON.parse(this.read('a*') ?? 'null')
    const migrated = migrateArmoryRecord(armory)
    if (migrated !== armory) ctx.storage.transactionSync(() => this.replace('a', JSON.stringify(migrated)))
    for (const {table} of histories) {
      ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS ${table} (
        owner TEXT NOT NULL, key TEXT NOT NULL, at REAL NOT NULL, json TEXT NOT NULL,
        PRIMARY KEY (owner, key))`)
      const index = table.replace(/_event$/, '_time')
      ctx.storage.sql.exec(`CREATE INDEX IF NOT EXISTS ${index} ON ${table} (at)`)
    }
    this.#migrateHistory()
    // Older objects may already have group rows but no expiry alarm.
    const next = this.pruneRaids()
    if (Number.isFinite(next)) ctx.blockConcurrencyWhile(() => this.#scheduleRaids(next))
  }

  pruneRaids() {
    const {sql} = this.ctx.storage
    const window = FARM_DAYS * secondsPerDay
    sql.exec('DELETE FROM raid_event WHERE at < ?', Date.now() / 1000 - window)
    const first = sql.exec('SELECT min(at) AS at FROM raid_event').one().at
    // Reads include the exact cutoff. Wake at the first millisecond after it.
    return first == null ? Infinity : Math.floor((first + window) * 1000) + 1
  }

  async #scheduleRaids(next) {
    if (!Number.isFinite(next)) return
    // Hosted objects share this alarm with account expiry and pending approvals.
    const current = await this.ctx.storage.getAlarm()
    if (current === null || next < current) await this.ctx.storage.setAlarm(next)
  }

  async alarm() {
    // Self-hosted LiveState owns its alarm. CloudAccount combines all its deadlines.
    await this.#scheduleRaids(this.pruneRaids())
  }
  #migrateHistory() {
    const {sql} = this.ctx.storage
    // Schema 3 adds raid_event_daily. Every step is idempotent, so a rerun after a rollback is harmless.
    if (sql.exec("SELECT v FROM live_meta WHERE k = 'schema'").toArray()[0]?.v === '3') return
    this.ctx.storage.transactionSync(() => {
      for (const {table} of histories) {
        const summary = table + '_daily'
        sql.exec(`CREATE TABLE IF NOT EXISTS ${summary} (
          owner TEXT NOT NULL, day INTEGER NOT NULL, count INTEGER NOT NULL, newest REAL NOT NULL, PRIMARY KEY(owner, day))`)
        sql.exec(`INSERT OR IGNORE INTO ${summary}
          SELECT owner, CAST(at / 86400 AS INTEGER), count(*), max(at) FROM ${table} GROUP BY owner, CAST(at / 86400 AS INTEGER)`)
        sql.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_added AFTER INSERT ON ${table} BEGIN
          INSERT INTO ${summary} VALUES (new.owner, CAST(new.at / 86400 AS INTEGER), 1, new.at)
          ON CONFLICT(owner, day) DO UPDATE SET count = count + 1, newest = max(newest, new.at);
        END`)
        sql.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_removed AFTER DELETE ON ${table} BEGIN
          DELETE FROM ${summary} WHERE owner = old.owner AND day = CAST(old.at / 86400 AS INTEGER) AND count = 1;
          UPDATE ${summary} SET count = count - 1 WHERE owner = old.owner AND day = CAST(old.at / 86400 AS INTEGER);
        END`)
      }
      sql.exec("INSERT OR REPLACE INTO live_meta VALUES ('schema', '3')")
    })
  }

  async document(kind) {
    if (this.documents.has(kind)) return this.documents.get(kind)
    const json = this.read(kind === 'snapshot' ? 'p*' : 'q*')
    let doc = json ? JSON.parse(json) : null
    if (!doc && this.env.DATA) {
      if (kind === 'snapshot') doc = await this.env.DATA.get('latest', 'json')
      else {
        const atomic = await this.env.DATA.get('catalog', 'json')
        if (atomic) doc = atomic
        else {
          const [db, gear] = await Promise.all([this.env.DATA.get('questdb', 'json'), this.env.DATA.get('gear', 'json')])
          if (db) doc = {...db, gear: db.gear ?? (db.generation != null && gear?.generation === db.generation ? gear : null)}
        }
      }
    }
    if (kind === 'snapshot' && doc?.characters?.length > 1) {
      const owner = doc.characters.filter(c => c?.context)
      doc = {...doc, characters: owner.length === 1 ? owner : []}
    }
    if (!this.documents.has(kind)) {
      if (kind === 'catalog') {
        primeQuestIndex(doc)
        primeGearIndex(doc?.gear)
      }
      this.documents.set(kind, doc)
    }
    return this.documents.get(kind)
  }

  async putDocument(kind, doc) {
    if (kind !== 'snapshot' && kind !== 'catalog') throw Error('Unknown document kind')
    await this.document(kind)
    const current = this.documents.get(kind)
    const version = generation(doc, kind), prior = generation(current, kind)
    if (current && version < prior) return false
    if (current && version && version === prior && doc.generation != null && current.generation != null) {
      return JSON.stringify(doc) === JSON.stringify(current)
    }
    if (kind === 'catalog') {
      primeQuestIndex(doc)
      primeGearIndex(doc.gear)
    }
    this.ctx.storage.transactionSync(() => this.replace(kind === 'snapshot' ? 'p' : 'q', JSON.stringify(doc)))
    this.documents.set(kind, doc)
    return true
  }

  officialNews() {
    return this.read('n*')
  }

  async refreshOfficialNews(region) {
    if (!this.newsRefresh) {
      this.newsRefresh = refreshNews({region, state: JSON.parse(this.officialNews() ?? '{}'),
        save: cache => this.ctx.storage.transactionSync(() => this.replace('n', JSON.stringify(cache))),
      })
    }
    try {
      await this.newsRefresh
    } finally {
      this.newsRefresh = null
    }
  }

  // Region reference prices live in one object per Worker (keys tUS*, tEU* and their small rUS*, rEU* metadata).
  referencePrices(region) {
    return this.read('t' + referenceRegion(region) + '*')
  }

  async refreshReferencePrices() {
    this.referenceRefresh ??= refreshReferencePrices({store: {
      meta: region => JSON.parse(this.read('r' + region + '*') ?? 'null'),
      mark: (region, meta) => this.ctx.storage.transactionSync(() => this.replace('r' + region, JSON.stringify(meta))),
      save: (region, json, meta) => this.ctx.storage.transactionSync(() => {
        this.replace('t' + region, json)
        this.replace('r' + region, JSON.stringify(meta))
      }),
    }}).finally(() => { this.referenceRefresh = null })
    return this.referenceRefresh
  }

  async callTool(name, args, {waitForFirstSave = false, renderCard = false} = {}) {
    const scalar = compactScalar(name, args)
    const [snapshot, db] = await Promise.all([this.document('snapshot'),
      (renderCard || (!scalar && loadCatalog(name))) ? this.document('catalog') : null])
    let state = this.get(!scalar && needsMarket.has(name))
    const owner = snapshot?.characters?.[0]?.id ?? state?.currentCharacter
    if (waitForFirstSave && !owner && name !== 'armory' && name !== 'official_news') {
      const feed = name === 'whoami' || name === 'live_status' ? feedStatus(null, null, Date.now() / 1000) : null
      const message = 'Waiting for your first save. Log in to WoW with ForeverLink enabled and type /reload in game.\n' +
        '正在等待首次保存。请启用 ForeverLink 插件，登录魔兽世界并在游戏中输入 /reload。' + (feed ? '\n' + feed.explain : '')
      const structuredContent = {status: 'waiting_for_first_save', message, ...(feed ? {feed} : {})}
      if (renderCard) structuredContent.card = characterCard('summary', {}, {}, args.lang ?? 'en')
      return {content: [{type: 'text', text: message}], structuredContent}
    }
    if (name === 'dungeon_log' && state?.characters?.[owner]) {
      const live = state.characters[owner]
      const since = Date.now() / 1000 - 60 * (args.sinceMinutes > 0 ? args.sinceMinutes : 240)
      const events = this.recentHistory(owner, since, live.events ?? [])
      state = {...state, characters: {...state.characters, [owner]: {...live, events}}}
    }
    const region = newsRegion(snapshot?.region ?? state?.region)
    const newsDocument = !scalar && needsNews.has(name) && this.env.LIVE
      ? await this.env.LIVE.get(this.env.LIVE.idFromName('official-news-' + region)).officialNews().catch(() => null)
      : null
    // The linked Armory character and its last result live in this object's storage, one per owner or Cloud account.
    this.armory ??= new ArmoryCache({
      read: () => JSON.parse(this.read('a*') ?? 'null'),
      write: value => this.ctx.storage.transactionSync(() => this.replace('a', JSON.stringify(value))),
    })
    const armory = await loadArmory(name, args, this.armory, {hasAddon: Boolean(owner), renderCard})
    // Cloud accounts pass their own reader; a self-hosted Worker reads its shared reference object.
    const loadReference = this.env.referencePrices ?? (this.env.LIVE
      ? region => this.env.LIVE.get(this.env.LIVE.idFromName(REFERENCE_OBJECT)).referencePrices(region) : null)
    const loadPublic = publicAuctionTools.has(name) ? this.env.publicMarket : null
    const savedArmory = (needsReference.has(name) && loadReference) || loadPublic
      ? JSON.parse(this.read('a*') ?? 'null') : null
    let referencePrices = null
    if (needsReference.has(name) && loadReference) {
      const region = referenceRegion(snapshot?.region, state?.region, savedArmory?.link?.region)
      referencePrices = {region, doc: await cachedReference(region, loadReference)}
    }
    const input = assembleState(snapshot, state, db, {
      armory, referencePrices,
      news: newsDocument ? JSON.parse(newsDocument) : null,
      farm: name === 'farm_report' ? this.getFarm(owner) : null,
      combat: name === 'my_combat' ? this.getCombat(owner) : null,
      raid: name === 'raid_combat' ? this.getRaid(owner, args.encounter) : null,
      histories: name === 'whoami' ? this.historyStatus(owner) : null,
    })
    const loadRecipe = this.env.foreverRecipe ?? (this.env.hosted ? null : request => this.#foreverRecipe(request))
    const result = await withForeverRecipe(callTool, loadRecipe, name, args, input, undefined,
      {renderCard, replacer: this.env.discardIdentifiers})
    if (!loadPublic) return result
    return withPublicMarket(result, name, args, input, savedArmory, loadPublic).catch(() => result)
  }

  captureAge() {
    const live = this.get(false)
    return live ? Date.now() - latestAt(live) * 1000 : Infinity
  }

  saveCapture(content, freshness, checkpoint) {
    const {sql} = this.ctx.storage
    if (checkpoint) {
      this.replace('s', JSON.stringify(content))
      const value = JSON.stringify({...freshness, persistedAt: Date.now()})
      sql.exec(`INSERT INTO live_meta VALUES ('capture', ?)
        ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE live_meta.v <> excluded.v`, value)
      sql.exec("DELETE FROM live_meta WHERE k = 'delta'")
      sql.exec("DELETE FROM live WHERE k GLOB 'd*'")
      this.checkpointContent = content
      this.lastCheckpoint = Date.now()
    } else {
      const patch = JSON.stringify({delta: captureDelta(this.checkpointContent, content), freshness})
      if (patch.length < 32768) {
        sql.exec(`INSERT INTO live_meta VALUES ('delta', ?)
          ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE live_meta.v <> excluded.v`, patch)
        sql.exec("DELETE FROM live WHERE k GLOB 'd*'")
      } else {
        this.replace('d', patch)
        sql.exec("DELETE FROM live_meta WHERE k = 'delta'")
      }
    }
  }

  async put(doc, market = false, {checkpoint = false} = {}) {
    const snapshot = await this.document('snapshot')
    const owner = snapshot?.characters?.[0]?.id ?? this.get(false)?.currentCharacter
    const ids = market ? [...Object.keys(doc.scans), ...Object.keys(doc.priceHistory)] : Object.keys(doc.characters)
    if (owner && ids.some(id => id !== owner)) return false
    const { sql } = this.ctx.storage
    const hasGroups = doc.combat?.encounters?.some(row => row?.raid)
    const saved = this.ctx.storage.transactionSync(() => {
      if (market) {
        return this.putMarket(doc)
      }
      const embedded = takeMarket(doc)
      const previous = this.get(false)
      if (latestAt(doc) < latestAt(previous)) return false
      cleanLive(doc)
      if (embedded) this.putMarket(embedded)
      const character = doc.characters[doc.currentCharacter]
      if (this.env.hosted && character && !Object.hasOwn(character, 'events')) {
        const owner = doc.currentCharacter
        const known = previous?.characters?.[owner]?.events ?? []
        const deltas = (doc.farm?.events ?? []).map(row => row.recent).filter(Boolean)
        const events = new Map([...known, ...deltas].map(event => [event.key, event]))
        character.events = [...events.values()].slice(-300)
      }
      let excluded = 0
      let historyReceived = false
      const received = Object.fromEntries(histories.map(spec => [spec.field, doc[spec.field]]))
      for (const spec of histories) delete doc[spec.field]
      const accepted = {}
      for (const spec of histories) {
        const history = received[spec.source ?? spec.field]
        const rows = history?.[spec.rows]
        const owned = typeof history?.id === 'string' && /^[\w-]{1,64}$/.test(history.id) && Object.hasOwn(doc.characters, history.id)
        if (spec.source) {
          // A derived table (the group breakdown inside each combat encounter). Rows its source already excluded
          // were counted there; a derived row rejected on its own is counted here, so nothing is dropped silently.
          if (Array.isArray(rows) && owned) {
            excluded += this.#appendHistory(spec, history.id, rows.filter(e => accepted[spec.source]?.has(e?.key))).excluded
          }
          continue
        }
        if (Array.isArray(rows) && rows.length) {
          historyReceived = true
          if (owned) {
            const result = this.#appendHistory(spec, history.id, rows)
            excluded += result.excluded
            accepted[spec.field] = result.accepted
          } else excluded += rows.length
        }
      }
      if (sql.exec("SELECT 1 FROM live WHERE k = '000000'").toArray().length) {
        // Move pre-split rows before the first small state replaces them.
        if (!embedded && !this.read('m*')) {
          const legacy = takeMarket(JSON.parse(this.read('[0-9]*')))
          if (legacy) this.putMarket(projectMarket(legacy))
        }
        sql.exec("DELETE FROM live WHERE k GLOB '[0-9]*'")
      }
      let result
      if (this.env.hosted) {
        const {heartbeat, updatedAt, generation, ...content} = doc
        const checkpointDue = !this.checkpointContent || Date.now() - this.lastCheckpoint >= checkpointInterval
        const persist = heartbeat?.gameRunning === false || checkpoint || checkpointDue
        this.saveCapture(content, {heartbeat, updatedAt, generation}, persist)
        result = {checkpoint: persist, ...(historyReceived ? {history: {excluded}} : {})}
      } else {
        this.replace('s', JSON.stringify(doc))
      }
      this.liveCache.clear()
      this.liveCache.set(false, doc)
      return result
    })
    if (hasGroups && saved !== false) {
      await this.ctx.blockConcurrencyWhile(() => this.#scheduleRaids(this.pruneRaids()))
    }
    return saved
  }

  #appendHistory({table, limit, bytes, pack}, id, events) {
    const {sql} = this.ctx.storage
    const now = Date.now() / 1000
    const cutoff = now - FARM_DAYS * 86400
    let excluded = 0
    const accepted = new Set()
    for (const e of events) {
      if (!Number.isFinite(e?.eventTime) || e.eventTime < cutoff || e.eventTime > now + 60
          || typeof e.key !== 'string' || !HISTORY_KEY.test(e.key)) { excluded++; continue }
      const record = pack(e)
      if (record === undefined) continue
      if (!record) { excluded++; continue }
      const json = JSON.stringify(record)
      if (utf8.encode(json).length > bytes) { excluded++; continue }
      accepted.add(e.key)
      sql.exec(`INSERT OR IGNORE INTO ${table} (owner, key, at, json) VALUES (?, ?, ?, ?)`, id, e.key, e.eventTime, json)
    }
    sql.exec(`DELETE FROM ${table} WHERE at < ?`, cutoff)
    sql.exec(`DELETE FROM ${table} WHERE rowid IN
      (SELECT rowid FROM ${table} ORDER BY at DESC, rowid DESC LIMIT -1 OFFSET ?)`, limit)
    return {excluded, accepted}
  }

  #getHistory({table, rows}, id) {
    const {sql} = this.ctx.storage
    const cutoff = Date.now() / 1000 - FARM_DAYS * 86400
    id ??= sql.exec(`SELECT owner FROM ${table} WHERE at >= ? ORDER BY at DESC LIMIT 1`, cutoff).toArray()[0]?.owner ?? null
    return {id, [rows]: id ? sql.exec(`SELECT json FROM ${table} WHERE at >= ? AND owner = ? ORDER BY at, rowid`, cutoff, id)
      .toArray().map(row => JSON.parse(row.json)).filter(row => row.kind !== 'timeline') : []}
  }

  recentHistory(owner, since, liveEvents) {
    const cutoff = Math.max(since, Date.now() / 1000 - FARM_DAYS * 86400)
    const archived = this.ctx.storage.sql.exec('SELECT json FROM farm_event WHERE at >= ? AND owner = ? ORDER BY at', cutoff, owner)
      .toArray().map(row => JSON.parse(row.json).recent).filter(Boolean)
    const merged = new Map([...archived, ...liveEvents].map(event => [event.key, event]))
    return [...merged.values()].sort((a, b) => (a.eventTime || a.observedAt) - (b.eventTime || b.observedAt))
  }

  getFarm(id = null) { return this.#getHistory(histories[0], id) }

  getCombat(id = null) { return this.#getHistory(histories[1], id) }

  // One owner's latest group breakdowns (at most 10), plus the requested encounter key when it is older.
  getRaid(id = null, key = null) {
    const {sql} = this.ctx.storage
    const cutoff = Date.now() / 1000 - FARM_DAYS * secondsPerDay
    id ??= sql.exec('SELECT owner FROM raid_event WHERE at >= ? ORDER BY at DESC LIMIT 1', cutoff).toArray()[0]?.owner ?? null
    if (!id) return {id: null, encounters: []}
    const rows = sql.exec('SELECT key, json FROM raid_event WHERE at >= ? AND owner = ? ORDER BY at DESC, rowid DESC LIMIT 10',
      cutoff, id).toArray()
    if (typeof key === 'string' && !rows.some(row => row.key === key)) {
      rows.push(...sql.exec('SELECT key, json FROM raid_event WHERE at >= ? AND owner = ? AND key = ?', cutoff, id, key).toArray())
    }
    return {id, encounters: rows.map(row => ({...JSON.parse(row.json), key: row.key}))}
  }

  historyStatus(id = null) {
    const cutoff = Date.now() / 1000 - FARM_DAYS * secondsPerDay
    const firstDay = Math.floor(cutoff / secondsPerDay)
    const {sql} = this.ctx.storage
    return Object.fromEntries(histories.map(({field, table}) => {
      const filter = id ? ' AND owner = ?' : ''
      const args = id ? [id] : []
      const aggregate = sql.exec(`SELECT sum(count) AS count, max(newest) AS newest FROM ${table}_daily WHERE day > ?${filter}`,
        firstDay, ...args).one()
      const boundary = sql.exec(`SELECT count(*) AS count, max(at) AS newest FROM ${table} WHERE at >= ? AND at < ?${filter}`,
        cutoff, (firstDay + 1) * secondsPerDay, ...args).one()
      const newest = Math.max(aggregate.newest ?? 0, boundary.newest ?? 0)
      return [field, {count: (aggregate.count ?? 0) + boundary.count, as_of: newest ? new Date(newest * 1000).toISOString() : null}]
    }))
  }

  market() {
    if (this.marketDocument === undefined) {
      const packed = this.read('m*')
      this.marketDocument = packed ? {packed, value: JSON.parse(packed)} : null
    }
    return this.marketDocument
  }

  putMarket(doc) {
    const old = this.market()
    if (old) {
      const previous = old.projected ? old.value : projectMarket(old.value)
      if (previous.generation != null && doc.generation == null) {
        doc = {...doc, generation: previous.generation, priceHistory: previous.priceHistory,
          historyCoverage: previous.historyCoverage}
      } else if (generation(doc) < generation(previous)) return false
      doc.scans = Object.assign(Object.create(null), doc.scans)
      for (const [id, rows] of Object.entries(previous.scans || {})) {
        const next = doc.scans[id] ??= {}
        for (const [section, value] of Object.entries(rows)) {
          if ((next[section]?.data?.at ?? 0) < (value?.data?.at ?? 0)) next[section] = value
        }
      }
    }
    const json = JSON.stringify(doc)
    if (old?.packed !== json) {
      this.replace('m', json)
      this.marketDocument = {packed: json, value: doc, projected: true}
      this.liveCache.delete(true)
    }
  }

  replace(prefix, json) {
    const {sql} = this.ctx.storage
    const old = new Map(sql.exec('SELECT k, v FROM live WHERE k GLOB ?', prefix + '*').toArray().map(({k, v}) => [k, v]))
    let changed = false
    // 32K UTF-16 code units fit under 128 KiB even in UTF-8. Keep surrogate pairs together.
    for (let start = 0, part = 0; start < json.length; part++) {
      let end = Math.min(start + 32768, json.length)
      const code = json.charCodeAt(end - 1)
      if (end < json.length && code >= 0xd800 && code <= 0xdbff) end--
      const k = prefix + String(part).padStart(6, '0')
      const value = json.slice(start, end)
      if (old.get(k) !== value) {
        sql.exec('INSERT INTO live VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v', k, value)
        changed = true
      }
      old.delete(k)
      start = end
    }
    for (const k of old.keys()) {
      sql.exec('DELETE FROM live WHERE k = ?', k)
      changed = true
    }
    return changed
  }

  read(pattern) {
    const rows = this.ctx.storage.sql.exec('SELECT v FROM live WHERE k GLOB ? ORDER BY k', pattern).toArray()
    return rows.length ? rows.map(row => row.v).join('') : null
  }

  get(includeMarket = true) {
    if (this.liveCache.has(includeMarket)) return this.liveCache.get(includeMarket)
    const warm = this.liveCache.get(false)
    const state = warm ? null : this.read('s*')
    const json = warm ? null : state ?? this.read('[0-9]*')
    if (!warm && this.env.hosted && this.lastCheckpoint === undefined) {
      this.capture = JSON.parse(this.ctx.storage.sql.exec("SELECT v FROM live_meta WHERE k = 'capture'").toArray()[0]?.v ?? 'null')
      this.lastCheckpoint = this.capture?.persistedAt ?? 0
      this.checkpointContent = state ? JSON.parse(state) : null
    }
    if (!warm && !json) return null
    const storedDelta = !warm && state && this.env.hosted
      ? this.ctx.storage.sql.exec("SELECT v FROM live_meta WHERE k = 'delta'").toArray()[0]?.v ?? this.read('d*') : null
    const recovered = storedDelta ? JSON.parse(storedDelta) : null
    const doc = warm ? {...warm, characters: Object.fromEntries(Object.entries(warm.characters)
      .map(([id, character]) => [id, {...character}]))}
      : cleanLive({...applyCaptureDelta(JSON.parse(json), recovered?.delta ?? []),
        ...(recovered ? recovered.freshness : state && this.capture)})
    delete doc.persistedAt
    const market = includeMarket ? this.market()?.value : null
    if (market) {
      if (!state && !warm) takeMarket(doc)
      mergeMarket(doc, market)
    }
    this.liveCache.set(includeMarket, doc)
    return doc
  }
}
