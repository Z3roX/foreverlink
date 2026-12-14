import assert from 'node:assert/strict'
import {execFile, spawn, spawnSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {once} from 'node:events'
import {existsSync} from 'node:fs'
import {mkdtemp, readdir, readFile, rm, stat} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {gzipSync} from 'node:zlib'
import {createRequire} from 'node:module'
import {test} from 'node:test'
import {join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Miniflare, convertV4MiniflareOptions} from 'miniflare'
import demo from '../demo/character.json' with {type: 'json'}
import helperRelease from '../data/helper-release.json' with {type: 'json'}
import explorationCatalog from '../data/exploration.json' with {type: 'json'}
import {checkIconRoutes, checkServerIcons} from './check-icons.mjs'
import {credential, mac, redirectProvider} from '../cloud/protocol.mjs'

const run = promisify(execFile)
const project = fileURLToPath(new URL('..', import.meta.url))
const build = spawnSync(process.execPath, ['server/deploy.mjs', '--cloud', '--dry-run'], {cwd: project, encoding: 'utf8', env: {...process.env, CLOUD_ENABLED: '1'}})
assert.equal(build.status, 0, build.stderr)
const folder = resolve(project, '.wrangler/cloud/dry-run')
const host = 'https://cloud.fixture.example'
const callbacks = ['https://chatgpt.com/connector_platform_oauth_redirect', 'https://claude.ai/api/mcp/auth_callback']
const day = 86400_000
const verifier = 'Z'.repeat(55)
const sha = value => createHash('sha256').update(value).digest('base64url')
const auth = token => ({Authorization: 'Bearer ' + token})
const confirmBrowser = (f, url, headers) =>
  f.fieldPost('/link', {t: new URL(url).searchParams.get('t')}, {Origin: host, ...headers})
const fixtures = {
  a: {region: 'US', savedUTC: {}, markets: {}, characters: [{id: 'fixture-a', job: 'HUNTER', copper: 10101}]},
  b: {region: 'US', savedUTC: {}, markets: {}, characters: [{id: 'fixture-b', job: 'MAGE', copper: 20202}]},
}

const html = (await readdir(folder)).filter(file => file.endsWith('.html'))
// Synthetic TradeSkillMaster region files for the cron. Other outbound requests pass through unchanged.
const tsmRequests = []
const tsmCsv = 'itemId,name,marketValue,historical,avgSalePrice,saleRate,soldPerDay,updatedAt\n' +
  '2,Fixture Ore,120,110,100,0.5,40.25,' + new Date(Date.now() - 3600_000).toISOString() + '\n'
const tsmService = request => {
  const url = new URL(request.url)
  if (url.origin !== 'https://public-data.tradeskillmaster.com') return fetch(request)
  tsmRequests.push([url.pathname, request.headers.get('User-Agent')])
  return new Response(tsmCsv, {headers: {'Content-Type': 'text/csv'}})
}
const blizzardRequests = []
let auctionObserved = new Date(Date.now() - 3600_000).toUTCString()
const gearObserved = auctionObserved
let brokenAuctionShape = false, updatedAuction = false
async function fakeBlizzard(request) {
  const url = new URL(request.url)
  if (url.hostname === 'public-data.tradeskillmaster.com') return new Response(tsmCsv)
  blizzardRequests.push(url.pathname)
  if (url.origin === 'https://oauth.battle.net') {
    assert.equal(request.method, 'POST')
    assert.equal(request.headers.get('Authorization'), 'Basic ' + btoa('id-fixture:secret-fixture'))
    assert.equal(await request.text(), 'grant_type=client_credentials')
    return Response.json({access_token: 'token-fixture', expires_in: 3600})
  }
  assert.equal(url.origin, 'https://eu.api.blizzard.com')
  assert.equal(url.searchParams.get('namespace'), 'dynamic-forever-eu')
  assert.equal(request.headers.get('Authorization'), 'Bearer token-fixture')
  if (url.pathname.endsWith('/auctions/')) return Response.json({auctions: [
    {id: 110, name: 'Alliance Auction House'}, {id: 111, name: 'Alliance Auction House'},
    {id: 114, name: 'Horde Auction House'}, {id: 117, name: 'Blackwater Auction House'},
  ]})
  const commodity = url.pathname.endsWith('/commodities')
  const id = Number(url.pathname.split('/').at(commodity ? -2 : -1))
  const modified = commodity ? auctionObserved : gearObserved
  if (!(commodity && brokenAuctionShape) && request.headers.get('If-Modified-Since') === modified) {
    return new Response(null, {status: 304})
  }
  const auctions = [{id: commodity && updatedAuction ? 12346 : 12345, item: {id: commodity ? 2 : 4}, quantity: 6,
    ...(commodity ? {unit_price: 120} : {buyout: 720}), time_left: 'LONG',
    owner: 'owner-fixture', seller: 'seller-fixture'}]
  return Response.json(commodity ? (brokenAuctionShape ? {} : {auctions}) : {id, auctions},
    {headers: {'Last-Modified': modified}})
}
const options = {
  modulesRoot: folder,
  modules: [
    {type: 'ESModule', path: resolve(folder, 'inspect.mjs'), contents: `
      import worker, {CloudAccount as Account, CloudRegistry as Registry, CloudUsage as Usage,
        LiveState, PublicAuctionMarket as AuctionMarket} from './worker.js'
      export class PublicAuctionMarket extends AuctionMarket {
        fixtureAuctionStorage() {
          const {kv, sql} = this.ctx.storage
          return JSON.stringify({cache: Object.fromEntries(kv.list()), snapshots: sql.exec('SELECT * FROM auction_snapshots').toArray(),
            summary: sql.exec('SELECT data FROM auction_summaries').toArray()})
        }
        fixtureAuctionDemand() {
          return JSON.stringify(Object.fromEntries([...this.ctx.storage.kv.list({prefix: 'd:'})].map(([key, value]) => [key.slice(2), value])))
        }
        fixtureAuctionRetention(now) {
          const {sql} = this.ctx.storage
          const day = 86400000
          for (const [days, daily] of [[8, 0], [8, 1], [91, 1]]) {
            const at = now - days * day + daily
            sql.exec('INSERT INTO auction_snapshots VALUES (?, ?, NULL, ?)', at, at, daily)
            sql.exec("INSERT INTO auction_summaries VALUES (?, 9, 9, '[]')", at)
          }
          return super.alarm()
        }
      }
      export class CloudUsage extends Usage {
        usageRows() {
          return Object.fromEntries(['daily_calls', 'daily_accounts', 'feedback'].map(table =>
            [table, this.ctx.storage.sql.exec('SELECT * FROM ' + table).toArray()]))
        }
        pullRows() { return this.ctx.storage.sql.exec('SELECT * FROM daily_pulls').toArray() }
        seedExpired() {
          const old = Math.floor(Date.now() / 86400000) - 31
          this.ctx.storage.sql.exec('INSERT INTO daily_accounts VALUES (?, ?)', old, 'expired')
          this.ctx.storage.sql.exec("INSERT INTO daily_pulls VALUES (?, 'character', 'detail', 1, 'timeout', 2500, 1)", old)
        }
        pruneForTest() { return super.alarm() }
      }
      export default {
        ...worker,
        async fetch(req, env, ctx) {
          if (new URL(req.url).pathname === '/__fixture_cron') {
            const jobs = []
            const at = new URL(req.url).searchParams.get('at')
            worker.scheduled(at ? {scheduledTime: Number(at)} : {}, env, {waitUntil: job => jobs.push(job)})
            await Promise.all(jobs)
            return new Response(null, {status: 204})
          }
          if (new URL(req.url).pathname === '/__fixture_registration_log') {
            const messages = []
            const warn = console.warn
            console.warn = (...args) => messages.push(args)
            try {
              const response = await worker.fetch(new Request(new URL('/register', req.url), req), env, ctx)
              return Response.json({status: response.status, messages})
            } finally { console.warn = warn }
          }
          if (env.FIXTURE_BLOCK_CONNECT === '1') {
            return worker.fetch(req, {...env, ACCOUNTS: null, REGISTRY: null, CONNECT_RATE: {limit: async () => ({success: false})}}, ctx)
          }
          return worker.fetch(req, env, ctx)
        },
      }
      export class CloudAccount extends Account {
        livePullDeadline(finish) {
          if (this.env.FIXTURE_CONTROLLED_PULL !== '1') return super.livePullDeadline(finish)
          this.expirePull = finish
          return () => { this.expirePull = null }
        }
        async fixtureReleasePull(reads) {
          while ((this.ctx.storage.kv.get('usage')?.read ?? 0) < reads) {
            await new Promise(resolve => setTimeout(resolve, 1))
          }
          await new Promise(resolve => setTimeout(resolve, 0))
          if (!this.expirePull) throw Error('No pull waiting for the fixture deadline')
          this.expirePull('timeout')
        }
        async fixtureLateReply(message) {
          if (!this.ctx.getWebSockets()[0]) throw Error('No fixture socket')
          return this.webSocketMessage(this.ctx.getWebSockets()[0], message)
        }
        seedLegacyCapture(doc) {
          const {sql} = this.ctx.storage
          sql.exec('CREATE TABLE IF NOT EXISTS live (k TEXT PRIMARY KEY, v TEXT NOT NULL)')
          sql.exec("INSERT INTO live VALUES ('000000', ?)", JSON.stringify(doc))
        }
        inspect() {
          const {sql, kv} = this.ctx.storage
          const tables = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('live', 'farm_event', 'combat_event')").toArray()
          return {data: Object.fromEntries(kv.list()), tables: tables.map(row => row.name)}
        }
        async expire(name, ms) {
          const kv = this.ctx.storage.kv
          const value = kv.get(name)
          kv.put(name, {...value, ...ms})
          return this.ctx.storage.getAlarm()
        }
        async runRetention() { await this.alarm(); return this.ctx.storage.getAlarm() }
        async fixtureRaidRetention(now) {
          const epoch = Date.now
          try {
            Date.now = () => now
            await this.ctx.storage.deleteAlarm()
            const next = await this.runRetention()
            const {sql} = this.ctx.storage
            return {next, rows: sql.exec('SELECT key FROM raid_event ORDER BY at').toArray().map(r => r.key),
              daily: sql.exec('SELECT coalesce(sum(count),0) AS n FROM raid_event_daily').one().n}
          } finally { Date.now = epoch }
        }
        fixtureOldFarm(now) {
          const {sql} = this.ctx.storage
          sql.exec('CREATE TABLE farm_event (owner TEXT NOT NULL, key TEXT NOT NULL, at REAL NOT NULL, json TEXT NOT NULL, PRIMARY KEY (owner, key))')
          sql.exec("INSERT INTO farm_event VALUES ('fixture-a', 'old', ?, '{}'), ('fixture-a', 'fresh', ?, '{}')", now - 15 * 86400, now - 60)
        }
        fixtureFarmSummary() {
          return this.ctx.storage.sql.exec("SELECT count, newest FROM farm_event_daily WHERE owner = 'fixture-a' ORDER BY day").toArray()
        }
        async scheduleRetention() { await this.ctx.storage.setAlarm(Date.now()) }
        async fixtureColdDay(grant, hash, origin) {
          const epoch = Date.now
          const start = Math.floor(epoch() / 86400000) * 86400000
          const statuses = []
          const kv = this.ctx.storage.kv
          await this.expire('grant:' + grant, {accessUntil: start + 86400000})
          const previous = kv.get('usage')
          kv.delete('usage')
          try {
            for (let i = 0; i < 192; i++) {
              Date.now = () => start + Math.floor(i / 2) * 900000 + i % 2
              const cold = new Account(this.ctx, this.env)
              statuses.push((await cold.fetch(new Request(origin + '/mcp', {
                method: 'POST', headers: {'X-Cloud-Hash': hash, 'X-Cloud-Grant': grant},
                body: JSON.stringify({jsonrpc: '2.0', id: i, method: 'tools/call',
                  params: {name: 'character', arguments: {view: 'sources'}}}),
              }))).status)
            }
            return {statuses, reads: this.ctx.storage.kv.get('usage').read}
          } finally {
            Date.now = epoch
            if (previous) kv.put('usage', previous)
          }
        }
        async fixtureColdLive() {
          const now = Date.now() / 1000
          const doc = (money, at) => ({version: 1, updatedAt: at, currentCharacter: 'fixture-a',
            heartbeat: {at, gameRunning: true}, characters: {'fixture-a': {sections: {player: {eventTime: at, data: {money}}}}}})
          const warm = new LiveState(this.ctx, {hosted: true})
          await warm.put(doc(100, now - 1))
          const saved = await warm.put(doc(200, now))
          const cold = new LiveState(this.ctx, {hosted: true})
          return {checkpoint: saved.checkpoint, age: cold.captureAge(), money: cold.get(false).characters['fixture-a'].sections.player.data.money}
        }
        seedActiveConnectGrants(count) {
          for (let i = 0; i < count; i++) this.ctx.storage.kv.put('grant:fixture-' + i, {refreshUntil: Date.now() + 600000})
        }
        clearConnectFixtureGrant(index) { this.ctx.storage.kv.delete('grant:fixture-' + index) }
        dropNextConnectFinish() { this.dropFinish = true }
        finishConnect(...args) {
          const result = super.finishConnect(...args)
          if (!this.dropFinish || result !== 'ok') return result
          this.dropFinish = false
          throw Error('Synthetic interruption after the account stores the code')
        }
        readLive(prefix) {
          const rows = this.ctx.storage.sql.exec('SELECT v FROM live WHERE k GLOB ? ORDER BY k', prefix + '*').toArray()
          return JSON.parse(rows.map(row => row.v).join(''))
        }
      }
      export class CloudRegistry extends Registry {
        expireConnect(id) { this.ctx.storage.sql.exec('UPDATE connect_transactions SET expires = 0, retain_until = 0 WHERE id = ?', id) }
        connectCount() { return this.ctx.storage.sql.exec('SELECT count(*) AS n FROM connect_transactions').one().n }
        connectRecord(id) { return this.ctx.storage.sql.exec('SELECT * FROM connect_transactions WHERE id = ?', id).toArray()[0] }
        seedConnectLimit(key, count) {
          this.ctx.storage.sql.exec('INSERT OR REPLACE INTO connect_limits VALUES (?, ?, ?)', key, Math.floor(Date.now() / 60000), count)
        }
        dropNextConnectConfirmation() { this.dropConfirm = true }
        confirmConnect(...args) {
          if (!this.dropConfirm) return super.confirmConnect(...args)
          this.dropConfirm = false
          throw Error('Synthetic interruption between grant preparation and request confirmation')
        }
        expirePair(id) {
          this.ctx.storage.sql.exec("UPDATE records SET expires = 0 WHERE account = ?", id)
        }
        countPair(id) {
          return this.ctx.storage.sql.exec("SELECT count(*) AS n FROM records WHERE account = ?", id).one().n
        }
        clientRecord(id) { return this.client(id) }
        // Legacy clients carry a single redirect and may predate origin binding.
        useLegacyClientRecord(id, keepOrigin = true) {
          const {redirectUris, method, secret, origin} = this.client(id)
          const record = {redirect: redirectUris[0], method, secret, origin: keepOrigin ? origin : undefined}
          this.ctx.storage.sql.exec('UPDATE records SET value = ? WHERE key = ?', JSON.stringify(record), 'client:' + id)
        }
        clientExpiry(id) {
          return this.ctx.storage.sql.exec('SELECT expires FROM records WHERE key = ?', 'client:' + id).one().expires
        }
        seedPairFailures(count) {
          const minute = Math.floor(Date.now() / 60000)
          this.ctx.storage.sql.exec('INSERT OR REPLACE INTO records VALUES (?, ?, ?, NULL)',
            'limit:pair:' + minute, (minute + 1) * 60000, count)
        }
        pairFailures() {
          const key = 'limit:pair:' + Math.floor(Date.now() / 60000)
          return this.ctx.storage.sql.exec('SELECT value FROM records WHERE key = ?', key).one().value
        }
        seedSignupTotal(count) {
          const day = Math.floor(Date.now() / 86400000)
          this.ctx.storage.sql.exec('INSERT OR REPLACE INTO records VALUES (?, ?, ?, NULL)',
            'limit:signup:' + day, (day + 1) * 86400000, count)
        }
        seedRegistrationTotal(count) {
          const minute = Math.floor(Date.now() / 60000)
          this.ctx.storage.sql.exec('INSERT OR REPLACE INTO records VALUES (?, ?, ?, NULL)',
            'limit:register:' + minute, (minute + 1) * 60000, count)
        }
        resetBudget() {
          this.ctx.storage.sql.exec("DELETE FROM records WHERE key LIKE 'budget:%'")
        }
      }
    `},
    {type: 'ESModule', path: resolve(folder, 'worker.js')},
    ...html.map(file => ({type: 'Text', path: resolve(folder, file)})),
  ],
  compatibilityDate: '2026-03-17',
  outboundService: tsmService,
  durableObjects: {
    ACCOUNTS: {className: 'CloudAccount', useSQLite: true},
    REGISTRY: {className: 'CloudRegistry', useSQLite: true},
  },
  bindings: {CLOUD_ORIGIN: host, CLOUD_ENABLED: '1', CLOUD_SIGNING_KEY: 'synthetic-key-material-for-local-tests-only',
    CLOUD_OPENAI_CHALLENGE: 'synthetic-domain-proof', CLOUD_MUSE_CHALLENGE: 'a'.repeat(64)},
}

async function pullRows(f, count) {
  const stub = await f.usage()
  for (let i = 0; i < 50; i++) {
    const rows = await stub.pullRows()
    if (rows.reduce((sum, row) => sum + row.calls, 0) === count) return rows
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail(`Expected ${count} recorded pull metrics, got ${JSON.stringify(await stub.pullRows())}`)
}

async function runtime(run, vars = {}, extra = {}) {
  const config = {...options, ...extra, bindings: {...options.bindings, ...vars}}
  const mf = new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(config) : config)
  const at = (origin, path, init) => mf.dispatchFetch(origin + path, {redirect: 'manual', ...init})
  const request = (path, init) => at(host, path, init)
  const post = (path, body, headers = {}, type = 'application/x-www-form-urlencoded') =>
    request(path, {method: 'POST', body, headers: {'Content-Type': type, ...headers}})
  const fieldPost = (path, fields, headers) => post(path, new URLSearchParams(fields).toString(), headers)
  const signUp = async () => {
    const response = await post('/v1/accounts')
    assert.equal(response.status, 201, 'register companion account')
    return response.json()
  }
  const pair = async account => {
    const response = await post('/v1/pairing', undefined, auth(account.upload_token))
    assert.equal(response.status, 201, 'issue pairing code')
    const data = await response.json()
    assert.equal(data.expires_in, 1800)
    assert.equal(data.uses_left, 6)
    assert.match(data.pairing_id, /^[\w-]{16}$/)
    assert.match(data.pairing_code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/)
    return data.pairing_code
  }
  const put = (path, value, doc, extra) => request(path, {method: 'PUT', body: JSON.stringify(doc),
    headers: {...auth(value), ...extra}})
  const mcp = (value, method, params, requestedAccount) => post('/mcp?account=' + (requestedAccount ?? ''),
    JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
    {...auth(value), 'X-Cloud-Hash': 'untrusted', 'X-Cloud-Grant': 'untrusted', 'X-Account-Id': requestedAccount ?? ''},
    'application/json')
  const register = (redirect, method = 'none', headers = {}) => post('/register',
    JSON.stringify({redirect_uris: Array.isArray(redirect) ? redirect : [redirect], token_endpoint_auth_method: method, grant_types: ['authorization_code', 'refresh_token']}),
    headers, 'application/json')
  const flow = (client, redirect = client.redirect_uris[0], extra = {}) => '/authorize?' + new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope: 'mcp:read',
    state: 'synthetic-oauth-state', resource: host + '/mcp', code_challenge_method: 'S256',
    code_challenge: sha(verifier), ...extra,
  })
  const submit = (flow, code, origin = host) => fieldPost(flow, {pair: code}, {Origin: origin})
  const confirm = (flow, confirmation, origin = host) => fieldPost(flow, {confirmation}, {Origin: origin})
  const preview = async (flow, code, headers = {}) => fieldPost(flow, {pair: code}, {Origin: host, ...headers})
  const approve = async (flow, code, headers) => {
    const response = await preview(flow, code, headers)
    if (response.status !== 200) return response
    const confirmation = (await response.text()).match(/name="confirmation" value="([^"]+)"/)?.[1]
    assert.ok(confirmation, 'confirmation form supplies a signed field')
    return confirm(flow, confirmation)
  }
  const callbackCode = async response => {
    let location = response.headers.get('Location')
    if (response.status === 200) {
      // ChatGPT per-app callbacks are reached through a self-navigating page, not a 302 after the form POST.
      const html = await response.text()
      if (html.includes('Save your deletion receipt') || html.includes('保存删除凭证')) {
        location = html.match(/class="primary" href="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&')
      } else {
      location = html.match(/http-equiv="refresh" content="0;url=([^"]+)"/)?.[1]?.replaceAll('&amp;', '&')
      assert.ok(location?.startsWith('https://chatgpt.com/connector/oauth/'), 'only ChatGPT per-app callbacks use the page')
      assert.match(response.headers.get('Content-Security-Policy'), /default-src 'none'/)
      assert.match(html, /<a href="https:\/\/chatgpt\.com\/connector\/oauth\//)
      }
    } else assert.equal(response.status, 302, 'consent redirects to registered client')
    const url = new URL(location)
    assert.equal(url.searchParams.get('state'), 'synthetic-oauth-state')
    assert.equal(url.searchParams.get('iss'), host)
    return url.searchParams.get('code')
  }
  const exchange = (client, code, extra = {}) => fieldPost('/token', {
    client_id: client.client_id, redirect_uri: client.redirect_uris[0], code_verifier: verifier,
    grant_type: 'authorization_code', code,
    ...(client.client_secret ? {client_secret: client.client_secret} : {}), ...extra,
  })
  const refresh = (client, value) => fieldPost('/token', {
    client_id: client.client_id, grant_type: 'refresh_token', refresh_token: value,
    ...(client.client_secret ? {client_secret: client.client_secret} : {}),
  })
  const link = async (acc, client) => {
    const code = await callbackCode(await approve(flow(client), await pair(acc)))
    const response = await exchange(client, code)
    assert.equal(response.status, 200)
    return response.json()
  }
  const account = async id => (await mf.getDurableObjectNamespace('ACCOUNTS')).getByName(id)
  const registry = async () => (await mf.getDurableObjectNamespace('REGISTRY')).getByName('cloud-control-v1')
  const usage = async () => (await mf.getDurableObjectNamespace('USAGE')).getByName('usage')
  const auction = async name => (await mf.getDurableObjectNamespace('PUBLIC_AUCTIONS')).getByName(name)
  try {
    const reconfigure = overrides => mf.setOptions(convertV4MiniflareOptions({
      ...config, bindings: {...config.bindings, ...overrides},
    }))
    await run({at, request, reconfigure, post, fieldPost, signUp, pair, put, mcp, register, flow, submit, preview, confirm, approve, callbackCode, exchange, refresh, link, account, registry, usage, auction})
  } finally { await mf.dispose() }
}

