import {DurableObject} from 'cloudflare:workers'
import {LiveState} from '../server/live-do.mjs'
import {dispatchMcp, measureResult, normalizeUpload} from '../server/worker.mjs'
import {feedbackName} from '../server/feedback.mjs'
import {resolveTool} from '../server/tool-query.mjs'
import {background, clientFamily, startMetric} from '../server/usage-metrics.mjs'
import {reserveFeedback} from '../server/usage-store.mjs'
import {usageWriter} from './usage.mjs'
import {needsLivePull} from './live-pull.mjs'
import {auctionCoordinator, cnAuctionCoordinator, cnAuctionsEnabled, publicAuctionsEnabled} from './public-auctions.mjs'
import {auctionSlot, detectAuctionHouse} from '../server/public-auctions.mjs'
import {CN_MATCH_ITEMS} from '../server/wuxian-auctions.mjs'
import {accessLifetime, armoryTTL, boundedBody, browserTTL, byteLimit, codeTTL, day, decodeUpload, digest, exemptAccounts, InputError, json, empty, fail, idleTTL, idleLiveInterval, liveInterval, noStore, onboardingTTL, pairLimit, pairTTL,
  pairUses, pairWindow, protocolLimit, random, rateLimited, refreshRetryTTL, refreshTTL, registry, signingKeys, questionLimit, uploadLimit, reviewOnly, scope, socketLiveLimit, uploads} from './protocol.mjs'

// Tells companions they may send gzip uploads (see data() in worker.mjs).
const acceptGzip = {'X-ForeverLink-Accept-Encoding': 'gzip'}
export const uploadPaused = () => fail(503, 'uploads_paused', 'ForeverLink Cloud uploads are paused.', {'Retry-After': '300'})
const uploadDenied = () => fail(401, 'invalid_upload_token', 'A valid companion upload token is required.')
// Companion accounts need an upload and a pairing. Armory-only accounts are established by their first token
// exchange, then stay while uploads or successful tool calls continue.
const deadline = account => account.armory
  ? account.pairedAt == null ? account.createdAt + onboardingTTL
    : Math.max(account.pairedAt, account.lastUpload ?? 0, account.lastCall ?? 0) + idleTTL
  : account.createdAt != null && (account.lastUpload == null || account.pairedAt == null)
    ? account.createdAt + onboardingTTL : account.lastUpload + idleTTL
const decoder = new TextDecoder()
const encoder = new TextEncoder()
const liveFresh = 5_000
// The candidate budget from the latency audit; keep the full deadline while measuring late successes.
const livePullTarget = 600
const recentQuestion = 15 * 60_000
const readRetryWindow = 10_000
const maxRecentReads = 24
const captureReads = new Set(['whoami', 'summary', 'character', 'live_status', 'talents', 'pvp_status', 'quests',
  'quest_chain', 'attunements', 'reputation', 'reputation_plan', 'next_steps', 'gear_upgrades', 'upgrade_per_gold',
  'net_worth', 'income', 'price', 'price_history', 'my_auctions', 'vendor_flips', 'craft_plan', 'farm_report',
  'dungeon_log', 'raid_ready', 'loadout_audit', 'my_combat', 'raid_combat', 'professions'])
const orderedKeys = (_key, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value
const batchSize = {read: 8, protocol: 8, upload: 4, status: 12}
const accountRequestLimit = {read: questionLimit, protocol: protocolLimit, upload: uploadLimit, status: () => 120}
function mcpQuotaMessage(lane, seconds, shared = false) {
  const hours = Math.ceil(seconds / 3600)
  const wait = `about ${hours} ${hours === 1 ? 'hour' : 'hours'}`
  const reason = lane === 'read' ? shared ? "ForeverLink reached today's service-wide question limit."
    : "You've used today's ForeverLink questions."
    : `ForeverLink daily ${shared ? 'service-wide ' : ''}protocol request limit reached.`
  return `${reason} It resets at midnight UTC (in ${wait}). Do not retry before the Retry-After time.`
}
const uploadFreshnessInterval = 60 * 60_000
const fallbackInterval = (env, usage) => env.CLOUD_LIVE_MODE === 'polling' || Date.now() - (usage.lastQuestion ?? 0) <= recentQuestion
  ? liveInterval(env) : idleLiveInterval

function characterLabel(doc) {
  const {name, job, level} = doc.characters[0] ?? {}
  const clipped = typeof name === 'string' && name.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 48)
  if (clipped) return clipped
  const className = typeof job === 'string' && /^[a-z ]{1,24}$/i.test(job)
    ? job.toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase()) : null
  return [Number.isInteger(level) && level > 0 && level <= 255 ? 'Level ' + level : null, className].filter(Boolean).join(' ') || null
}

// Grants keep the origin that issued them. Grants from before multi-origin support have none until their next refresh.
const issuedBy = (grant, origin) => grant.origin === undefined || grant.origin === origin

const mcpDenied = origin => fail(401, 'invalid_token', 'Connect ForeverLink to continue.', {
  'WWW-Authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${scope}"`,
})
export {mcpDenied}

const privateFields = /^(?:realm|realmName|playerGuid|ownerGuid|guid)$/i
function discardIdentifiers(key, value) {
  return privateFields.test(key) || (typeof value === 'string' && /^Player-\d+-[0-9a-f]+$/i.test(value)) ? undefined : value
}
function clean(doc) {
  const pending = [doc]
  while (pending.length) {
    const node = pending.pop()
    for (const [key, value] of Object.entries(node)) {
      if (discardIdentifiers(key, value) === undefined) delete node[key]
      else if (value !== null && typeof value === 'object') pending.push(value)
    }
  }
  return doc
}