if (!process.argv.includes('--review-only')) {
const auctionBindings = {...options.durableObjects, PUBLIC_AUCTIONS: {className: 'PublicAuctionMarket', useSQLite: true}}
await runtime(async f => {
  const account = await f.signUp()
  const put = (scanAt, generation) => f.put('/snapshot', account.upload_token, {
    ...fixtures.a, generation, region: 'EU',
    characters: [{...fixtures.a.characters[0], faction: 'Alliance', auctionMarket: 'fixture-market',
      savedRecipes: {vendor: {2: [500, null, null]}, professions: {Tailoring: {name: 'Tailoring',
        observedAt: scanAt, recipes: [{name: 'Fixture Cloth', spell: 80001, item: 3, min: 1, max: 1, mats: [[2, 1]]},
          {name: 'Fixture Wrap', spell: 80002, item: 4, min: 1, max: 1, mats: [[2, 1]]}]}}}}],
    auctionScans: {'fixture-market': {faction: {at: scanAt, house: 'faction', prices: {2: [75, 4, 4, 75, [[75, 4]]]}}}},
  })
  const epoch = Math.floor(Date.now() / 1000)
  assert.equal((await put(epoch - 2 * 3600, epoch - 60)).status, 204)
  const app = await (await f.register(callbacks[0])).json()
  const {access_token: token} = await f.link(account, app)
  const call = async (view, args = {}) => {
    const wire = await (await f.mcp(token, 'tools/call', {name: 'economy', arguments: {view, ...args}})).text()
    assert.ok(Buffer.byteLength(wire) <= 48 * 1024)
    const {error, result} = JSON.parse(wire)
    assert.equal(error, undefined, wire)
    assert.deepEqual(result.structuredContent.publicMarket, JSON.parse(result.content[0].text).publicMarket)
    return result.structuredContent
  }
  const before = await (await f.mcp(token, 'tools/list')).json()
  const cron = async (at = Date.now()) => assert.equal((await f.request('/__fixture_cron?at=' + at)).status, 204)
  const tick = Date.now()
  await cron(tick)
  assert.deepEqual(blizzardRequests, [], 'cron with no demand never calls Blizzard')
  assert.equal((await call('history', {item: '2'})).publicMarket, undefined)
  assert.deepEqual(blizzardRequests, [], 'a tool call records demand without fetching listings')
  await cron(tick)
  assert.deepEqual(blizzardRequests, ['/token', '/data/wow/ruleset/2/auctions/',
    '/data/wow/ruleset/2/auctions/111', '/data/wow/ruleset/2/auctions/111/commodities',
    '/data/wow/ruleset/2/auctions/117', '/data/wow/ruleset/2/auctions/117/commodities'])
  const marketOf = data => {
    assert.equal(data.publicMarket.source, 'Blizzard Game Data API')
    assert.equal(data.publicMarket.credit, 'Auction data from Blizzard Game Data API')
    const faction = data.publicMarket.houses.find(house => house.house === 'faction')
    assert.equal(faction.label, 'Alliance · Normal (assumed)')
    assert.equal(faction.mapping, 'reported')
    assert.equal(faction.stale, false)
    return faction.items.find(row => row.item === 2)
  }
  const age = await call('history', {item: '2', days: 1})
  assert.equal(age.series.faction.quote.copper, 75)
  assert.equal(marketOf(age).minUnitPrice, 120)
  assert.equal(marketOf(age).commodity, true)
  assert.equal(marketOf(age).preferred, 'publicMarket')
  assert.equal(marketOf(age).daysOfSupply, 0.15)
  assert.equal(marketOf(age).history.hourly.length, 1)
  for (const [view, args] of [['price', {item: '2'}], ['inventory', {item: '2'}], ['craft', {item: '3'}],
    ['craft', {item: '3', focus: 'cost'}], ['flips', {}]]) {
    assert.equal(marketOf(await call(view, args)).minUnitPrice, 120, view)
  }
  const listingCount = blizzardRequests.length
  const ranked = await call('craft', {limit: 1})
  assert.equal(ranked.sellRecommendations.items[0].item, 4)
  assert.equal(ranked.sellRecommendations.items[0].unitCostCopper, 120)
  assert.equal(ranked.sellRecommendations.items[0].houses.faction.src, 'Blizzard Game Data API')
  assert.equal(ranked.sellRecommendations.items[0].liquidity.salesPerDay, null)
  assert.equal(marketOf(ranked).minUnitPrice, 120)
  assert.equal((await put(epoch - 10, epoch)).status, 204)
  assert.equal(marketOf(await call('history', {item: '2'})).preferred, 'ownScan')
  assert.deepEqual((await (await f.mcp(token, 'tools/list')).json()).result, before.result)
  assert.equal(blizzardRequests.length, listingCount)

  const house = await f.auction('house:eu:111')
  const readStorage = async () => JSON.parse(await house.fixtureAuctionStorage())
  const storage = await readStorage()
  assert.equal(storage.snapshots.length, 1)
  assert.doesNotMatch(JSON.stringify(storage), /owner-fixture|seller-fixture|token-fixture|secret-fixture/)
  const observed = storage.snapshots[0].observed
  assert.ok(await house.quotes([2], 0, observed + 47 * 3600_000))
  assert.equal(await house.quotes([2], 0, observed + 48 * 3600_000), null)

  brokenAuctionShape = true
  await cron(tick + 3600_000)
  assert.deepEqual(await readStorage(), storage, 'failed poll preserves last good snapshot')
  const failed = blizzardRequests.length
  await cron(tick + 2 * 3600_000)
  assert.equal(blizzardRequests.length, failed, 'failed houses back off for two hours')
  assert.equal(blizzardRequests.filter(path => path === '/token').length, 1, 'cron reuses the OAuth token')

  brokenAuctionShape = false
  updatedAuction = true
  auctionObserved = new Date(Date.now() - 15 * 60_000).toUTCString()
  await cron(tick + 3 * 3600_000)
  const next = marketOf(await call('history', {item: '2', days: 2}))
  assert.equal(next.removedQuantity, 6)
  assert.equal(next.history.hourly.length, 2)
  const wide = await house.quotes([...Array.from({length: 210}, (_, i) => 100 + i), 2], 0, Date.now(), true)
  assert.equal(wide.current[2][5], 6)
  assert.deepEqual(wide.history[2].hourly, next.history.hourly)
  assert.equal(next.history.hourly[1].at(-1), true)
  assert.equal((await call('price', {item: '4'})).publicMarket.houses[0].items[0].commodity, false)
  const updated = await readStorage()
  await cron(tick + 4 * 3600_000)
  assert.deepEqual(await readStorage(), updated, '304 keeps timestamps and history intact')
  const retentionAt = Date.now()
  await house.fixtureAuctionRetention(retentionAt)
  const retained = await readStorage()
  assert.ok(retained.snapshots.some(row => row.observed === retentionAt - 8 * day + 1))
  assert.ok(!retained.snapshots.some(row => row.observed === retentionAt - 8 * day || row.observed === retentionAt - 91 * day + 1))
  assert.equal(retained.summary.length, 3)
}, {BLIZZARD_CLIENT_ID: 'id-fixture', BLIZZARD_CLIENT_SECRET: 'secret-fixture'}, {
  durableObjects: auctionBindings,
  outboundService: (request) => fakeBlizzard(request),
})

await runtime(async f => {
  const account = await f.signUp()
  const scanAt = Math.floor(Date.now() / 1000) - 2
  const prices = Object.fromEntries(Array.from({length: 20}, (_, i) => [500 + i, [100 + i, 1, 1, 100 + i]]))
  assert.equal((await f.put('/snapshot', account.upload_token, {...fixtures.a, region: 'US',
    characters: [{...fixtures.a.characters[0], faction: 'Alliance', auctionMarket: 'fixture-market'}],
    auctionScans: {'fixture-market': {
      faction: {at: scanAt, house: 'faction', prices},
      neutral: {at: scanAt, house: 'neutral', prices},
    }},
  })).status, 204)
  const client = await (await f.register(callbacks[0])).json()
  const {access_token: token} = await f.link(account, client)
  const call = async item => {
    const {result} = await (await f.mcp(token, 'tools/call', {name: 'economy', arguments: {view: 'history', item}})).json()
    return result.structuredContent
  }
  assert.equal((await call('500')).publicMarket, undefined)
  const coordinator = await f.auction('demand')
  const pending = async () => JSON.parse(await coordinator.fixtureAuctionDemand())
  const probe = (await pending())['us/pvp/alliance']
  assert.ok(probe?.probeAt)
  assert.equal(probe.demandAt, undefined, 'exploration is distinct from ongoing demand')
  assert.equal((await f.request('/__fixture_cron')).status, 204)
  const market = (await call('501')).publicMarket
  assert.deepEqual(market.houses.map(row => [row.label, row.mapping, row.selection]), [
    ['Alliance · PvP (detected from your scan)', 'inferred', 'detected from your scan'],
    ['Blackwater (neutral) · Normal (detected from your scan)', 'inferred', 'detected from your scan'],
  ])
  const picked = await pending()
  assert.ok(picked['us/pvp/alliance'].demandAt)
  assert.ok(picked['us/normal/neutral'].demandAt)
  assert.equal(picked['us/pvp/neutral'].demandAt, undefined)
  const privateData = (await (await f.account(account.account_id)).inspect()).data
  assert.equal(privateData['public-auction-selection:fixture-market:us/normal/alliance'].detected, 'us/pvp/alliance', 'detection is shared by every character on the realm and faction')
  const busy = (await call('900')).publicMarket.houses[0].items[0]
  assert.equal(busy.listingCount, 185_000)
  assert.equal(busy.totalQuantity, 255_000)
  assert.equal(busy.commodity, true)
}, {BLIZZARD_CLIENT_ID: 'id-fixture', BLIZZARD_CLIENT_SECRET: 'secret-fixture'}, {
  durableObjects: auctionBindings,
  outboundService: async request => {
    const url = new URL(request.url)
    if (url.hostname !== 'us.api.blizzard.com') return fakeBlizzard(request)
    assert.equal(url.searchParams.get('namespace'), 'dynamic-forever-us')
    if (url.pathname.endsWith('/auctions/')) return Response.json({auctions: [
      {id: 110, name: 'Alliance Auction House'}, {id: 111, name: 'Alliance Auction House'},
      {id: 116, name: 'Blackwater Auction House'}, {id: 117, name: 'Blackwater Auction House'},
    ]})
    const commodity = url.pathname.endsWith('/commodities')
    const id = Number(url.pathname.split('/').at(commodity ? -2 : -1))
    const auctions = commodity ? Array.from({length: 20}, (_, i) =>
      ({id: i + 1, item: {id: 500 + i}, unit_price: ([110, 117].includes(id) ? 100 : 500) + i,
        quantity: 1, time_left: 'LONG'})) : []
    if (id === 110) for (let i = 0; i < (commodity ? 70_000 : 115_000); i++) {
      auctions.push({id: 100 + i, item: {id: 900}, ...(commodity ? {unit_price: 75} : {buyout: 100}),
        quantity: commodity ? 2 : 1, time_left: 'LONG'})
    }
    return Response.json(commodity ? {auctions} : {id, auctions})
  },
})

await runtime(async f => {
  const account = await f.signUp()
  assert.equal((await f.put('/snapshot', account.upload_token, {...fixtures.a, region: 'EU'})).status, 204)
  const client = await (await f.register(callbacks[0])).json()
  const {access_token: token} = await f.link(account, client)
  const answer = await (await f.mcp(token, 'tools/call', {name: 'economy', arguments: {view: 'history', item: '2'}})).json()
  assert.ok(answer.result)
  assert.equal(answer.result.structuredContent.publicMarket, undefined)
  const count = blizzardRequests.length
  assert.equal((await f.request('/__fixture_cron')).status, 204)
  assert.equal(blizzardRequests.length, count)
}, {BLIZZARD_CLIENT_ID: 'id-fixture'}, {durableObjects: auctionBindings, outboundService: request => fakeBlizzard(request)})
console.log('Public auction OAuth, demand cron, retention, pricing views, and feature-off behavior passed.')

const cnCalls = []
const cnCollected = new Date(Date.now() - 2 * 60_000 + 8 * 3600_000).toISOString().slice(0, 16)
const cnDay = cnCollected.slice(0, 10)
const cnCollection = '北京时间 ' + cnCollected.replace('T', ' ')
const cnHouses = ['pvp-alliance', 'normal-alliance', 'rp-alliance']
const cnHouse = key => ({key, label: key, day: cnDay})
const cnQuote = (item, price) => ({item_id: item, guidance: price + 10, q1: price + 5, q3: price + 20,
  min: price, listings: 10, quantity: 30})
await runtime(async f => {
  const cn = await f.signUp()
  const scanAt = Math.floor(Date.now() / 1000) - 5
  const prices = Object.fromEntries(Array.from({length: 16}, (_, i) => [500 + i, [100, 1, 1, 100]]))
  assert.equal((await f.put('/snapshot', cn.upload_token, {...fixtures.a, region: 'CN',
    characters: [{...fixtures.a.characters[0], faction: 'Alliance', auctionMarket: 'fixture-market'}],
    auctionScans: {'fixture-market': {faction: {at: scanAt, house: 'faction', prices}}},
  })).status, 204)
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(cn, client)
  const call = async (token, args) => {
    const wire = await (await f.mcp(token, 'tools/call', {name: 'economy', arguments: {view: 'history', ...args}})).text()
    assert.ok(Buffer.byteLength(wire) < 48 * 1024)
    const {error, result} = JSON.parse(wire)
    assert.equal(error, undefined, wire)
    assert.deepEqual(result.structuredContent.publicMarket, JSON.parse(result.content[0].text).publicMarket)
    return result.structuredContent.publicMarket
  }
  const listed = await (await f.mcp(tokens.access_token, 'tools/list')).json()
  const neutral = await call(tokens.access_token, {item: '500', house: 'neutral'})
  assert.equal(neutral.houses[0].status, 'unavailable')
  assert.equal(cnCalls.length, 0)
  const first = await call(tokens.access_token, {item: '500'})
  assert.equal(first.source, '无限图鉴 wuxianwow.com')
  assert.equal(first.link, 'https://wuxianwow.com/ah?h=pvp-alliance')
  assert.equal(first.houses[0].label, 'PvP · Alliance (assumed)')
  assert.equal(first.houses[0].items[0].preferred, 'ownScan')
  assert.equal(first.houses[0].items[0].sourceTurnover.daysOfSupply, 1.5)
  assert.equal(first.houses[1].reason, 'Not available from public source')
  assert.equal((await f.request('/__fixture_cron')).status, 204)
  let detected
  for (let i = 0; i < 4; i++) detected = await call(tokens.access_token, {item: '500', days: i + 1})
  assert.equal(detected.link, 'https://wuxianwow.com/ah?h=normal-alliance')
  assert.equal(detected.houses[0].label, 'Normal · Alliance (detected from your scan)')
  assert.equal(detected.houses[0].items[0].min, 100)
  assert.deepEqual((await (await f.mcp(tokens.access_token, 'tools/list')).json()).result, listed.result)

  const us = await f.signUp()
  assert.equal((await f.put('/snapshot', us.upload_token, fixtures.b)).status, 204)
  const other = await f.link(us, client)
  const before = cnCalls.length
  assert.equal(await call(other.access_token, {item: '500'}), undefined)
  assert.equal(cnCalls.length, before)
}, {BLIZZARD_CLIENT_ID: 'id-fixture', BLIZZARD_CLIENT_SECRET: 'secret-fixture'}, {
  durableObjects: auctionBindings,
  outboundService: async request => {
    const url = new URL(request.url)
    if (url.hostname === 'public-data.tradeskillmaster.com') return new Response(tsmCsv)
    assert.equal(url.href, 'https://wuxianwow.com/mcp', 'CN demand cannot reach Blizzard')
    assert.equal(request.headers.get('User-Agent'), 'ForeverLink (+https://github.com/hubeiqiao/foreverlink)')
    const rpc = await request.json()
    assert.equal(rpc.params.name, 'auction_house')
    const args = rpc.params.arguments
    cnCalls.push(args)
    const price = house => house === 'normal-alliance' ? 100 : 300
    const stamp = {outcome: 'ok', house: cnHouse(args.house), reliable: true, snapshot_day: cnDay,
      snapshot: {day: cnDay, collected_at: cnCollection, listings: 100, items_on_sale: 16}}
    const data = args.view === 'prices' ? {...stamp, view: 'prices', results: []}
      : args.house === 'all' ? {outcome: 'ok', view: 'item', item_id: args.item_id,
        freshness: cnHouses.map(key => ({key, collected_at: cnCollection})),
        houses: cnHouses.map(key => ({house: cnHouse(key), day: cnDay, on_sale: true, ...cnQuote(args.item_id, price(key))}))}
        : {...stamp, view: 'item', item_id: args.item_id, today: cnQuote(args.item_id, price(args.house)),
          sell: {days_of_supply: 1.5}}
    return Response.json({jsonrpc: '2.0', id: rpc.id, result: {content: [{type: 'text', text: JSON.stringify(data)}]}})
  },
})
console.log('CN auction routing, source attribution, cache, neutral availability, and scan detection passed.')

await test('US Cloud recipe fallback shares catalog data across owners while purchase history stays private', async () => {
  const upstream = []
  await runtime(async f => {
    const client = await (await f.register(callbacks[0])).json()
    const first = await f.signUp()
    const other = await f.signUp()
    const tokens = await f.link(first, client)
    const otherTokens = await f.link(other, client)
    for (const [account, fixture] of [[first, fixtures.a], [other, fixtures.b]]) {
      assert.equal((await f.put('/snapshot', account.upload_token, {...fixture, region: 'US'})).status, 204)
    }
    const id = fixtures.a.characters[0].id, now = Math.floor(Date.now() / 1000)
    assert.equal((await f.put('/live', first.upload_token, {version: 1, updatedAt: now, currentCharacter: id, characters: {[id]: {
      sections: {skills: {eventTime: now, data: {skills: [{skillLine: 186, name: 'Mining', rank: 100}]}},
        auctionResults: {eventTime: now, data: {items: [
          {status: 'bought', item: 11174, name: '次级虚空精华', quantity: 1, pricePaid: 1234, at: now, house: 'house-unknown'},
        ]}}},
    }}})).status, 204)
    const call = async (token, args) => (await (await f.mcp(token, 'tools/call', {name: 'economy', arguments: args})).json())
      .result.structuredContent
    const plan = await call(tokens.access_token, {view: 'craft', recipe: 'Cloak - Lesser Agility', lang: 'zh'})
    assert.equal(plan.plans[0].recipeId, 7667)
    assert.equal(plan.plans[0].canCraft, false)
    assert.equal(plan.plans[0].reagents[0].item, 11174)
    assert.equal((await call(otherTokens.access_token, {view: 'craft', recipe: '附魔披风 - 次级敏捷'})).plans[0].recipeId, 7667)
    assert.deepEqual(upstream, ['/mcp', '/recipe/7667.md'])
    const own = await call(tokens.access_token, {view: 'listings'})
    assert.deepEqual(own.recentResults.map(row => [row.status, row.item, row.pricePaid]), [['bought', 11174, 1234]])
    assert.deepEqual((await call(otherTokens.access_token, {view: 'listings'})).recentResults, [])
  }, {}, {durableObjects: auctionBindings, outboundService: async request => {
    const url = new URL(request.url)
    if (url.hostname === 'public-data.tradeskillmaster.com') return new Response(tsmCsv)
    assert.equal(url.hostname, 'wuxianwow.com')
    upstream.push(url.pathname)
    if (url.pathname === '/mcp') {
      const rpc = await request.json()
      assert.deepEqual(rpc.params, {name: 'recipes', arguments: {profession: '附魔', offset: 0, limit: 100}})
      const payload = {outcome: 'ok', has_more: false, results: [
        {id: 'recipe:7667', title: '附魔披风 - 次级敏捷', profession: '附魔', effect: '敏捷+3'},
      ]}
      return Response.json({jsonrpc: '2.0', id: rpc.id, result: {content: [{type: 'text', text: JSON.stringify(payload)}]}})
    }
    assert.equal(url.pathname, '/recipe/7667.md')
    return new Response('# 附魔披风 - 次级敏捷\n\n| 配方 ID | 7667 |\n| 法术 ID | 13882 |\n' +
      '| 专业 | [附魔](https://wuxianwow.com/profession/333) |\n| 效果 | 敏捷+3 |\n\n' +
      '## 材料\n\n- [次级虚空精华](https://wuxianwow.com/item/11174) · ×1\n\n---\n来源：国服客户端 1.60.1.71346')
  }})
})

await runtime(async f => {
  const a = await f.signUp()
  const b = await f.signUp()
  await f.put('/snapshot', a.upload_token, fixtures.a)
  await f.put('/snapshot', b.upload_token, fixtures.b)
  const app = await (await f.register(callbacks[0])).json()
  const first = (await f.link(a, app)).access_token
  const second = (await f.link(b, app)).access_token
  await f.mcp(first, 'initialize', {clientInfo: {name: 'ChatGPT fixture'}})
  const feedback = {kind: 'missing_data', tool: 'character', view: 'detail', message: 'The requested section was unavailable.'}
  const send = (token, args = feedback) => f.mcp(token, 'tools/call', {name: 'send_feedback', arguments: args}).then(response => response.json())
  assert.equal((await send(first, {...feedback, view: 'fixture@example.invalid'})).error.code, -32602)
  for (let i = 0; i < 10; i++) assert.match((await send(first, {...feedback, message: `Fixture gap ${i}`})).result.content[0].text, /accepted/)
  assert.equal((await send(first)).error.code, -32029)
  assert.match((await send(second)).result.content[0].text, /accepted/)
  const rpc = (token, view) => f.mcp(token, 'tools/call', {name: 'character', arguments: {view}}).then(response => response.json())
  const query = await rpc(first, 'overview')
  assert.equal(query.result.structuredContent.characters[0].id, 'fixture-a')
  assert.deepEqual((await rpc(first, 'overview')).result, query.result)
  assert.equal((await (await f.account(a.account_id)).inspect()).data.usage.read, 1)
  assert.equal((await rpc(second, 'private fixture string')).error.code, -32602)
  const stub = await f.usage()
  let rows
  for (let i = 0; i < 50; i++) {
    rows = await stub.usageRows()
    if (rows.feedback.length === 11 && rows.daily_calls.reduce((n, row) => n + row.calls, 0) === 16) break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(rows.feedback.length, 11)
  assert.equal(rows.daily_accounts.length, 2)
  assert.equal(new Set(rows.feedback.map(row => row.account_hash)).size, 2)
  assert.equal(rows.daily_calls.reduce((n, row) => n + row.calls, 0), 16)
  assert.ok(rows.daily_calls.some(row => row.tool === 'send_feedback' && row.view === '-' && row.outcome === '-32029'))
  const overview = rows.daily_calls.filter(row => row.tool === 'character' && row.view === 'overview' && row.client === 'chatgpt')
  assert.equal(overview.reduce((n, row) => n + row.calls, 0), 2)
  assert.ok(overview.every(row => row.result_bytes > 0))
  assert.doesNotMatch(JSON.stringify(rows), /fixture-a|fixture-b|private fixture string|fixture@example/)
  await stub.seedExpired()
  await stub.pruneForTest()
  assert.equal((await stub.usageRows()).daily_accounts.length, 2)
  assert.ok((await stub.pullRows()).every(row => row.day === Math.floor(Date.now() / day)))
}, {}, {durableObjects: {...options.durableObjects, USAGE: {className: 'CloudUsage', useSQLite: true}}})

await runtime(async f => {
  await checkIconRoutes(f.request)
  for (const policy of ['/privacy', '/terms', '/support', '/']) {
    const response = await f.request(policy)
    assert.equal(response.status, 200)
    const html = await response.text()
    assert.match(html, /rel="icon" href="\/favicon.png"/)
    assert.match(html, ['/support', '/'].includes(policy) ? /github\.com\/.*\/issues/ : /<h1>ForeverLink Cloud (privacy|terms)<\/h1>/)
  }
  assert.equal(await (await f.request('/.well-known/openai-apps-challenge')).text(), 'synthetic-domain-proof')
  const muse = await f.request('/.well-known/muse-challenge/' + 'a'.repeat(64))
  assert.equal(muse.status, 200)
  assert.equal(muse.headers.get('content-type'), 'text/plain')
  assert.equal(await muse.text(), 'muse-challenge=' + 'a'.repeat(64))
  assert.notEqual((await f.request('/.well-known/muse-challenge/' + 'b'.repeat(64))).status, 200)
  const metadata = await (await f.request('/.well-known/oauth-authorization-server')).json()
  const protectedMetadata = await (await f.request('/.well-known/oauth-protected-resource/mcp')).json()
  assert.equal(metadata.issuer, host)
  assert.equal(metadata.logo_uri, host + '/icon.png')
  assert.equal(metadata.authorization_response_iss_parameter_supported, true)
  assert.deepEqual(metadata.code_challenge_methods_supported, ['S256'])
  assert.equal(metadata.revocation_endpoint, host + '/revoke')
  assert.deepEqual(protectedMetadata.authorization_servers, [host])
  assert.equal(protectedMetadata.resource, host + '/mcp')
  const missing = await f.request('/mcp')
  assert.equal(missing.status, 401)
  assert.match(missing.headers.get('WWW-Authenticate'), /oauth-protected-resource\/mcp/)
  assert.equal((await f.register(callbacks[0] + '/')).status, 400)
  assert.equal((await f.register('https://example.org/callback')).status, 400)
  const clientA = await (await f.register(callbacks[0])).json()
  const clientB = await (await f.register(callbacks[1], 'client_secret_post')).json()
  const registry = await f.registry()
  assert.equal((await registry.clientRecord(clientB.client_id)).secret, sha(clientB.client_secret))

  const a = await f.signUp(), b = await f.signUp()
  assert.match(a.account_id, /^[\w-]{22}$/)
  assert.notEqual(a.account_id, b.account_id)
  const stub = await f.account(a.account_id)
  const registered = await stub.inspect()
  assert.deepEqual(Object.keys(registered.data), ['account'])
  assert.equal(registered.data.account.upload, sha(a.upload_token))
  assert.equal((await f.put('/snapshot', a.upload_token, {characters: [], markets: {}})).status, 400)
  assert.equal((await f.put('/snapshot', a.upload_token, fixtures.a)).status, 204)
  assert.equal((await f.put('/snapshot', b.upload_token, fixtures.b)).status, 204)
  const now = Date.now() / 1000
  const live = {version: 1, updatedAt: now, currentCharacter: 'fixture-b', characters: {'fixture-b': {
    sections: {player: {eventTime: now, data: {level: 60, realm: 'Fixture', guid: 'Player-1-ABCD'}}},
  }}}
  assert.equal((await f.put('/live', a.upload_token, live)).status, 409)
  assert.equal((await f.put('/live', b.upload_token, live)).status, 204)
  assert.equal((await f.put('/live', b.upload_token, live)).status, 429)
  assert.equal((await f.put('/questdb', b.upload_token, {quests: {}, npcs: {}})).status, 204)
  assert.equal((await f.put('/live/market', b.upload_token, {version: 1, scans: {}, priceHistory: {}})).status, 204)
  assert.equal((await f.put('/live/market', b.upload_token, 'x'.repeat(4 << 20))).status, 413)

  const flow = f.flow(clientA)
  const consent = await f.request(flow)
  assert.equal(consent.status, 200)
  const consentHtml = await consent.text()
  assert.match(consentHtml, /Pairing code/)
  assert.match(consentHtml, /rel="icon" href="\/favicon.png"/)
  assert.match(consent.headers.get('Content-Security-Policy'), /img-src 'self'/)
  assert.match(consent.headers.get('Content-Security-Policy'), /form-action 'self' https:\/\/chatgpt.com/)
  assert.equal((await f.request(f.flow(clientA, callbacks[1]))).status, 400)
  assert.equal((await f.request(f.flow(clientA, callbacks[0], {code_challenge_method: 'plain'}))).status, 400)
  assert.equal((await f.request(f.flow(clientA, callbacks[0], {resource: host + '/other'}))).status, 400)
  const denied = await f.fieldPost(flow, {decision: 'cancel'}, {Origin: host})
  assert.equal(denied.status, 302)
  assert.equal(new URL(denied.headers.get('Location')).searchParams.get('error'), 'access_denied')
  assert.equal(new URL(denied.headers.get('Location')).searchParams.get('iss'), host)

  const expired = await f.pair(a)
  await stub.expire('pair', {expires: Date.now() - 1})
  assert.equal((await f.submit(flow, expired)).status, 403)
  await registry.expirePair(a.account_id)
  assert.equal(await registry.countPair(a.account_id), 1)
  assert.equal((await f.request('/__fixture_cron')).status, 204)
  assert.equal(await registry.countPair(a.account_id), 0)
  // The hourly cron downloads each TradeSkillMaster region file once, then skips until the next daily update.
  assert.deepEqual(tsmRequests.map(([path]) => path), ['/forever/us/region/items.csv', '/forever/eu/region/items.csv'])
  assert.ok(tsmRequests.every(([, agent]) => agent === 'ForeverLink (+https://github.com/hubeiqiao/foreverlink)'))
  assert.equal((await f.request('/__fixture_cron')).status, 204)
  assert.equal(tsmRequests.length, 2)

  // Ten codes an hour per account, counting the expired one above.
  const previous = await f.pair(a)
  for (let i = 0; i < 7; i++) await f.pair(a)
  const current = await f.pair(a)
  const limited = await f.post('/v1/pairing', undefined, auth(a.upload_token))
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('Retry-After')) > 0)
  assert.equal((await f.submit(flow, previous)).status, 403)
  assert.equal((await f.submit(flow, current, 'https://other.example')).status, 403)
  assert.equal((await f.fieldPost(flow, {pair: current})).status, 403)
  // A code serves several connections, so concurrent approvals each get their own grant and spend one use each.
  const concurrent = await Promise.all([f.approve(flow, current), f.approve(flow, current)])
  assert.deepEqual(concurrent.map(r => r.status), [302, 302])
  assert.equal((await stub.inspect()).data.pair.uses, 4)
  const code = await f.callbackCode(concurrent[0])
  const grantKey = Object.entries((await stub.inspect()).data).find(([key, value]) => key.startsWith('grant:') && value.code === sha(code))[0]
  assert.equal((await stub.inspect()).data[grantKey].code, sha(code))
  assert.equal((await f.exchange(clientA, code, {code_verifier: 'x'.repeat(50)})).status, 400)
  assert.equal((await f.exchange(clientA, code, {redirect_uri: callbacks[1]})).status, 400)
  assert.equal((await f.exchange(clientB, code)).status, 400)
  const issued = await f.exchange(clientA, code)
  assert.equal(issued.status, 200)
  const tokens = await issued.json()
  const initialized = await (await f.mcp(tokens.access_token, 'initialize', {protocolVersion: '2025-11-25'})).json()
  checkServerIcons(initialized.result.serverInfo, host)
  assert.equal(tokens.expires_in, 900)
  const grant = (await stub.inspect()).data[grantKey]
  assert.equal(grant.access, sha(tokens.access_token))
  assert.equal(grant.refresh, sha(tokens.refresh_token))
  assert.equal(grant.code, undefined)

  const tokensB = await f.link(b, clientB)
  assert.equal((await f.mcp(a.upload_token, 'tools/list')).status, 401)
  assert.equal((await f.put('/snapshot', tokens.access_token, fixtures.a)).status, 401)
  const list = await (await f.mcp(tokens.access_token, 'tools/list')).json()
  assert.equal(list.result.tools.length, 10)
  for (const tool of list.result.tools) {
    assert.ok(tool.title)
    assert.equal(tool.annotations.readOnlyHint, tool.name !== 'send_feedback')
    assert.deepEqual(tool.securitySchemes, [{type: 'oauth2', scopes: ['mcp:read']}])
    assert.deepEqual(tool._meta.securitySchemes, tool.securitySchemes)
  }
  const renderers = list.result.tools.filter(tool => tool._meta.ui?.resourceUri || tool._meta['openai/outputTemplate'])
  assert.deepEqual(renderers.map(tool => tool.name), ['character_card'])
  assert.equal(renderers[0].title, 'Character card')
  const uri = renderers[0]._meta.ui.resourceUri
  const card = (await (await f.mcp(tokens.access_token, 'resources/read', {uri})).json()).result.contents[0]
  assert.deepEqual(card._meta.ui.csp, {connectDomains: [], resourceDomains: []})
  assert.equal(card._meta.ui.domain, host)
  assert.equal(card._meta['openai/widgetDomain'], host)
  const call = async (token, id, spoof) => (await (await f.mcp(token, 'tools/call',
    {name: 'character', arguments: {view: 'overview', id}}, spoof)).json())
  const aResult = await call(tokens.access_token, 'fixture-a', b.account_id)
  assert.equal(aResult.result.structuredContent.characters[0].id, 'fixture-a')
  assert.match(aResult.result.content[0].text, /10101/)
  const bResult = await call(tokensB.access_token, 'fixture-b', a.account_id)
  assert.equal(bResult.result.structuredContent.characters[0].id, 'fixture-b')
  assert.match(bResult.result.content[0].text, /20202/)
  assert.doesNotMatch(JSON.stringify(bResult), /"(?:realm|guid)"|Player-1-ABCD/i)
  assert.equal((await call(tokens.access_token, 'fixture-b', b.account_id)).error.code, -32602)
  assert.equal((await call(tokensB.access_token, 'fixture-a', a.account_id)).error.code, -32602)
  // The account reads the shared region reference beside its own (empty) observations, with the credit.
  const priced = (await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'economy', arguments: {view: 'price', item: '2'}})).json()).result.structuredContent
  assert.equal(priced.status, 'unknown')
  assert.deepEqual([priced.regionReference.region, priced.regionReference.marketValue, priced.regionReference.credit,
    priced.regionReference.link], ['US', 120, 'Pricing data from TradeSkillMaster', 'https://tradeskillmaster.com'])
  assert.match(priced.regionReference.note, /not a current listing/)

  await stub.expire(grantKey, {accessUntil: Date.now() - 1})
  assert.equal((await f.mcp(tokens.access_token, 'ping')).status, 401)
  const rotated = await (await f.refresh(clientA, tokens.refresh_token)).json()
  assert.equal(rotated.scope, 'mcp:read')
  assert.notEqual(rotated.refresh_token, tokens.refresh_token)
  assert.equal((await f.mcp(rotated.access_token, 'ping')).status, 200)
  await stub.expire(grantKey, {previousUntil: Date.now() - 1})
  assert.equal((await f.refresh(clientA, tokens.refresh_token)).status, 400)
  assert.equal((await f.mcp(rotated.access_token, 'ping')).status, 401)
  assert.equal((await f.fieldPost('/revoke', {client_id: clientB.client_id, client_secret: clientB.client_secret,
    token: tokensB.refresh_token})).status, 200)
  assert.equal((await f.mcp(tokensB.access_token, 'ping')).status, 401)
})
console.log('Cloud OAuth, icons, pairing, token hashes, permissions and tenant isolation passed.')

await runtime(async f => {
  const a = await f.signUp()
  for (const [path, document] of [['/snapshot', demo.snapshot], ['/questdb', demo.db],
    ['/live', demo.live], ['/live/market', demo.market]]) {
    assert.equal((await f.put(path, a.upload_token, document)).status, 204)
  }
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(a, client)
  const priorPair = await f.pair(a)
  const tool = await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'readiness', arguments: {view: 'raid', instance: 'Onyxia'}})).json()
  assert.equal(tool.result.structuredContent.attunement.owned, 1)
  const stub = await f.account(a.account_id)
  const control = await f.registry()
  assert.equal(await control.countPair(a.account_id), 1)
  const remove = () => f.request('/v1/accounts/me', {method: 'DELETE', headers: auth(a.upload_token)})
  assert.equal((await remove()).status, 204)
  assert.equal((await remove()).status, 204)
  const afterDelete = await stub.inspect()
  assert.deepEqual(Object.keys(afterDelete.data), [])
  assert.equal(afterDelete.tables.length, 0)
  assert.equal(await stub.runRetention(), null)
  assert.equal(await control.countPair(a.account_id), 0)
  assert.equal((await f.mcp(tokens.access_token, 'ping')).status, 401)
  assert.equal((await f.refresh(client, tokens.refresh_token)).status, 400)
  assert.equal((await f.put('/snapshot', a.upload_token, fixtures.a)).status, 401)
  assert.equal((await f.submit(f.flow(client), priorPair)).status, 403)

  const b = await f.signUp()
  const bstub = await f.account(b.account_id)
  assert.equal((await f.put('/snapshot', b.upload_token, fixtures.b)).status, 204)
  await f.link(b, client)
  const lastUpload = Date.now() - 500
  await bstub.expire('account', {lastUpload})
  assert.equal(await bstub.runRetention(), lastUpload + 90 * day)
  assert.equal((await f.post('/v1/pairing', undefined, auth(b.upload_token))).status, 201)
  await bstub.expire('account', {lastUpload: Date.now() - 90 * day - 1})
  await bstub.scheduleRetention()
  for (let i = 0; i < 100 && (await bstub.inspect()).data.account; i++) {
    await new Promise(resolve => setTimeout(resolve, 20))
  }
  const afterRetention = await bstub.inspect()
  assert.deepEqual(Object.keys(afterRetention.data), [])
  assert.equal(afterRetention.tables.length, 0)
  assert.equal(await control.countPair(b.account_id), 0)
})
console.log('Synthetic reviewer uploads, explicit deletion and scheduled retention passed.')

await runtime(async f => {
  const a = await f.signUp(), b = await f.signUp()
  assert.equal((await f.put('/snapshot', a.upload_token, fixtures.a)).status, 204)
  assert.equal((await f.put('/snapshot', a.upload_token, fixtures.a)).status, 204)
  const capped = await f.put('/snapshot', a.upload_token, fixtures.a)
  assert.equal(capped.status, 429)
  assert.equal((await capped.json()).error, 'daily_request_quota')
  assert.ok(Number(capped.headers.get('Retry-After')) > 0)
  assert.equal((await f.put('/snapshot', b.upload_token, fixtures.b)).status, 204)
  const live = await f.put('/live', b.upload_token, {version: 1, characters: {}})
  assert.equal(live.status, 204)
  assert.equal(live.headers.get('X-ForeverLink-Live-Interval'), '600')
  const stub = await f.account(a.account_id)
  await stub.expire('usage', {day: Math.floor(Date.now() / day) - 1})
  assert.equal((await f.put('/snapshot', a.upload_token, fixtures.a)).status, 204)
}, {CLOUD_DAILY_REQUESTS: '2', CLOUD_LIVE_INTERVAL_SECONDS: '75'})

await runtime(async f => {
  const a = await f.signUp()
  const capped = await f.put('/snapshot', a.upload_token, fixtures.a)
  assert.equal(capped.status, 429)
  assert.equal((await capped.json()).error, 'daily_upload_bytes')
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  for (let i = 0; i < 10; i++) assert.equal((await f.submit(flow, 'ZZZZZZZZ')).status, 403)
  const cappedPair = await f.submit(flow, 'ZZZZZZZZ')
  assert.equal(cappedPair.status, 429)
  assert.ok(Number(cappedPair.headers.get('Retry-After')) > 0)
}, {CLOUD_DAILY_BYTES: '20'})

await runtime(async f => {
  // Gzip uploads count the bytes sent against the daily quota and are stored decoded.
  const a = await f.signUp()
  const doc = {...fixtures.a, characters: [{...fixtures.a.characters[0], notes: 'synthetic '.repeat(400)}]}
  const plain = Buffer.from(JSON.stringify(doc))
  const packed = gzipSync(plain)
  assert.ok(plain.length > 3000 && packed.length < 1000)
  const zipped = (path, body, encoding = 'gzip') => f.request(path, {method: 'PUT', body,
    headers: {...auth(a.upload_token), 'Content-Type': 'application/json', 'Content-Encoding': encoding}})
  const accepted = await zipped('/snapshot', packed)
  assert.equal(accepted.status, 204)
  assert.equal(accepted.headers.get('X-ForeverLink-Accept-Encoding'), 'gzip')
  const usage = (await (await f.account(a.account_id)).inspect()).data.usage
  assert.equal(usage.bytes, packed.length)
  assert.equal((await zipped('/snapshot', Buffer.from('not gzip'), 'br')).status, 415)
  assert.equal((await zipped('/snapshot', Buffer.concat([packed.subarray(0, 20), Buffer.alloc(40)]))).status, 400)
  const bomb = gzipSync(Buffer.alloc((16 << 20) + 1, 0x20))
  assert.equal((await zipped('/snapshot', bomb)).status, 413)
  const plainUpload = await f.put('/snapshot', a.upload_token, doc)
  assert.equal(plainUpload.status, 429)
  assert.equal((await plainUpload.json()).error, 'daily_upload_bytes')
}, {CLOUD_DAILY_BYTES: '3000'})

await runtime(async f => {
  const paused = await f.post('/v1/accounts')
  assert.equal(paused.status, 503)
  assert.equal((await paused.json()).error, 'cloud_paused')
  assert.equal((await f.request('/privacy')).status, 200)
}, {CLOUD_ENABLED: '0'})
console.log('Per-tenant quotas, UTC rollover, pairing attempt rate limit and kill switch passed.')
}