function mcpResponse(message, origin, call, noteResult, metric) {
  const result = message.result
  if (call) noteResult(result)
  if (result?.tools) {
    const securitySchemes = [{type: 'oauth2', scopes: [scope]}]
    result.tools = result.tools.map(tool => ({
      ...tool, title: tool.name[0].toUpperCase() + tool.name.slice(1).replaceAll('_', ' '), securitySchemes, _meta: {...tool._meta, securitySchemes},
    }))
  }
  for (const item of result?.contents ?? []) {
    item._meta = {...item._meta, 'openai/widgetDomain': origin, ui: {...item._meta.ui, domain: origin}}
  }
  const body = JSON.stringify(message, discardIdentifiers)
  measureResult(metric, message, body)
  return new Response(body, {
    headers: {...noStore, 'Content-Type': 'application/json; charset=utf-8',
      ...(message.error || result?.isError ? {'X-Cloud-Tool-Error': '1'} : {})},
  })
}

export class CloudAccount extends DurableObject {
  #state
  #pull
  #exempt
  #recentReads = new Map()

  constructor(ctx, env) {
    super(ctx, env)
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
    // Compare IDs so a hibernating socket gets the same allowance even without a caller supplying the name.
    this.#exempt = exemptAccounts(env).some(id => ctx.id.equals(env.ACCOUNTS.idFromName(id)))
  }

  ready() { return this.#kv.get('account') === undefined }

  get #kv() { return this.ctx.storage.kv }

  #live() {
    return this.#state ??= new LiveState(this.ctx, {
      hosted: true, discardIdentifiers, referencePrices: region => registry(this.env).referencePrices(region),
      ...(this.env.PUBLIC_AUCTIONS ? {foreverRecipe: request => cnAuctionCoordinator(this.env).foreverRecipe(request)} : {}),
      ...(cnAuctionsEnabled(this.env) ? {publicMarket: request => this.#publicMarket(request)} : {}),
    })
  }

  async #publicMarket(request) {
    const cn = request.region === 'cn'
    const pending = (cn ? this.#readCnPublicMarket(request) : this.#readPublicMarket(request)).catch(() => [])
    this.ctx.waitUntil(pending)
    const cached = cn ? this.#cachedCnPublicMarket(request).catch(() => []) : []
    let timer
    try {
      return await Promise.race([pending.then(rows => cn && !rows.length ? cached : rows),
        new Promise(resolve => { timer = setTimeout(() => resolve(cached), cn ? 3000 : 750) })])
    } finally { clearTimeout(timer) }
  }

  #cnSelection({keys: [fallback], owner}) {
    const storage = 'public-auction-selection:' + owner + ':' + fallback
    const saved = owner ? this.#kv.get(storage) : null
    return {storage, saved, key: saved?.detected ?? fallback, selection: saved?.detected ? 'detected from your scan' : 'assumed'}
  }

  async #cachedCnPublicMarket(request) {
    const {key, selection} = this.#cnSelection(request)
    const row = await cnAuctionCoordinator(this.env).cnCachedMarket(key, request.items)
    return row ? [{...row, selection}] : []
  }

  async #readCnPublicMarket(request) {
    const choice = this.#cnSelection(request)
    const market = cnAuctionCoordinator(this.env)
    const scan = request.owner && request.scans.faction
    const currentScan = scan && !(choice.saved?.evaluatedAt >= scan.at) ? scan : null
    // Only send public item IDs to the shared coordinator.
    const count = Math.min(currentScan?.prices.length ?? 0, CN_MATCH_ITEMS)
    const sample = currentScan && {at: currentScan.at,
      ids: Array.from({length: count}, (_, i) => currentScan.prices[Math.floor(i * currentScan.prices.length / count)][0])}
    const result = await market.cnMarket(choice.key, request.items, sample)
    if (!result?.market) return []
    if (!result.candidates || !currentScan) return [{...result.market, selection: choice.selection}]
    const saved = this.#kv.get(choice.storage)
    if (!(saved?.evaluatedAt >= currentScan.at)) {
      this.#kv.put(choice.storage, {evaluatedAt: currentScan.at,
        detected: detectAuctionHouse(currentScan, result.candidates) ?? saved?.detected ?? null})
    }
    const next = this.#cnSelection(request)
    const row = next.key === choice.key ? result.market : await market.cnCachedMarket(next.key, request.items, true)
    return row ? [{...row, selection: next.selection}] : []
  }

  async #readPublicMarket({keys, items, days, owner, market: realm, scans, sell}) {
    if (!publicAuctionsEnabled(this.env)) return []
    const market = auctionCoordinator(this.env)
    const selected = await Promise.all(keys.map(async fallback => {
      const {house} = auctionSlot(fallback)
      // Characters on one realm and faction share an auction house, so a detection made from any of their scans applies to all.
      const shared = typeof realm === 'string' && /^[\w-]{1,80}$/.test(realm) ? realm : null
      const key = 'public-auction-selection:' + (shared ?? owner) + ':' + fallback
      let stored = owner ? this.#kv.get(key) ?? (shared ? this.#kv.get('public-auction-selection:' + owner + ':' + fallback) : null) : null
      const scan = scans[house]
      if (owner && scan && !(stored?.evaluatedAt >= scan.at)) {
        // Keep the player's prices on their account. The shared reader only receives item IDs.
        const candidates = await market.candidates(fallback, scan.prices.map(([item]) => item), scan.at).catch(() => null)
        stored = this.#kv.get(key)
        if (candidates && !(stored?.evaluatedAt >= scan.at)) {
          const detected = detectAuctionHouse(scan, candidates)
          stored = {detected: detected ?? stored?.detected ?? null, evaluatedAt: scan.at}
          this.#kv.put(key, stored)
        }
      }
      return {key: stored?.detected ?? fallback, selection: stored?.detected ? 'detected from your scan' : 'assumed'}
    }))
    const quotes = await market.market(selected.map(row => row.key), items, days, sell)
    return quotes.map(row => ({...row, selection: selected.find(choice => choice.key === row.key)?.selection ?? 'assumed'}))
  }

  #account() {
    const data = this.#kv.get('account')
    return data && Date.now() < deadline(data) ? data : null
  }

  async create(upload) {
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.#kv.get('account')) return false
      await this.#create({upload})
      return true
    })
  }

  async #create(fields) {
    const now = Date.now()
    await this.ctx.storage.setAlarm(now + onboardingTTL)
    this.#kv.put('account', {...fields, createdAt: now})
  }

  // An Armory lookup waiting for confirmation. It is stored as this object's Armory record, so a confirmed account
  // starts with it and needs no refetch. Unconfirmed lookups are erased by the alarm after the pairing window.
  async armoryPending(record) {
    return this.ctx.blockConcurrencyWhile(async () => {
      if (this.#kv.get('account') || this.#kv.get('armory-pending')) return false
      const expires = Date.now() + armoryTTL
      await this.ctx.storage.setAlarm(expires)
      this.#kv.put('armory-pending', {expires})
      const live = this.#live()
      this.ctx.storage.transactionSync(() => live.replace('a', JSON.stringify(record)))
      return true
    })
  }

  armorySignup(receipt, id, code, flow) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const pending = this.#kv.get('armory-pending')
      const now = Date.now()
      if (this.#kv.get('account') || !(pending?.expires > now)) return 'invalid'
      if (this.#activeGrants(now) >= 16) return 'limit'
      await this.#create({receipt, armory: true})
      this.#kv.delete('armory-pending')
      this.#kv.put('grant:' + id, {...flow, code})
      return 'ok'
    })
  }

  removeArmory(receipt) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#kv.get('account')
      if (!account?.armory || account.receipt !== receipt) return false
      await this.#erase()
      return true
    })
  }

  #owns(account, hash) {
    return Boolean(hash && (account?.upload === hash || account?.renewedFrom === hash))
  }

  #renew(req, account, hash) {
    const next = req.headers.get('X-Cloud-Renew-Hash')
    if (!next || (account.upload !== hash && account.upload !== next)) return {}
    if (next !== account.upload) {
      account.upload = next
      account.renewedFrom = hash
      this.#kv.put('account', account)
    }
    return {'X-ForeverLink-Upload-Token': req.headers.get('X-Cloud-Renew-Value')}
  }

  async remove(upload) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#kv.get('account')
      if (!account) return 'missing'
      if (!this.#owns(account, upload)) return 'denied'
      await this.#erase()
      return 'ok'
    })
  }

  rotate(upload, next, key, revokeConnections = false) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#account()
      if (!account) return false
      if (account.upload !== upload) {
        return Boolean(key && account.rotation?.key === key && account.rotation.from === upload &&
          Boolean(account.rotation.revokeConnections) === revokeConnections && account.upload === next)
      }
      if (this.#kv.get('pair')) await registry(this.env).clearPair(this.ctx.id.name)
      this.#disconnect()
      delete account.renewedFrom
      delete account.recoveryFrom
      account.upload = next
      if (key) account.rotation = {from: upload, key, revokeConnections}
      else delete account.rotation
      this.ctx.storage.transactionSync(() => {
        this.#kv.delete('pair')
        if (revokeConnections) this.#clearConnections()
        this.#kv.put('account', account)
      })
      return true
    })
  }

  recover(hash, next) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#account()
      if (account?.upload === next && account.recoveryFrom === hash) return true
      if (!this.#owns(account, hash)) return false
      this.#disconnect()
      this.ctx.storage.transactionSync(() => {
        this.#kv.delete('pair')
        this.#clearConnections()
        delete account.renewedFrom
        delete account.rotation
        this.#kv.put('account', {...account, upload: next, recoveryFrom: hash})
      })
      // A stale registry pointer grants nothing once the account's pair record is cleared.
      await registry(this.env).clearPair(this.ctx.id.name).catch(() => {})
      return true
    })
  }

  revokeConnections(upload) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#account()
      if (!this.#owns(account, upload)) return false
      if (this.#kv.get('pair')) await registry(this.env).clearPair(this.ctx.id.name)
      this.ctx.storage.transactionSync(() => {
        this.#kv.delete('pair')
        this.#clearConnections()
      })
      return true
    })
  }

  #clearConnections() {
    this.#recentReads = new Map()
    this.#kv.put('connect-generation', random(16))
    for (const prefix of ['offer:', 'link:', 'grant:', 'connect-pending:']) {
      for (const [key] of this.#kv.list({prefix})) this.#kv.delete(key)
    }
  }

  async #erase() {
    this.#disconnect()
    this.#recentReads = new Map()
    await this.ctx.storage.deleteAll()
    await registry(this.env).clearPair(this.ctx.id.name).catch(() => {})
    this.#state = undefined
  }

  // Each object wakes at its own deadline. Uploads advance the stored deadline without writing a new alarm.
  async alarm() {
    await this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#kv.get('account')
      if (!account) {
        const pending = this.#kv.get('armory-pending')
        if (pending?.expires > Date.now()) await this.ctx.storage.setAlarm(pending.expires)
        else if (pending) await this.#erase()
        return
      }
      const expires = Math.min(deadline(account), this.#pruneConnect(Date.now()))
      if (!(expires > Date.now())) return this.#erase()
      const raid = account.armory || !account.lastUpload ? Infinity : this.#live().pruneRaids()
      this.#recentReads.clear()
      await this.ctx.storage.setAlarm(Math.min(expires, raid))
    })
  }

  async pair(upload, hashes) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#account()
      if (!this.#owns(account, upload)) return {denied: true}
      const now = Date.now()
      const attempts = (this.#kv.get('pair-attempts') ?? []).filter(at => at > now - pairWindow)
      if (attempts.length >= pairLimit) return {retry: Math.ceil((attempts[0] + pairWindow - now) / 1000)}
      const expires = now + pairTTL
      for (const [index, hash] of hashes.entries()) {
        if (!await registry(this.env).setPair(this.ctx.id.name, hash, expires)) continue
        const id = random(12)
        this.#kv.put('pair-attempts', [...attempts, now])
        this.#kv.put('pair', {hash, expires, uses: pairUses, id})
        return {index, id, expires, uses: pairUses, connections: this.#connections(now)}
      }
      return {retry: 1}
    })
  }

  // The current code's state, so the companion can keep showing a code that still works instead of minting another.
  pairStatus(upload) {
    const account = this.#account()
    if (!account) return {expired: true}
    if (!this.#owns(account, upload)) return {denied: true}
    const now = Date.now()
    const pending = this.#kv.get('pair')
    const live = pending && pending.expires > now
    return {id: live ? pending.id ?? null : null, expires: live ? pending.expires : null,
      uses: live ? pending.uses ?? 1 : 0, connections: this.#connections(now)}
  }

  #character(account) {
    if (account.saved || account.label) return {label: account.label ?? null, saved: true}
    const snapshot = this.#live().read('p*')
    return {label: snapshot ? characterLabel(JSON.parse(snapshot)) : null, saved: !!snapshot}
  }

  #connections(now) {
    let connections = 0
    for (const [, grant] of this.#kv.list({prefix: 'grant:'})) {
      if (grant.refreshUntil > now) connections++
    }
    return connections
  }

  pairDetails(hash) {
    const account = this.#account()
    const pending = this.#kv.get('pair')
    if (!account || pending?.hash !== hash || pending.expires <= Date.now()) return null
    return {...this.#character(account), expires: pending.expires}
  }

  // A linked browser connects with one click: the companion offers a one-time link, the browser redeems it and
  // keeps a signed cookie naming this link. At most ten links are kept, for up to 180 days each.
  linkOffer(upload, nonce, expires) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#account()
      if (!this.#owns(account, upload)) return 'denied'
      const now = Date.now()
      let open = 0
      for (const [key, offer] of this.#kv.list({prefix: 'offer:'})) {
        if (offer.expires <= now) this.#kv.delete(key)
        else open++
      }
      if (open >= 5) return 'limit'
      this.#kv.put('offer:' + nonce, {expires})
      return 'ok'
    })
  }

  linkOfferDetails(nonce) {
    const account = this.#account()
    const offer = this.#kv.get('offer:' + nonce)
    return account && offer?.expires > Date.now() ? this.#character(account) : null
  }

  redeemLink(nonce, id) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const details = this.linkOfferDetails(nonce)
      if (!details) return null
      this.#kv.delete('offer:' + nonce)
      this.#addLink(id)
      return details
    })
  }

  #addLink(id) {
    const links = [...this.#kv.list({prefix: 'link:'})].sort(([, a], [, b]) => a.createdAt - b.createdAt)
    for (const [key] of links.slice(0, Math.max(0, links.length - 9))) this.#kv.delete(key)
    this.#kv.put('link:' + id, {createdAt: Date.now()})
  }

  linkDetails(id) {
    const account = this.#account()
    return account && this.#validLink(id, Date.now()) ? this.#character(account) : null
  }

  #validLink(id, now) {
    const link = this.#kv.get('link:' + id)
    return Number.isFinite(link?.createdAt) && link.createdAt + browserTTL > now ? link : null
  }

  linkAuthorize(link, id, code, flow) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now()
      const record = this.#validLink(link, now)
      if (!this.#account() || !record) return 'invalid'
      if (this.#activeGrants(now) >= 16) return 'limit'
      this.#kv.put('link:' + link, {...record, lastUsed: now})
      this.#kv.put('grant:' + id, {...flow, code})
      return 'ok'
    })
  }

  unlink(id) {
    this.#kv.delete('link:' + id)
  }

  connectOwner(upload) {
    const account = this.#account()
    // The old upload bearer can recover a lost renewal response elsewhere. Connect requires the current one.
    return upload && account?.upload === upload
      ? {generation: this.#kv.get('connect-generation') ?? null} : null
  }

  #pruneConnect(now) {
    let next = Infinity
    for (const [key, pending] of this.#kv.list({prefix: 'connect-pending:'})) {
      if (pending.expires <= now) this.#kv.delete(key)
      else next = Math.min(next, pending.expires)
    }
    return next
  }

  prepareConnect(id, upload, generation, claim, selected) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const owner = this.connectOwner(upload)
      if (!owner || owner.generation !== generation) return 'denied'
      const now = Date.now()
      if (claim.expires <= now || reviewOnly(claim.flow.redirect)) return 'invalid'
      this.#pruneConnect(now)
      const key = 'connect-pending:' + id
      const existing = this.#kv.get(key)
      if (existing?.version > claim.version) return 'superseded'
      if (existing?.version === claim.version) {
        return existing.identity.name === selected.name && existing.identity.wowAccount === selected.wowAccount ? 'ok' : 'invalid'
      }
      if (claim.approved || this.#kv.get('grant:' + id)) return 'invalid'
      const snapshot = await this.#live().document('snapshot')
      if (!snapshot) return 'snapshot_required'
      const character = snapshot.characters.find(entry => typeof entry?.name === 'string' && entry.name.normalize('NFC') === selected.name)
      if (!character) return 'character_mismatch'
      const {client, redirect, challenge, origin} = claim.flow
      const {level, job} = character
      const identity = {...selected, level: Number.isInteger(level) && level > 0 && level <= 255 ? level : null,
        job: typeof job === 'string' && /^[a-z ]{1,24}$/i.test(job)
          ? job.toLowerCase().replace(/\b[a-z]/g, letter => letter.toUpperCase()) : null}
      this.#kv.put(key, {client, redirect, challenge, origin, generation, version: claim.version, expires: claim.expires, identity})
      const alarm = await this.ctx.storage.getAlarm()
      if (alarm === null || claim.expires < alarm) await this.ctx.storage.setAlarm(claim.expires)
      return 'ok'
    })
  }

  #pendingConnect(id, generation, version) {
    const pending = this.#kv.get('connect-pending:' + id)
    return this.#account() && (this.#kv.get('connect-generation') ?? null) === generation &&
      pending?.generation === generation && pending.version === version && pending.expires > Date.now() ? pending : null
  }

  connectDetails(id, generation, version) {
    const pending = this.#pendingConnect(id, generation, version)
    return pending?.identity ?? null
  }

  finishConnect(id, generation, version, code, keyId) {
    const pending = this.#pendingConnect(id, generation, version)
    if (!pending || !signingKeys(this.env).some(key => key.id === keyId)) return 'invalid'
    const key = 'grant:' + id
    const now = Date.now()
    const existing = this.#kv.get(key)
    // A lost response can be replayed through the same browser until exchange or expiry.
    if (pending.issued) return existing?.code === code && existing.codeUntil > now ? 'ok' : 'invalid'
    if (existing || reviewOnly(pending.redirect)) return 'invalid'
    if (this.#activeGrants(now) >= 16) return 'limit'
    const {client, redirect, challenge, origin} = pending
    const codeUntil = Math.min(pending.expires, now + codeTTL)
    this.ctx.storage.transactionSync(() => {
      this.#kv.put(key, {client, redirect, challenge, origin, code, codeUntil, connect: true})
      this.#kv.put('connect-pending:' + id, {...pending, issued: true, expires: codeUntil})
    })
    return 'ok'
  }

  // Each connection uses up one of the code's uses. The last one clears the code.
  // A successful code connection also links the browser it came from, when given a link id.
  authorize(pair, id, code, flow, link) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const pending = this.#kv.get('pair')
      const now = Date.now()
      if (!this.#account() || pending?.hash !== pair || pending.expires <= now) return 'invalid'
      if (this.#activeGrants(now) >= 16) return 'limit'
      const uses = (pending.uses ?? 1) - 1
      if (uses > 0) this.#kv.put('pair', {...pending, uses})
      else {
        await registry(this.env).clearPair(this.ctx.id.name)
        this.#kv.delete('pair')
      }
      this.#kv.put('grant:' + id, {...flow, code})
      if (link) this.#addLink(link)
      return 'ok'
    })
  }

  // Reviewer access never consumes a code. At the connection limit the grant that lapses first makes room,
  // so the shared reviewer code keeps working for later reviews.
  reviewDetails() {
    const account = this.#account()
    return account ? {...this.#character(account), expires: Date.now() + pairTTL} : null
  }

  reviewAuthorize(id, code, flow) {
    return this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now()
      if (!this.#account()) return 'invalid'
      if (this.#activeGrants(now) >= 16) {
        const [oldest] = [...this.#kv.list({prefix: 'grant:'})]
          .sort(([, a], [, b]) => (a.refreshUntil ?? a.codeUntil) - (b.refreshUntil ?? b.codeUntil))[0]
        this.#kv.delete(oldest)
      }
      this.#kv.put('grant:' + id, {...flow, code, review: true})
      return 'ok'
    })
  }

  #activeGrants(now) {
    let active = 0
    for (const [key, grant] of this.#kv.list({prefix: 'grant:'})) {
      if ((grant.refreshUntil ?? grant.codeUntil) <= now) this.#kv.delete(key)
      else active++
    }
    return active
  }

  exchange(id, proof, next) {
    const account = this.#account()
    if (!account) return null
    const key = 'grant:' + id
    const grant = this.#kv.get(key)
    const now = Date.now()
    if (grant?.client !== proof.client || !issuedBy(grant, proof.origin)) return null
    if (reviewOnly(grant.redirect) && !grant.review) return null
    if (proof.kind === 'c') {
      if (grant.redirect !== proof.redirect || grant.challenge !== proof.challenge) return null
      if (grant.usedCode === proof.hash) {
        this.#kv.delete(key)
        return null
      }
      if (grant.code !== proof.hash || grant.codeUntil <= now) return null
      if (grant.connect) this.#kv.delete('connect-pending:' + id)
      if (account.pairedAt == null) this.#kv.put('account', {...account, pairedAt: now})
    } else {
      if (!(grant.refreshUntil > now)) return null
      if (grant.refresh !== proof.hash) {
        if (grant.previousRefresh === proof.hash && grant.previousUntil > now) {
          const variant = [next, ...(next.previous ?? [])].find(candidate =>
            grant.access === candidate.access && grant.refresh === candidate.refresh)
          if (variant) return {expires: grant.accessUntil, version: variant.version}
          return null
        }
        this.#kv.delete(key)
        return null
      }
    }
    const accessUntil = now + accessLifetime(grant.redirect)
    this.#kv.put(key, {client: grant.client, redirect: grant.redirect, challenge: grant.challenge, origin: grant.origin ?? proof.origin,
      ...(grant.review ? {review: true} : {}),
      usedCode: grant.usedCode ?? grant.code, access: next.access, refresh: next.refresh,
      ...(proof.kind === 'r' ? {previousRefresh: grant.refresh, previousUntil: Math.min(now + refreshRetryTTL, grant.refreshUntil)} : {}),
      accessUntil, refreshUntil: now + refreshTTL})
    return {expires: accessUntil, version: next.version}
  }

  revoke(id, proof) {
    const key = 'grant:' + id
    const grant = this.#kv.get(key)
    if (grant?.client === proof.client && issuedBy(grant, proof.origin) && grant[proof.kind === 'a' ? 'access' : 'refresh'] === proof.hash) this.#kv.delete(key)
  }

  #disconnect() {
    this.#pull?.finish('no_socket')
    for (const socket of this.ctx.getWebSockets()) socket.close(1000, 'Session ended')
  }

  #connect(req, hash) {
    const account = this.#account()
    if (!this.#owns(account, hash) || account.armory) return uploadDenied()
    if (this.env.CLOUD_UPLOADS_PAUSED === '1') return uploadPaused()
    this.#disconnect()
    const {0: client, 1: server} = new WebSocketPair()
    const renewal = this.#renew(req, account, hash)
    server.serializeAttachment({hash: account.upload, keyId: renewal['X-ForeverLink-Upload-Token'] ? signingKeys(this.env)[0].id : req.headers.get('X-Cloud-Key-ID')})
    this.ctx.acceptWebSocket(server)
    return new Response(null, {status: 101, webSocket: client, headers: renewal})
  }

  livePullDeadline(finish) {
    const timer = setTimeout(() => finish('timeout'), 2500)
    return () => clearTimeout(timer)
  }

  async #freshLive() {
    const socket = this.ctx.getWebSockets().find(ws => ws.readyState === WebSocket.OPEN)
    if (!socket || this.env.CLOUD_UPLOADS_PAUSED === '1' || this.env.CLOUD_LIVE_MODE === 'polling') return {outcome: 'no_socket'}
    if (this.#live().captureAge() <= liveFresh) return {outcome: 'fresh'}
    const started = performance.now()
    const status = await this.#requestPull(socket)
    const waitMs = performance.now() - started
    const outcome = status === true ? (waitMs > livePullTarget ? 'late' : 'fresh')
      : status === 'no_socket' ? status : 'timeout'
    return {outcome, waitMs, timedOut: status === 'timeout'}
  }

  async #requestPull(socket) {
    if (!this.#pull) {
      const id = random(12)
      let finish
      const done = new Promise(resolve => { finish = resolve })
      const cancelDeadline = this.livePullDeadline(finish)
      this.#pull = {id, socket, done, finish}
      try { socket.send(JSON.stringify({type: 'pull', id})) } catch { finish('no_socket') }
      try {
        const status = await done
        if (status !== true && this.#account()) {
          const usage = this.#usage()
          usage.lastQuestion = Date.now()
          this.#kv.put('usage', usage)
        }
        return status
      } finally {
        cancelDeadline()
        this.#pull = undefined
      }
    } else return this.#pull.done
  }

  async webSocketMessage(socket, message) {
    const pending = this.#pull
    if (pending?.socket !== socket || socket.readyState !== WebSocket.OPEN ||
        typeof message !== 'string' || message.length > socketLiveLimit) return
    const size = encoder.encode(message).byteLength
    if (size > socketLiveLimit) return
    let data
    try { data = JSON.parse(message) } catch { return }
    if (data?.type !== 'live' || pending.id !== data.id) return
    if (!/^[\w-]{16}$/.test(data?.id ?? '')) return
    const {hash, keyId} = socket.deserializeAttachment() ?? {}
    if (!signingKeys(this.env).some(key => key.id === keyId)) { socket.close(1008, 'Credential expired'); return }
    const result = await this.ctx.blockConcurrencyWhile(async () => {
      const account = this.#account()
      if (account?.upload !== hash || socket.readyState !== WebSocket.OPEN) return uploadDenied()
      if (this.env.CLOUD_ENABLED !== '1' || this.env.CLOUD_UPLOADS_PAUSED === '1') return uploadPaused()
      const limited = await this.#admit('upload', size)
      if (limited) return limited
      return this.#upload('/live', data.doc, account, false, true)
    })
    const ok = result.status === 204
    const retry = Number(result.headers.get('Retry-After')) || undefined
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({type: 'ack', id: data.id, ok, status: result.status, retry,
      checkpoint: result.headers.get('X-ForeverLink-Live-Checkpoint') === '1',
      excluded: Number(result.headers.get('X-ForeverLink-History-Excluded')) || 0}))
    if (pending?.id === data.id) pending.finish(ok)
    if (retry) socket.close(1000, 'Session ended')
  }

  webSocketClose(socket) {
    if (this.#pull?.socket === socket) this.#pull.finish('no_socket')
    if (socket.readyState !== WebSocket.CLOSED) socket.close(1000, 'Session ended')
  }

  webSocketError(socket) { this.webSocketClose(socket) }

  #usage() {
    const today = Math.floor(Date.now() / day)
    const saved = this.#kv.get('usage')
    return saved?.day === today ? saved : {day: today, read: 0, upload: 0, bytes: 0,
      lastQuestion: saved?.lastQuestion, lastLive: saved?.lastLive}
  }

  async #admit(lane, bytes, usage = this.#usage(), question = false) {
    const reset = Math.max(1, Math.ceil(((usage.day + 1) * day - Date.now()) / 1000))
    const elevated = this.#exempt && (lane === 'read' || lane === 'upload')
    const limit = Math.max(accountRequestLimit[lane](this.env), elevated ? 5_000 : 0)
    const remaining = limit - (usage[lane] ?? 0)
    const mcpLane = lane === 'read' || lane === 'protocol'
    if (remaining < 1) {
      const message = mcpLane ? mcpQuotaMessage(lane, reset)
        : 'Daily request quota reached. It resets at midnight UTC.'
      return rateLimited('daily_request_quota', message, reset, {'X-Cloud-Quota-Lane': lane})
    }
    if (lane === 'upload' && usage.bytes + bytes > Math.max(byteLimit(this.env), elevated ? 256 << 20 : 0)) {
      return rateLimited('daily_upload_bytes', 'Daily upload byte quota reached. It resets at midnight UTC.', reset, {'X-Cloud-Quota-Lane': lane})
    }
    const leases = usage.leases ??= {}
    const lease = leases[lane] ??= {requests: 0, bytes: 0}
    if (lease.requests < 1 || lease.bytes < bytes) {
      const wanted = lease.requests ? 0 : Math.min(batchSize[lane], remaining)
      const needed = Math.max(0, bytes - lease.bytes)
      const target = needed ? Math.max(needed, 512 << 10) : 0
      const budget = await registry(this.env).reserveData(lane, wanted, needed, target)
      if (budget.error) {
        const message = mcpLane ? mcpQuotaMessage(lane, budget.retry, true)
          : 'ForeverLink Cloud reached its daily capacity. Try again after midnight UTC.'
        return fail(503, budget.error, message, {'Retry-After': String(budget.retry)})
      }
      if (usage.day !== budget.day) return this.#admit(lane, bytes, this.#usage(), question)
      lease.requests += budget.requests
      lease.bytes += budget.bytes
    }
    lease.requests--
    lease.bytes -= bytes
    usage[lane] = (usage[lane] ?? 0) + 1
    if (lane === 'upload') usage.bytes += bytes
    if (question) usage.lastQuestion = Date.now()
    this.#kv.put('usage', usage)
  }

  #adapter(beforeTool, companionAccount) {
    return {LIVE: {idFromName: () => '', get: () => ({
      callTool: async (name, args, {renderCard}) => {
        await beforeTool(name)
        return this.#live().callTool(name, args, {waitForFirstSave: companionAccount, renderCard})
      },
    })}}
  }

  async #upload(path, input, account, final = false, socket = false, checkpoint = false) {
    const upload = normalizeUpload(path, input, {hosted: true})
    if (!upload) return fail(400, 'invalid_upload', 'Check the upload document and the ForeverLink companion version.')
    const {kind, market, doc} = upload
    clean(doc)
    if (final && doc.heartbeat?.gameRunning !== false) return fail(409, 'invalid_game_close', 'A game-close capture needs an explicit stopped-game heartbeat.')
    const state = this.#live()
    const saved = kind ? await state.putDocument(kind, doc) : await state.put(doc, market, {checkpoint})
    if (saved === false) return fail(409, 'outdated_upload', 'The upload conflicts with a newer capture or a different character.')
    this.#recentReads = new Map()
    const label = kind === 'snapshot' ? characterLabel(doc) : undefined
    if (final || !account.lastUpload || Date.now() - account.lastUpload >= uploadFreshnessInterval ||
        (label !== undefined && (!account.saved || account.label !== label))) {
      account.lastUpload = Date.now()
      if (label !== undefined) {
        account.saved = true
        account.label = label
      }
      this.#kv.put('account', account)
    }
    const headers = saved?.history ? {'X-ForeverLink-History-Excluded': String(saved.history.excluded)} : {}
    if (saved?.checkpoint) headers['X-ForeverLink-Live-Checkpoint'] = '1'
    if (socket || path !== '/live') return empty(204, {...acceptGzip, ...headers})
    const interval = fallbackInterval(this.env, this.#usage())
    return empty(204, {...acceptGzip, ...headers, 'X-ForeverLink-Live-Interval': String(interval), 'X-ForeverLink-Pull': '1'})
  }

  #mcpAccount(req, url) {
    const hash = req.headers.get('X-Cloud-Hash')
    const account = this.#account()
    const key = 'grant:' + req.headers.get('X-Cloud-Grant')
    const grant = this.#kv.get(key)
    if (grant && reviewOnly(grant.redirect) && !grant.review) {
      this.#kv.delete(key)
      return null
    }
    if (!account || !hash || grant?.access !== hash || grant.accessUntil <= Date.now() || !issuedBy(grant, url.origin)) return null
    return account
  }

  async #mcp(req, url, account, message) {
    const call = message?.method === 'tools/call'
    const params = message?.params
    const args = params?.arguments
    const toolArgs = args && typeof args === 'object' && !Array.isArray(args) ? args : {}
    const read = call && params?.name !== feedbackName
    const grantKey = 'grant:' + req.headers.get('X-Cloud-Grant')
    const client = req.headers.get('X-Cloud-Client')
    const waitUntil = pending => this.ctx.waitUntil(pending)
    const identity = this.ctx.id.toString()
    const metric = call && this.env.USAGE ? startMetric(params?.name, toolArgs,
      client && client !== 'other' ? client : this.#kv.get(grantKey)?.clientFamily ?? 'other',
      usageWriter(this.env, identity), waitUntil) : undefined
    const id = message?.id
    const name = read ? resolveTool(params?.name, toolArgs) : null
    const pullNeeded = read && !account.armory && needsLivePull(name, toolArgs)
    const retryable = read && message.jsonrpc === '2.0' && !account.armory && !toolArgs.armory &&
      (id === null || Number.isFinite(id) || (typeof id === 'string' && id.length <= 128)) &&
      captureReads.has(name)
    const key = retryable ? await digest(JSON.stringify([url.origin, req.headers.get('X-Cloud-Hash'), params], orderedKeys)) : null
    const connected = pullNeeded && this.env.CLOUD_LIVE_MODE !== 'polling' &&
      this.ctx.getWebSockets().some(socket => socket.readyState === WebSocket.OPEN)
    const admission = await this.ctx.blockConcurrencyWhile(async () => {
      if (!this.#mcpAccount(req, url)) return mcpDenied(url.origin)
      const cache = this.#recentReads
      const now = Date.now()
      const usage = this.#usage()
      const hit = key && cache.get(key)
      if (hit && hit.expires > now && hit.day === usage.day) return {hit}
      const limited = await this.#admit(read ? 'read' : 'protocol', 0, usage, pullNeeded && !connected)
      if (limited) return limited
      if (!key) return {}
      const entry = {...Promise.withResolvers(), expires: now + readRetryWindow, day: usage.day}
      if (cache.size >= maxRecentReads) cache.delete(cache.keys().next().value)
      cache.set(key, entry)
      return {entry, cache}
    })
    if (admission instanceof Response) {
      metric?.finish(String(admission.status))
      return admission
    }
    if (admission.hit) {
      const reply = await admission.hit.promise
      if (!this.#mcpAccount(req, url)) {
        metric?.finish('401')
        return mcpDenied(url.origin)
      }
      if (!reply) {
        metric?.finish('503')
        return fail(503, 'temporarily_unavailable', 'ForeverLink Cloud could not complete the request. Try again later.')
      }
      if (admission.hit.timedOut) metric?.timedOut()
      return mcpResponse({...reply, id}, url.origin, false, undefined, metric)
    }
    if (message?.method === 'initialize') {
      const family = clientFamily(params?.clientInfo?.name)
      const grant = family !== 'other' && this.#mcpAccount(req, url) && this.#kv.get(grantKey)
      if (grant && grant.clientFamily !== family) this.#kv.put(grantKey, {...grant, clientFamily: family})
    }
    const {entry} = admission
    let cache = admission.cache
    let reply
    const adapter = this.#adapter(async () => {
      if (pullNeeded) {
        const pull = await this.#freshLive()
        metric?.pull(pull)
        if (pull.timedOut) {
          metric?.timedOut()
          if (entry) entry.timedOut = true
        }
      }
      if (!this.#mcpAccount(req, url)) throw Error('Connection ended')
      // A fresh socket pull can replace the generation before the tool starts reading.
      if (entry && cache !== this.#recentReads && !this.#recentReads.has(key) && this.#recentReads.size < maxRecentReads) {
        cache = this.#recentReads
        cache.set(key, entry)
      }
    }, !account.armory)
    try {
      const response = await dispatchMcp(message, url.origin, adapter, undefined, (result, observer) => {
        reply = result
        return mcpResponse(result, url.origin, read, toolResult => {
          if (account.armory && toolResult && !toolResult.isError) {
            const current = this.#account()
            if (current) this.#kv.put('account', {...current, lastCall: Date.now()})
          }
        }, observer)
      }, {metric, privateLabel: account.label, saveFeedback: row => {
        if (!this.env.USAGE || !this.#mcpAccount(req, url)) throw Error('Feedback unavailable')
        if (!reserveFeedback(this.#kv)) return false
        background(waitUntil, () => usageWriter(this.env, identity, true)(row))
        return true
      }})
      return this.#mcpAccount(req, url) ? response : mcpDenied(url.origin)
    } finally {
      if (entry) {
        if ((!reply?.result || reply.result.isError) && cache.get(key) === entry) cache.delete(key)
        entry.resolve(reply)
      }
    }
  }

  async fetch(req) {
    const url = new URL(req.url)
    const hash = req.headers.get('X-Cloud-Hash')
    if (url.pathname === '/live/socket') {
      if (this.env.CLOUD_LIVE_MODE === 'polling') return empty(426)
      return this.#connect(req, hash)
    }
    if (url.pathname === '/live/status') {
      if (!this.#owns(this.#account(), hash)) return uploadDenied()
      return this.ctx.blockConcurrencyWhile(async () => {
        const usage = this.#usage()
        const limited = await this.#admit('status', 0, usage)
        if (limited) return limited
        const interval = fallbackInterval(this.env, usage)
        const hot = interval < idleLiveInterval
        const waiting = hot && (usage.lastQuestion ?? 0) > (usage.lastLive ?? 0)
        const retry = Math.max(0, Math.ceil(((usage.lastLive ?? 0) - Date.now()) / 1000 + interval))
        return json(200, {hot, due: waiting && retry === 0, ...(waiting && retry > 0 ? {retry} : {})})
      })
    }
    if (uploads.has(url.pathname)) {
      let wire
      let input
      try {
        wire = await boundedBody(req, uploads.get(url.pathname))
        input = JSON.parse(decoder.decode(await decodeUpload(req.headers.get('X-Cloud-Encoding') ?? '', wire, uploads.get(url.pathname))))
      } catch (error) {
        return fail(error instanceof InputError ? error.status : 400, 'invalid_request', 'Check the request format and size.')
      }
      return this.ctx.blockConcurrencyWhile(async () => {
        const account = this.#account()
        if (!this.#owns(account, hash)) return uploadDenied()
        if (this.env.CLOUD_UPLOADS_PAUSED === '1') return uploadPaused()
        const usage = this.#usage()
        const live = url.pathname === '/live'
        const final = live && req.headers.get('X-Cloud-Game-Closed') === '1'
        const wait = Math.ceil(((usage.lastLive ?? 0) - Date.now()) / 1000 + fallbackInterval(this.env, usage))
        if (live && !final && req.headers.get('X-Cloud-Checkpoint') !== '1' && wait > 0) {
          return rateLimited('live_interval', 'Live uploads are too frequent.', wait, {'X-Cloud-Quota-Lane': 'upload'})
        }
        if (live && !final) usage.lastLive = Date.now()
        const limited = await this.#admit('upload', wire.byteLength, usage)
        if (limited) return limited
        const response = await this.#upload(url.pathname, input, account, final, false,
          req.headers.get('X-Cloud-Checkpoint') === '1')
        if (response.status !== 204) return response
        for (const [key, value] of Object.entries(this.#renew(req, account, hash))) response.headers.set(key, value)
        return response
      })
    }
    if (url.pathname !== '/mcp') return empty(404)
    const account = this.#mcpAccount(req, url)
    if (!account) return mcpDenied(url.origin)
    if (req.method !== 'POST') return empty(405, {Allow: 'POST'})
    let message
    try { message = JSON.parse(decoder.decode(await boundedBody(req, 32768))) }
    catch (error) { return empty(error instanceof InputError ? error.status : 400) }
    return this.#mcp(req, url, account, message)
  }
}