await test('consent keeps browser Origin and rejects an explicitly null origin', () => runtime(async f => {
  const account = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const code = await f.pair(account)
  const page = await f.request(flow)
  const nullOrigin = await f.preview(flow, code, {Origin: 'null', 'Sec-Fetch-Site': 'same-origin'})
  assert.equal(nullOrigin.status, 403)
  assert.equal(page.headers.get('Referrer-Policy'), 'same-origin')
  const authorized = await f.approve(flow, code)
  assert.equal(authorized.headers.get('Referrer-Policy'), 'no-referrer')
  assert.equal(authorized.status, 302)
}))

await test('ChatGPT per-app and desktop MCP hosts link through their own scheme or a loopback port, bound to that exact callback', () => runtime(async f => {
  const accepted = [
    ['workbuddy-ai://workbuddy/mcp/custom-mcp%3Aforeverlink/oauth/callback', 'WorkBuddy', 'workbuddy-ai:'],
    ['https://chatgpt.com/connector/oauth/gFb7zVzks99c', 'ChatGPT', 'https://chatgpt.com'],
    ['http://127.0.0.1:56572/oauth/callback', 'a desktop app', 'http://127.0.0.1:56572'],
    ['http://localhost:33418/callback', 'a desktop app', 'http://localhost:33418'],
  ]
  for (const [redirect, provider, source] of accepted) {
    const response = await f.register(redirect)
    assert.equal(response.status, 201, redirect)
    const client = await response.json()
    const page = await f.request(f.flow(client))
    assert.equal(page.status, 200)
    assert.match(await page.text(), new RegExp('Connect ForeverLink to ' + provider))
    assert.match(page.headers.get('Content-Security-Policy'), new RegExp("form-action 'self' " + source + ';'))
    const other = accepted.find(([value]) => value !== redirect)[0]
    assert.equal((await f.request(f.flow(client, other))).status, 400, 'client stays bound to its own callback')
    const account = await f.signUp()
    const code = await f.callbackCode(await f.approve(f.flow(client), await f.pair(account)))
    assert.equal((await f.exchange(client, code)).status, 200)
  }
  for (const redirect of [
    'http://127.0.0.1/oauth/callback', 'http://192.168.1.2:8080/oauth/callback', 'https://127.0.0.1:443/cb',
    'http://127.0.0.1:5000/cb?next=x', 'http://127.0.0.1:5000/cb#x', 'http://user@127.0.0.1:5000/cb',
    'http://127.0.0.1.evil.example:5000/cb', 'workbuddy-ai://evil/mcp/x/oauth/callback',
    'workbuddy-ai://workbuddy/mcp/x/oauth/callback/extra', 'javascript://workbuddy/mcp/x/oauth/callback',
    'https://chatgpt.com/connector_platform_oauth_redirect/', 'HTTP://127.0.0.1:5000/cb',
  ]) assert.equal((await f.register(redirect)).status, 400, redirect)
  const glamaCallbacks = ['https://glama.ai/api/app/mcp/oauth/callback', 'https://glama.ai/api/mcp/oauth/callback']
  assert.equal(redirectProvider(glamaCallbacks[1]), 'Glama')
  const glama = await f.register(glamaCallbacks)
  assert.equal(glama.status, 201)
  const glamaClient = await glama.json()
  assert.deepEqual(glamaClient.redirect_uris, glamaCallbacks)
  const glamaPage = await f.request(f.flow(glamaClient, glamaCallbacks[1]))
  assert.equal(glamaPage.status, 200)
  assert.match(await glamaPage.text(), /Connect ForeverLink to Glama/)
  assert.equal((await f.request(f.flow(glamaClient, 'http://localhost:6749/callback'))).status, 400)
  for (const uris of [[], [glamaCallbacks[1], 'https://evil.example/cb']])
    assert.equal((await f.register(uris)).status, 400, JSON.stringify(uris))
  for (const redirect of ['https://glama.ai/api/mcp/oauth/callback/', 'https://evil.glama.ai/api/mcp/oauth/callback',
    'http://glama.ai/api/mcp/oauth/callback']) assert.equal(redirectProvider(redirect), undefined, redirect)
  for (const redirect of ['https://chatgpt.com/connector/oauth/', 'https://chatgpt.com/connector/oauth/a/b',
    'http://chatgpt.com/connector/oauth/abc', 'https://chatgpt.com.evil.example/connector/oauth/abc',
    'https://evil.chatgpt.com/connector/oauth/abc', 'https://chatgpt.com/connector/oauth/abc?x=1',
    'https://chatgpt.com:8443/connector/oauth/abc', 'https://chatgpt.com/connector/oauth/' + 'a'.repeat(65),
  ]) assert.equal(redirectProvider(redirect), undefined, redirect)
}))

const grokCallbacks = [
  'https://grok.com/connectors-oauth-exchange-code/',
  'https://grok.com/connectors/oauth/callback',
  'https://console.x.ai/connectors-oauth-exchange-code/',
]
const grokPublishedCallbacks = [
  'https://grok.com/connectors-oauth-exchange-code/',
  'https://console.x.ai/connectors-oauth-exchange-code/',
  'http://localhost:8787/callback',
  'http://127.0.0.1:8787/callback',
]
const geminiId = 'user_bound_custom-mcp-1a2b3c4d-mcp.wowforeverlink.com'
const geminiCallbacks = ['', '-sandbox', '-test'].flatMap(suffix =>
  ['r', 'a'].map(path => 'https://oauth-redirect' + suffix + '.googleusercontent.com/' + path + '/' + geminiId))

await test('published Grok and mixed Cursor callbacks complete OAuth and retain the exact consent callback', () => runtime(async f => {
  const cursorCallbacks = ['http://[::1]:7777/callback', 'https://www.cursor.com/agents/mcp/oauth/callback',
    'https://www.cursor.com/bot/mcp/oauth/callback', 'http://localhost:8787/callback',
    'http://127.0.0.1:8787/callback', 'http://127.0.0.1:33389/callback']
  for (const [provider, uris] of [['Grok', grokPublishedCallbacks], ['Cursor', cursorCallbacks]]) {
    const registration = await f.register(uris)
    assert.equal(registration.status, 201, provider)
    const client = await registration.json()
    assert.deepEqual(client.redirect_uris, uris)
    const pairing = await f.pair(await f.signUp())
    for (const [index, redirect] of uris.entries()) {
      const flow = f.flow(client, redirect)
      const page = await f.request(flow)
      assert.equal(page.status, 200)
      assert.match(await page.text(), new RegExp(`<title>Connect ForeverLink to ${provider}</title>`))
      const preview = await f.preview(flow, pairing)
      assert.equal(preview.status, 200)
      const html = await preview.text()
      assert.match(html, new RegExp(`<title>Connect ForeverLink to ${provider}</title>`))
      const ticket = html.match(/name="confirmation" value="([^"]+)"/)?.[1]
      assert.ok(ticket)
      const approved = await f.confirm(flow, ticket)
      const destination = new URL(approved.headers.get('Location'))
      assert.equal(destination.origin + destination.pathname, redirect)
      const code = await f.callbackCode(approved)
      const other = uris[(index + 1) % uris.length]
      assert.equal((await f.exchange(client, code, {redirect_uri: other})).status, 400)
      const token = await f.exchange(client, code, {redirect_uri: redirect})
      assert.equal(token.status, 200)
      assert.equal((await token.json()).scope, 'mcp:read')
    }
    assert.equal((await f.request(f.flow(client, 'http://127.0.0.1:8788/callback'))).status, 400)
  }
  for (const uris of [
    [...cursorCallbacks, 'http://localhost:8788/callback'],
    [grokPublishedCallbacks[0], grokPublishedCallbacks[2], cursorCallbacks[1]],
    [...grokPublishedCallbacks, 'https://grok.com.evil.example/connectors-oauth-exchange-code/'],
    [...grokPublishedCallbacks, 'http://localhost.evil.example:8787/callback'],
    [...grokPublishedCallbacks, 'http://127.1:8787/callback'],
  ]) {
    const response = await f.register(uris)
    assert.equal(response.status, 400, JSON.stringify(uris))
    assert.equal((await response.json()).error, 'invalid_redirect_uri')
  }
}))

await test('registration rejects mixing a Glama callback with another provider in either order', () => runtime(async f => {
  const glama = ['https://glama.ai/api/app/mcp/oauth/callback', 'https://glama.ai/api/mcp/oauth/callback']
  const otherCallbacks = [...callbacks, geminiCallbacks[0], grokCallbacks[0],
    'workbuddy-ai://workbuddy/mcp/foreverlink/oauth/callback', 'http://localhost:6749/callback']
  for (const [index, other] of otherCallbacks.entries()) {
    const reviewer = glama[index % glama.length]
    for (const redirects of [[reviewer, other], [other, reviewer]]) {
      const response = await f.register(redirects)
      assert.equal(response.status, 400, JSON.stringify(redirects))
      assert.equal((await response.json()).error, 'invalid_redirect_uri')
    }
  }
}))

await test('Gemini and Grok callbacks match only their allowed HTTPS URLs', () => {
  for (const redirect of grokCallbacks) assert.equal(redirectProvider(redirect), 'Grok')
  for (const redirect of geminiCallbacks) assert.equal(redirectProvider(redirect), 'Gemini')
  const gemini = geminiCallbacks[0]
  for (const id of ['X', 'Mixed_case-2.dotted', 'a'.repeat(200)]) {
    assert.equal(redirectProvider(gemini.replace(geminiId, id)), 'Gemini')
  }
  for (const redirect of [
    grokCallbacks[0].slice(0, -1), grokCallbacks[1] + '/',
    grokCallbacks[0].replace('grok.com', 'grok.com.evil.example'),
    grokCallbacks[1].replace('https:', 'http:'), grokCallbacks[0] + '?code=x', grokCallbacks[1] + '#x',
    grokCallbacks[2].slice(0, -1), grokCallbacks[2].replace('console.x.ai', 'console.x.ai.evil.example'),
    grokCallbacks[2].replace('console.x.ai', 'x.ai'),
    gemini.replace('https:', 'http:'),
    gemini.replace('oauth-redirect.', 'other.'), gemini.replace('oauth-redirect.', 'oauth-redirect-dev.'),
    gemini.replace('googleusercontent.com', 'googleusercontent.com.evil.example'),
    gemini.replace('https://', 'https://user:pass@'),
    gemini.replace('.com/', '.com:443/'), gemini.replace('.com/', '.com:8443/'),
    gemini.replace(geminiId, ''), gemini.replace(geminiId, 'a'.repeat(201)), gemini.replace('/r/', '/s/'),
    gemini.replace(geminiId, 'abc%2Fdef'), gemini.replace(geminiId, 'abc~def'),
    gemini + '/', gemini + '/extra', gemini + '?x=1', gemini + '#x', gemini + '?', gemini + '#',
  ]) assert.equal(redirectProvider(redirect), undefined, redirect)
})

await test('named web callbacks register and display their provider while lookalikes are rejected', () => runtime(async f => {
  for (const [provider, redirects] of [
    ['Claude', [callbacks[1], 'https://claude.com/api/mcp/auth_callback']],
    ['Perplexity', ['https://www.perplexity.ai/rest/connections/oauth_callback', 'https://www.perplexity.com/rest/connections/oauth_callback']],
    ['Le Chat', ['https://callback.mistral.ai/v1/integrations_auth/oauth2_callback']],
    ['Cursor', ['https://www.cursor.com/agents/mcp/oauth/callback', 'https://www.cursor.com/bot/mcp/oauth/callback']],
    ['VS Code', ['https://vscode.dev/redirect']],
    ['Meta AI', ['https://agent.meta.ai/api/hatch/oauth/callback', 'https://muse.ai/api/hatch/oauth/callback',
      'https://platform.muse.ai/oauth/credential-test/callback']],
  ]) {
    const response = await f.register(redirects)
    assert.equal(response.status, 201, provider)
    const client = await response.json()
    assert.deepEqual(client.redirect_uris, redirects)
    for (const redirect of redirects) {
      const page = await f.request(f.flow(client, redirect))
      assert.equal(page.status, 200, redirect)
      assert.ok((await page.text()).includes('Connect ForeverLink to ' + provider), redirect)
      const {host} = new URL(redirect)
      for (const other of [redirect + '/', redirect + '?', redirect + '#', redirect.replace('https:', 'http:'),
        redirect.replace(host, host + '.evil.example')]) {
        assert.equal(redirectProvider(other), undefined, other)
      }
    }
  }
  for (const host of ['perplexity.ai', 'perplexity.com', 'staging.perplexity.ai', 'testing.perplexity.com',
    'enterprise.perplexity.ai']) {
    const redirect = 'https://' + host + '/rest/connections/oauth_callback'
    assert.equal((await f.register(redirect)).status, 400, redirect)
  }
  for (const redirect of ['https://cursor.com/agents/mcp/oauth/callback', 'https://agents.cursor.com/mcp/oauth/callback',
    'https://mistral.ai/v1/integrations_auth/oauth2_callback', 'https://insiders.vscode.dev/redirect']) {
    assert.equal(redirectProvider(redirect), undefined, redirect)
  }
}))

await test('desktop callback schemes and known loopback ports register and retain exact paths', () => runtime(async f => {
  const workbuddy = 'workbuddy://workbuddy/mcp/custom-mcp%3Aforeverlink/oauth/callback'
  const codebuddy = 'codebuddycn://codebuddy-ide/mcp/custom-mcp%3Aforeverlink/oauth/callback'
  for (const [provider, redirects] of [
    ['WorkBuddy', [workbuddy, workbuddy.replace('workbuddy:', 'workbuddy-ai:')]],
    ['CodeBuddy', [codebuddy]],
    ['a desktop app', ['http://localhost:8787/callback', 'http://127.0.0.1:8787/callback',
      'http://127.0.0.1:33418/', 'http://127.0.0.1:33389/callback',
      'http://localhost:12346/oauth/callback', 'http://[::1]:7777/callback']],
  ]) {
    const response = await f.register(redirects)
    assert.equal(response.status, 201, provider)
    const client = await response.json()
    assert.deepEqual(client.redirect_uris, redirects)
    for (const redirect of redirects) {
      const page = await f.request(f.flow(client, redirect))
      assert.equal(page.status, 200, redirect)
      assert.ok((await page.text()).includes('Connect ForeverLink to ' + provider), redirect)
      assert.equal((await f.request(f.flow(client, redirect + 'extra'))).status, 400, redirect)
    }
  }
  for (const redirect of [
    codebuddy.replace('codebuddycn:', 'codebuddy:'), codebuddy.replace('codebuddy-ide', 'codebuddy-ide.evil.example'),
    codebuddy.replace('codebuddy-ide', 'workbuddy'), codebuddy.replace('codebuddy-ide', 'codebuddy-ide:123'),
    codebuddy.replace('custom-mcp%3Aforeverlink', 'nested/name'), codebuddy.replace('custom-mcp%3Aforeverlink', 'x'.repeat(101)),
    workbuddy.replace('workbuddy/mcp', 'codebuddy-ide/mcp'), workbuddy.replace('workbuddy/mcp', 'workbuddy.evil.example/mcp'),
    codebuddy + '/', codebuddy + '?x=1', codebuddy + '#', workbuddy + '/',
  ]) assert.equal(redirectProvider(redirect), undefined, redirect)
}))

await test('cloud OAuth binds Gemini and Grok to their registered callbacks with all supported client auth methods', () => runtime(async f => {
  const account = await f.signUp()
  const pairing = await f.pair(account)
  const unregistered = geminiCallbacks[0].replace('1a2b3c4d', 'fedcba98')
  for (const redirects of [
    [geminiCallbacks[0], grokCallbacks[0]],
    [...geminiCallbacks.slice(0, 2), callbacks[0]],
    [...geminiCallbacks, unregistered],
    [...geminiCallbacks.slice(0, 5), geminiCallbacks[5] + '/'],
  ]) {
    const response = await f.register(redirects)
    assert.equal(response.status, 400)
    const error = await response.json()
    assert.equal(error.error, 'invalid_redirect_uri')
    assert.match(error.error_description, /Gemini, Grok/)
  }

  for (const [provider, redirectUris, method] of [
    ['Gemini', geminiCallbacks, 'none'],
    ['Gemini', geminiCallbacks, 'client_secret_basic'],
    ['Gemini', geminiCallbacks, 'client_secret_post'],
    ['Grok', grokCallbacks, 'none'],
  ]) {
    const response = await f.register(redirectUris, method)
    assert.equal(response.status, 201, provider + ' ' + method)
    const client = await response.json()
    assert.deepEqual(client.redirect_uris, redirectUris)
    assert.equal(client.token_endpoint_auth_method, method)
    assert.deepEqual((await (await f.registry()).clientRecord(client.client_id)).redirectUris, redirectUris)

    for (const redirect of redirectUris) {
      const page = await f.request(f.flow(client, redirect))
      assert.equal(page.status, 200, redirect)
      assert.ok((await page.text()).includes('Connect ForeverLink to ' + provider))
    }
    const approvedRedirect = redirectUris.at(-1)
    const otherRedirect = provider === 'Gemini' ? unregistered : geminiCallbacks[0]
    assert.equal((await f.request(f.flow(client, otherRedirect))).status, 400)
    assert.equal((await f.submit(f.flow(client, approvedRedirect), pairing, 'https://other.example')).status, 403)
    const approved = await f.approve(f.flow(client, approvedRedirect), pairing)
    const destination = new URL(approved.headers.get('Location'))
    assert.equal(destination.origin + destination.pathname, approvedRedirect)
    const code = await f.callbackCode(approved)
    const exchange = redirect => {
      if (method !== 'client_secret_basic') return f.exchange(client, code, {redirect_uri: redirect})
      return f.fieldPost('/token', {grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: redirect},
        {Authorization: 'Basic ' + btoa(client.client_id + ':' + client.client_secret)})
    }
    assert.equal((await exchange(otherRedirect)).status, 400)
    assert.equal((await exchange(redirectUris[0])).status, 400, 'a code is bound to the callback used at consent')
    assert.equal((await exchange(approvedRedirect)).status, 200)
  }
}))

await test('legacy client records retain their single callback through consent and token exchange', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  await (await f.registry()).useLegacyClientRecord(client.client_id)
  const account = await f.signUp()
  const approved = await f.approve(f.flow(client), await f.pair(account))
  const code = await f.callbackCode(approved)
  assert.equal((await f.request(f.flow(client, callbacks[1]))).status, 400)
  assert.equal((await f.exchange(client, code, {redirect_uri: callbacks[1]})).status, 400)
  assert.equal((await f.exchange(client, code)).status, 200)
}))

await test('headless Chrome submits consent without a synthetic Origin header', async t => {
  const require = createRequire(import.meta.url)
  let chromium
  try { chromium = require(process.env.FOREVERLINK_PLAYWRIGHT || 'playwright-core').chromium }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    return t.skip('Playwright is unavailable')
  }
  const executablePath = [process.env.FOREVERLINK_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath()].find(file => file && existsSync(file))
  if (!executablePath) return t.skip('Chrome or Chromium is unavailable')
  await runtime(async f => {
    const account = await f.signUp()
    const client = await (await f.register(callbacks[0])).json()
    const flow = f.flow(client)
    const code = await f.pair(account)
    assert.equal((await f.put('/snapshot', account.upload_token, {...fixtures.a,
      characters: [{...fixtures.a.characters[0], name: 'Fixture Alpha'}]})).status, 204)
    const replacement = await f.signUp()
    assert.equal((await f.put('/snapshot', replacement.upload_token, {...fixtures.b,
      characters: [{...fixtures.b.characters[0], name: 'Fixture Beta'}]})).status, 204)
    const {link_url: linkUrl} = await (await f.post('/v1/links', undefined, auth(replacement.upload_token))).json()
    const browser = await chromium.launch({executablePath, headless: true})
    try {
      const page = await browser.newPage()
      const posts = []
      await page.route('**/*', async route => {
        const req = route.request()
        const url = new URL(req.url())
        if (url.origin !== host) return route.fulfill({status: 200, body: 'Synthetic callback'})
        const headers = await req.allHeaders()
        const sent = await f.request(url.pathname + url.search, {
          method: req.method(), headers, body: req.postData() ?? undefined,
        })
        if (req.method() === 'POST') posts.push([headers.origin, sent.status])
        await route.fulfill({status: sent.status, headers: Object.fromEntries(sent.headers),
          body: Buffer.from(await sent.arrayBuffer())})
      })
      await page.goto(host + flow)
      await page.getByLabel('Pairing code').fill(code)
      await page.locator('form', {has: page.getByLabel('Pairing code')}).getByRole('button').first().click()
      assert.deepEqual(posts, [[host, 200]])
      await page.getByRole('button', {name: 'Allow read access'}).click()
      await page.waitForURL(url => url.origin === 'https://chatgpt.com')
      assert.deepEqual(posts, [[host, 200], [host, 302]])
      await page.goto(linkUrl)
      assert.equal(await page.locator('main p').first().textContent(), 'Character: Fixture Beta')
      assert.match(await page.getByRole('alert').textContent(), /switch this browser from Fixture Alpha/)
      const screenshot = process.env.FOREVERLINK_BROWSER_SCREENSHOT
      if (screenshot) {
        await page.screenshot({path: screenshot})
        await page.setExtraHTTPHeaders({'Accept-Language': 'zh-CN'})
        await page.goto(linkUrl)
        assert.equal(await page.getByRole('button', {name: '确认关联'}).count(), 1)
        await page.screenshot({path: screenshot.replace(/\.png$/, '-zh.png')})
        await page.setExtraHTTPHeaders({})
        await page.goto(linkUrl)
      }
      await page.getByRole('button', {name: 'Confirm link'}).click()
      assert.deepEqual(posts.at(-1), [host, 200])
      assert.equal(await page.getByRole('heading', {name: 'This browser is linked'}).count(), 1)
      assert.match(await page.locator('main').textContent(), /Go back to your AI app and click Connect.*Character: Fixture Beta/s)

    } finally { await browser.close() }
  })
})

await test('registration limits IPv6 /64, preserves IPv4 addresses and ignores the old global bucket', () => runtime(async f => {
  const control = await f.registry()
  for (let i = 0; i < 20; i++) {
    assert.equal((await f.register(callbacks[0], 'none', {'CF-Connecting-IP': '2001:db8:0:1::' + (i + 1).toString(16)})).status, 201)
  }
  assert.equal((await f.register(callbacks[0], 'none', {'CF-Connecting-IP': '2001:0db8:0000:0001::ffaa'})).status, 429)
  await control.seedRegistrationTotal(120)
  assert.equal((await f.register(callbacks[0], 'none', {'CF-Connecting-IP': '2001:db8:0:2::1'})).status, 201)
  assert.equal((await f.register(callbacks[0], 'none', {'CF-Connecting-IP': '192.0.2.1'})).status, 201)
  assert.equal((await f.register(callbacks[0], 'none', {'CF-Connecting-IP': '192.0.2.2'})).status, 201)
}))

await test('signup combines a /64 limit with a higher global ceiling', () => runtime(async f => {
  await (await f.registry()).seedSignupTotal(500)
  const address = i => ({'CF-Connecting-IP': '2001:db8:321:1::' + i})
  for (let i = 1; i <= 5; i++) assert.equal((await f.post('/v1/accounts', undefined, address(i))).status, 201)
  assert.equal((await f.post('/v1/accounts', undefined, address(6))).status, 429)
  assert.equal((await f.post('/v1/accounts', undefined, {'CF-Connecting-IP': '2001:db8:321:2::1'}, {CLOUD_SIGNUP_DAILY: '1500'})).status, 201)
}, {CLOUD_SIGNUP_DAILY: '1500'}))

await test('global pairing failure backoff preserves valid attempts from another prefix', () => runtime(async f => {
  const account = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const control = await f.registry()
  const code = await f.pair(account)
  await control.seedPairFailures(299)
  assert.equal((await f.preview(flow, code)).status, 200)
  assert.equal(await control.pairFailures(), 299)
  const bad = {'CF-Connecting-IP': '2001:db8:40:1::1'}
  assert.equal((await f.preview(flow, '0INVALID', bad)).status, 403)
  assert.equal(await control.pairFailures(), 300)
  const capped = await f.preview(flow, '0INVALID', {'CF-Connecting-IP': '2001:db8:40:1::2'})
  assert.equal(capped.status, 429)
  assert.ok(Number(capped.headers.get('Retry-After')) > 0)
  const good = await f.approve(flow, code, {'CF-Connecting-IP': '2001:db8:40:2::1'})
  assert.equal(good.status, 302)
}))

const reviewCode = 'REVW2345'
const reviewAccountId = 'review-fixture-account'
const reviewVars = {CLOUD_REVIEW_CODE: reviewCode, CLOUD_REVIEW_ACCOUNT: reviewAccountId}
// The operator creates the reviewer account like any companion account and uploads the synthetic fixture.
async function seedReviewAccount(f) {
  const upload = await credential(options.bindings.CLOUD_SIGNING_KEY, 'u', reviewAccountId)
  assert.equal(await (await f.account(reviewAccountId)).create(upload.hash), true)
  for (const [path, document] of [['/snapshot', demo.snapshot], ['/questdb', demo.db], ['/live', demo.live], ['/live/market', demo.market]]) {
    assert.equal((await f.put(path, upload.value, document)).status, 204)
  }
}

for (const [provider, redirectUris] of [
  ['ChatGPT', [callbacks[0], 'https://chatgpt.com/connector/oauth/reviewer-fixture']],
  ['Claude', [callbacks[1], 'https://claude.com/api/mcp/auth_callback']],
  ['Glama', ['https://glama.ai/api/mcp/oauth/callback', 'https://glama.ai/api/app/mcp/oauth/callback']],
]) {
  for (const enabled of [false, true]) {
    await test(`reviewer code E2E: ${provider} reads Demohunter with CONNECT_LOCAL ${enabled ? 'on' : 'off'}`, () => runtime(async f => {
      await seedReviewAccount(f)
      const client = await (await f.register(redirectUris)).json()
      const registry = await f.registry()
      for (const redirect of redirectUris) {
        const flow = f.flow(client, redirect)
        const consent = await f.request(flow)
        assert.equal(consent.status, 200)
        assert.match(await consent.text(), /name="pair"/)
        const cookies = consent.headers.getSetCookie()
        const attempts = [{}]
        if (enabled && provider !== 'Glama') {
          const browser = {Cookie: cookies.map(cookie => cookie.split(';')[0]).join('; ')}
          const cancelled = await f.fieldPost(flow, {decision: 'cancel'}, {Origin: host, ...browser})
          const callback = cancelled.headers.get('Location') ??
            (await cancelled.text()).match(/http-equiv="refresh" content="0;url=([^"]+)"/)?.[1]?.replaceAll('&amp;', '&')
          assert.equal(new URL(callback).searchParams.get('error'), 'access_denied')
          attempts.push(browser)
        } else {
          assert.deepEqual(cookies, [])
        }
        const requests = await registry.connectCount()
        for (const headers of attempts) {
          const preview = await f.preview(flow, reviewCode, headers)
          assert.equal(preview.status, 200)
          assert.equal(preview.headers.get('Set-Cookie'), null)
          const html = await preview.text()
          assert.match(html, /Demohunter/)
          assert.doesNotMatch(html, /\/connect\/finish|name="(?:armory|link|request|receipt)"/)
          const ticket = html.match(/name="confirmation" value="([^"]+)"/)?.[1]
          assert.ok(ticket)
          const authorized = await f.fieldPost(flow, {confirmation: ticket}, {Origin: host, ...headers})
          assert.equal(authorized.headers.get('Set-Cookie'), null)
          const code = await f.callbackCode(authorized)
          assert.equal(code.split('.')[1], reviewAccountId)
          const exchanged = await f.exchange(client, code, {redirect_uri: redirect})
          assert.equal(exchanged.status, 200)
          const {access_token} = await exchanged.json()
          const response = await f.mcp(access_token, 'tools/call', {name: 'character', arguments: {view: 'detail', section: 'name'}})
          assert.equal(response.status, 200)
          const {id, name} = (await response.json()).result.structuredContent
          assert.deepEqual({id, name}, {id: 'demo-hunter', name: 'Demohunter'})
        }
        assert.equal(await registry.connectCount(), requests)
      }
    }, {...reviewVars, CONNECT_LOCAL: enabled ? '1' : '0'}))
  }
}

await test('reviewer code grants only the configured account, repeatedly, without being consumed', () => runtime(async f => {
  await seedReviewAccount(f)
  const other = await f.signUp()
  assert.equal((await f.put('/snapshot', other.upload_token, fixtures.a)).status, 204)
  const otherPair = await f.pair(other)
  const control = await f.registry()
  const connect = async () => {
    const client = await (await f.register(callbacks[1])).json()
    const shown = await f.preview(f.flow(client), reviewCode.toLowerCase())
    assert.equal(shown.status, 200)
    const ticket = (await shown.text()).match(/name="confirmation" value="([^"]+)"/)[1]
    const code = await f.callbackCode(await f.confirm(f.flow(client), ticket))
    const response = await f.exchange(client, code)
    assert.equal(response.status, 200)
    return response.json()
  }
  for (let i = 0; i < 3; i++) {
    const tokens = await connect()
    const tool = await (await f.mcp(tokens.access_token, 'tools/call',
      {name: 'readiness', arguments: {view: 'raid', instance: 'Onyxia'}})).json()
    assert.equal(tool.result.structuredContent.attunement.owned, 1, 'reviewer reads the synthetic account')
  }
  const reviewState = (await (await f.account(reviewAccountId)).inspect()).data
  assert.equal(reviewState.pair, undefined, 'no pending code is created or consumed')
  assert.ok(reviewState.account.pairedAt, 'the first exchange establishes the reviewer account')
  // The other account's own code still links that account, not the reviewer one.
  const client = await (await f.register(callbacks[0])).json()
  assert.equal((await f.callbackCode(await f.approve(f.flow(client), otherPair))).length > 0, true)
  assert.equal(await control.countPair(other.account_id), 1, 'the code keeps its remaining uses')
  // At the connection limit the earliest-lapsing grant makes room.
  for (let i = 0; i < 17; i++) {
    const extra = await (await f.register(callbacks[0], 'none', {'CF-Connecting-IP': '198.51.100.' + (i + 1)})).json()
    assert.equal((await f.approve(f.flow(extra), reviewCode)).status, 302)
  }
  const grants = Object.keys((await (await f.account(reviewAccountId)).inspect()).data).filter(key => key.startsWith('grant:'))
  assert.equal(grants.length, 16)
}, reviewVars))

await test('Glama callbacks connect only with the reviewer code, never a player account', () => runtime(async f => {
  await seedReviewAccount(f)
  const player = await f.signUp()
  assert.equal((await f.put('/snapshot', player.upload_token, fixtures.a)).status, 204)
  const glama = async () => (await f.register(['https://glama.ai/api/app/mcp/oauth/callback', 'https://glama.ai/api/mcp/oauth/callback'])).json()
  const refused = await glama()
  assert.equal((await f.preview(f.flow(refused), await f.pair(player))).status, 403, 'a player pairing code is refused')
  assert.equal((await f.approve(f.flow(refused), await f.pair(player))).status, 403)
  const client = await glama()
  const code = await f.callbackCode(await f.approve(f.flow(client), reviewCode))
  const tokens = await (await f.exchange(client, code)).json()
  const tool = await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'readiness', arguments: {view: 'raid', instance: 'Onyxia'}})).json()
  assert.equal(tool.result.structuredContent.attunement.owned, 1, 'Glama reads the synthetic account')
  assert.equal(tool.result.structuredContent.card, undefined)
  const card = await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'character_card', arguments: {view: 'raid', instance: 'Onyxia'}})).json()
  assert.equal(card.result.structuredContent.attunement.owned, 1, 'the card uses the same synthetic account')
  assert.ok(card.result.structuredContent.card.raid.checklist.length)
}, reviewVars))

await test('wrong reviewer codes fail and count toward the pairing limit', () => runtime(async f => {
  await seedReviewAccount(f)
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const control = await f.registry()
  assert.equal((await f.preview(flow, reviewCode)).status, 200)
  assert.equal(await control.countPair(reviewAccountId), 0)
  for (let i = 0; i < 10; i++) assert.equal((await f.preview(flow, 'REVW2346')).status, 403)
  assert.equal(await control.pairFailures(), 10)
  const locked = await f.preview(flow, reviewCode)
  assert.equal(locked.status, 429, 'a locked network cannot use the reviewer code either')
  assert.equal((await f.preview(flow, reviewCode, {'CF-Connecting-IP': '2001:db8:50:1::1'})).status, 200)
  // A forged ticket for the reviewer hash is refused, and requests from another origin are rejected.
  assert.equal((await f.confirm(flow, 'A'.repeat(43) + '.' + 'B'.repeat(43))).status, 403)
  assert.equal((await f.submit(flow, reviewCode, 'https://evil.example')).status, 403)
}, reviewVars))

await test('Meta AI clients get hour-long access tokens; other clients keep fifteen minutes', () => runtime(async f => {
  for (const [redirect, seconds] of [['https://platform.muse.ai/oauth/credential-test/callback', 3600],
    ['https://muse.ai/api/hatch/oauth/callback', 3600], [callbacks[0], 900], [callbacks[1], 900]]) {
    const client = await (await f.register(redirect)).json()
    const code = await f.callbackCode(await f.approve(f.flow(client), await f.pair(await f.signUp())))
    const tokens = await (await f.exchange(client, code)).json()
    assert.equal(tokens.expires_in, seconds, redirect)
    assert.equal((await (await f.refresh(client, tokens.refresh_token)).json()).expires_in, seconds, redirect + ' refresh')
  }
}))

await test('a second reviewer code reaches the same account while the first keeps working', () => runtime(async f => {
  await seedReviewAccount(f)
  for (const value of [reviewCode, 'MUSE2345']) {
    const client = await (await f.register(callbacks[1])).json()
    const shown = await f.preview(f.flow(client), value)
    assert.equal(shown.status, 200, value)
    const ticket = (await shown.text()).match(/name="confirmation" value="([^"]+)"/)[1]
    const response = await f.exchange(client, await f.callbackCode(await f.confirm(f.flow(client), ticket)))
    assert.equal(response.status, 200)
    const tool = await (await f.mcp((await response.json()).access_token, 'tools/call',
      {name: 'readiness', arguments: {view: 'raid', instance: 'Onyxia'}})).json()
    assert.equal(tool.result.structuredContent.attunement.owned, 1)
  }
  const client = await (await f.register(callbacks[0])).json()
  assert.equal((await f.preview(f.flow(client), 'MUSE2346')).status, 403)
}, {...reviewVars, CLOUD_REVIEW_CODE_2: 'MUSE2345'}))

await test('reviewer code is disabled unless both values are set and the account exists', async () => {
  for (const vars of [{}, {CLOUD_REVIEW_CODE: reviewCode}, {CLOUD_REVIEW_ACCOUNT: reviewAccountId},
    {CLOUD_REVIEW_CODE: 'REVIEW01', CLOUD_REVIEW_ACCOUNT: reviewAccountId}]) {
    await runtime(async f => {
      await seedReviewAccount(f)
      const client = await (await f.register(callbacks[0])).json()
      assert.equal((await f.preview(f.flow(client), reviewCode)).status, 403)
      assert.equal(await (await f.registry()).pairFailures(), 1)
    }, vars)
  }
  await runtime(async f => {
    const client = await (await f.register(callbacks[0])).json()
    assert.equal((await f.preview(f.flow(client), reviewCode)).status, 403, 'no account, no access')
  }, reviewVars)
})

await test('review-account script creates an isolated account, uploads the fixture and prints only its ID', async () => {
  const port = 20000 + Math.floor(Math.random() * 20000)
  const origin = 'http://127.0.0.1:' + port
  const dir = await mkdtemp(join(tmpdir(), 'foreverlink-review-'))
  const config = join(dir, 'review.config.json')
  const script = (...args) => run(process.execPath, ['scripts/review-account.mjs', '--origin', origin, '--config', config, ...args],
    {cwd: project, encoding: 'utf8'}).catch(error => error)
  try {
    await runtime(async f => {
      const created = await script()
      assert.equal(created.stderr, '')
      const id = created.stdout.trim()
      assert.match(id, /^[\w-]{22}$/)
      const saved = JSON.parse(await readFile(config, 'utf8'))
      assert.equal(saved.mode, 'cloud')
      assert.equal(saved.cloud_origin, origin)
      assert.equal(saved.cloud_token.split('.')[1], id)
      assert.equal((await stat(config)).mode & 0o777, 0o600)
      assert.ok(!created.stdout.includes(saved.cloud_token), 'the token is never printed')
      const state = (await (await f.account(id)).inspect())
      assert.ok(state.data.account.lastUpload)
      assert.ok(state.tables.includes('live'))
      const again = await script()
      assert.notEqual(again.code ?? 0, 0, 'an existing config is never overwritten')
      assert.equal(JSON.parse(await readFile(config, 'utf8')).cloud_token, saved.cloud_token)
    }, {CLOUD_ORIGIN: origin}, {port, host: '127.0.0.1'})
  } finally { await rm(dir, {recursive: true, force: true}) }
  const refused = await run(process.execPath, ['scripts/review-account.mjs', '--origin', 'https://mcp.wowforeverlink.com',
    '--config', resolve(project, 'cloud.forever.config.json')], {cwd: project, encoding: 'utf8'}).catch(error => error)
  assert.notEqual(refused.code ?? 0, 0, 'shared companion settings are refused before any request')
})

await test('global authenticated request budget spans accounts and resets', () => runtime(async f => {
  const [a, b] = [await f.signUp(), await f.signUp()]
  assert.equal((await f.put('/snapshot', a.upload_token, fixtures.a)).status, 204)
  const reply = await f.put('/snapshot', b.upload_token, fixtures.b)
  assert.equal(reply.status, 503)
  assert.equal((await reply.json()).error, 'global_daily_requests')
  assert.ok(Number(reply.headers.get('Retry-After')) > 0)
  assert.equal((await f.request('/v1/accounts/me', {method: 'DELETE', headers: auth(a.upload_token)})).status, 204)
  await (await f.registry()).resetBudget()
  assert.equal((await f.put('/snapshot', b.upload_token, fixtures.b)).status, 204)
}, {CLOUD_GLOBAL_DAILY_REQUESTS: '1'}))

const exemptId = 'owner-fixture-account1'
const exemptVars = {CLOUD_EXEMPT_ACCOUNTS: ` ,invalid, ${exemptId} , ${exemptId},`}
const sources = {name: 'character', arguments: {view: 'sources'}}
await test('identical same-capture reads share local and global admission, and use their own RPC IDs', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const stub = await f.account(owner.account_id)
  const snapshot = (copper, generation) => ({...fixtures.a, generation,
    characters: [{...fixtures.a.characters[0], copper}]})
  const at = Math.floor(Date.now() / 1000)
  assert.equal((await f.put('/snapshot', owner.upload_token, snapshot(10101, at))).status, 204)
  const ask = (id, args = {view: 'overview', lang: 'en'}) => f.post('/mcp',
    JSON.stringify({jsonrpc: '2.0', id, method: 'tools/call', params: {name: 'character', arguments: args}}),
    auth(tokens.access_token), 'application/json')
  const replies = await Promise.all([ask(1), ask('retry', {lang: 'en', view: 'overview'})])
  assert.deepEqual(replies.map(r => r.status), [200, 200])
  const [first, retry] = await Promise.all(replies.map(r => r.json()))
  assert.deepEqual([first.id, retry.id], [1, 'retry'])
  assert.deepEqual(first.result, retry.result)
  assert.equal((await stub.inspect()).data.usage.read, 1)
  assert.equal((await f.put('/snapshot', owner.upload_token, snapshot(20202, at + 1))).status, 204)
  const refreshed = await (await ask(3)).json()
  assert.notDeepEqual(first.result, refreshed.result)
  assert.equal((await stub.inspect()).data.usage.read, 2)
  const limited = await ask(4, {view: 'status'})
  assert.equal(limited.status, 429)
  assert.equal(limited.headers.get('X-Cloud-Quota-Lane'), null)
  assert.ok(Number(limited.headers.get('Retry-After')) > 0)
  assert.match((await limited.json()).error_description, /Do not retry before/)
  assert.equal((await f.fieldPost('/revoke', {token: tokens.access_token, client_id: client.client_id})).status, 200)
  assert.equal((await ask(5)).status, 401)
}, {CLOUD_DAILY_QUESTIONS: '2', CLOUD_GLOBAL_DAILY_QUESTIONS: '2'}))

async function seedExemptAccount(f) {
  const upload = await credential(options.bindings.CLOUD_SIGNING_KEY, 'u', exemptId)
  assert.equal(await (await f.account(exemptId)).create(upload.hash), true)
  return {upload_token: upload.value}
}

await test('only tool calls spend questions and protocol has its own daily limit', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  assert.equal((await f.put('/snapshot', owner.upload_token, fixtures.a)).status, 204)
  const mcp = (method, params) => f.mcp(tokens.access_token, method, params)
  for (const method of ['initialize', 'tools/list', 'ping', 'resources/list']) {
    assert.equal((await mcp(method)).status, 200, method)
  }
  const notification = await f.post('/mcp', JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}),
    auth(tokens.access_token), 'application/json')
  assert.equal(notification.status, 202)
  const stub = await f.account(owner.account_id)
  const {usage} = (await stub.inspect()).data
  assert.equal(usage.protocol, 5)
  assert.equal(usage.read, 0)
  assert.equal(usage.lastQuestion, undefined)

  const answer = await mcp('tools/call', sources)
  assert.equal(answer.status, 200)
  assert.ok((await answer.json()).result?.structuredContent)
  const questionCapped = await mcp('tools/call', {name: 'character', arguments: {view: 'status'}})
  assert.equal(questionCapped.status, 429)
  const retry = Number(questionCapped.headers.get('Retry-After'))
  assert.ok(retry > 0 && retry <= 86400)
  const quota = await questionCapped.json()
  assert.equal(quota.error, 'daily_request_quota')
  assert.match(quota.error_description, new RegExp(`midnight UTC \\(in about ${Math.ceil(retry / 3600)} hours?\\)`))
  assert.match(quota.error_description, /Do not retry before the Retry-After time/)

  assert.equal((await mcp('ping')).status, 200)
  const protocolCapped = await mcp('ping')
  assert.equal(protocolCapped.status, 429)
  assert.match((await protocolCapped.json()).error_description, /ForeverLink daily protocol request limit/)
  assert.equal((await stub.inspect()).data.usage.read, 1)
  await stub.expire('usage', {day: usage.day - 1})
  assert.equal((await mcp('ping')).status, 200)
  assert.equal((await mcp('tools/call', sources)).status, 200)
}, {CLOUD_DAILY_QUESTIONS: '1', CLOUD_DAILY_PROTOCOL: '6'}))

await test('only the allowlisted account exceeds the normal question, upload and byte limits', () => runtime(async f => {
  const owner = await seedExemptAccount(f)
  const normal = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  for (const [account, id, elevated] of [[normal, normal.account_id, false], [owner, exemptId, true]]) {
    assert.equal((await f.put('/snapshot', account.upload_token, fixtures.a)).status, 204)
    const stub = await f.account(id)
    await stub.expire('usage', {read: 239, upload: 360, bytes: 16 << 20})
    const tokens = await f.link(account, client)
    const call = view => f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view}}, exemptId)
    assert.equal((await call('sources')).status, 200)
    assert.equal((await call('status')).status, elevated ? 200 : 429)
    assert.equal((await f.put('/snapshot', account.upload_token, fixtures.a)).status, elevated ? 204 : 429)
    assert.equal((await stub.inspect()).data.usage.read, elevated ? 241 : 240)
  }
  const stub = await f.account(exemptId)
  await stub.expire('usage', {upload: 5000})
  const countCapped = await f.put('/snapshot', owner.upload_token, fixtures.a)
  assert.equal(countCapped.status, 429)
  assert.equal((await countCapped.json()).error, 'daily_request_quota')
  await stub.expire('usage', {upload: 4999, bytes: 256 << 20})
  const bytesCapped = await f.put('/snapshot', owner.upload_token, fixtures.a)
  assert.equal(bytesCapped.status, 429)
  assert.equal((await bytesCapped.json()).error, 'daily_upload_bytes')
}, exemptVars))

await test('exempt and regular accounts share each service-wide MCP budget', () => runtime(async f => {
  const owner = await seedExemptAccount(f)
  const normal = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const a = (await f.link(owner, client)).access_token
  const b = (await f.link(normal, client)).access_token
  assert.equal((await f.put('/snapshot', normal.upload_token, fixtures.b)).status, 204)
  const uploadCapped = await f.put('/snapshot', owner.upload_token, fixtures.a)
  assert.equal(uploadCapped.status, 503)
  assert.equal((await uploadCapped.json()).error, 'global_daily_requests')

  assert.equal((await f.mcp(a, 'tools/list')).status, 200)
  const protocolCapped = await f.mcp(b, 'ping')
  assert.equal(protocolCapped.status, 503)
  const protocolQuota = await protocolCapped.json()
  assert.equal(protocolQuota.error, 'global_daily_requests')
  assert.match(protocolQuota.error_description, /ForeverLink daily service-wide protocol request limit/)

  assert.equal((await f.mcp(b, 'tools/call', sources)).status, 200)
  const questionCapped = await f.mcp(a, 'tools/call', sources)
  assert.equal(questionCapped.status, 503)
  assert.ok(Number(questionCapped.headers.get('Retry-After')) > 0)
  const questionQuota = await questionCapped.json()
  assert.equal(questionQuota.error, 'global_daily_requests')
  assert.match(questionQuota.error_description, /service-wide question limit.*Do not retry before the Retry-After time/)
}, {...exemptVars, CLOUD_GLOBAL_DAILY_QUESTIONS: '1', CLOUD_GLOBAL_DAILY_PROTOCOL: '1', CLOUD_GLOBAL_DAILY_UPLOADS: '1'}))

await test('global byte budget is shared across accounts', async () => {
  const bytes = Buffer.byteLength(JSON.stringify(fixtures.a))
  await runtime(async f => {
    const [a, b] = [await f.signUp(), await seedExemptAccount(f)]
    assert.equal((await f.put('/snapshot', a.upload_token, fixtures.a)).status, 204)
    const reply = await f.put('/snapshot', b.upload_token, fixtures.b)
    assert.equal(reply.status, 503)
    assert.equal((await reply.json()).error, 'global_daily_bytes')
  }, {...exemptVars, CLOUD_GLOBAL_DAILY_BYTES: String(bytes)})
})

await test('default account upload quota is capped at 16 MiB', () => runtime(async f => {
  const a = await f.signUp()
  const stub = await f.account(a.account_id)
  assert.equal((await f.put('/snapshot', a.upload_token, fixtures.a)).status, 204)
  await stub.expire('usage', {bytes: 16 << 20})
  const capped = await f.put('/snapshot', a.upload_token, fixtures.a)
  assert.equal(capped.status, 429)
  assert.equal((await capped.json()).error, 'daily_upload_bytes')
}))

await test('seven-day cleanup requires both an upload and successful pairing', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const accounts = [await f.signUp(), await f.signUp(), await f.signUp(), await f.signUp()]
  await f.put('/snapshot', accounts[1].upload_token, fixtures.a)
  await f.link(accounts[2], client)
  await f.put('/snapshot', accounts[3].upload_token, fixtures.a)
  await f.link(accounts[3], client)
  const now = Date.now()
  for (const [i, account] of accounts.entries()) {
    const stub = await f.account(account.account_id)
    await stub.expire('account', {createdAt: now - 7 * day - 1})
    const next = await stub.runRetention()
    assert.equal(Boolean(next), i === 3, 'only uploaded and paired account survives')
    assert.equal(Boolean((await stub.inspect()).data.account), i === 3)
  }
}))

await test('OAuth registration starts at 30 days and extends only after a token succeeds', () => runtime(async f => {
  const before = Date.now()
  const [unused, active] = [await (await f.register(callbacks[0])).json(), await (await f.register(callbacks[0])).json()]
  const control = await f.registry()
  const expires = await control.clientExpiry(unused.client_id)
  assert.ok(expires >= before + 30 * day && expires <= Date.now() + 30 * day)
  const account = await f.signUp()
  const code = await f.callbackCode(await f.approve(f.flow(active), await f.pair(account)))
  const prior = await control.clientExpiry(active.client_id)
  assert.equal((await f.exchange(active, code, {code_verifier: 'x'.repeat(55)})).status, 400)
  assert.equal(await control.clientExpiry(active.client_id), prior)
  assert.equal((await f.exchange(active, code)).status, 200)
  assert.ok(await control.clientExpiry(active.client_id) >= before + 365 * day)
}))

await test('redeemed authorization code replay revokes its grant', () => runtime(async f => {
  const account = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const code = await f.callbackCode(await f.approve(f.flow(client), await f.pair(account)))
  const tokens = await (await f.exchange(client, code)).json()
  assert.equal((await f.exchange(client, code, {code_verifier: 'x'.repeat(55)})).status, 400)
  assert.equal((await f.mcp(tokens.access_token, 'ping')).status, 200)
  assert.equal((await f.exchange(client, code)).status, 400)
  assert.equal((await f.mcp(tokens.access_token, 'ping')).status, 401)
  assert.equal((await f.refresh(client, tokens.refresh_token)).status, 400)
}))

await test('upload rotation retries safely and leaves only the replacement credential active', () => runtime(async f => {
  const account = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const linked = await f.link(account, client)
  const priorPair = await f.pair(account)
  const rotate = (key) => f.post('/v1/accounts/me/rotate', undefined, {...auth(account.upload_token), 'Idempotency-Key': key})
  const key = 'synthetic-rotation-request-key'
  const response = await rotate(key)
  assert.equal(response.status, 200)
  const {upload_token: next} = await response.json()
  assert.ok(next && next !== account.upload_token)
  assert.equal((await rotate(key + '-different')).status, 401)
  const retry = await rotate(key)
  assert.equal(retry.status, 200)
  assert.ok((await retry.json()).upload_token === next)
  assert.equal((await f.put('/snapshot', account.upload_token, fixtures.a)).status, 401)
  assert.equal((await f.post('/v1/pairing', undefined, auth(account.upload_token))).status, 401)
  assert.equal((await f.request('/v1/accounts/me', {method: 'DELETE', headers: auth(account.upload_token)})).status, 401)
  assert.equal((await f.preview(f.flow(client), priorPair)).status, 403)
  assert.equal((await f.put('/snapshot', next, fixtures.a)).status, 204)
  assert.equal((await f.mcp(linked.access_token, 'ping')).status, 200)
  const pairing = await f.post('/v1/pairing', undefined, auth(next))
  assert.equal((await pairing.json()).active_connections, 1)
}))

await test('consent previews the escaped owner label or expiry before access is granted', () => runtime(async f => {
  const [a, b] = [await f.signUp(), await f.signUp()]
  await f.put('/snapshot', a.upload_token, {...fixtures.a, characters: [{...fixtures.a.characters[0], name: 'Fixture<X>'}]})
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const code = await f.pair(a)
  const preview = await f.preview(flow, code)
  assert.equal(preview.status, 200)
  const body = await preview.text()
  assert.match(body, /Fixture&lt;X&gt;/)
  assert.ok(!body.includes(code))
  const ticket = body.match(/name="confirmation" value="([^"]+)"/)?.[1]
  assert.ok(ticket)
  assert.equal((await f.confirm(f.flow(client, callbacks[0], {state: 'different'}), ticket)).status, 403)
  assert.equal((await f.confirm(flow, ticket, 'null')).status, 403)
  assert.equal((await f.confirm(flow, ticket)).status, 302)
  const fallback = await f.preview(flow, await f.pair(b))
  assert.equal(fallback.status, 200)
  assert.match(await fallback.text(), /Code works for \d+ more minutes?/)
}))

await test('each account links and caches its own Armory character', async () => {
  const armoryRequests = []
  const armoryPage = slug => '<script>var characterProfileInitialState = ' + JSON.stringify({character: {
    slug, level: 60, class: {name: 'Hunter'}, lastUpdatedTimestamp: {iso8601: '2026-12-07T09:15:00Z'},
    gear: {ranged: {id: 123456, name: 'Fixture Bow', quality: 'Rare', stats: [], spells: []}},
  }}) + ';</script>'
  await runtime(async f => {
    const call = (token, args) => f.mcp(token, 'tools/call', {name: 'character', arguments: args}).then(r => r.json())
    const a = await f.signUp()
    const b = await f.signUp()
    const client = await (await f.register(callbacks[0])).json()
    const tokensA = await f.link(a, client)
    const tokensB = await f.link(b, client)
    const linked = (await call(tokensA.access_token, {view: 'armory', armory: 'testy-fixturewood'})).result.structuredContent
    assert.deepEqual([linked.status, linked.source, linked.data.gear[0].name], ['known', 'armory', 'Fixture Bow'])
    // A name in chat is read for that call only and never becomes the account's linked character.
    const detail = (await call(tokensA.access_token, {view: 'detail', section: 'equipment'})).result.structuredContent
    assert.notEqual(detail.equipment?.[0]?.source, 'armory')
    assert.equal((await call(tokensB.access_token, {view: 'armory'})).result.structuredContent.status, 'not_linked')
    assert.equal((await call(tokensA.access_token, {view: 'armory'})).result.structuredContent.status, 'not_linked')
    assert.equal((await call(tokensA.access_token, {view: 'armory', armory: 'testy-fixturewood'})).result.structuredContent.status, 'unavailable')
    assert.deepEqual(armoryRequests, ['/en-us/forever/us/armory/character/testy-fixturewood'])
    const stub = await f.account(a.account_id)
    const stored = await stub.inspect()
    assert.ok(stored.tables.includes('live'))
    const armory = await stub.readLive('a')
    assert.equal(typeof armory.lookupAttemptAt, 'number')
    assert.deepEqual(Object.keys(armory), ['lookupAttemptAt'])
    const remove = await f.request('/v1/accounts/me', {method: 'DELETE', headers: auth(a.upload_token)})
    assert.equal(remove.status, 204)
    assert.deepEqual((await (await f.account(a.account_id)).inspect()).data, {})
  }, {}, {outboundService: request => {
    const url = new URL(request.url)
    assert.equal(url.origin, 'https://worldofwarcraft.blizzard.com')
    armoryRequests.push(url.pathname)
    return new Response(armoryPage(url.pathname.split('/').at(-1)))
  }})
})

await test('immediate refresh retry returns identical tokens, expired retry revokes', () => runtime(async f => {
  const account = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(account, client)
  const [first, second] = await Promise.all([f.refresh(client, tokens.refresh_token), f.refresh(client, tokens.refresh_token)])
  assert.deepEqual([first.status, second.status], [200, 200])
  const [one, two] = await Promise.all([first.json(), second.json()])
  assert.ok(one.access_token === two.access_token && one.refresh_token === two.refresh_token)
  const stub = await f.account(account.account_id)
  const grantKey = Object.keys((await stub.inspect()).data).find(key => key.startsWith('grant:'))
  await stub.expire(grantKey, {previousUntil: Date.now() - 1})
  assert.equal((await f.refresh(client, tokens.refresh_token)).status, 400)
  assert.equal((await f.mcp(one.access_token, 'ping')).status, 401)
}))

// --- Armory-only sign-in: no addon, no companion. Synthetic characters and a mocked Armory only. ---
const armoryFixture = slug => '<script>var characterProfileInitialState = ' + JSON.stringify({character: {
  slug, level: 60, class: {name: 'Hunter'}, race: {name: 'Night Elf'}, lastUpdatedTimestamp: {iso8601: '2026-12-07T09:15:00Z'},
  gear: {ranged: {id: 123456, name: 'Fixture Bow', quality: 'Rare', stats: [], spells: []}},
  specs: [{name: 'Marksmanship', spentPoints: 31, active: true, talents: [{name: 'Fixture Aim', rank: 5}]}],
}}) + ';</script>'
function armoryService(requests) {
  return request => {
    const url = new URL(request.url)
    assert.equal(url.origin, 'https://worldofwarcraft.blizzard.com')
    requests.push(url.pathname)
    const slug = decodeURIComponent(url.pathname.split('/').at(-1))
    if (slug === 'nobody-fixturewood') return new Response('<html>missing</html>', {status: 404})
    if (slug === 'flaky-fixturewood') return new Response('busy', {status: 503})
    return new Response(armoryFixture(slug))
  }
}
const armoryRuntime = (run, vars = {}) => {
  const requests = []
  return runtime(f => run(f, requests), vars, {outboundService: armoryService(requests)})
}
const lookUp = (f, flow, armory, region, headers = {}) =>
  f.fieldPost(flow, region === undefined ? {armory} : {armory, region}, {Origin: host, ...headers})
const ticketOf = async response => (await response.text()).match(/name="confirmation" value="([^"]+)"/)?.[1]
const accountOf = code => code.split('.')[1]
async function armorySignIn(f, client, name = 'Testy Fixturewood') {
  const flow = f.flow(client)
  const preview = await lookUp(f, flow, name)
  assert.equal(preview.status, 200)
  const code = await f.callbackCode(await f.confirm(flow, await ticketOf(preview)))
  const issued = await f.exchange(client, code)
  assert.equal(issued.status, 200)
  return {account: accountOf(code), tokens: await issued.json()}
}

await test('consent page offers the pairing code and a separate Armory path', () => armoryRuntime(async (f, requests) => {
  const client = await (await f.register(callbacks[0])).json()
  const response = await f.request(f.flow(client))
  assert.equal(response.status, 200)
  const page = await response.text()
  assert.match(page, /Pairing code/)
  assert.match(page, /No addon\? Use your Armory character/)
  assert.match(page, /name="armory"/)
  assert.match(page, /name="region" value="us" checked/)
  assert.match(page, /name="region" value="eu"/)
  assert.equal((page.match(/<form class="decide/g) ?? []).length, 2)
  assert.deepEqual(requests, [])
}))

await test('both registered Glama callbacks enforce reviewer-only consent and MCP grants', () => armoryRuntime(async (f, requests) => {
  await seedReviewAccount(f)
  const player = await f.signUp()
  const pairing = await f.pair(player)
  const browserClient = await (await f.register(callbacks[0])).json()
  const linked = await f.approve(f.flow(browserClient), pairing)
  assert.equal(linked.status, 302)
  const cookie = {Cookie: linked.headers.get('Set-Cookie').split(';')[0]}

  const response = await f.register(['https://glama.ai/api/app/mcp/oauth/callback', 'https://glama.ai/api/mcp/oauth/callback'])
  assert.equal(response.status, 201)
  const client = await response.json()
  const reviewer = await f.account(reviewAccountId)
  for (const redirect of client.redirect_uris) {
    const flow = f.flow(client, redirect)
    const consent = await f.request(flow, {headers: cookie})
    assert.equal(consent.status, 200)
    const page = await consent.text()
    assert.match(page, /Pairing code/)
    assert.doesNotMatch(page, /name="(?:link|armory)"/)
    assert.doesNotMatch(page, /47615\/connect/)
    assert.equal((await f.preview(flow, pairing, cookie)).status, 403)
    assert.equal((await f.fieldPost(flow, {link: '1'}, {Origin: host, ...cookie})).status, 403)
    assert.equal((await lookUp(f, flow, 'Testy Fixturewood')).status, 403)

    const deniedCode = await f.callbackCode(await f.approve(flow, reviewCode))
    await reviewer.expire('grant:' + deniedCode.split('.')[2], {review: undefined})
    assert.equal((await f.exchange(client, deniedCode, {redirect_uri: redirect})).status, 400)

    const code = await f.callbackCode(await f.approve(flow, reviewCode))
    assert.equal(accountOf(code), reviewAccountId)
    const issued = await f.exchange(client, code, {redirect_uri: redirect})
    assert.equal(issued.status, 200)
    const {access_token: token, refresh_token: refresh} = await issued.json()
    assert.equal((await f.mcp(token, 'ping')).status, 200)
    const grantKey = 'grant:' + code.split('.')[2]
    assert.equal((await reviewer.inspect()).data[grantKey].review, true)
    await reviewer.expire(grantKey, {review: undefined})
    assert.equal((await f.refresh(client, refresh)).status, 400)
    assert.equal((await f.mcp(token, 'ping')).status, 401)
    assert.equal((await reviewer.inspect()).data[grantKey], undefined)
  }
  assert.deepEqual(requests, [])
}, reviewVars))

await test('one pairing code connects several apps within its window, then runs out', () => runtime(async f => {
  const account = await f.signUp()
  assert.equal((await f.put('/snapshot', account.upload_token, fixtures.a)).status, 204)
  const status = async (token = account.upload_token) => f.request('/v1/pairing', {headers: auth(token)})
  assert.equal((await f.request('/v1/pairing')).status, 401)
  assert.equal((await status('u.bogus')).status, 401)
  const idle = await (await status()).json()
  assert.deepEqual([idle.pairing_id, idle.uses_left, idle.expires_in, idle.active_connections], [null, 0, 0, 0])
  const minted = await (await f.post('/v1/pairing', undefined, auth(account.upload_token))).json()
  const code = minted.pairing_code
  const control = await f.registry()
  for (let i = 1; i <= 6; i++) {
    const client = await (await f.register(callbacks[i % 2])).json()
    const tokens = await (await f.exchange(client, await f.callbackCode(await f.approve(f.flow(client), code.toLowerCase())))).json()
    assert.equal((await f.mcp(tokens.access_token, 'ping')).status, 200)
    const current = await (await status()).json()
    assert.equal(current.active_connections, i)
    assert.equal(current.pairing_id, i < 6 ? minted.pairing_id : null)
    assert.equal(current.uses_left, 6 - i)
    if (i < 6) assert.ok(current.expires_in > 1790 && current.expires_in <= 1800)
  }
  assert.equal(await control.countPair(account.account_id), 0, 'the last use clears the code')
  const client = await (await f.register(callbacks[0])).json()
  const spent = await f.submit(f.flow(client), code)
  assert.equal(spent.status, 403)
  assert.match(await spent.text(), /Open .*ForeverLink Pairing.* for a new code/)
  // A preview shown before the last use cannot be confirmed once the code is spent.
  const again = await (await f.post('/v1/pairing', undefined, auth(account.upload_token))).json()
  const [first, second] = [await (await f.register(callbacks[0])).json(), await (await f.register(callbacks[1])).json()]
  const shown = await f.preview(f.flow(first), again.pairing_code)
  const ticket = (await shown.text()).match(/name="confirmation" value="([^"]+)"/)[1]
  const stub = await f.account(account.account_id)
  await stub.expire('pair', {uses: 1})
  assert.equal((await f.approve(f.flow(second), again.pairing_code)).status, 302)
  const late = await f.confirm(f.flow(first), ticket)
  assert.equal(late.status, 403)
  assert.match(await late.text(), /ForeverLink Pairing.* for a new code/)
  // Codes minted before this change carry no use count and stay single-use.
  const legacy = await (await f.post('/v1/pairing', undefined, auth(account.upload_token))).json()
  const {uses, id, ...previous} = (await stub.inspect()).data.pair
  await (await f.account(account.account_id)).expire('pair', {...previous, uses: undefined, id: undefined})
  assert.equal((await (await status()).json()).uses_left, 1)
  const one = await (await f.register(callbacks[0])).json()
  assert.equal((await f.approve(f.flow(one), legacy.pairing_code)).status, 302)
  assert.equal((await f.preview(f.flow(one), legacy.pairing_code)).status, 403)
}))

const connectVars = {CONNECT_LOCAL: '1'}
const loopbackOrigin = 'http://127.0.0.1:47615'
const selectedFixture = {character_name: 'Fixture Alpha', wow_account: 'Fixture WoW Account'}
const connectSnapshot = {...fixtures.a,
  characters: [{...fixtures.a.characters[0], name: selectedFixture.character_name, level: 60, realm: 'Fixture Realm'}]}

async function startConnect(f, flow, headers = {}) {
  const response = await f.request(flow, {headers})
  assert.equal(response.status, 200)
  const cookies = response.headers.getSetCookie()
  assert.match(cookies[0], /^__Host-flk_connect=[\w-]{43}; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=Lax$/)
  assert.match(cookies[1], /^__Host-flk_connect_landing=[\w-]{43}; Path=\/; Max-Age=600; Secure; HttpOnly; SameSite=None$/)
  const html = await response.text()
  const [, id, handoff] = html.match(/href="http:\/\/127\.0\.0\.1:47615\/\?connect#request=([\w-]{22})&amp;handoff=([\w-]{43})"/) ?? []
  assert.ok(id && handoff, 'loopback handoff fields stay in the URL fragment')
  return {id, handoff, html, headers: {Cookie: cookies[0].split(';')[0]}, landing: {Cookie: cookies[1].split(';')[0]}}
}

function connectApi(f, path, request, owner, fields = {}) {
  return f.post('/v1/connect/' + path, JSON.stringify({request_id: request.id, handoff: request.handoff, ...fields}),
    owner ? auth(owner.upload_token) : {}, 'application/json')
}
const approveConnect = (f, request, owner, selected = selectedFixture) => connectApi(f, 'approve', request, owner, selected)
const connectSummary = (f, request, owner) => connectApi(f, 'request', request, owner)
const connectLanding = (f, request, receipt, headers = request.landing) =>
  f.fieldPost('/connect/finish', {request: request.id, receipt}, {Origin: loopbackOrigin, ...headers})
const finishFields = (id, receipt, html) => ({request: id, receipt, csrf: html.match(/name="csrf" value="([\w.-]+)"/)?.[1]})
const finishPost = (f, fields, headers, origin = host, decision = 'connect') =>
  f.fieldPost('/connect/finish', {...fields, decision}, {Origin: origin, ...headers})

await test('fresh Chrome connects from the legacy issuer through the canonical helper', async t => {
  const require = createRequire(import.meta.url)
  let chromium
  try { chromium = require(process.env.FOREVERLINK_PLAYWRIGHT || 'playwright-core').chromium }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND' || process.env.FOREVERLINK_PLAYWRIGHT) throw error
    return t.skip('Playwright is unavailable')
  }
  const executablePath = [process.env.FOREVERLINK_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath()].find(file => file && existsSync(file))
  if (!executablePath) return t.skip('Chrome or Chromium is unavailable')

  const helperCloud = 'https://mcp.wowforeverlink.com'
  const issuer = 'https://foreverlink-cloud.hubeiqiao.workers.dev'
  const temporary = await mkdtemp(join(tmpdir(), 'flk-connect-browser-'))
  const uploads = []
  let cloudRequest
  // The helper uses its normal request/response handling, but the fixture forwards HTTPS Cloud calls to Miniflare.
  const bridge = createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const {host: _, connection, ...headers} = req.headers
      const response = await cloudRequest(req.url, {method: req.method, headers, body: Buffer.concat(chunks)})
      uploads.push([req.method, req.url, response.status])
      res.writeHead(response.status, Object.fromEntries(response.headers))
      res.end(Buffer.from(await response.arrayBuffer()))
    } catch {
      res.writeHead(502).end()
    }
  })
  let helper, exited, browser
  try {
    bridge.listen(0, '127.0.0.1')
    await once(bridge, 'listening')
    helper = spawn('python3', ['-m', 'tests.connect_browser_helper', temporary, helperCloud,
      'http://127.0.0.1:' + bridge.address().port], {cwd: project, env: {...process.env, FOREVER_WOW_DIR: ''}})
    exited = once(helper, 'close')
    const port = await Promise.race([
      once(helper.stdout, 'data').then(([data]) => Number(data.toString().trim())),
      exited.then(() => { throw new Error('The disposable helper exited before providing a port') }),
    ])
    assert.ok(Number.isInteger(port) && port > 0, 'disposable helper port')
    const helperOrigin = 'http://127.0.0.1:' + port
    // The installed helper may own port 47615. Point the local Worker fixture at the disposable listener.
    const workerPath = resolve(folder, 'worker.js')
    const worker = await readFile(workerPath, 'utf8')
    assert.ok(worker.includes(loopbackOrigin + '/'))
    const modules = options.modules.map(module => module.path === workerPath
      ? {...module, contents: worker.replaceAll(loopbackOrigin + '/', helperOrigin + '/')} : module)

    browser = await chromium.launch({executablePath, headless: true})
    await runtime(async f => {
      cloudRequest = (path, init) => f.at(helperCloud, path, init)
      const registration = await f.at(issuer, '/register', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({redirect_uris: [callbacks[0]], token_endpoint_auth_method: 'none',
          grant_types: ['authorization_code', 'refresh_token']}),
      })
      assert.equal(registration.status, 201)
      const client = await registration.json()
      const flow = f.flow(client, callbacks[0], {resource: issuer + '/mcp'})
      const screenshotDir = process.env.FOREVERLINK_CONNECT_SCREENSHOTS
      const cloudPosts = []
      let callback, finishPage
      const checkHeadings = async (page, surface, locale, width, screenshot = true) => {
        await page.evaluate(() => document.fonts.ready)
        const findings = await page.locator('main :is(h1, h2, h3, h4, h5, h6, legend)').evaluateAll(headings => {
          const issues = []
          if (!headings.length) issues.push('no headings')
          for (const heading of headings) {
            const style = getComputedStyle(heading)
            if (style.textWrapStyle !== 'balance' || style.wordBreak !== 'keep-all') issues.push('heading wrap styles')
            const bounds = heading.getBoundingClientRect()
            const range = document.createRange()
            range.selectNodeContents(heading)
            if ([...range.getClientRects()].some(rect => rect.left < bounds.left - 1 || rect.right > bounds.right + 1)) {
              issues.push('heading text overflows')
            }
            for (const phrase of heading.querySelectorAll('.heading-phrase')) {
              range.selectNodeContents(phrase)
              const lines = new Set([...range.getClientRects()].map(rect => Math.round(rect.top)))
              if (lines.size !== 1) issues.push('phrase wraps across lines')
            }
          }
          if (document.documentElement.scrollWidth > innerWidth) issues.push('horizontal page overflow')
          return issues
        })
        const name = `${surface}-${locale.slice(0, 2)}-${width}`
        assert.deepEqual(findings, [], name)
        if (screenshotDir && screenshot) await page.screenshot({path: join(screenshotDir, name + '.png'),
          fullPage: surface === 'cloud-support'})
      }
      const newPage = async (locale, width) => {
        const context = await browser.newContext({locale, viewport: {width, height: width === 375 ? 667 : 900}})
        assert.equal((await context.cookies()).length, 0, 'fresh browser context has no cookies')
        const page = await context.newPage()
        page.setDefaultTimeout(10_000)
        await context.route('**/*', async route => {
          const request = route.request()
          const url = new URL(request.url())
          if (url.origin === helperOrigin) return route.continue()
          if (url.origin !== issuer) return route.abort()
          const headers = await request.allHeaders()
          const response = await f.at(issuer, url.pathname + url.search, {
            method: request.method(), headers, body: request.postDataBuffer() ?? undefined,
          })
          if (request.method() === 'POST') {
            cloudPosts.push([headers.origin, url.pathname, response.status])
            if (response.status === 302) {
              // Record the real Cloud redirect without sending the fixture code to an external host.
              callback = response
              return route.fulfill({status: 200, body: 'Fixture callback'})
            }
          }
          const outgoing = Object.fromEntries(response.headers)
          if (outgoing['set-cookie']) outgoing['set-cookie'] = response.headers.getSetCookie().join('\n')
          const body = Buffer.from(await response.arrayBuffer())
          if (request.method() === 'POST' && headers.origin === helperOrigin) finishPage = body
          await route.fulfill({status: response.status, headers: outgoing, body})
        })
        await page.goto(issuer + flow)
        return {context, page}
      }

      for (const [locale, label, pairingLabel, continueLabel, allowLabel, finishLabel, expired, restart] of [
        ['en-US', 'Approve on this computer', 'Pairing code', 'Continue', 'Allow and connect', 'Connect',
          'This request expired.', 'Go back to your AI app and click Connect again.'],
        ['zh-CN', '在这台电脑上批准', '配对码', '继续', '允许并连接', '连接', '此请求已过期。', '回到 AI 应用重新点连接。'],
      ]) {
        const zh = locale === 'zh-CN'
        for (const width of [375, 1440]) {
          const scope = `${locale} ${width}px`
          const {context, page} = await newPage(locale, width)
          const consentHeading = () => page.getByRole('heading', {
            name: zh ? '将 ForeverLink 连接到 ChatGPT' : 'Connect ForeverLink to ChatGPT',
          })
          await consentHeading().waitFor()
          await checkHeadings(page, 'legacy-consent', locale, width)
          const destination = await consentHeading().locator('.heading-phrase').last().textContent()
          assert.equal(destination, zh ? '连接到 ChatGPT' : 'to ChatGPT', scope)
          if (width === 375) {
            const pairBox = await page.getByRole('textbox', {name: pairingLabel}).boundingBox()
            const continueBox = await page.locator('form.decide').filter({has: page.locator('#pair')})
              .getByRole('button', {name: continueLabel, exact: true}).boundingBox()
            assert.ok(pairBox.y >= 0 && continueBox.y + continueBox.height <= 667, scope)
          }
          const uploadStart = uploads.length
          const postStart = cloudPosts.length
          await page.getByRole('link', {name: label}).click()
          const approve = page.getByRole('button', {name: allowLabel})
          await approve.waitFor()
          assert.equal(new URL(page.url()).origin, helperOrigin)
          assert.equal(new URL(page.url()).hash, '', 'fragment cleared before review')
          assert.equal(await page.getByText(zh ? 'Fixturehunter · 60 级 · 猎人' : 'Fixturehunter · Level 60 · Hunter').count(), 1)
          assert.equal((await context.cookies(helperOrigin + '/')).length, 0, 'no pairing-page cookies')
          assert.deepEqual((await context.cookies(helperOrigin + '/connect/review')).map(({name, path, sameSite, httpOnly}) =>
            [name, path, sameSite, httpOnly]), [['ForeverLinkConnect', '/connect', 'Strict', true]])
          assert.deepEqual(uploads.slice(uploadStart), [
            ...(uploadStart === 0 ? [['POST', '/v1/accounts', 201]] : []), ['POST', '/v1/connect/request', 200],
          ])
          assert.equal(cloudPosts.length, postStart)
          await checkHeadings(page, 'helper-review', locale, width)
          const approveStart = uploads.length
          let returningHtml
          await page.route(page.url(), async route => {
            const response = await route.fetch({maxRedirects: 0})
            returningHtml = await response.body()
            await route.fulfill({response})
          }, {times: 1})
          // Allow and connect is the last click: the Cloud finish page submits itself and lands on the callback.
          await approve.click()
          await page.getByText('Fixture callback').waitFor()
          assert.deepEqual(uploads.slice(approveStart), [
            ['POST', '/v1/connect/request', 200], ['PUT', '/snapshot', 204], ['POST', '/v1/connect/approve', 200],
          ])
          assert.deepEqual(cloudPosts.slice(postStart), [[helperOrigin, '/connect/finish', 200], [issuer, '/connect/finish', 302]])
          const firstCallback = callback.headers.get('Location')
          // With its script blocked, the same Cloud finish page still offers a working Connect button.
          const fallback = await context.newPage()
          fallback.setDefaultTimeout(10_000)
          await fallback.route(issuer + '/connect/finish', route => route.request().method() === 'GET'
            ? route.fulfill({contentType: 'text/html; charset=utf-8', body: finishPage, headers: {
              'Content-Security-Policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${new URL(callbacks[0]).origin}`,
            }}) : route.fallback())
          await fallback.goto(issuer + '/connect/finish')
          const finish = fallback.getByRole('button', {name: finishLabel, exact: true})
          await finish.waitFor()
          assert.equal(await fallback.getByText('FixtureAccount', {exact: true}).count(), 1)
          await checkHeadings(fallback, 'cloud-finish', locale, width)
          // Inspect the actual helper response with its auto-submit script blocked in a separate fixture tab.
          const returning = await context.newPage()
          const returningUrl = helperOrigin + '/__fixture_returning'
          await returning.route(returningUrl, route => route.fulfill({contentType: 'text/html; charset=utf-8', body: returningHtml,
            headers: {'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'"}}))
          await returning.goto(returningUrl)
          await checkHeadings(returning, 'helper-returning', locale, width)
          await returning.close()
          await finish.click()
          await fallback.getByText('Fixture callback').waitFor()
          assert.deepEqual(cloudPosts.slice(postStart), [[helperOrigin, '/connect/finish', 200],
            [issuer, '/connect/finish', 302], [issuer, '/connect/finish', 302]])
          assert.equal(callback.headers.get('Location'), firstCallback, 'the fallback re-delivers the same code')
          await fallback.close()
          const redirect = new URL(callback.headers.get('Location'))
          assert.ok(redirect.href.startsWith(callbacks[0] + '?'), 'registered callback')
          assert.equal(redirect.searchParams.get('iss'), issuer)
          const code = redirect.searchParams.get('code')
          assert.ok(code, 'Cloud finish issued a callback code')
          const exchange = origin => f.at(origin, '/token', {method: 'POST', body: new URLSearchParams({
            client_id: client.client_id, redirect_uri: callbacks[0], code_verifier: verifier,
            grant_type: 'authorization_code', code,
          })})
          assert.equal((await exchange(helperCloud)).status, 401)
          assert.equal((await exchange(issuer)).status, 200)

          await page.goto(issuer + (zh ? '/zh/support' : '/support'))
          await checkHeadings(page, 'cloud-support', locale, width)
          const error = await page.goto(issuer + '/authorize')
          assert.equal(error.status(), 400)
          await checkHeadings(page, 'cloud-error', locale, width)
          for (const path of ['/manage', zh ? '/zh/terms' : '/terms', '/link', ...(zh ? [] : ['/privacy'])]) {
            await page.goto(issuer + path)
            await checkHeadings(page, 'cloud' + path.replaceAll('/', '-'), locale, width, false)
          }
          await page.goto(helperOrigin + '/')
          await checkHeadings(page, 'helper-pairing', locale, width)

          const expiring = f.flow(client, callbacks[0], {resource: issuer + '/mcp', state: 'expiring-' + scope})
          await page.goto(issuer + expiring)
          const link = page.getByRole('link', {name: label})
          const fragment = new URL(await link.getAttribute('href')).hash
          const id = new URLSearchParams(fragment.slice(1)).get('request')
          await (await f.registry()).expireConnect(id)
          await link.click()
          await page.getByRole('status').filter({hasText: expired}).waitFor()
          assert.equal(await page.getByText(restart, {exact: true}).count(), 1)
          assert.equal(await page.locator('main button, main a').count(), 0)
          await checkHeadings(page, 'helper-expired', locale, width)
          await context.close()
        }
      }
    }, {...connectVars, CLOUD_ORIGIN: helperCloud, CLOUD_LEGACY_ORIGINS: issuer}, {modules})
  } finally {
    try { await browser?.close() }
    finally {
      helper?.stdin.end()
      await exited
      bridge.closeAllConnections()
      await new Promise(resolve => bridge.close(resolve))
      await rm(temporary, {recursive: true, force: true})
    }
  }
})

await test('companion handoff labels a Grok loopback callback with the registered provider', () => runtime(async f => {
  const registration = await f.register(grokPublishedCallbacks)
  assert.equal(registration.status, 201)
  const client = await registration.json()
  const redirect = grokPublishedCallbacks[2]
  const request = await startConnect(f, f.flow(client, redirect))
  assert.match(request.html, /<h1><span class="heading-phrase">Connect ForeverLink<\/span> <span class="heading-phrase">to Grok<\/span><\/h1>/)
  const owner = await f.signUp()
  const summary = await connectSummary(f, request, owner)
  assert.equal(summary.status, 200)
  assert.equal((await summary.json()).provider_name, 'Grok')
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const approval = await approveConnect(f, request, owner)
  assert.equal(approval.status, 200)
  const {receipt} = await approval.json()
  const response = await connectLanding(f, request, receipt)
  assert.equal(response.status, 200)
  const landing = await response.text()
  assert.match(landing, /<h1><span class="heading-phrase">Connect ForeverLink<\/span> <span class="heading-phrase">to Grok<\/span><\/h1>/)
  assert.match(landing, /<strong class="pill">localhost:8787<\/strong>/)
  const finished = await finishPost(f, finishFields(request.id, receipt, landing), request.headers)
  const code = await f.callbackCode(finished)
  assert.equal((await f.exchange(client, code)).status, 400)
  assert.equal((await f.exchange(client, code, {redirect_uri: redirect})).status, 200)
}, connectVars))

await test('same-PC gate defaults off and serves pairing consent', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  for (const lang of ['en', 'zh-CN']) {
    const legacy = await f.request(f.flow(client), {headers: {'Accept-Language': lang}})
    assert.equal(legacy.status, 200)
    assert.equal(legacy.headers.get('Set-Cookie'), null)
    assert.equal(legacy.headers.get('Referrer-Policy'), 'same-origin')
    const html = await legacy.text()
    assert.match(html, /<label for="pair">/)
    assert.doesNotMatch(html, /local-consent"|handoff=/)
  }
  for (const path of ['/v1/connect/request', '/v1/connect/approve', '/connect/finish']) {
    assert.equal((await f.fieldPost(path, {}, {Origin: host})).status, 404)
  }
  assert.equal(await (await f.registry()).connectCount(), 0)
}))

await test('verified companion handoff previews without a snapshot and connects with explicit browser consent', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const request = await startConnect(f, f.flow(client))
  const zh = await startConnect(f, f.flow(client), {...request.headers, 'Accept-Language': 'zh-CN'})
  for (const [html, approve, hint, next, armory] of [
    [request.html, 'Approve on this computer', 'Approval didn’t work.*ForeverLink Pairing.*click Get pairing code', 'Continue', 'No addon\\? Use your Armory character'],
    [zh.html, '在这台电脑上批准', '批准没成功.*ForeverLink Pairing.*获取配对码', '继续', '没装插件？使用英雄榜角色'],
  ]) {
    assert.match(html, new RegExp(`>${approve}</a>\\s*</div>\\s*<p class="hint approve-hint">[^]*?</p>\\s*<form[^>]*>[\\s\\S]*?${hint}[\\s\\S]*?<input[^>]*name="pair"[\\s\\S]*?>${next}</button>[\\s\\S]*?${armory}`))
    assert.doesNotMatch(html, /<details\b|<label for="pair"/)
  }
  const owner = await f.signUp()
  assert.equal((await connectSummary(f, request, null)).status, 401)
  assert.equal((await connectSummary(f, {...request, handoff: 'X'.repeat(43)}, owner)).status, 404)
  assert.equal((await approveConnect(f, {...request, handoff: 'X'.repeat(43)}, owner)).status, 404)
  const summary = await connectSummary(f, request, owner)
  assert.equal(summary.status, 200)
  const {provider_name, created_at, expires_at, ...other} = await summary.json()
  assert.equal(provider_name, 'ChatGPT')
  assert.equal(Date.parse(expires_at) - Date.parse(created_at), 600_000)
  assert.deepEqual(other, {})
  const reg = await f.registry()
  assert.deepEqual(JSON.parse((await reg.connectRecord(request.id)).flow), {
    client: client.client_id, redirect: callbacks[0], challenge: sha(verifier), origin: host,
    state: 'synthetic-oauth-state', resource: host + '/mcp',
  })
  assert.equal((await (await approveConnect(f, request, owner)).json()).error, 'snapshot_required')
  assert.equal((await reg.connectRecord(request.id)).account, null, 'definitive preparation failure releases the claim')
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  await reg.dropNextConnectConfirmation()
  assert.equal((await approveConnect(f, request, owner)).status, 503)
  const account = await f.account(owner.account_id)
  assert.ok((await account.inspect()).data['connect-pending:' + request.id])
  assert.equal((await account.inspect()).data['grant:' + request.id], undefined)
  const approval = await approveConnect(f, request, owner)
  assert.equal(approval.status, 200)
  const {receipt} = await approval.json()
  assert.deepEqual(await (await approveConnect(f, request, owner)).json(), {receipt})
  assert.equal((await approveConnect(f, request, owner, {...selectedFixture, wow_account: 'Different'})).status, 404)

  const landed = await connectLanding(f, request, receipt)
  assert.equal(landed.status, 200)
  assert.equal(landed.headers.get('Location'), null)
  assert.equal(landed.headers.get('Cache-Control'), 'no-store')
  const landing = await landed.text()
  assert.match(landing, /<div class="account-summary">\s*<strong class="account-name">Fixture Alpha · Level 60 Hunter<\/strong>\s*<span class="account-details">Fixture WoW Account<\/span>\s*<\/div>/)
  assert.doesNotMatch(landing, /Character:|WoW account:/)
  assert.match(landing, /chatgpt\.com/)
  assert.match(landing, />Connect<\/button>/)
  assert.match(landing, />Cancel<\/button>/)
  assert.doesNotMatch(landing, /Fixture Realm|<meta[^>]+refresh/)
  const chinese = await connectLanding(f, request, receipt, {...request.landing, 'Accept-Language': 'zh-CN'})
  assert.equal(chinese.status, 200)
  const chineseCard = await chinese.text()
  assert.match(chineseCard, /<div class="account-summary">\s*<strong class="account-name">Fixture Alpha · 60 级 · 猎人<\/strong>\s*<span class="account-details">Fixture WoW Account<\/span>\s*<\/div>/)
  assert.doesNotMatch(chineseCard, /角色：|魔兽账号：/)
  assert.equal((await account.inspect()).data['grant:' + request.id], undefined)
  const fields = finishFields(request.id, receipt, landing)
  assert.equal((await finishPost(f, fields, request.headers, 'https://other.fixture.example')).status, 403)
  assert.equal((await finishPost(f, {...fields, csrf: 'incorrect'}, request.headers)).status, 403)
  assert.equal((await f.request('/connect/finish?request=' + request.id + '&receipt=' + receipt)).status, 404)

  await account.dropNextConnectFinish()
  assert.equal((await finishPost(f, fields, request.headers)).status, 503, 'a lost account response does not consume the handoff')
  const replies = await Promise.all([finishPost(f, fields, request.headers), finishPost(f, fields, request.headers)])
  const codes = await Promise.all(replies.map(response => f.callbackCode(response)))
  assert.equal(codes[0], codes[1], 'retry re-delivers the same code')
  assert.equal(codes[0].split('.')[2], request.id)
  assert.equal(accountOf(codes[0]), owner.account_id)
  const exchanged = await f.exchange(client, codes[0])
  assert.equal(exchanged.status, 200)
  const {access_token} = await exchanged.json()
  assert.equal((await f.mcp(access_token, 'ping')).status, 200)
  assert.equal((await finishPost(f, fields, request.headers)).status, 403)
  assert.equal((await f.exchange(client, codes[0])).status, 400)
}, connectVars))

const connectFinishScript = "document.getElementById('connect').click();"
const scriptHash = text => `'sha256-${createHash('sha256').update(text).digest('base64')}'`

await test('an approved landing completes itself through the same-origin Connect form', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const request = await startConnect(f, f.flow(client))
  const owner = await f.signUp()
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const {receipt} = await (await approveConnect(f, request, owner)).json()
  for (const [lang, label] of [['en', 'Connect'], ['zh-CN', '连接']]) {
    const landed = await connectLanding(f, request, receipt, {...request.landing, 'Accept-Language': lang})
    assert.equal(landed.status, 200)
    const html = await landed.text()
    // The only script presses the visible Connect button of the relative /connect/finish form.
    assert.match(html, new RegExp(`<form class="actions" method="post" action="/connect/finish">[^]*?<button class="primary" id="connect" name="decision" value="connect" type="submit">${label}</button>\\s*<button class="quiet" name="decision" value="cancel" type="submit">[^<]+</button>\\s*</form><script>${connectFinishScript.replace(/[.()]/g, '\\$&')}</script></main>`))
    assert.equal(html.match(/<script/g).length, 1)
    assert.doesNotMatch(html, /<noscript|<button[^>]*\bhidden\b|<meta[^>]+refresh/)
    const policy = landed.headers.get('Content-Security-Policy')
    assert.ok(policy.includes(`script-src ${scriptHash(connectFinishScript)};`), policy)
    assert.match(policy, /default-src 'none';[^]*form-action 'self' https:\/\/chatgpt\.com;/)
  }
  // The script submission arrives as an ordinary same-origin POST: it needs this Origin, the CSRF field and the cookie.
  const fields = finishFields(request.id, receipt, await (await connectLanding(f, request, receipt)).text())
  assert.equal((await finishPost(f, fields, request.headers, loopbackOrigin)).status, 403)
  assert.equal((await finishPost(f, fields, {})).status, 403)
  const {csrf, ...unsigned} = fields
  assert.equal((await finishPost(f, unsigned, request.headers)).status, 403)
  const code = await f.callbackCode(await finishPost(f, fields, request.headers))
  assert.equal(code.split('.')[2], request.id)
  assert.equal((await f.exchange(client, code)).status, 200)
}, connectVars))

await test('no self-completing landing before approval, for another request, or after expiry', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const owner = await f.signUp()
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const refused = async response => {
    assert.equal(response.status, 403)
    const html = await response.text()
    assert.doesNotMatch(html, /<script|\/connect\/finish|name="csrf"/)
    assert.doesNotMatch(response.headers.get('Content-Security-Policy') ?? '', /script-src/)
  }
  const pending = await startConnect(f, f.flow(client))
  await refused(await connectLanding(f, pending, 'X'.repeat(43)))
  const first = await startConnect(f, f.flow(client, callbacks[0], {state: 'first'}))
  const second = await startConnect(f, f.flow(client, callbacks[0], {state: 'second'}), first.headers)
  const {receipt} = await (await approveConnect(f, first, owner)).json()
  // Another request in the same browser, or another browser, cannot use this receipt.
  await refused(await connectLanding(f, second, receipt))
  const other = await startConnect(f, f.flow(client, callbacks[0], {state: 'other'}))
  await refused(await connectLanding(f, first, receipt, other.landing))
  const expiring = await startConnect(f, f.flow(client, callbacks[0], {state: 'expiring'}))
  const late = await (await approveConnect(f, expiring, owner)).json()
  const fields = finishFields(expiring.id, late.receipt, await (await connectLanding(f, expiring, late.receipt)).text())
  await (await f.registry()).expireConnect(expiring.id)
  await refused(await connectLanding(f, expiring, late.receipt))
  assert.equal((await finishPost(f, fields, expiring.headers)).status, 403)
}, connectVars))

await test('pairing-code consent keeps its labels and never completes on its own', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const account = await f.signUp()
  assert.equal((await f.put('/snapshot', account.upload_token, connectSnapshot)).status, 204)
  const noScript = response => {
    assert.doesNotMatch(response.headers.get('Content-Security-Policy'), /script-src/)
  }
  for (const [lang, code, next, allow] of [['en', 'Pairing code', 'Continue', 'Allow read access'], ['zh-CN', '配对码', '继续', '允许读取']]) {
    const headers = {'Accept-Language': lang}
    const consentPage = await f.request(f.flow(client), {headers})
    noScript(consentPage)
    const html = await consentPage.text()
    assert.match(html, new RegExp(`aria-label="${code}"[^]*?>${next}</button>`))
    assert.doesNotMatch(html, /<script/)
    const cookie = {Cookie: consentPage.headers.getSetCookie().map(value => value.split(';')[0]).join('; ')}
    const preview = await f.preview(f.flow(client), await f.pair(account), {...headers, ...cookie})
    assert.equal(preview.status, 200)
    noScript(preview)
    const confirmation = await preview.text()
    assert.match(confirmation, new RegExp(`<button class="primary" type="submit">${allow}</button>`))
    assert.doesNotMatch(confirmation, /<script|\/connect\/finish/)
  }
}, connectVars))

await test('body-only landing refuses other browsers and issuers, and the original browser can cancel', () => runtime(async f => {
  const legacy = 'https://legacy.fixture.example'
  const client = await (await f.register(callbacks[0])).json()
  const fakes = [await startConnect(f, f.flow(client)), await startConnect(f, f.flow(client))]
  const [initiator, victim] = fakes
  const owner = await f.signUp()
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const {receipt} = await (await approveConnect(f, initiator, owner)).json()
  assert.equal((await connectLanding(f, initiator, receipt, victim.landing)).status, 403)
  assert.equal((await connectLanding(f, initiator, receipt, initiator.headers)).status, 403)
  assert.equal((await connectLanding(f, initiator, 'X'.repeat(43))).status, 403)
  assert.equal((await f.at(legacy, '/connect/finish', {method: 'POST', headers: {
    'Content-Type': 'application/x-www-form-urlencoded', Origin: loopbackOrigin, ...initiator.landing,
  }, body: new URLSearchParams({request: initiator.id, receipt})})).status, 403)
  const fields = finishFields(initiator.id, receipt, await (await connectLanding(f, initiator, receipt)).text())
  assert.equal((await finishPost(f, fields, victim.headers)).status, 403)
  const cancelled = await finishPost(f, fields, initiator.headers, host, 'cancel')
  assert.equal(new URL(cancelled.headers.get('Location')).searchParams.get('error'), 'access_denied')
  assert.equal((await finishPost(f, fields, initiator.headers)).status, 403)
  assert.equal((await connectLanding(f, initiator, receipt)).status, 403)
}, {...connectVars, CLOUD_LEGACY_ORIGINS: 'https://legacy.fixture.example'}))

await test('an unrelated origin cannot look up or approve a connect request', () => runtime(async f => {
  const unrelated = 'https://unrelated.fixture.example'
  const client = await (await f.register(callbacks[0])).json()
  const request = await startConnect(f, f.flow(client))
  const owner = await f.signUp()
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const fields = {request_id: request.id, handoff: request.handoff, ...selectedFixture}
  for (const path of ['/v1/connect/request', '/v1/connect/approve']) {
    const response = await f.at(unrelated, path, {method: 'POST', headers: {
      ...auth(owner.upload_token), 'Content-Type': 'application/json',
    }, body: JSON.stringify(fields)})
    assert.equal(response.status, 404)
  }
  const registry = await f.registry()
  assert.equal(await registry.connectSummary(request.id, unrelated, request.handoff), null)
  const record = await registry.connectRecord(request.id)
  assert.equal(record.account, null)
  assert.equal(record.receipt, null)
}, {...connectVars, CLOUD_LEGACY_ORIGINS: 'https://legacy.fixture.example'}))

await test('expired browser consent and local finish render localized recovery pages', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const expired = await f.fieldPost(f.flow(client), {decision: 'cancel'}, {Origin: host})
  assert.equal(expired.status, 403)
  assert.match(expired.headers.get('Content-Type'), /^text\/html/)
  assert.match(await expired.text(), /This sign-in expired[\s\S]*Go back to your AI app and click Connect again\./)
  const missingCookie = await f.fieldPost('/connect/finish', {}, {Origin: loopbackOrigin, 'Accept-Language': 'zh-CN'})
  assert.equal(missingCookie.status, 403)
  assert.match(await missingCookie.text(), /授权已过期[\s\S]*请回到 AI 应用，重新点「连接」。/)
}, connectVars))

await test('one browser reuses each transaction and concurrent approvals choose one current owner', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const other = await (await f.register(callbacks[1])).json()
  const flow = f.flow(client)
  const a = await startConnect(f, flow)
  const reload = await startConnect(f, flow.replace(/&resource=[^&]+/, ''), a.headers)
  const b = await startConnect(f, f.flow(other), a.headers)
  assert.equal(a.id, reload.id)
  assert.equal(a.handoff, reload.handoff)
  assert.notEqual(a.id, b.id)
  assert.deepEqual(a.headers, b.headers)
  assert.deepEqual(a.landing, b.landing)
  const owners = [await f.signUp(), await f.signUp()]
  for (const owner of owners) assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const responses = await Promise.all(owners.map(async owner => {
    const response = await approveConnect(f, a, owner)
    return {status: response.status, body: await response.json()}
  }))
  assert.deepEqual(responses.map(response => response.status).sort(), [200, 409])
  const winner = responses.findIndex(response => response.status === 200)
  const loser = owners[1 - winner]
  const stub = await f.account(loser.account_id)
  assert.equal((await stub.inspect()).data['connect-pending:' + a.id], undefined)
  const next = await credential(options.bindings.CLOUD_SIGNING_KEY, 'u', loser.account_id)
  await stub.expire('account', {upload: next.hash, renewedFrom: sha(loser.upload_token)})
  assert.equal((await connectSummary(f, b, loser)).status, 401)
  assert.equal((await approveConnect(f, b, loser)).status, 401)
  const second = await approveConnect(f, b, {...loser, upload_token: next.value})
  assert.equal(second.status, 200)
  const secondReceipt = (await second.json()).receipt
  for (const [request, receipt, expected, callback] of [[a, responses[winner].body.receipt, owners[winner], callbacks[0]],
    [b, secondReceipt, loser, callbacks[1]]]) {
    const landing = await connectLanding(f, request, receipt)
    const response = await finishPost(f, finishFields(request.id, receipt, await landing.text()), a.headers)
    const location = new URL(response.headers.get('Location'))
    assert.equal(location.origin + location.pathname, callback)
    assert.equal(accountOf(await f.callbackCode(response)), expected.account_id)
  }
}, connectVars))

await test('pending approval leaves the grant slot free and final limit errors are resumable', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const request = await startConnect(f, f.flow(client))
  const owner = await f.signUp()
  const account = await f.account(owner.account_id)
  await account.seedActiveConnectGrants(15)
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const {receipt} = await (await approveConnect(f, request, owner)).json()
  const flow = f.flow(client, callbacks[0], {state: 'fixture-legacy'})
  const paired = await f.preview(flow, await f.pair(owner), request.headers)
  const result = await f.fieldPost(flow, {confirmation: await ticketOf(paired)}, {Origin: host, ...request.headers})
  assert.equal(result.status, 302, 'ordinary pairing can use the sixteenth slot')
  const fields = finishFields(request.id, receipt, await (await connectLanding(f, request, receipt)).text())
  const limited = await finishPost(f, fields, request.headers)
  assert.equal(limited.status, 409)
  assert.match(await limited.text(), /This account already has 16 connected apps[\s\S]*Remove ForeverLink from an app you no longer use/)
  await account.clearConnectFixtureGrant(0)
  assert.equal((await finishPost(f, fields, request.headers)).status, 302)
}, connectVars))

await test('wrong snapshots release only the current claim and revoke or expiry prevents delivery', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const owner = await f.signUp()
  const other = await f.signUp()
  for (const entry of [owner, other]) assert.equal((await f.put('/snapshot', entry.upload_token, connectSnapshot)).status, 204)
  const request = await startConnect(f, f.flow(client))
  const reg = await f.registry()
  assert.equal((await (await approveConnect(f, request, owner, {...selectedFixture, character_name: 'Absent'})).json()).error, 'character_mismatch')
  assert.equal((await reg.connectRecord(request.id)).account, null)
  const stale = await reg.claimConnect(request.id, host, request.handoff, owner.account_id, null, 'v1')
  const current = await reg.claimConnect(request.id, host, request.handoff, owner.account_id, null, 'v1')
  await reg.releaseConnect(request.id, stale.version)
  assert.equal((await reg.connectRecord(request.id)).account, owner.account_id)
  await reg.releaseConnect(request.id, current.version)
  const {receipt} = await (await approveConnect(f, request, other)).json()
  assert.equal((await reg.connectRecord(request.id)).account, other.account_id)
  const fields = finishFields(request.id, receipt, await (await connectLanding(f, request, receipt)).text())
  assert.equal((await f.post('/v1/accounts/me/revoke-connections', undefined, auth(other.upload_token))).status, 204)
  assert.equal((await connectLanding(f, request, receipt)).status, 403)
  assert.equal((await finishPost(f, fields, request.headers)).status, 403)
  await reg.expireConnect(request.id)
  assert.equal((await connectSummary(f, request, other)).status, 404)
  await reg.cleanup()
  assert.equal(await reg.connectCount(), 0)

  const next = await startConnect(f, f.flow(client, callbacks[0], {state: 'revoke-after-issuance'}), request.headers)
  const nextReceipt = (await (await approveConnect(f, next, other)).json()).receipt
  const nextFields = finishFields(next.id, nextReceipt, await (await connectLanding(f, next, nextReceipt)).text())
  const issued = await finishPost(f, nextFields, next.headers)
  assert.equal(issued.status, 302)
  const code = new URL(issued.headers.get('Location')).searchParams.get('code')
  assert.equal((await f.post('/v1/accounts/me/revoke-connections', undefined, auth(other.upload_token))).status, 204)
  assert.equal((await finishPost(f, nextFields, next.headers)).status, 403)
  assert.equal((await f.exchange(client, code)).status, 400)
}, connectVars))

await test('approval key allows rollover in its window and hard cutoff denies landing and finish', () => runtime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const request = await startConnect(f, f.flow(client))
  const owner = await f.signUp()
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const {receipt} = await (await approveConnect(f, request, owner)).json()
  assert.equal((await (await f.registry()).connectRecord(request.id)).signing_key, 'v1')
  const rotation = {CLOUD_SIGNING_KEY_ID: 'v2', CLOUD_SIGNING_KEY: 'synthetic-rotation-key-material-only',
    CLOUD_PREVIOUS_SIGNING_KEY_ID: 'v1', CLOUD_PREVIOUS_SIGNING_KEY: options.bindings.CLOUD_SIGNING_KEY}
  await f.reconfigure({...rotation, CLOUD_PREVIOUS_SIGNING_KEY_UNTIL: new Date(Date.now() + 60_000).toISOString()})
  const inWindow = await connectLanding(f, request, receipt)
  assert.equal(inWindow.status, 200)
  const fields = finishFields(request.id, receipt, await inWindow.text())
  const response = await finishPost(f, fields, request.headers)
  assert.equal(response.status, 302)
  assert.equal((await f.callbackCode(response)).split('.')[4], 'v1')
  await f.reconfigure({...rotation, CLOUD_PREVIOUS_SIGNING_KEY_UNTIL: new Date(Date.now() - 1).toISOString()})
  assert.equal((await connectLanding(f, request, receipt)).status, 403)
  assert.equal((await finishPost(f, fields, request.headers)).status, 403)
}, connectVars))

await test('pairing, linked browser and Armory share the transaction outcome without hidden request fields', () => armoryRuntime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const owner = await f.signUp()
  assert.equal((await f.put('/snapshot', owner.upload_token, connectSnapshot)).status, 204)
  const request = await startConnect(f, flow)
  const {receipt} = await (await approveConnect(f, request, owner)).json()
  const confirmation = finishFields(request.id, receipt, await (await connectLanding(f, request, receipt)).text())
  const headers = {Origin: host, ...request.headers}
  const armory = await ticketOf(await lookUp(f, flow, 'Testy Fixturewood', 'us', request.headers))
  assert.ok(armory)
  const pair = await ticketOf(await f.preview(flow, await f.pair(owner), request.headers))
  const paired = await f.fieldPost(flow, {confirmation: pair}, headers)
  assert.equal(paired.status, 302, 'pairing succeeds without a hidden connect handle')
  assert.equal((await f.fieldPost(flow, {confirmation: armory}, headers)).status, 403)
  assert.equal((await finishPost(f, confirmation, request.headers)).status, 403)
  const linkCookie = paired.headers.get('Set-Cookie').split(';')[0]
  const linked = {Cookie: request.headers.Cookie + '; ' + linkCookie}
  assert.equal((await f.fieldPost(flow, {link: '1'}, {Origin: host, ...linked})).status, 403)
  assert.doesNotMatch(await (await f.request(flow, {headers: request.headers})).text(), /#request=/)

  const secondFlow = f.flow(client, callbacks[0], {state: 'fixture-armory-wins'})
  const second = await startConnect(f, secondFlow, request.headers)
  const secondArmory = await ticketOf(await lookUp(f, secondFlow, 'Testy Fixturewood', 'us', second.headers))
  const signedUp = await f.fieldPost(secondFlow, {confirmation: secondArmory}, {Origin: host, ...second.headers})
  assert.equal(signedUp.status, 200)
  assert.match(await signedUp.text(), /Save your deletion receipt/)
  assert.equal((await f.fieldPost(secondFlow, {link: '1'}, {Origin: host, ...linked})).status, 403)
  assert.equal((await approveConnect(f, second, owner)).status, 404)

  const thirdFlow = f.flow(client, callbacks[0], {state: 'fixture-linked-wins'})
  const third = await startConnect(f, thirdFlow, request.headers)
  assert.equal((await f.fieldPost(thirdFlow, {link: '1'}, {Origin: host, ...linked})).status, 302)
  assert.equal((await approveConnect(f, third, owner)).status, 404)

  const fourthFlow = f.flow(client, callbacks[0], {state: 'fixture-companion-wins'})
  const fourth = await startConnect(f, fourthFlow, request.headers)
  const fourthArmory = await ticketOf(await lookUp(f, fourthFlow, 'Testy Fixturewood', 'us', fourth.headers))
  const fourthReceipt = (await (await approveConnect(f, fourth, owner)).json()).receipt
  const fourthFields = finishFields(fourth.id, fourthReceipt, await (await connectLanding(f, fourth, fourthReceipt)).text())
  assert.equal((await finishPost(f, fourthFields, fourth.headers)).status, 302)
  assert.equal((await f.fieldPost(fourthFlow, {confirmation: fourthArmory}, {Origin: host, ...fourth.headers})).status, 403)
  assert.equal((await f.fieldPost(fourthFlow, {link: '1'}, {Origin: host, ...linked})).status, 403)
}, connectVars))

await test('connect creation has client, browser, network and global budgets, and Glama is excluded', () => runtime(async f => {
  const registry = await f.registry()
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const request = await startConnect(f, flow)
  const address = '192.0.2.35'
  const second = label => f.flow(client, callbacks[0], {state: label})
  const limited = async (path, headers) => {
    const response = await f.request(path, {headers})
    assert.equal(response.status, 200)
    assert.equal(response.headers.getSetCookie().length, 1)
    assert.doesNotMatch(await response.text(), /#request=/)
  }
  await registry.seedConnectLimit('browser:' + sha(request.headers.Cookie.split('=')[1]), 12)
  await limited(second('browser'), request.headers)
  await registry.seedConnectLimit('net:' + await mac(options.bindings.CLOUD_SIGNING_KEY, 'rate:' + address), 20)
  await limited(second('network'), {'CF-Connecting-IP': address})
  await registry.seedConnectLimit('client:' + client.client_id, 8)
  await limited(second('client'), {'CF-Connecting-IP': '192.0.2.36'})
  assert.equal((await startConnect(f, flow, request.headers)).id, request.id, 'live reuse bypasses issuance quotas')
  await registry.seedConnectLimit('global', 240)
  const fresh = await (await f.register(callbacks[1])).json()
  await limited(f.flow(fresh), {})
  const redirects = ['https://glama.ai/api/app/mcp/oauth/callback', 'https://glama.ai/api/mcp/oauth/callback']
  const glama = await (await f.register(redirects)).json()
  for (const redirect of redirects) {
    const response = await f.request(f.flow(glama, redirect))
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('Set-Cookie'), null)
    assert.doesNotMatch(await response.text(), /47615\/connect/)
  }
  assert.equal(await registry.connectCount(), 1)
}, connectVars))

await test('edge limiter rejects each enabled connect route before Durable Object access', () => runtime(async f => {
  for (const path of ['/v1/connect/request', '/v1/connect/approve', '/connect/finish']) {
    const response = await f.fieldPost(path, {}, {Origin: host})
    assert.equal(response.status, 429)
    if (path === '/connect/finish') {
      assert.match(await response.text(), /Too many tries[\s\S]*Wait a minute, then click Connect again/)
    } else {
      assert.equal((await response.json()).error, 'edge_rate_limit')
    }
  }
}, {...connectVars, FIXTURE_BLOCK_CONNECT: '1'}))

await test('browser links expire from their original creation time', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const paired = await f.approve(f.flow(client), await f.pair(owner))
  const cookie = paired.headers.get('Set-Cookie').split(';')[0]
  const id = cookie.split('.')[1]
  const stub = await f.account(owner.account_id)
  const now = Date.now()
  await stub.expire('link:' + id, {createdAt: now - 179 * day, lastUsed: now})
  assert.ok(await stub.linkDetails(id))
  await stub.expire('link:' + id, {createdAt: now - 180 * day, lastUsed: now})
  assert.equal(await stub.linkDetails(id), null)
  assert.equal(await stub.linkAuthorize(id, 'fixture-grant', 'fixture-code', {codeUntil: now + day}), 'invalid')
  const page = await f.request(f.flow(client), {headers: {Cookie: cookie}})
  assert.doesNotMatch(await page.text(), /name="link"/)
}))

await test('owner can revoke connections directly or during token rotation', () => runtime(async f => {
  for (const rotate of [false, true]) {
    const owner = await f.signUp()
    const client = await (await f.register(callbacks[0])).json()
    const tokens = await f.link(owner, client)
    const code = await f.pair(owner)
    const pending = await f.callbackCode(await f.approve(f.flow(client), code))
    await f.post('/v1/links', undefined, auth(owner.upload_token))
    const revokePath = '/v1/accounts/me/revoke-connections'
    assert.equal((await f.post(revokePath, undefined, auth(tokens.access_token))).status, 401)
    const rotationHeaders = {...auth(owner.upload_token), 'Idempotency-Key': 'synthetic-rotation-request-key'}
    const rotatePath = '/v1/accounts/me/rotate?revoke_connections=true'
    const result = rotate
      ? await f.post(rotatePath, undefined, rotationHeaders)
      : await f.post(revokePath, undefined, auth(owner.upload_token))
    assert.equal(result.status, rotate ? 200 : 204)
    const saved = (await (await f.account(owner.account_id)).inspect()).data
    assert.ok(Object.keys(saved).every(key => !/^(link:|grant:|offer:|pair$)/.test(key)))
    assert.equal((await f.preview(f.flow(client), code)).status, 403)
    assert.equal((await f.exchange(client, pending)).status, 400)
    assert.equal((await f.refresh(client, tokens.refresh_token)).status, 400)
    assert.equal((await f.mcp(tokens.access_token, 'ping')).status, 401)
    const token = rotate ? (await result.json()).upload_token : owner.upload_token
    assert.equal((await f.put('/snapshot', token, fixtures.a)).status, 204)
    if (rotate) {
      assert.equal((await f.post('/v1/accounts/me/rotate', undefined, rotationHeaders)).status, 401)
      const retry = await f.post(rotatePath, undefined, rotationHeaders)
      assert.equal((await retry.json()).upload_token, token)
    }
  }
}))

await test('an unused companion account can link and answer tools before its first save', () => runtime(async f => {
  const account = await f.signUp()
  const client = await (await f.register(callbacks[1])).json()
  const flow = f.flow(client)
  const pairing = await f.preview(flow, await f.pair(account))
  assert.equal(pairing.status, 200)
  assert.match(await pairing.text(), /Waiting for your first save/)

  const offer = await f.post('/v1/links', undefined, auth(account.upload_token))
  assert.equal(offer.status, 201)
  const {link_url: url} = await offer.json()
  const preview = await f.request(new URL(url).pathname + new URL(url).search)
  assert.equal(preview.status, 200)
  assert.match(await preview.text(), /Waiting for your first save/)
  const confirmed = await confirmBrowser(f, url)
  assert.equal(confirmed.status, 200)
  assert.match(await confirmed.text(), /Go back to your AI app and click Connect/)
  const cookie = {Cookie: confirmed.headers.get('Set-Cookie').split(';')[0]}
  const consent = await f.request(flow, {headers: {...cookie, 'Accept-Language': 'zh-CN'}})
  const consentPage = await consent.text()
  assert.match(consentPage, /等待首次保存/)
  assert.match(consentPage, /允许读取/)
  const approved = await f.fieldPost(flow, {link: '1'}, {Origin: host, ...cookie})
  const tokens = await (await f.exchange(client, await f.callbackCode(approved))).json()
  const call = async () => (await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'character', arguments: {view: 'overview'}})).json()).result
  const waiting = await call()
  assert.equal(waiting.structuredContent.status, 'waiting_for_first_save')
  assert.deepEqual(waiting.structuredContent.card, {
    name: null, race: null, class: null, level: null, itemLevel: null, copper: null, resistances: {}, equipment: [],
  })
  assert.match(waiting.content[0].text, /Log in.*\/reload/)
  assert.match(waiting.content[0].text, /登录.*\/reload/)

  const snapshot = {...fixtures.a, characters: [{...fixtures.a.characters[0], name: 'Fixturehunter'}]}
  assert.equal((await f.put('/snapshot', account.upload_token, snapshot)).status, 204)
  assert.equal((await call()).structuredContent.characters[0].id, 'fixture-a')
  assert.match(await (await f.request(flow, {headers: cookie})).text(), /Fixturehunter/)
}))

await test('browser link GET previews both characters and only same-origin confirmation changes the link', () => runtime(async f => {
  const [a, b] = [await f.signUp(), await f.signUp()]
  assert.equal((await f.put('/snapshot', a.upload_token, {...fixtures.a, characters: [{...fixtures.a.characters[0], name: 'Fixture Alpha'}]})).status, 204)
  assert.equal((await f.put('/snapshot', b.upload_token, {...fixtures.b, characters: [{...fixtures.b.characters[0], name: 'Fixture <Beta>'}]})).status, 204)
  const client = await (await f.register(callbacks[0])).json()
  const paired = await f.approve(f.flow(client), await f.pair(a))
  const cookie = {Cookie: paired.headers.get('Set-Cookie').split(';')[0]}
  const tokens = await (await f.exchange(client, await f.callbackCode(paired))).json()
  const linkedAccount = await f.account(a.account_id)
  const {data: before} = await linkedAccount.inspect()
  const {link_url: offer} = await (await f.post('/v1/links', undefined, auth(b.upload_token))).json()
  const url = new URL(offer)
  const preview = () => f.request(url.pathname + url.search, {headers: cookie})
  const first = await preview()
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('Set-Cookie'), null)
  const html = await first.text()
  assert.match(html, /Fixture &lt;Beta&gt;/)
  assert.match(html, /Fixture Alpha/)
  assert.match(html, /Their uploads and existing assistant access stay in place/)
  assert.match(html, /<button[^>]*>Confirm link<\/button>/)
  const ticket = html.match(/name="t" value="([^"]+)"/)?.[1]
  const previous = html.match(/name="previous" value="([^"]+)"/)?.[1]
  assert.ok(ticket)
  assert.ok(previous)
  const confirm = origin => f.fieldPost('/link', {t: ticket, previous}, {...cookie, ...(origin ? {Origin: origin} : {})})
  for (const origin of [undefined, 'null', 'https://elsewhere.example']) {
    const denied = await confirm(origin)
    assert.equal(denied.status, 403)
    assert.equal(denied.headers.get('Set-Cookie'), null)
  }
  assert.equal((await preview()).status, 200)
  const stale = await f.fieldPost('/link', {t: ticket}, {Origin: host, ...cookie})
  assert.equal(stale.headers.get('Set-Cookie'), null)
  assert.match(await stale.text(), /Fixture Alpha/)
  const confirmed = await confirm(host)
  assert.equal(confirmed.status, 200)
  assert.match(confirmed.headers.get('Set-Cookie'), new RegExp('^__Host-flk_link=' + b.account_id + '\\.'))
  assert.deepEqual((await linkedAccount.inspect()).data, before)
  const stillConnected = await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'character', arguments: {view: 'overview'}})).json()
  assert.equal(stillConnected.result.structuredContent.characters[0].copper, fixtures.a.characters[0].copper)
  assert.equal((await confirm(host)).status, 403)
}))

await test('rejected OAuth metadata records only the rejection category', () => runtime(async f => {
  const response = await f.post('/__fixture_registration_log', JSON.stringify({
    redirect_uris: ['https://callback.fixture.example/synthetic-path?sample=synthetic-value'],
    client_name: 'Fixture Client',
  }), {}, 'application/json')
  const report = await response.json()
  assert.equal(report.status, 400)
  assert.deepEqual(report.messages, [])
}))

await test('cloud projects live uploads onto typed section and record fields', () => runtime(async f => {
  const owner = await f.signUp()
  const at = Math.floor(Date.now() / 1000)
  const meta = {eventTime: at, source: 'savedvariables'}
  const id = 'fixture-a'
  const live = {version: 1, currentCharacter: id, unexpected: 'fixture note', characters: {[id]: {
    sections: {unknown: {data: {note: 'fixture note'}}, equip: {...meta, note: 'fixture note',
      data: {note: 'fixture note', items: [[16, 2, {name: 'Fixture Sword', cur: 5, max: 10, note: 'fixture note', enchant: {note: 'fixture note'}}]]}},
      macros: {...meta, data: {items: [{id: 1, scope: 'account', spells: [7], label: 'fixture note'}]}}},
    events: [{...meta, kind: 'loot', key: 'fixture:1', data: {id: 2, count: 1, note: 'fixture note'}}],
  }}}
  assert.equal((await f.put('/live', owner.upload_token, live)).status, 204)
  const stub = await f.account(owner.account_id)
  const stored = await stub.readLive('s')
  assert.equal(stored.unexpected, undefined)
  const character = stored.characters[id]
  assert.deepEqual(Object.keys(character.sections).sort(), ['equip', 'macros'])
  assert.deepEqual(character.sections.equip, {...meta, data: {items: [[16, 2, {name: 'Fixture Sword', cur: 5, max: 10}]]}})
  assert.deepEqual(character.sections.macros.data.items, [{id: 1, scope: 'account', spells: [7]}])
  assert.deepEqual(character.events[0].data, {id: 2, count: 1})
  assert.equal((await f.put('/live/market', owner.upload_token, {version: 1, priceHistory: {}, scans: {[id]: {
    ahScan: {...meta, data: {market: 'faction', at, items: [[2, 10, 20, 1, 15, [[10, 20]]]], ref: [], note: 'fixture note'}},
    unknown: {data: {note: 'fixture note'}},
  }}})).status, 204)
  assert.deepEqual((await stub.readLive('m')).scans[id],
    {ahScan: {...meta, data: {market: 'faction', at, items: [[2, 10, 20, 1, 15, [[10, 20]]]], ref: []}}})
}))

await test('Cloud preserves addon equipment and bag names through upload and capture replacement', () => runtime(async f => {
  const dir = await mkdtemp(join(tmpdir(), 'foreverlink-cloud-capture-'))
  try {
    const path = join(dir, 'live.json')
    await run('python3', ['tests/make_live_fixture.py', path, 'feedback', '--upload'], {cwd: project})
    const capture = JSON.parse(await readFile(path, 'utf8'))
    const id = capture.currentCharacter
    const account = await f.signUp()
    const client = await (await f.register(callbacks[0])).json()
    const tokens = await f.link(account, client)
    const call = async (name, args) => {
      const {result, error} = await (await f.mcp(tokens.access_token, 'tools/call', {name, arguments: args})).json()
      assert.equal(error, undefined)
      return result.structuredContent
    }
    const first = await call('character', {view: 'status'})
    assert.equal(first.status, 'waiting_for_first_save')
    assert.match(first.feed.explain, /\/flk sync/)
    const readiness = {equip: capture.characters[id].sections.equip}
    assert.equal((await f.put('/snapshot', account.upload_token, {characters: [{id, job: 'HUNTER', level: 60,
      name: 'Fixtureprivate', equipment: [], readiness}], markets: {},
      savedUTC: {'x-BagBrother': new Date().toISOString()}})).status, 204)
    capture.updatedAt = capture.heartbeat.at = Date.now() / 1000
    capture.heartbeat.companionVersion = '0.4.28'
    capture.characters[id].client.data.version = '0.4.25'
    // Sections only newer addons write would raise the inferred addon version.
    for (const kind of ['legacy', 'exploration', 'legacyChallenges']) delete capture.characters[id].sections[kind]
    assert.equal((await f.put('/live', account.upload_token, capture)).status, 204)
    const status = await call('character', {view: 'status'})
    assert.equal(status.characterName, 'Hunterx')
    assert.match(status.feed.explain, /Fully quit World of Warcraft and restart it/)
    assert.equal((await call('character', {view: 'sources'})).character.name, 'Hunterx')
    const overview = await call('character_card', {view: 'overview'})
    assert.equal(overview.characters[0].name, 'Hunterx')
    assert.equal(overview.card.name, 'Hunterx')
    assert.doesNotMatch(JSON.stringify(overview), /Dawnbringer|Fixtureprivate/)
    const {equipment} = await call('character', {view: 'detail', section: 'equipment'})
    assert.deepEqual([equipment[0].id, equipment[0].enchant.id], [15411, 1503])
    assert.equal(equipment[0].src, 'general.log/equip')

    // A newer complete live upload can lack equip. The snapshot's own addon capture still applies.
    delete capture.characters[id].sections.equip
    await (await f.account(account.account_id)).expire('usage', {lastLive: Date.now() - 60_000})
    capture.updatedAt = capture.heartbeat.at = Date.now() / 1000
    assert.equal((await f.put('/live', account.upload_token, capture)).status, 204)
    const upgrades = await call('equipment', {view: 'upgrades'})
    assert.equal(upgrades.sources.equipment.src, 'Owner snapshot/ForeverLink/equip')
    assert.ok(upgrades.slots.some(slot => slot.current.some(row => row.item === 15411)))
    const stock = await call('economy', {view: 'inventory', item: '测试草药'})
    assert.deepEqual([stock.item, stock.name, stock.bags.count], [9902453, '测试草药', 10])
  } finally { await rm(dir, {recursive: true, force: true}) }
}))

await test('privacy distinguishes onboarding, companion uploads and successful Armory tool calls', () => runtime(async f => {
  const policy = await (await f.request('/privacy')).text()
  assert.match(policy, /including the selected character’s name/)
  assert.match(policy, /ChatGPT, Claude, Cursor, Gemini, Mistral, Copilot, Windsurf, Perplexity, or other/)
  assert.match(policy, /first successful OAuth token exchange/)
  assert.match(policy, /90 days after the latest of.*first successful OAuth token exchange.*successful upload.*successful assistant tool call/)
  assert.match(policy, /only the last lookup timestamp/)
  assert.match(policy, /revoke all linked browsers and assistant grants/)
}))

await test('a linked browser connects with one Allow and no code', () => runtime(async f => {
  const [a, b] = [await f.signUp(), await f.signUp()]
  assert.equal((await f.put('/snapshot', a.upload_token, {...fixtures.a, characters: [{...fixtures.a.characters[0], name: 'Fixture<A>'}]})).status, 204)
  assert.equal((await f.post('/v1/links')).status, 401)
  const offer = await f.post('/v1/links', undefined, auth(a.upload_token))
  assert.equal(offer.status, 201)
  const {link_url: linkUrl, expires_in: expiresIn} = await offer.json()
  assert.equal(expiresIn, 600)
  assert.ok(linkUrl.startsWith(host + '/link?t=' + a.account_id + '.'))
  const tampered = linkUrl.slice(0, -1) + (linkUrl.at(-1) === 'A' ? 'B' : 'A')
  assert.equal((await f.request(tampered.slice(host.length))).status, 403)
  const zh = {'Accept-Language': 'zh-CN'}
  const preview = await f.request(linkUrl.slice(host.length), {headers: zh})
  assert.match(await preview.text(), /确认关联/)
  const linked = await confirmBrowser(f, linkUrl, zh)
  assert.equal(linked.status, 200)
  const setCookie = linked.headers.get('Set-Cookie')
  assert.match(setCookie, /^__Host-flk_link=[\w-]{22}\.[\w-]{22}\.[\w-]{1,24}\.[\w-]{43}; Path=\/; Max-Age=15552000; Secure; HttpOnly; SameSite=Lax$/)
  const linkedPage = await linked.text()
  assert.match(linkedPage, /此浏览器已关联/)
  assert.match(linkedPage, /请回到 AI 应用点「连接」。/)
  assert.match(linkedPage, /Fixture&lt;A&gt;/)
  assert.equal((await f.request(linkUrl.slice(host.length))).status, 403, 'a link URL works once')
  const cookie = {Cookie: 'other=1; ' + setCookie.split(';')[0]}

  const client = await (await f.register(callbacks[1])).json()
  const flow = f.flow(client)
  const page = await (await f.request(flow, {headers: cookie})).text()
  assert.match(page, /Character: <strong>Fixture&lt;A&gt;<\/strong>/)
  assert.match(page, /name="link" value="1"/)
  assert.match(page, /<details class="other">/)
  assert.doesNotMatch(page, /autofocus/)
  assert.equal((await f.fieldPost(flow, {link: '1'}, {Origin: 'https://other.example', ...cookie})).status, 403)
  const refused = await f.fieldPost(flow, {link: '1'}, {Origin: host})
  assert.equal(refused.status, 403, 'no cookie, no link')
  assert.match(await refused.text(), /no longer linked/)
  const tokens = await (await f.exchange(client, await f.callbackCode(await f.fieldPost(flow, {link: '1'}, {Origin: host, ...cookie})))).json()
  const tool = await (await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'sources'}})).json()
  assert.notEqual(tool.result.isError, true)
  const stub = await f.account(a.account_id)
  assert.equal(Object.keys((await stub.inspect()).data).filter(key => key.startsWith('grant:')).length, 1)
  assert.equal(Object.keys((await (await f.account(b.account_id)).inspect()).data).filter(key => key.startsWith('grant:')).length, 0)

  // Glama never gets the one-click option, and refusing it keeps this browser linked.
  const glamaClient = await (await f.register(['https://glama.ai/api/app/mcp/oauth/callback'])).json()
  const glamaFlow = f.flow(glamaClient)
  assert.doesNotMatch(await (await f.request(glamaFlow, {headers: cookie})).text(), /name="link"/)
  const glamaLink = await f.fieldPost(glamaFlow, {link: '1'}, {Origin: host, ...cookie})
  assert.equal(glamaLink.status, 403)
  assert.equal(glamaLink.headers.get('Set-Cookie'), null)
  assert.equal(Object.keys((await stub.inspect()).data).filter(key => key.startsWith('grant:')).length, 1)

  // A forged or foreign cookie is ignored and the page falls back to the code form.
  const [name, value] = setCookie.split(';')[0].split('=')
  const [, link, signature] = value.split('.')
  for (const forged of [`${b.account_id}.${link}.${signature}`, `${a.account_id}.${link}.${signature.slice(0, -1)}${signature.at(-1) === 'A' ? 'B' : 'A'}`]) {
    const shown = await (await f.request(flow, {headers: {Cookie: `${name}=${forged}`}})).text()
    assert.match(shown, /id="pair"/)
    assert.doesNotMatch(shown, /name="link"/)
  }
  const legacy = await f.at('https://legacy.fixture.example', flow, {headers: cookie})
  assert.ok(legacy.status === 404 || !/name="link"/.test(await legacy.text()))

  // Unlinking clears the cookie and the link.
  const unlinked = await f.fieldPost(flow, {unlink: '1'}, {Origin: host, ...cookie})
  assert.match(unlinked.headers.get('Set-Cookie'), /^__Host-flk_link=; Path=\/; Max-Age=0/)
  assert.doesNotMatch(await (await f.request(flow, {headers: cookie})).text(), /name="link"/)

  // Offers are capped, and deleting the account ends every link.
  for (let i = 0; i < 5; i++) assert.equal((await f.post("/v1/links", undefined, auth(a.upload_token))).status, 201)
  assert.equal((await f.post('/v1/links', undefined, auth(a.upload_token))).status, 429)
  const fresh = await (await f.post('/v1/links', undefined, auth(b.upload_token))).json()
  const bCookie = {Cookie: (await confirmBrowser(f, fresh.link_url)).headers.get('Set-Cookie').split(';')[0]}
  assert.match(await (await f.request(flow, {headers: bCookie})).text(), /name="link"/)
  assert.equal((await f.request('/v1/accounts/me', {method: 'DELETE', headers: auth(b.upload_token)})).status, 204)
  assert.doesNotMatch(await (await f.request(flow, {headers: bCookie})).text(), /name="link"/)
}))

await test('a player code links the browser, a reviewer code never does, and links keep the newest ten', () => runtime(async f => {
  await seedReviewAccount(f)
  const account = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const paired = await f.approve(f.flow(client), await f.pair(account))
  assert.equal(paired.status, 302)
  const setCookie = paired.headers.get('Set-Cookie')
  assert.match(setCookie, /^__Host-flk_link=/)
  const next = await (await f.register(callbacks[1])).json()
  assert.match(await (await f.request(f.flow(next), {headers: {Cookie: setCookie.split(';')[0]}})).text(), /name="link"/)
  const reviewed = await f.approve(f.flow(next), reviewCode)
  assert.equal(reviewed.status, 302)
  assert.equal(reviewed.headers.get('Set-Cookie'), null)
  const stub = await f.account(account.account_id)
  for (let i = 0; i < 10; i++) {
    const {link_url: url} = await (await f.post('/v1/links', undefined, auth(account.upload_token))).json()
    assert.equal((await confirmBrowser(f, url)).status, 200)
    for (const key of Object.keys((await stub.inspect()).data).filter(key => key.startsWith('offer:'))) await stub.expire(key, {expires: 0})
  }
  const links = Object.keys((await stub.inspect()).data).filter(key => key.startsWith('link:'))
  assert.equal(links.length, 10)
  assert.doesNotMatch(await (await f.request(f.flow(next), {headers: {Cookie: setCookie.split(';')[0]}})).text(), /name="link"/,
    'the oldest link is dropped')
}, reviewVars))

await test('consent page says where the code comes from, in Chinese for zh browsers', () => runtime(async f => {
  const client = await (await f.register('workbuddy-ai://workbuddy/mcp/foreverlink/oauth/callback')).json()
  const english = await (await f.request(f.flow(client))).text()
  assert.match(english, /<html lang="en">/)
  assert.match(english, /<strong>ForeverLink Pairing<\/strong> from its desktop shortcut/)
  assert.doesNotMatch(english, /47615\/connect/)
  assert.match(english, /One code connects up to 6 apps for 30 minutes/)
  assert.doesNotMatch(english, /--pair/)
  const zh = {'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'}
  const chinese = await f.request(f.flow(client), {headers: zh})
  assert.equal(chinese.headers.get('Content-Language'), 'zh-CN')
  assert.match(chinese.headers.get('Vary'), /Accept-Language/)
  const page = await chinese.text()
  assert.match(page, /<html lang="zh-CN">/)
  assert.match(page, /将 ForeverLink 连接到 WorkBuddy/)
  assert.match(page, /从桌面快捷方式打开 <strong>ForeverLink Pairing<\/strong>/)
  assert.match(page, /30 分钟内最多可连接 6 个应用/)
  assert.match(page, /没装插件？使用英雄榜角色/)
  const wrong = await f.fieldPost(f.flow(client), {pair: 'ZZZZZZZZ'}, {Origin: host, ...zh})
  assert.equal(wrong.status, 403)
  assert.match(await wrong.text(), /配对码无效或已过期/)
  const loopback = await (await f.register('http://127.0.0.1:33418/callback')).json()
  assert.match(await (await f.request(f.flow(loopback), {headers: zh})).text(), /连接到 桌面应用/)
  assert.match(await (await f.request(f.flow(loopback), {headers: {'Accept-Language': 'en-US,zh;q=0.5'}})).text(), /Connect ForeverLink to a desktop app/)
}))

await test('Armory sign-in refuses cross-origin, foreign redirects, bad names and missing characters', () => armoryRuntime(async (f, requests) => {
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  assert.equal((await f.fieldPost(flow, {armory: 'Testy Fixturewood'}, {Origin: 'https://other.example'})).status, 403)
  assert.equal((await f.fieldPost(flow, {armory: 'Testy Fixturewood'})).status, 403)
  assert.equal((await f.fieldPost(flow, {armory: 'Testy Fixturewood'}, {Origin: 'null'})).status, 403)
  assert.equal((await lookUp(f, f.flow(client, callbacks[1]), 'Testy Fixturewood')).status, 400)
  assert.equal((await lookUp(f, f.flow(client, 'https://example.org/callback'), 'Testy Fixturewood')).status, 400)
  assert.deepEqual(requests, [])
  for (const [name, region] of [['x', undefined], ['Testy Fixture Wood', undefined], ['Testy-<b>', undefined],
    ['Testy Fixturewood', 'cn'], ['', undefined]]) {
    const invalid = await lookUp(f, flow, name, region)
    assert.equal(invalid.status, 400, name)
    const body = await invalid.text()
    assert.match(body, /name and surname/i)
    assert.doesNotMatch(body, /<b>/)
  }
  assert.deepEqual(requests, [])
  const missing = await lookUp(f, flow, 'Nobody Fixturewood', 'eu')
  assert.equal(missing.status, 404)
  const missingPage = await missing.text()
  assert.match(missingPage, /level 10/)
  assert.match(missingPage, /logs out/)
  assert.doesNotMatch(missingPage, /name="confirmation"/)
  const down = await lookUp(f, flow, 'Flaky Fixturewood')
  assert.equal(down.status, 503)
  const downPage = await down.text()
  assert.match(downPage, /Try again/)
  assert.doesNotMatch(downPage, /HTTP|503|format/)
  assert.deepEqual(requests, ['/en-gb/forever/eu/armory/character/nobody-fixturewood',
    '/en-us/forever/us/armory/character/flaky-fixturewood'])
}))

await test('Armory enrollment stays available when the companion signup pool is exhausted', () => armoryRuntime(async (f, requests) => {
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const from = i => ({'CF-Connecting-IP': '2001:db8:77:1::' + i})
  for (let i = 1; i <= 10; i++) assert.equal((await lookUp(f, flow, 'x', undefined, from(i))).status, 400)
  const limited = await lookUp(f, flow, 'Testy Fixturewood', undefined, from(11))
  assert.equal(limited.status, 429)
  assert.ok(Number(limited.headers.get('Retry-After')) > 0)
  assert.deepEqual(requests, [])
  const other = await lookUp(f, flow, 'Testy Fixturewood', undefined, {'CF-Connecting-IP': '2001:db8:77:2::1'})
  assert.equal(other.status, 200)
  await (await f.registry()).seedSignupTotal(1500)
  const allowed = await f.confirm(flow, await ticketOf(other))
  assert.equal(allowed.status, 200)
  assert.match(await allowed.text(), /Save your deletion receipt/)
}))

await test('Armory confirmation refuses tampered, replayed and rebound tickets', () => armoryRuntime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const preview = await lookUp(f, flow, ' testy   FIXTUREWOOD ')
  assert.equal(preview.status, 200)
  const page = await preview.text()
  assert.match(page, /Character: <strong>Testy Fixturewood, level 60 Hunter<\/strong>/)
  assert.match(page, /Allow read access/)
  assert.doesNotMatch(page, /name="armory"/)
  const ticket = page.match(/name="confirmation" value="([^"]+)"/)[1]
  const [id, ...parts] = ticket.split('.')
  const signature = parts.join('.')
  const flip = text => text.slice(0, -1) + (text.at(-1) === 'A' ? 'B' : 'A')
  for (const forged of [flip(ticket), flip(id) + '.' + signature, id + '.' + flip(signature), id, ticket + '.x']) {
    assert.equal((await f.confirm(flow, forged)).status, 403)
  }
  const other = await ticketOf(await lookUp(f, flow, 'Other Fixturewood'))
  assert.equal((await f.confirm(flow, other.split('.')[0] + '.' + signature)).status, 403)
  assert.equal((await f.confirm(f.flow(client, callbacks[0], {state: 'different'}), ticket)).status, 403)
  assert.equal((await f.confirm(flow, ticket, 'https://other.example')).status, 403)
  assert.equal((await f.confirm(flow, ticket, 'null')).status, 403)
  const pending = await (await f.account(id)).inspect()
  assert.equal(pending.data.account, undefined, 'a preview alone creates no account')
  const concurrent = await Promise.all([f.confirm(flow, ticket), f.confirm(flow, ticket)])
  assert.deepEqual(concurrent.map(r => r.status).sort(), [200, 403])
  const code = await f.callbackCode(concurrent.find(r => r.status === 200))
  assert.equal(accountOf(code), id)
  assert.equal((await f.confirm(flow, ticket)).status, 403)
}))

await test('Armory-only account exchanges a PKCE code and answers tools from the stored Armory result', () => armoryRuntime(async (f, requests) => {
  const client = await (await f.register(callbacks[1], 'client_secret_post')).json()
  const flow = f.flow(client)
  const code = await f.callbackCode(await f.confirm(flow, await ticketOf(await lookUp(f, flow, 'Testy Fixturewood'))))
  assert.equal((await f.exchange(client, code, {code_verifier: 'x'.repeat(55)})).status, 400)
  const issued = await f.exchange(client, code)
  assert.equal(issued.status, 200)
  const tokens = await issued.json()
  assert.equal(tokens.upload_token, undefined)
  const stub = await f.account(accountOf(code))
  const stored = await stub.inspect()
  assert.deepEqual(Object.keys(stored.data).filter(key => !key.startsWith('grant:')).sort(), ['account'])
  assert.ok(stored.data.account.receipt && stored.data.account.armory)
  assert.ok(stored.tables.includes('live'))
  const list = await (await f.mcp(tokens.access_token, 'tools/list')).json()
  assert.equal(list.result.tools.length, 10)
  const call = async (name, args) => (await (await f.mcp(tokens.access_token, 'tools/call', {name, arguments: args})).json()).result
  const armory = (await call('character', {view: 'armory'})).structuredContent
  assert.deepEqual([armory.status, armory.source, armory.data.level, armory.data.gear[0].name], ['known', 'armory', 60, 'Fixture Bow'])
  const detail = (await call('character', {view: 'detail', section: 'equipment'})).structuredContent
  assert.equal(detail.equipment[0].source, 'armory')
  const talents = (await call('character', {view: 'talents'})).structuredContent
  assert.equal(talents.trees[0].name, 'Marksmanship')
  const raid = await call('readiness', {view: 'raid', instance: 'Onyxia'})
  assert.notEqual(raid.isError, true)
  const sources = (await call('character', {view: 'sources'})).structuredContent
  assert.equal(sources.sources.armory.status, 'known')
  assert.equal(sources.sources.addon.status, 'not_connected')
  assert.match(sources.sources.addon.reason, /run setup with ForeverLink Cloud/)
  const quests = await call('journal', {view: 'quests'})
  assert.notEqual(quests.isError, true)
  assert.deepEqual(requests, ['/en-us/forever/us/armory/character/testy-fixturewood'], 'the preview fetch is reused')
  assert.equal((await f.put('/snapshot', tokens.access_token, fixtures.a)).status, 401)
}))

await test('Armory-only accounts survive onboarding, expire after 90 idle days and erase the Armory record', () => armoryRuntime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const now = Date.now()
  const kept = await armorySignIn(f, client)
  const keptStub = await f.account(kept.account)
  await keptStub.expire('account', {createdAt: now - 7 * day - 1})
  assert.ok(await keptStub.runRetention(), 'established after a completed Armory authorization')
  assert.ok((await keptStub.inspect()).data.account)

  await keptStub.expire('account', {pairedAt: now - 90 * day + 60_000})
  const before = Date.now()
  assert.equal((await (await f.mcp(kept.tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'armory'}})).json())
    .result.structuredContent.status, 'known')
  await keptStub.expire('account', {pairedAt: now - 90 * day - 1})
  const next = await keptStub.runRetention()
  assert.ok(next >= before + 90 * day - 1000, 'a successful tool call extends retention')

  const idle = await armorySignIn(f, client, 'Idle Fixturewood')
  const idleStub = await f.account(idle.account)
  await idleStub.expire('account', {createdAt: now - 100 * day, pairedAt: now - 90 * day - 1})
  assert.equal(await idleStub.runRetention(), null)
  const erased = await idleStub.inspect()
  assert.deepEqual(erased.data, {})
  assert.deepEqual(erased.tables, [])
  assert.equal((await f.mcp(idle.tokens.access_token, 'ping')).status, 401)

  const flow = f.flow(client)
  const unexchanged = accountOf(await f.callbackCode(await f.confirm(flow, await ticketOf(await lookUp(f, flow, 'Unused Fixturewood')))))
  const unexchangedStub = await f.account(unexchanged)
  await unexchangedStub.expire('account', {createdAt: now - 7 * day - 1})
  assert.equal(await unexchangedStub.runRetention(), null)
  assert.deepEqual((await unexchangedStub.inspect()).tables, [])

  const abandoned = (await ticketOf(await lookUp(f, flow, 'Abandoned Fixturewood'))).split('.')[0]
  const abandonedStub = await f.account(abandoned)
  assert.ok((await abandonedStub.inspect()).tables.includes('live'))
  await abandonedStub.expire('armory-pending', {expires: Date.now() - 1})
  assert.equal(await abandonedStub.runRetention(), null)
  const gone = await abandonedStub.inspect()
  assert.deepEqual(gone.data, {})
  assert.deepEqual(gone.tables, [])
}))

// --- Two allowed origins: the primary custom domain and the legacy workers.dev host. ---
const legacy = 'https://foreverlink-cloud.fixture.workers.dev'
const hosts = [host, legacy]
function onOrigin(f, origin) {
  const post = (path, fields, headers = {}) => f.at(origin, path, {method: 'POST', body: new URLSearchParams(fields).toString(),
    headers: {'Content-Type': 'application/x-www-form-urlencoded', ...headers}})
  const register = async (redirect = callbacks[0]) => (await f.at(origin, '/register', {method: 'POST',
    body: JSON.stringify({redirect_uris: [redirect], token_endpoint_auth_method: 'none'}),
    headers: {'Content-Type': 'application/json'}})).json()
  const flow = (client, resource = origin + '/mcp') => f.flow(client, undefined, {resource})
  const preview = (path, code, from = origin) => post(path, {pair: code}, {Origin: from})
  const confirm = (path, confirmation, from = origin) => post(path, {confirmation}, {Origin: from})
  const exchange = (client, code) => post('/token', {client_id: client.client_id, redirect_uri: client.redirect_uris[0],
    code_verifier: verifier, grant_type: 'authorization_code', code})
  const refresh = (client, value) => post('/token', {client_id: client.client_id, grant_type: 'refresh_token', refresh_token: value})
  const mcp = (value, method = 'ping', params) => f.at(origin, '/mcp', {method: 'POST',
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}), headers: {...auth(value), 'Content-Type': 'application/json'}})
  const code = async (path, pairing) => {
    const shown = await preview(path, pairing)
    assert.equal(shown.status, 200)
    const response = await confirm(path, await ticketOf(shown))
    assert.equal(response.status, 302)
    const location = new URL(response.headers.get('Location'))
    assert.equal(location.searchParams.get('iss'), origin)
    return location.searchParams.get('code')
  }
  return {origin, post, register, flow, preview, confirm, exchange, refresh, mcp, code}
}

await test('both allowed origins serve self-consistent metadata and pages; other hosts get 404', () => runtime(async f => {
  for (const unknown of ['https://evil.example', 'http://cloud.fixture.example', 'https://cloud.fixture.example:8443',
    'https://other.fixture.workers.dev']) {
    for (const path of ['/', '/.well-known/oauth-authorization-server', '/mcp', '/icon.png']) {
      assert.equal((await f.at(unknown, path)).status, 404, unknown + path)
    }
    assert.equal((await f.at(unknown, '/v1/accounts', {method: 'POST'})).status, 404)
  }
  for (const origin of hosts) {
    const other = hosts.find(value => value !== origin)
    const server = await (await f.at(origin, '/.well-known/oauth-authorization-server')).json()
    assert.equal(server.issuer, origin)
    for (const key of ['authorization_endpoint', 'token_endpoint', 'registration_endpoint', 'revocation_endpoint', 'logo_uri']) {
      assert.ok(server[key].startsWith(origin + '/'), key)
    }
    for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
      const resource = await (await f.at(origin, path)).json()
      assert.equal(resource.resource, origin + '/mcp')
      assert.deepEqual(resource.authorization_servers, [origin])
    }
    const missing = await f.at(origin, '/mcp', {method: 'POST'})
    assert.equal(missing.status, 401)
    assert.match(missing.headers.get('WWW-Authenticate'), new RegExp(`resource_metadata="${origin}/\\.well-known/oauth-protected-resource/mcp"`))
    for (const path of ['/', '/support']) {
      const html = await (await f.at(origin, path)).text()
      assert.ok(html.includes(`<code>${origin}/mcp</code>`), path)
      assert.ok(!html.includes(other), path)
    }
    assert.equal((await f.at(origin, '/icon.png')).status, 200)
  }
}, {CLOUD_LEGACY_ORIGINS: legacy}))

await test('each origin completes OAuth on its own and keeps grants, codes, clients and tickets on that origin', () => runtime(async f => {
  const [main, old] = hosts.map(origin => onOrigin(f, origin))
  const account = await f.signUp()
  // Companion endpoints are account-scoped, so a companion saved with either origin keeps uploading.
  assert.equal((await f.at(legacy, '/snapshot', {method: 'PUT', body: JSON.stringify(fixtures.a), headers: auth(account.upload_token)})).status, 204)
  const pairedOnLegacy = await (await f.at(legacy, '/v1/pairing', {method: 'POST', headers: auth(account.upload_token)})).json()

  // A client registered before origin binding has no stored origin, so only the grant binding applies to it.
  const shared = await main.register()
  await (await f.registry()).useLegacyClientRecord(shared.client_id, false)
  const legacyFlow = old.flow(shared)
  // A resource or POST Origin naming the other host is refused.
  assert.equal((await f.at(legacy, old.flow(shared, host + '/mcp'))).status, 400)
  assert.equal((await old.preview(legacyFlow, pairedOnLegacy.pairing_code, host)).status, 403)
  // The pairing ticket signs the full request URL, so it only verifies on the host that showed it.
  const ticket = await ticketOf(await old.preview(legacyFlow, pairedOnLegacy.pairing_code))
  assert.ok(ticket)
  assert.equal((await main.confirm(main.flow(shared), ticket)).status, 403)
  const response = await old.confirm(legacyFlow, ticket)
  assert.equal(response.status, 302)
  const legacyCode = new URL(response.headers.get('Location')).searchParams.get('code')
  assert.equal(new URL(response.headers.get('Location')).searchParams.get('iss'), legacy)
  const legacyClient = shared

  // A code minted on the legacy host cannot be redeemed on the primary host, even by a client without a stored origin.
  assert.notEqual((await main.exchange(legacyClient, legacyCode)).status, 200)
  const issued = await old.exchange(legacyClient, legacyCode)
  assert.equal(issued.status, 200)
  const tokens = await issued.json()
  assert.equal((await old.mcp(tokens.access_token)).status, 200)
  const card = await (await old.mcp(tokens.access_token, 'tools/list')).json()
  const uri = card.result.tools.find(tool => tool.name === 'character_card')._meta.ui.resourceUri
  const resource = (await (await old.mcp(tokens.access_token, 'resources/read', {uri})).json()).result.contents[0]
  assert.equal(resource._meta.ui.domain, legacy)
  assert.equal(resource._meta['openai/widgetDomain'], legacy)
  // Legacy-host tokens stay on the legacy host.
  const crossCall = await main.mcp(tokens.access_token)
  assert.equal(crossCall.status, 401)
  assert.match(crossCall.headers.get('WWW-Authenticate'), new RegExp(host.replaceAll('.', '\\.') + '/'))
  assert.notEqual((await main.refresh(legacyClient, tokens.refresh_token)).status, 200)
  const rotated = await old.refresh(legacyClient, tokens.refresh_token)
  assert.equal(rotated.status, 200)
  const next = await rotated.json()
  assert.equal((await old.mcp(next.access_token)).status, 200)
  assert.equal((await main.mcp(next.access_token)).status, 401)

  // A client registered on one host is unknown to the other.
  const bound = await old.register()
  assert.equal((await f.at(host, main.flow(bound))).status, 400)
  assert.equal((await f.at(legacy, old.flow(bound))).status, 200)
  assert.equal((await main.refresh(bound, next.refresh_token)).status, 401)

  // The primary host runs the same flow independently for the same account.
  const mainClient = await main.register()
  const pairedOnMain = await f.pair(account)
  const mainTokens = await (await main.exchange(mainClient, await main.code(main.flow(mainClient), pairedOnMain))).json()
  assert.equal((await main.mcp(mainTokens.access_token)).status, 200)
  assert.equal((await old.mcp(mainTokens.access_token)).status, 401)
  assert.notEqual((await old.refresh(mainClient, mainTokens.refresh_token)).status, 200)
  assert.equal((await main.mcp(mainTokens.access_token)).status, 200)
}, {CLOUD_LEGACY_ORIGINS: legacy}))

await test('grants and clients issued before origin binding keep working and bind at their next refresh', () => runtime(async f => {
  const [main, old] = hosts.map(origin => onOrigin(f, origin))
  const account = await f.signUp()
  const client = await old.register()
  const tokens = await (await old.exchange(client, await old.code(old.flow(client), await f.pair(account)))).json()
  const stub = await f.account(account.account_id)
  const grantKey = Object.keys((await stub.inspect()).data).find(key => key.startsWith('grant:'))
  assert.equal((await stub.inspect()).data[grantKey].origin, legacy)
  await stub.expire(grantKey, {origin: undefined})
  await (await f.registry()).useLegacyClientRecord(client.client_id, false)
  assert.equal((await (await f.registry()).clientRecord(client.client_id)).origin, undefined)
  assert.equal((await old.mcp(tokens.access_token)).status, 200)
  const rotated = await old.refresh(client, tokens.refresh_token)
  assert.equal(rotated.status, 200)
  const next = await rotated.json()
  assert.equal((await stub.inspect()).data[grantKey].origin, legacy)
  assert.equal((await old.mcp(next.access_token)).status, 200)
  assert.equal((await main.mcp(next.access_token)).status, 401)
}, {CLOUD_LEGACY_ORIGINS: legacy}))

await test('operations readiness, isolated upload budget and on-demand live capture', () => runtime(async f => {
  assert.equal((await f.request('/healthz')).status, 200)
  assert.equal((await f.request('/readyz')).status, 200)
  assert.ok((await f.request('/readyz')).headers.has('Strict-Transport-Security'))
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const socketResponse = await f.request('/live/socket', {
    headers: {...auth(owner.upload_token), Upgrade: 'websocket'},
  })
  assert.equal(socketResponse.status, 101)
  const socket = socketResponse.webSocket
  socket.accept()
  let pulls = 0
  socket.addEventListener('message', event => {
    const msg = JSON.parse(event.data)
    if (msg.type !== 'pull') return
    pulls++
    const at = Date.now() / 1000
    socket.send(JSON.stringify({type: 'live', id: msg.id, doc: {
      version: 1, updatedAt: at, heartbeat: {at, gameRunning: true, companionVersion: helperRelease.version},
      currentCharacter: 'fixture-a', characters: {'fixture-a': {sections: {}}},
    }}))
  })
  const answer = await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'status'}})
  assert.equal(answer.status, 200)
  const {feed} = (await answer.json()).result.structuredContent
  assert.equal(feed.companionVersion, helperRelease.version)
  assert.doesNotMatch(feed.explain, /Suggest downloading/)
  assert.equal(pulls, 1)
  socket.close()
}))

await test('only live views pull and section timestamps survive a new capture', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const token = (await f.link(owner, client)).access_token
  const captured = Math.floor(Date.now() / 1000) - 60
  const bankAt = captured - 1800
  const questieAt = new Date((captured - 3600) * 1000).toISOString()
  const snapshot = {...fixtures.a, savedUTC: {'fixture-Questie': questieAt},
    characters: [{...fixtures.a.characters[0], questieCompleted: [10, 20]}]}
  assert.equal((await f.put('/snapshot', owner.upload_token, snapshot)).status, 204)
  const observation = (eventTime, data, observedAt = eventTime) =>
    ({source: 'general.log', eventTime, observedAt, data})
  const capture = (at, bagsAt) => ({version: 1, updatedAt: at, heartbeat: {at, gameRunning: true},
    currentCharacter: 'fixture-a', characters: {'fixture-a': {sections: {
      bank: observation(bankAt, {items: [[123, 2]]}, at),
      bags: observation(bagsAt, {items: [[456, 3]]}),
      stats: observation(captured - 240, {rangedCrit: 19.25}),
      recentDamageTaken: {source: 'combatlog', eventTime: bagsAt - 1, data: {rows: [
        {npc: 'Fixture Whelp', spell: 'Fixture Fire', total: 90, hits: 2, lastAt: bagsAt - 1},
      ]}},
    }}}})
  assert.equal((await f.put('/live', owner.upload_token, capture(captured, captured))).status, 204)
  const ask = async (name, args = {}) => {
    const response = await f.mcp(token, 'tools/call', {name, arguments: args})
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.ok(body.result, JSON.stringify(body.error))
    return body.result.structuredContent
  }
  await ask('character', {view: 'status'})
  const response = await f.request('/live/socket', {headers: {...auth(owner.upload_token), Upgrade: 'websocket'}})
  assert.equal(response.status, 101)
  const socket = response.webSocket
  socket.accept()
  const pulls = []
  const freshAt = Date.now() / 1000
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.type !== 'pull') return
    pulls.push(message.id)
    socket.send(JSON.stringify({type: 'live', id: message.id, doc: capture(freshAt, freshAt - 2)}))
  })
  try {
    const bank = await ask('character', {view: 'detail', section: 'bank'})
    assert.equal(bank.bank.as_of, new Date(bankAt * 1000).toISOString())
    await ask('character', {section: 'mail'})
    await ask('economy', {view: 'history', item: '123'})
    await ask('combat', {view: 'encounters', instance: 'Onyxia'})
    const completed = await ask('character', {view: 'detail', section: 'questieCompleted'})
    assert.deepEqual(completed.questieCompleted, [10, 20])
    assert.equal(completed.questieCompleted_as_of, questieAt)
    assert.deepEqual(pulls, [])

    const combat = await ask('combat', {view: 'encounters'})
    assert.deepEqual(combat.recentDamageTaken.rows.map(row => [row.npc, row.total]), [['Fixture Whelp', 90]])
    assert.equal(combat.recentDamageTaken.as_of, new Date((freshAt - 3) * 1000).toISOString())
    const status = await ask('live_status')
    assert.equal(pulls.length, 1)
    assert.equal(status.feed.uploadedAt, new Date(freshAt * 1000).toISOString())
    assert.equal(status.feed.sectionObservations.bank.as_of, bank.bank.as_of)
    assert.ok(status.feed.sectionObservations.bank.ageSeconds >= 1860)
    assert.equal(status.feed.sectionObservations.bags.as_of, new Date((freshAt - 2) * 1000).toISOString())
    assert.ok(status.feed.sectionObservations.bags.ageSeconds < 5)
    assert.equal(status.feed.sectionObservations.as_of, status.feed.sectionObservations.bags.as_of)
    const changedAt = new Date((captured - 240) * 1000).toISOString()
    const confirmedAt = new Date(freshAt * 1000).toISOString()
    const explain = `unchanged since ${changedAt}, confirmed current at ${confirmedAt}`
    assert.equal(status.feed.status, 'live')
    assert.ok(status.feed.explain.includes(explain))
    assert.doesNotMatch(status.feed.explain, /\bstale\b|\bold\b|not real[ -]time/i)
    const stats = status.feed.sectionObservations.stats
    assert.deepEqual([stats.src, stats.as_of, stats.state, stats.lastChangedAt, stats.confirmedAt, stats.explain],
      ['general.log', changedAt, 'current', changedAt, confirmedAt, explain])
    assert.ok(stats.ageSeconds >= 300)
    assert.equal(status.feed.sectionObservations.bank.confirmedAt, undefined)
    const detail = await ask('character', {view: 'detail', section: 'stats'})
    assert.equal(detail.stats.explain, explain)
    assert.equal(detail.evidence.find(row => row.src === 'general.log/stats')?.confirmedAt, confirmedAt)
    assert.equal(pulls.length, 1)

    const rows = await pullRows(f, 9)
    const attempts = rows.map(({tool, waited, outcome, bucket}) => [tool, waited, outcome, bucket])
    assert.ok(attempts.some(([tool, waited, outcome, bucket]) => tool === 'character' && !waited && outcome === 'no_socket' && bucket === 0))
    assert.ok(attempts.some(([tool, waited, outcome, bucket]) => tool === 'economy' && !waited && outcome === '-' && bucket === 0))
    assert.ok(attempts.some(([tool, waited, outcome, bucket]) => tool === 'combat' && waited && outcome === 'fresh' && bucket > 0))
    assert.ok(attempts.some(([tool, waited, outcome, bucket]) => tool === 'character' && !waited && outcome === 'fresh' && bucket === 0))
    assert.doesNotMatch(JSON.stringify(rows), /fixture-a|capture_id|account_hash|durationMs/)
  } finally {
    socket.close()
  }
}, {}, {durableObjects: {...options.durableObjects, USAGE: {className: 'CloudUsage', useSQLite: true}}}))

await test('read budget is available after the shared upload pool is spent', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  assert.equal((await f.put('/snapshot', owner.upload_token, fixtures.a)).status, 204)
  const capped = await f.put('/snapshot', owner.upload_token, fixtures.a)
  assert.equal(capped.status, 503)
  assert.equal((await capped.json()).error, 'global_daily_requests')
  assert.ok(Number(capped.headers.get('Retry-After')) > 0)
  const answer = await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'sources'}})
  assert.ok((await answer.json()).result)
  assert.equal((await f.request('/v1/accounts/me', {method: 'DELETE', headers: auth(owner.upload_token)})).status, 204)
}, {CLOUD_GLOBAL_DAILY_UPLOADS: '1', CLOUD_GLOBAL_DAILY_QUESTIONS: '1'}))

await test('active question changes the fallback cadence and a real game close can flush immediately', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const at = Date.now() / 1000
  const live = {version: 1, updatedAt: at, heartbeat: {at, gameRunning: true}, currentCharacter: 'fixture-a',
    characters: {'fixture-a': {sections: {}}}}
  assert.equal((await f.put('/live', owner.upload_token, live)).headers.get('X-ForeverLink-Live-Interval'), '600')
  await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'status'}})
  const invalid = await f.put('/live', owner.upload_token, live, {'X-ForeverLink-Game-Closed': '1'})
  assert.equal(invalid.status, 409)
  assert.equal((await invalid.json()).error, 'invalid_game_close')
  const stale = await f.put('/live', owner.upload_token, {...live, updatedAt: at - 1,
    heartbeat: {at: at - 1, gameRunning: false}}, {'X-ForeverLink-Game-Closed': '1'})
  assert.equal(stale.status, 409)
  assert.equal((await stale.json()).error, 'outdated_upload')
  const final = {...live, heartbeat: {at, gameRunning: false}, characters: {'fixture-a': {sections: {
    player: {eventTime: at, source: 'general.log', data: {money: 460000}},
  }}}}
  const done = await f.put('/live', owner.upload_token, final,
    {'X-ForeverLink-Game-Closed': '1'})
  assert.equal(done.status, 204)
  assert.equal(done.headers.get('X-ForeverLink-Live-Interval'), '30')
  assert.equal(done.headers.get('X-ForeverLink-Live-Checkpoint'), '1')
  const wealth = await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'economy', arguments: {view: 'wealth', focus: 'cash'}})).json()
  assert.equal(wealth.result.structuredContent.cash_copper, 460000)
  const answer = await (await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'status'}})).json()
  assert.equal(answer.result.structuredContent.feed.status, 'game_closed')
  assert.equal(answer.result.structuredContent.feed.companionVersion, null)
  assert.match(answer.result.structuredContent.feed.explain, /Suggest downloading the latest ForeverLink helper from https:\/\/wowforeverlink\.com/)
  const versioned = {...live, updatedAt: at + 1, heartbeat: {at: at + 1, gameRunning: false, companionVersion: '0.4.13'}}
  assert.equal((await f.put('/live', owner.upload_token, versioned, {'X-ForeverLink-Game-Closed': '1'})).status, 204)
  const updated = await (await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'status'}})).json()
  assert.equal(updated.result.structuredContent.feed.companionVersion, '0.4.13')
  assert.match(updated.result.structuredContent.feed.explain, /Suggest downloading the latest ForeverLink helper from https:\/\/wowforeverlink\.com/)
}))

const priorKey = 'fixture-previous-signing-key-for-rotation-only'
const afterRotation = {
  CLOUD_SIGNING_KEY_ID: 'v2', CLOUD_PREVIOUS_SIGNING_KEY: priorKey,
  CLOUD_PREVIOUS_SIGNING_KEY_ID: 'v1', CLOUD_PREVIOUS_SIGNING_KEY_UNTIL: new Date(Date.now() + day).toISOString(),
}
await test('planned rotation renews the exact account credential and both generations can erase', () => runtime(async f => {
  for (const [id, useOld] of [['A'.repeat(22), true], ['B'.repeat(22), false]]) {
    const old = await credential(priorKey, 'u', id)
    const account = await f.account(id)
    assert.ok(await account.create(old.hash))
    const response = await f.put('/snapshot', old.value, fixtures.a, {'X-ForeverLink-Key-Renewal': '1'})
    assert.equal(response.status, 204)
    const token = response.headers.get('X-ForeverLink-Upload-Token')
    assert.match(token, /\.v2\./)
    assert.equal(accountOf(token), id)
    assert.equal((await f.put('/snapshot', token, fixtures.a)).status, 204)
    assert.equal((await f.request('/v1/accounts/me', {method: 'DELETE', headers: auth(useOld ? old.value : token)})).status, 204)
    assert.equal((await f.put('/snapshot', token, fixtures.a)).status, 401)
  }
}, afterRotation))

await test('compromise recovery requires the exact stored random credential even with the old key retired', () => runtime(async f => {
  const id = 'C'.repeat(22)
  const old = await credential(priorKey, 'u', id)
  const other = await credential(priorKey, 'u', id)
  await (await f.account(id)).create(old.hash)
  assert.equal((await f.put('/snapshot', old.value, fixtures.a)).status, 401)
  assert.equal((await f.post('/v1/accounts/me/recover', null, auth(other.value))).status, 401)
  const response = await f.post('/v1/accounts/me/recover', null, auth(old.value))
  assert.equal(response.status, 200)
  const next = (await response.json()).upload_token
  assert.equal((await (await f.post('/v1/accounts/me/recover', null, auth(old.value))).json()).upload_token, next)
  assert.equal((await f.put('/snapshot', next, fixtures.a)).status, 204)
}, {...afterRotation, CLOUD_PREVIOUS_SIGNING_KEY_UNTIL: new Date(Date.now() - day).toISOString(), CLOUD_OWNER_RECOVERY: '1'}))

await test('the bilingual Armory receipt erases storage, rejects foreign origins and cannot be replayed', () => armoryRuntime(async f => {
  const client = await (await f.register(callbacks[0])).json()
  const flow = f.flow(client)
  const preview = await lookUp(f, flow, 'Testy Fixturewood', undefined, {'Accept-Language': 'zh-CN'})
  assert.match(await preview.clone().text(), /, 60 级 猎人<\/strong>/)
  const success = await f.fieldPost(flow, {confirmation: await ticketOf(preview)}, {Origin: host, 'Accept-Language': 'zh-CN'})
  assert.equal(success.status, 200)
  const html = await success.clone().text()
  assert.match(html, /保存删除凭证/)
  assert.match(html, /href="\/manage"/)
  const receipt = html.match(/<code>([\w-]{22}\.[\w-]{43})<\/code>/)[1]
  const code = await f.callbackCode(success)
  const tokens = await (await f.exchange(client, code)).json()
  const formPage = await f.request('/manage')
  assert.equal(formPage.headers.get('Referrer-Policy'), 'same-origin')
  const post = origin => f.fieldPost('/manage', {receipt}, {Origin: origin, 'Accept-Language': 'zh-CN'})
  assert.equal((await post('https://foreign.fixture.example')).status, 403)
  assert.equal((await post(host)).status, 200)
  assert.equal((await f.mcp(tokens.access_token, 'ping')).status, 401)
  assert.equal((await post(host)).status, 403)
  assert.match(await (await f.request('/zh/support')).text(), /--delete-cloud-account/)
}))

await test('headless Chrome submits the real Armory deletion form with its same-origin header', async t => {
  const require = createRequire(import.meta.url)
  let chromium
  try { chromium = require(process.env.FOREVERLINK_PLAYWRIGHT || 'playwright-core').chromium }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    return t.skip('Playwright is unavailable')
  }
  const executablePath = [process.env.FOREVERLINK_CHROME, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome', '/usr/bin/chromium', chromium.executablePath()].find(file => file && existsSync(file))
  if (!executablePath) return t.skip('Chrome or Chromium is unavailable')
  await armoryRuntime(async f => {
    const client = await (await f.register(callbacks[0])).json()
    const flow = f.flow(client)
    const preview = await lookUp(f, flow, 'Testy Fixturewood')
    const receiptPage = await f.fieldPost(flow, {confirmation: await ticketOf(preview)}, {Origin: host})
    const receipt = (await receiptPage.clone().text()).match(/<code>([\w-]{22}\.[\w-]{43})<\/code>/)[1]
    const tokens = await (await f.exchange(client, await f.callbackCode(receiptPage))).json()
    const browser = await chromium.launch({executablePath, headless: true})
    try {
      const page = await browser.newPage()
      let origin
      await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin !== host) return route.abort()
        const headers = await request.allHeaders()
        if (request.method() === 'POST') origin = headers.origin
        const response = await f.request(url.pathname, {method: request.method(), headers, body: request.postData() ?? undefined})
        await route.fulfill({status: response.status, headers: Object.fromEntries(response.headers),
          body: Buffer.from(await response.arrayBuffer())})
      })
      await page.goto(host + '/manage')
      if (process.env.FOREVERLINK_MANAGE_SCREENSHOT) await page.screenshot({path: process.env.FOREVERLINK_MANAGE_SCREENSHOT})
      await page.getByLabel('Deletion receipt').fill(receipt)
      await page.getByRole('button', {name: 'Permanently delete account'}).click()
      await page.getByText('This account’s data and connections have been deleted.').waitFor()
      assert.equal(origin, host)
      assert.equal((await f.mcp(tokens.access_token, 'ping')).status, 401)
    } finally { await browser.close() }
  })
})

await test('polling rollback preserves live age, both owner formats, refresh, and receipt deletion', async () => {
  const persistence = await mkdtemp(join(tmpdir(), 'flk-rollback-'))
  try {
    await runtime(async f => {
      const owner = await f.signUp()
      const legacyAccount = 'L'.repeat(22)
      const legacyBody = ['u', legacyAccount, '-', sha('legacy fixture owner')].join('.')
      const legacy = legacyBody + '.' + await mac(options.bindings.CLOUD_SIGNING_KEY, legacyBody)
      const legacyObject = await f.account(legacyAccount)
      await legacyObject.create(sha(legacy))
      const at = Math.floor(Date.now() / 1000)
      const doc = timestamp => ({version: 1, updatedAt: timestamp, heartbeat: {at: timestamp, gameRunning: true},
        currentCharacter: 'fixture-a', characters: {'fixture-a': {sections: {}}}})
      await legacyObject.seedLegacyCapture(doc(at - 120))
      const client = await (await f.register(callbacks[0])).json()
      const tokens = await f.link(owner, client)
      const legacyTokens = await f.link({upload_token: legacy}, client)
      const armoryFlow = f.flow(client)
      const armoryPreview = await lookUp(f, armoryFlow, 'Testy Fixturewood')
      const armoryConsent = await f.confirm(armoryFlow, await ticketOf(armoryPreview))
      const receipt = (await armoryConsent.clone().text()).match(/<code>([\w-]{22}\.[\w-]{43})<\/code>/)[1]
      const armoryTokens = await (await f.exchange(client, await f.callbackCode(armoryConsent))).json()
      const latest = await (await f.account(owner.account_id)).fixtureColdLive()
      assert.equal(latest.checkpoint, false)
      await f.reconfigure({CLOUD_LIVE_MODE: 'polling'})
      assert.equal((await f.request('/live/socket', {headers: {...auth(owner.upload_token), Upgrade: 'websocket'}})).status, 426)
      const status = async grants => (await (await f.mcp(grants.access_token, 'tools/call',
        {name: 'character', arguments: {view: 'status'}})).json()).result.structuredContent.feed
      assert.equal((await status(legacyTokens)).uploadedAt, new Date((at - 120) * 1000).toISOString())
      const recovered = await status(tokens)
      assert.ok(Math.abs(Date.now() - Date.parse(recovered.uploadedAt)) < 10_000)
      const refreshed = await f.refresh(client, tokens.refresh_token)
      assert.equal(refreshed.status, 200)
      const freshAt = Date.now() / 1000
      for (const token of [owner.upload_token, legacy]) {
        assert.equal((await f.put('/live', token, doc(freshAt))).status, 204)
      }
      assert.equal((await status(await refreshed.json())).uploadedAt, new Date(freshAt * 1000).toISOString())
      assert.equal((await f.fieldPost('/manage', {receipt}, {Origin: host})).status, 200)
      assert.equal((await f.mcp(armoryTokens.access_token, 'ping')).status, 401)
    }, {}, {outboundService: armoryService([]), durableObjectsPersist: persistence})
  } finally { await rm(persistence, {recursive: true, force: true}) }
})

await test('the external probe uploads synthetic state and reads the exact value and capture time back', () => runtime(async f => {
  const {probe} = await import('../tools/probe.mjs')
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  let refreshed
  const result = await probe({
    origin: host, uploadToken: owner.upload_token, clientId: client.client_id, refreshToken: tokens.refresh_token,
  }, updated => { refreshed = updated }, (url, init) => f.request(new URL(url).pathname, {
    ...init, body: init.body instanceof URLSearchParams ? init.body.toString() : init.body,
    headers: {...(init.body instanceof URLSearchParams ? {'Content-Type': 'application/x-www-form-urlencoded'} : {}), ...init.headers},
  }))
  assert.equal(result.status, 'ok')
  assert.notEqual(refreshed.refreshToken, tokens.refresh_token)
}))

await test('link confirmation follows Chinese browser preference without relaxing the same-origin POST check', () => runtime(async f => {
  const owner = await f.signUp()
  const offer = await (await f.post('/v1/links', undefined, auth(owner.upload_token))).json()
  const {pathname, search, searchParams} = new URL(offer.link_url)
  const response = await f.request(pathname + search, {headers: {'Accept-Language': 'en;q=0.5, zh-CN;q=1'}})
  assert.equal(response.headers.get('Content-Language'), 'zh-CN')
  const html = await response.text()
  assert.match(html, /<button[^>]+>确认关联<\/button>/)
  assert.match(html, /AI 在另一个浏览器的网页里？复制链接/)
  assert.match(html, /豆包、千问办公、Kimi 工作电脑版不用这一步。/)
  assert.match(html, /id="copy-browser-link" readonly/)
  assert.equal((await f.fieldPost('/link', {t: searchParams.get('t')}, {Origin: 'https://foreign.fixture.example'})).status, 403)
  assert.equal((await f.fieldPost('/link', {t: searchParams.get('t')}, {Origin: host})).status, 200)
}))

await test('whoami uses migrated daily summaries and empty batches leave history intact', () => runtime(async f => {
  const owner = await f.signUp()
  const account = await f.account(owner.account_id)
  const at = Math.floor(Date.now() / 1000)
  await account.fixtureOldFarm(at)
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const state = {version: 1, characters: {'fixture-a': {sections: {}}}, currentCharacter: 'fixture-a',
    updatedAt: at, farm: {id: 'fixture-a', events: []}}
  assert.equal((await f.put('/live', owner.upload_token, state)).status, 204)
  const mcp = await (await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'sources'}})).json()
  const history = mcp.result.structuredContent.sources.combatAndFarmHistory.farm
  assert.equal(history.count, 1)
  assert.equal(history.as_of, new Date((at - 60) * 1000).toISOString())
  assert.deepEqual(await account.fixtureFarmSummary(), [{count: 1, newest: at - 15 * 86400}, {count: 1, newest: at - 60}])
  const expiry = await (await f.registry()).clientExpiry(client.client_id)
  await f.refresh(client, tokens.refresh_token)
  assert.equal(await (await f.registry()).clientExpiry(client.client_id), expiry)
}))

await test('hosted snapshot and catalog allowlists project nested rows before storage', () => runtime(async f => {
  const owner = await f.signUp()
  const account = await f.account(owner.account_id)
  const input = structuredClone(fixtures.a)
  input.characters[0].readiness = {pet: {eventTime: 123, data: {family: 'Cat', ignored: 'fixture',
    abilities: [{spell: 101, name: 'Fixture Ability', ignored: 'fixture'}]}}}
  input.ignored = 'fixture'
  assert.equal((await f.put('/snapshot', owner.upload_token, input)).status, 204)
  const snapshot = await account.readLive('p')
  assert.deepEqual(snapshot.characters[0].readiness.pet.data, {family: 'Cat', abilities: [{spell: 101, name: 'Fixture Ability'}]})
  assert.equal(snapshot.ignored, undefined)
  assert.equal((await f.put('/questdb', owner.upload_token, {
    quests: {10: {n: 'Synthetic Quest', s: {npc: [20], ignored: 'fixture'}, ignored: 'fixture'}},
    npcs: {20: {n: 'Synthetic NPC', at: ['Synthetic Zone', 1, 2], ignored: 'fixture'}}, ignored: 'fixture',
  })).status, 204)
  const catalog = await account.readLive('q')
  assert.deepEqual(catalog.quests['10'], {n: 'Synthetic Quest', s: {npc: [20]}})
  assert.deepEqual(catalog.npcs['20'], {n: 'Synthetic NPC', at: ['Synthetic Zone', 1, 2]})
  assert.equal(catalog.ignored, undefined)
}))

await test('Cloud character views answer Legacy and zone exploration from the linked owner capture', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const at = Math.floor(Date.now() / 1000)
  const capture = data => ({eventTime: at, source: 'general.log', data})
  const explored = Object.keys(explorationCatalog.maps['1444'].areas).map(Number).filter(id => id !== 5375)
  const legacy = capture({earned: 10, spent: 7, available: 3, total: 10, max: 16, trees: [
    {id: 900, name: '专业', spent: 7, nodes: [{id: 11, name: 'Fixture Legacy Talent', rank: 2, max: 3, x: 2, y: 3}]},
  ]})
  const exploration = capture({zones: [
    {mapID: 1444, artID: 2170, explored: [...explored, explored[0]], ignored: 'PrivateField'},
    {mapID: 1411, artID: 2169, explored: []},
    {mapID: 1413, artID: 1, explored: []},
    {mapID: 1452, artID: 2185, explored: [123]},
  ]})
  const achievements = capture({completed: 30, total: 111, points: 1, open: [
    {id: 849, name: '探索菲拉斯', category: '卡利姆多', done: 15, total: 16,
      criteria: [{name: '恐怖之岛', have: 0, need: 1, ignored: 'PrivateField'}]},
  ]})
  const state = {version: 1, currentCharacter: 'fixture-a', updatedAt: at,
    characters: {'fixture-a': {sections: {legacy, exploration, achievements}}}}
  assert.equal((await f.put('/live', owner.upload_token, state)).status, 204)
  const call = async (args = {}) => (await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'character', arguments: args})).json()).result
  const init = (await (await f.mcp(tokens.access_token, 'initialize')).json()).result
  assert.match(init.instructions, /Legacy \(传承\).*view talents.*section exploration\.Feralas/)
  const talents = (await call({view: 'talents'})).structuredContent.legacy
  assert.deepEqual([talents.status, talents.earnedPoints, talents.spentPoints, talents.availablePoints, talents.maxPoints],
    ['known', 10, 7, 3, 16])
  const [node] = talents.trees[0].nodes
  assert.deepEqual([node.name, node.rank, node.maxRank], ['Fixture Legacy Talent', 2, 3])
  const read = async (zone, lang = 'en') => (await call({view: 'detail', section: 'exploration.' + zone, lang})).structuredContent.exploration
  const feralas = await read('Feralas')
  assert.deepEqual([feralas.explored, feralas.total, feralas.remaining], [15, 16, 1])
  assert.deepEqual(feralas.missing.map(({area, x, y}) => ({area, x, y})), [{area: 'Isle of Dread', x: 29.7, y: 79}])
  assert.equal(feralas.as_of, new Date(at * 1000).toISOString())
  assert.equal(feralas.achievement.id, 849)
  assert.equal(feralas.achievement.criteria[0].name, '恐怖之岛')
  assert.doesNotMatch(JSON.stringify(feralas.achievement), /PrivateField/)
  const progress = (await call({view: 'detail', section: 'achievements.Explore Feralas'})).structuredContent.achievements
  assert.equal(progress.achievement.criteria[0].need, 1)
  const open = (await call({view: 'detail', section: 'achievements'})).structuredContent.achievements.open
  assert.equal(open[0].id, 849)
  assert.equal(open[0].criteria, undefined)
  assert.equal((await read('菲拉斯', 'zh')).missing[0].area, '恐怖之岛')
  assert.equal((await read('1444')).zone, 'Feralas')
  assert.equal((await read('Durotar')).explored, 0)
  assert.equal((await read('The Barrens')).status, 'unknown')
  assert.equal((await read('Winterspring')).status, 'unknown')
  assert.equal((await read('Uncatalogued')).status, 'unknown')
  const overview = await call({view: 'detail', section: 'exploration'})
  assert.equal(overview.structuredContent.exploration.zones.length, 44)
  assert.doesNotMatch(JSON.stringify(overview), /PrivateField/)
  const other = await (await f.mcp(tokens.access_token, 'tools/call',
    {name: 'character', arguments: {id: 'fixture-b', view: 'detail', section: 'exploration.Feralas'}})).json()
  assert.equal(other.error.code, -32602)
  assert.equal(other.result, undefined)
}))

await test('browser linking and OAuth consent show a saved character even without a name', () => runtime(async f => {
  const owner = await f.signUp()
  const offer = await (await f.post('/v1/links', undefined, auth(owner.upload_token))).json()
  const url = new URL(offer.link_url)
  assert.match(await (await f.request(url.pathname + url.search)).text(), /Waiting for your first save/)
  const input = structuredClone(fixtures.a)
  input.characters[0].level = 42
  assert.equal((await f.put('/snapshot', owner.upload_token, input)).status, 204)
  const preview = await (await f.request(url.pathname + url.search)).text()
  assert.match(preview, /Level 42 Hunter/i)
  assert.doesNotMatch(preview, /Waiting for your first save/)
  const linked = await confirmBrowser(f, offer.link_url)
  const client = await (await f.register(callbacks[0])).json()
  const consent = await f.request(f.flow(client), {headers: {Cookie: linked.headers.get('Set-Cookie').split(';')[0]}})
  assert.match(await consent.text(), /Level 42 Hunter/i)
}))

await test('probe-sized reads survive cold starts throughout a UTC day', () => runtime(async f => {
  const owner = await f.signUp()
  assert.equal((await f.put('/snapshot', owner.upload_token, fixtures.a)).status, 204)
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const [, , grant] = tokens.access_token.split('.')
  const result = await (await f.account(owner.account_id)).fixtureColdDay(grant, sha(tokens.access_token), host)
  assert.deepEqual(new Set(result.statuses), new Set([200]))
  assert.equal(result.reads, 192)
}))

await test('an acknowledged non-checkpoint capture is recovered cold', () => runtime(async f => {
  const owner = await f.signUp()
  const saved = await (await f.account(owner.account_id)).fixtureColdLive()
  assert.equal(saved.checkpoint, false)
  assert.equal(saved.money, 200)
  assert.ok(saved.age < 1000)
}))

await test('one newest socket handles a pull and a late reply does not extend the read deadline', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const at = Date.now() / 1000 - 181
  await f.put('/live', owner.upload_token, {version: 1, updatedAt: at, heartbeat: {at, gameRunning: true},
    currentCharacter: 'fixture-a', characters: {'fixture-a': {sections: {}}}})
  const connect = async () => {
    const response = await f.request('/live/socket', {headers: {...auth(owner.upload_token), Upgrade: 'websocket'}})
    assert.equal(response.status, 101)
    response.webSocket.accept()
    return response.webSocket
  }
  const first = await connect()
  const replaced = new Promise(resolve => first.addEventListener('close', resolve, {once: true}))
  const second = await connect()
  await replaced
  const stub = await f.account(owner.account_id)
  const reads = (await stub.inspect()).data.usage?.read ?? 0
  const pulls = []
  let answerNextPull = false
  const firstPull = new Promise(resolve => {
    second.addEventListener('message', event => {
      const message = JSON.parse(event.data)
      if (message.type === 'pull') {
        pulls.push(message.id)
        resolve(message.id)
        if (answerNextPull) setTimeout(() => {
          const at = Date.now() / 1000
          second.send(JSON.stringify({type: 'live', id: message.id, doc: {version: 1, updatedAt: at,
            heartbeat: {at, gameRunning: true}, currentCharacter: 'fixture-a', characters: {'fixture-a': {sections: {}}}}}))
        }, 650)
      }
    })
  })
  const ask = lang => f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'status', lang}})
  const firstQuestion = ask('en')
  const id = await Promise.race([firstPull, firstQuestion.then(() => assert.fail('Question finished before sending a pull'))])
  const secondQuestion = ask('zh')
  await stub.fixtureReleasePull(reads + 2)
  for (const response of await Promise.all([firstQuestion, secondQuestion])) {
    const {feed} = (await response.json()).result.structuredContent
    assert.equal(feed.uploadedAt, new Date(at * 1000).toISOString())
    assert.equal(feed.status, 'capture_stale')
    assert.ok(feed.companionHeartbeatAgeSeconds >= 181)
    assert.doesNotMatch(feed.explain, /disconnected|offline|reconnect/i)
  }
  const lateAt = Date.now() / 1000
  await stub.fixtureLateReply(JSON.stringify({type: 'live', id, doc: {version: 1, updatedAt: lateAt,
    heartbeat: {at: lateAt, gameRunning: true}, currentCharacter: 'fixture-a', characters: {'fixture-a': {sections: {}}}}}))
  assert.equal((await stub.readLive('s')).currentCharacter, 'fixture-a')
  assert.equal((await stub.inspect()).data.usage.upload, 1)
  assert.deepEqual(pulls, [id])
  answerNextPull = true
  const response = await ask('late-fixture')
  assert.equal((await response.json()).result.structuredContent.feed.status, 'addon_silent')
  assert.equal(pulls.length, 2)
  const rows = await pullRows(f, 3)
  assert.equal(rows.filter(row => row.waited && row.outcome === 'timeout').reduce((sum, row) => sum + row.calls, 0), 2)
  assert.ok(rows.some(row => row.waited && row.outcome === 'late' && row.bucket >= 1000))
  second.close()
}, {FIXTURE_CONTROLLED_PULL: '1'}, {durableObjects: {...options.durableObjects, USAGE: {className: 'CloudUsage', useSQLite: true}}}))

await test('Free fallback polling observes a question without waiting for the idle upload interval', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const at = Date.now() / 1000 - 31
  const live = {version: 1, updatedAt: at, heartbeat: {at, gameRunning: true}, currentCharacter: 'fixture-a',
    characters: {'fixture-a': {sections: {}}}}
  assert.equal((await f.put('/live', owner.upload_token, live)).status, 204)
  await (await f.account(owner.account_id)).expire('usage', {lastLive: Date.now() - 31_000})
  const status = async () => (await f.request('/live/status', {headers: auth(owner.upload_token)})).json()
  assert.equal((await status()).due, false)
  const snapshot = await (await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'status'}})).json()
  assert.equal(snapshot.result.structuredContent.feed.uploadedAt, new Date(at * 1000).toISOString())
  assert.equal((await status()).due, true)
  const now = Date.now() / 1000
  assert.equal((await f.put('/live', owner.upload_token, {...live, updatedAt: now})).status, 204)
  assert.equal((await status()).due, false)
}))

await test('the status budget cannot consume upload or assistant admission', () => runtime(async f => {
  const owner = await f.signUp()
  assert.equal((await f.request('/live/status')).status, 401)
  assert.equal((await f.request('/live/status', {method: 'POST', headers: auth(owner.upload_token)})).status, 405)
  assert.equal((await f.request('/live/status', {headers: {...auth(owner.upload_token), Origin: 'https://foreign.fixture.example'}})).status, 403)
  const client = await (await f.register(callbacks[0])).json()
  const grants = await f.link(owner, client)
  const polling = () => f.request('/live/status', {headers: auth(owner.upload_token)})
  assert.equal((await polling()).status, 200)
  const blocked = await polling()
  assert.equal(blocked.status, 503)
  assert.ok(Number(blocked.headers.get('Retry-After')) > 0)
  assert.equal((await blocked.json()).error, 'global_daily_requests')
  assert.equal((await f.put('/snapshot', owner.upload_token, fixtures.a)).status, 204)
  assert.equal((await f.mcp(grants.access_token, 'ping')).status, 200)
}, {CLOUD_GLOBAL_DAILY_STATUS: '1'}))

await test('application ping replies without consuming upload admission', () => runtime(async f => {
  const owner = await f.signUp()
  assert.equal((await f.request('/live/socket?credential=synthetic', {
    headers: {...auth(owner.upload_token), Upgrade: 'websocket'},
  })).status, 400)
  const response = await f.request('/live/socket', {headers: {...auth(owner.upload_token), Upgrade: 'websocket'}})
  const socket = response.webSocket
  socket.accept()
  const pong = new Promise(resolve => socket.addEventListener('message', event => resolve(event.data), {once: true}))
  socket.send('ping')
  assert.equal(await pong, 'pong')
  assert.equal((await (await f.account(owner.account_id)).inspect()).data.usage, undefined)
  socket.close()
}))

await test('acknowledged timeline deltas remain queryable beyond the current live event window', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const at = Math.floor(Date.now() / 1000)
  const event = (key, eventTime) => ({key, kind: 'skillup', source: 'addon', eventTime,
    observedAt: eventTime, data: {skillId: 42, from: 1, to: 2}})
  const capture = events => ({version: 1, updatedAt: at, currentCharacter: 'fixture-a',
    characters: {'fixture-a': {sections: {}, events}}})
  const archived = event('archived', at - 120)
  const delta = {...archived, kind: 'timeline', data: {}, recent: archived}
  const initial = {...capture([]), farm: {id: 'fixture-a', events: [delta]}}
  const saved = await f.put('/live', owner.upload_token, initial)
  assert.equal(saved.status, 204)
  assert.equal(saved.headers.get('X-ForeverLink-History-Excluded'), '0')
  const outside = Array.from({length: 298}, (_, index) => event(`outside-${index}`, at - 16_000 + index))
  const latest = {...capture([...outside, event('older', at - 180), event('newer', at - 30)]),
    heartbeat: {at, gameRunning: false}}
  assert.equal((await f.put('/live', owner.upload_token, latest, {'X-ForeverLink-Game-Closed': '1'})).status, 204)
  const response = await (await f.mcp(tokens.access_token, 'tools/call', {name: 'activity', arguments: {view: 'dungeon'}})).json()
  const events = response.result.structuredContent.events
  assert.deepEqual(events.map(item => item.at), [at - 30, at - 120, at - 180].map(seconds => new Date(seconds * 1000).toISOString()))
}))

await test('history keys in the companion\'s own shapes are stored, and a 20-member boss attempt reaches the group view', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  const at = Math.floor(Date.now() / 1000)
  const live = {version: 1, updatedAt: at, heartbeat: {at, gameRunning: true}, currentCharacter: 'fixture-a',
    characters: {'fixture-a': {sections: {}}}}
  // companion/live.py keys a skill-up with its fractional log-line time; the timeline delta carries it to Cloud.
  const lineTime = at - 300 + 0.125
  const skillup = {key: `skill:171:250:${lineTime}`, kind: 'skillup', source: 'general.log:console', eventTime: lineTime,
    observedAt: lineTime, data: {skillId: 171, from: 249, to: 250}}
  const farm = {id: 'fixture-a', events: [{...skillup, kind: 'timeline', data: {}, recent: skillup}]}
  // A failed 20-member boss attempt shaped like a companion 0.4.16 record (synthetic names and numbers).
  const start = at - 200.125
  const players = Array.from({length: 20}, (_, i) => ({name: `Member${i}`, ...(i === 0 ? {self: true} : {}),
    damage: 20000 + i, petDamage: i % 4 ? 0 : 900, healing: i % 5 ? 0 : 30000, overheal: i % 5 ? 0 : 9000, absorbs: 0,
    taken: 15000 + i, interrupts: i % 7 ? 0 : 1, dispels: 0, casts: 80 + i, activePct: 71.4,
    deaths: [[null, 130.5]], takenBy: [[3001, 9000, 4], [3002, 4000, 2], [0, 2000, 9]], interrupted: i % 7 ? [] : [[3003, 1]],
    avoidable: [[3001, 4], [3002, 2]]}))
  const encounter = {key: `3337:242:${Math.round(start * 1000)}`, id: 3337, encounter: 'Fixture Boss', difficulty: 242,
    instance: 'Fixture Raid', start, eventTime: at - 70, duration: 130.801, success: false, damage: 20000, petDamage: 900,
    petDamageObserved: true, deaths: 1, petDeaths: 0, ownerEvents: 160,
    abilities: [{id: 75, name: 'Fixture Shot', pet: false, damage: 20000}],
    casts: {total: 80, perMinute: 36.7, petTotal: 0, activePct: 71.4, idleSeconds: 37.4, longestGapSeconds: 9.1, longestGapAt: 60.2,
      abilities: [{id: 75, name: 'Fixture Shot', casts: 80, firstAt: 0.4}]},
    mana: {bucketSeconds: 10, pct: [100, 90, null, 70], minPct: 70, below10At: null, gains: {count: 0, total: 0}},
    taken: {total: 15000, abilities: [{id: 3001, name: 'Fixture Breath', damage: 9000, hits: 4}], killedBy: [{id: 3001, name: 'Fixture Breath', at: 130.5}]},
    split: {owner: {boss: 18000, adds: 2000}, pet: {boss: 900, adds: 0}}, rank: {rank: 3, players: 20, sharePct: 5.1}, threat: null,
    raid: {players, totals: {damage: 400190, healing: 120000, overheal: 36000, absorbs: 0, deaths: 20, unattributedPetDamage: 0},
      abilities: [[3001, 180000, 80, 20], [3002, 80000, 40, 20]], pace: {bucketSeconds: 30, dps: [3000, 3100, 2900, 3050, 1200]},
      spells: [[3001, 'Fixture Breath'], [3002, 'Fixture Sweep'], [3003, 'Fixture Bolt']]}}
  const call = async args => (await (await f.mcp(tokens.access_token, 'tools/call', {name: 'combat', arguments: args})).json())
    .result.structuredContent
  // A group breakdown over the 32 KiB row cap (control characters escape to six bytes each in JSON). Its owner
  // summary is kept; the rejected group row must be counted, never dropped silently.
  const control = n => '\u0001'.repeat(n)
  const oversized = {...encounter, key: `3337:242:${Math.round(start * 1000) - 600_000}`, start: start - 600, eventTime: at - 670,
    raid: {...encounter.raid, players: Array.from({length: 40}, () => ({name: control(36), damage: 1})),
      spells: Array.from({length: 96}, (_, i) => [4000 + i, control(40)])}}
  const stub = await f.account(owner.account_id)
  const earlier = await stub.expire('account', {})
  const fight = await f.put('/live', owner.upload_token, {...live, farm, combat: {id: 'fixture-a', encounters: [encounter, oversized]}})
  assert.equal(fight.status, 204)
  assert.equal(fight.headers.get('X-ForeverLink-History-Excluded'), '1')
  const owned = await call({view: 'encounters'})
  assert.deepEqual(owned.encounters.map(row => row.start).sort(), [oversized.start, start].sort())
  const group = await call({view: 'group', anonymous: true})
  assert.equal(group.encounter.key, encounter.key)
  assert.equal(group.otherEncounters.length, 0)
  assert.equal(group.players.length + (group.nextOffset ? 5 : 0), 20)
  assert.ok(!/Member\d/.test(JSON.stringify(group)), 'anonymous view replaces every name')
  assert.equal(await stub.expire('account', {}), earlier, 'preserve earlier account alarm')
  const expires = encounter.eventTime * 1000 + 14 * day
  assert.equal(await stub.runRetention(), expires + 1, 'wake for group expiry before the idle deadline')
  const after = await stub.fixtureRaidRetention(expires + 1)
  assert.deepEqual(after.rows, [], 'expired group physically deleted without another upload')
  assert.equal(after.daily, 0)
  assert.ok(after.next > expires + 70 * day, 'account idle deadline survives group expiry')
}))

await test('enrollment pressure pauses new accounts on both origins while existing tools remain available', () => runtime(async f => {
  const owner = await f.signUp()
  const client = await (await f.register(callbacks[0])).json()
  const tokens = await f.link(owner, client)
  assert.equal((await f.put('/snapshot', owner.upload_token, fixtures.a)).status, 204)
  const paused = await f.at('https://legacy.fixture.example', '/v1/accounts', {method: 'POST'})
  assert.equal(paused.status, 429)
  assert.match((await paused.json()).error_description, /新账号注册暂缓/)
  const reply = await f.mcp(tokens.access_token, 'tools/call', {name: 'character', arguments: {view: 'sources'}})
  assert.equal(reply.status, 200)
  assert.ok((await reply.json()).result)
}, {CLOUD_LEGACY_ORIGINS: 'https://legacy.fixture.example', CLOUD_GLOBAL_DAILY_UPLOADS: '4'}))
