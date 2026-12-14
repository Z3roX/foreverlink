import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { basename, dirname, resolve } from 'node:path'
import {checkIconRoutes} from './check-icons.mjs'

const require = createRequire(import.meta.url)
const { Miniflare, convertV4MiniflareOptions } = require(process.env.FOREVER_MINIFLARE || 'miniflare')
const site = 'https://forever.example'
const callback = 'https://chatgpt.com/connector/oauth/test-callback'
const owner = 'a'.repeat(40)
const write = 'b'.repeat(40)
const fixture = { savedUTC: {}, characters: [{ id: 'test', job: 'HUNTER' }], markets: {} }
const bundle = resolve(process.argv[2])
const options = {
  modules: [
    {type: 'ESModule', path: resolve(dirname(bundle), 'inspect-live.mjs'), contents: `
      import worker, { LiveState as Base } from ${JSON.stringify('./' + basename(bundle))}
      export default worker
      export class LiveState extends Base {
        writes() { return this.ctx.storage.sql.exec('SELECT total_changes() AS n').one().n }
        async raidRetention(now) {
          if (now) {
            const epoch = Date.now
            try {
              Date.now = () => now
              await this.ctx.storage.deleteAlarm()
              await this.alarm()
            } finally { Date.now = epoch }
          }
          return {next: await this.ctx.storage.getAlarm(),
            count: this.ctx.storage.sql.exec('SELECT count(*) AS n FROM raid_event').one().n}
        }
        seedNews(doc) { this.replace('n', JSON.stringify(doc)) }
        seedReference(region, doc) { this.replace('t' + region, JSON.stringify(doc)) }
        seedLegacy(doc) {
          const sql = this.ctx.storage.sql
          this.liveCache.clear()
          sql.exec('DELETE FROM live')
          sql.exec("INSERT INTO live (k, v) VALUES ('000000', ?)", JSON.stringify(doc))
        }
      }
    `},
    {type: 'ESModule', path: bundle},
  ],
  compatibilityDate: '2025-06-01', modulesRoot: dirname(bundle), kvNamespaces: ['DATA', 'OAUTH_KV'],
  durableObjects: { LIVE: { className: 'LiveState', useSQLite: true } },
  bindings: { OAUTH_ORIGIN: site, OWNER_TOKEN: owner, WRITE_TOKEN: write,
    OAUTH_OWNER_ID: 'synthetic-player', CHATGPT_REDIRECT_URI: callback },
}
const runtime = (config = options) => new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(config) : config)
// A new Worker only has OAuth KV. Check both a live-first uploader and the companion's snapshot-first order.
for (const snapshotFirst of [false, true]) {
  const cold = runtime({...options, kvNamespaces: ['OAUTH_KV']})
  try {
    const put = (path, body) => cold.dispatchFetch(site + path, {method: 'PUT',
      headers: {Authorization: 'Bearer ' + write}, body: JSON.stringify(body)})
    const at = Date.now() / 1000
    const live = {version: 1, currentCharacter: 'test', updatedAt: at,
      characters: {test: {sections: {}}},
      farm: {id: 'test', events: [{key: 'cold:1', eventTime: at, kind: 'location', data: {zone: 'Test'}}]}}
    if (snapshotFirst) {
      assert.equal((await put('/snapshot', fixture)).status, 204, 'first snapshot upload into empty storage')
      assert.equal((await put('/questdb', {quests: {}, npcs: {}})).status, 204)
    }
    assert.equal((await put('/live', live)).status, 204, 'first live upload')
    assert.equal((await put('/live', live)).status, 204, 'retry of the identical live batch')
    assert.equal((await put('/live/market', {version: 1, scans: {}, priceHistory: {}})).status, 204)
    if (!snapshotFirst) assert.equal((await put('/snapshot', fixture)).status, 204)
  } finally {
    await cold.dispose()
  }
}
console.log('Empty Durable Objects accepted first live uploads in both orders without legacy DATA KV.')
const mf = runtime()
const get = (path, options) => mf.dispatchFetch(site + path, { redirect: 'manual', ...options })
const post = (path, data, headers = {}, method = 'POST') => get(path, {
  method, body: JSON.stringify(data), headers: { 'Content-Type': 'application/json', ...headers },
})
try {
  await checkIconRoutes(get)
  const protectedResponse = await get('/mcp')
  assert.equal(protectedResponse.status, 401)
  assert.match(protectedResponse.headers.get('WWW-Authenticate'), /oauth-protected-resource\/mcp/)
  const pretendsDemo = await post('/mcp?demo=1&DEMO_MODE=1',
    {jsonrpc: '2.0', id: 1, method: 'tools/list'}, {'X-Demo-Mode': '1', DEMO_MODE: '1'})
  assert.equal(pretendsDemo.status, 401)
  assert.match(pretendsDemo.headers.get('WWW-Authenticate'), /oauth-protected-resource\/mcp/)
  assert.equal((await (await get('/.well-known/oauth-protected-resource/mcp')).json()).resource, site + '/mcp')
  const metadata = await (await get('/.well-known/oauth-authorization-server')).json()
  assert.equal(metadata.issuer, site)
  assert.equal(metadata.logo_uri, site + '/icon.png')
  const register = redirect => post('/register', {redirect_uris: [redirect], token_endpoint_auth_method: 'none'})
  assert.equal((await register('https://elsewhere.example')).status, 400)
  assert.equal((await register(callback + '/')).status, 400)
  assert.equal((await register('https://chatgpt.com/connector_platform_oauth_redirect')).status, 400)
  const registered = await register(callback)
  assert.equal(registered.status, 201)
  const { client_id } = await registered.json()
  const verifier = 'q'.repeat(54)
  const query = new URLSearchParams({
    client_id, redirect_uri: callback, response_type: 'code', scope: 'mcp:read', state: 'test-state',
    resource: site + '/mcp', code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  const plain = new URLSearchParams(query)
  plain.set('code_challenge_method', 'plain')
  assert.equal((await get('/authorize?' + plain)).status, 400)
  const auth = '/authorize?' + query
  const consent = await get(auth)
  assert.equal(consent.status, 200)
  const html = await consent.text()
  assert.ok(html.includes('<title>Allow access to ForeverLink</title>'))
  assert.ok(html.includes('<link rel="icon" href="/favicon.png"'))
  assert.match(consent.headers.get('Content-Security-Policy'), /img-src 'self'/)
  assert.ok(html.includes('<h1>Connect ChatGPT to ForeverLink</h1>'))
  for (const text of ['forever.example', 'chatgpt.com', 'ChatGPT', 'owner_token', 'forever.config.json', 'Allow', 'Cancel']) {
    assert.ok(html.includes(text), text)
  }
  for (const privateValue of [owner, write, client_id, 'test-state', query.get('code_challenge')]) {
    assert.ok(!html.includes(privateValue), 'consent HTML omits keys and authorization identifiers')
  }
  const inlineStyle = html.match(/<style>([\s\S]+)<\/style>/)?.[1]
  assert.ok(inlineStyle)
  const styleHash = createHash('sha256').update(inlineStyle).digest('base64')
  assert.ok(consent.headers.get('Content-Security-Policy').includes(`style-src 'sha256-${styleHash}'`))
  assert.match(html, /<button[^>]+form="cancel-request"[^>]+>Cancel<\/button>/)
  const cancel = origin => get(auth, {
    method: 'POST', headers: {Origin: origin}, body: new URLSearchParams({decision: 'cancel'}),
  })
  assert.equal((await cancel('https://elsewhere.example')).status, 403)
  const cancelled = await cancel(site)
  assert.equal(cancelled.status, 302)
  const denied = new URL(cancelled.headers.get('Location'))
  assert.equal(denied.origin + denied.pathname, callback)
  assert.equal(denied.searchParams.get('error'), 'access_denied')
  assert.equal(denied.searchParams.get('state'), 'test-state')
  assert.equal(denied.searchParams.get('iss'), site)
  assert.equal(denied.searchParams.has('code'), false)
  const authorize = (key, origin = site) => get(auth, {
    method: 'POST', headers: { Origin: origin }, body: new URLSearchParams({owner: key}),
  })
  assert.equal((await authorize('invalid')).status, 403)
  assert.equal((await authorize(owner, 'https://elsewhere.example')).status, 403)
  const authorized = await authorize(owner)
  assert.equal(authorized.status, 302)
  const redirect = new URL(authorized.headers.get('Location'))
  assert.equal(redirect.searchParams.get('state'), 'test-state')
  assert.equal(redirect.searchParams.get('iss'), site)
  const exchange = code_verifier => get('/token', {
    method: 'POST',
    body: new URLSearchParams({grant_type: 'authorization_code', client_id, redirect_uri: callback,
      resource: site + '/mcp', code: redirect.searchParams.get('code'), code_verifier}),
  })
  assert.equal((await exchange('z'.repeat(54))).status, 400)
  const tokens = await exchange(verifier)
  assert.equal(tokens.status, 200)
  const { access_token, refresh_token } = await tokens.json()
  assert.ok(refresh_token)
  const authHeaders = {Authorization: 'Bearer ' + access_token}
  assert.equal((await post('/snapshot', fixture, authHeaders, 'PUT')).status, 401)
  const writeHeaders = {Authorization: 'Bearer ' + write}
  const newest = {...fixture, generation: Date.now()}
  assert.equal((await post('/snapshot', newest, writeHeaders, 'PUT')).status, 204)
  for (const bad of [{...newest, characters: [null]}, {...newest, markets: []}, {...newest, characters: [...fixture.characters, {id: 'alt'}]}]) {
    assert.equal((await post('/snapshot', bad, writeHeaders, 'PUT')).status, 400)
  }
  assert.equal((await post('/snapshot', {...newest, generation: newest.generation - 1,
    characters: [{id: 'test', job: 'STALE'}]}, writeHeaders, 'PUT')).status, 409)
  assert.equal((await post('/snapshot', {...newest, characters: [{id: 'test', job: 'CONFLICT'}]}, writeHeaders, 'PUT')).status, 409)
  const response = await post('/mcp', {jsonrpc:'2.0', id:1, method:'tools/call', params:{name:'summary'}}, authHeaders)
  assert.equal(response.status, 200)
  assert.equal(JSON.parse((await response.json()).result.content[0].text).characters[0].job, 'HUNTER')
  const liveState = { version: 1, region: 'US', currentCharacter: 'test', heartbeat: { at: Date.now() / 1000, gameRunning: true },
    characters: { test: { sections: { quests: { data: { count: 0, quests: [] }, eventTime: Date.now() / 1000, observedAt: Date.now() / 1000, source: 'general.log' } },
      recipes: {}, events: [], errors: [], unavailable: {} } } }
  assert.equal((await post('/live', liveState, authHeaders, 'PUT')).status, 401)
  assert.equal((await post('/live', { version: 2 }, {Authorization: 'Bearer ' + write}, 'PUT')).status, 400)
  assert.equal((await post('/live', liveState, {Authorization: 'Bearer ' + write}, 'PUT')).status, 204)
  assert.equal((await post('/live', {...liveState, currentCharacter: 'alt', characters: {alt: liveState.characters.test}}, writeHeaders, 'PUT')).status, 409)
  // A synthetic TradeSkillMaster region copy in the Worker's shared reference object (the cron stores the real one).
  const referenceObject = (await mf.getDurableObjectNamespace('LIVE')).idFromName('reference-prices')
  await (await mf.getDurableObjectNamespace('LIVE')).get(referenceObject).seedReference('US', {region: 'US',
    updatedAt: new Date(Date.now() - 3600_000).toISOString(), items: {7000: [12000, 11000, 10000, 0.25, 3.5]}})
  const referenced = (await (await post('/mcp', {jsonrpc: '2.0', id: 7, method: 'tools/call',
    params: {name: 'economy', arguments: {view: 'price', item: '7000'}}}, authHeaders)).json()).result.structuredContent
  assert.deepEqual([referenced.regionReference.marketValue, referenced.regionReference.region,
    referenced.regionReference.credit, referenced.regionReference.link],
    [12000, 'US', 'Pricing data from TradeSkillMaster', 'https://tradeskillmaster.com'])
  if (process.argv.includes('--large-scan')) {
    const items = Array.from({length: 7000}, (_, i) => [i + 1, 12345678, 23456, 123456, 23456789,
      Array.from({length: 5}, (_, level) => [12345678 + level, 23456])])
    const at = Math.floor(liveState.heartbeat.at), day = Math.floor(at / 86400)
    const marketDoc = {version: 1, scans: {test: {}}, priceHistory: {test: {faction: {7000: [[day, 12345678, 23456789, 123456]]}}}}
    for (const [key, market] of [['ahScan', 'faction'], ['ahScanNeutral', 'neutral']]) {
      marketDoc.scans.test[key] = {eventTime: at, data: {at, market, items, ref: []}}
    }
    const bytes = Buffer.byteLength(JSON.stringify(marketDoc))
    assert.ok(bytes > 1 << 20)
    const writeHeaders = {Authorization: 'Bearer ' + write}
    const putMarket = (body, headers = writeHeaders) => post('/live/market', body, headers, 'PUT')
    const emptyMarket = {version: 1, scans: {}, priceHistory: {}}
    assert.equal((await putMarket(emptyMarket, authHeaders)).status, 401)
    assert.equal((await putMarket({...emptyMarket, version: 2})).status, 400)
    assert.equal((await putMarket({...emptyMarket, scans: null})).status, 400)
    assert.equal((await putMarket({...marketDoc, padding: '海'.repeat(1 << 20)})).status, 413)
    const ns = await mf.getDurableObjectNamespace('LIVE')
    const stub = ns.get(ns.idFromName('owner'))
    const rpc = {jsonrpc: '2.0', id: 6, method: 'tools/call', params: {name: 'price_history', arguments: {item: 7000}}}
    const readPrices = async () => (await (await post('/mcp', rpc, authHeaders)).json()).result.structuredContent
    const legacyScan = {eventTime: at, data: {at, market: 'faction', items: [items.at(-1)], ref: []}}
    const legacy = structuredClone(liveState)
    legacy.characters.test.sections.ahScan = legacyScan
    legacy.priceHistory = marketDoc.priceHistory
    await stub.seedLegacy(legacy)
    assert.equal((await readPrices()).series.faction.latest.lowest, 12345678)
    assert.equal((await post('/live', liveState, writeHeaders, 'PUT')).status, 204)
    const migrated = await readPrices()
    assert.equal(migrated.series.faction.latest.lowest, 12345678)
    assert.equal(migrated.series.faction.days[0].lowest, 12345678)

    assert.equal((await putMarket(marketDoc)).status, 204)
    const before = await stub.writes()
    liveState.heartbeat.at += 60
    assert.equal((await post('/live', liveState, writeHeaders, 'PUT')).status, 204)
    assert.equal(await stub.writes() - before, 2, 'heartbeat deletes and inserts only the one state row')
    assert.equal((await putMarket(marketDoc)).status, 204)
    assert.equal(await stub.writes() - before, 2, 'identical market retries write no rows')

    const result = await readPrices()
    assert.equal(result.series.faction.latest.lowest, 12345678)
    assert.equal(result.series.neutral.latest.depth.length, 5)
    assert.equal(result.series.faction.days[0].lowest, 12345678)

    const beforeScan = await stub.writes()
    const faction = marketDoc.scans.test.ahScan
    faction.data.items = [...items.slice(0, -1), [7000, 12000000, 23456, 23456, 12000000, [[12000000, 23456]]]]
    faction.data.at++
    faction.eventTime++
    marketDoc.priceHistory.test.faction[7000][0][1] = 12000000
    assert.equal((await putMarket(marketDoc)).status, 204)
    const scanWrites = await stub.writes() - beforeScan
    assert.ok(scanWrites > 2, 'new scan replaces market rows')
    assert.equal((await readPrices()).series.faction.latest.lowest, 12000000)
    console.log(`Large market: two 7000-item scans (${bytes} bytes). Heartbeat changed 2 rows, new scan changed ${scanWrites} rows.`)
  }
  const listed = await (await post('/mcp', {jsonrpc:'2.0', id:2, method:'tools/list'}, authHeaders)).json()
  assert.deepEqual(listed.result.tools.map(t => t.name), ['character', 'journal', 'equipment', 'economy', 'activity', 'readiness', 'combat', 'professions', 'character_card', 'send_feedback'])
  const feedback = await (await post('/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
    name: 'send_feedback', arguments: {kind: 'tool_problem', message: 'Fixture issue for self-host relay.'},
  }}, authHeaders)).json()
  assert.match(feedback.result.content[0].text, /accepted/)
  const relayHeaders = {Authorization: 'Bearer ' + write}
  assert.equal((await get('/feedback/pending', {headers: authHeaders})).status, 401)
  let pending = []
  for (let i = 0; i < 50 && !pending.length; i++) {
    const response = await get('/feedback/pending', {headers: relayHeaders})
    pending = await response.json()
    if (!pending.length) await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.equal(pending[0].message, 'Fixture issue for self-host relay.')
  assert.match(pending[0].accountHash, /^[\da-f]{64}$/)
  assert.equal((await get('/feedback/pending', {method: 'DELETE', headers: relayHeaders,
    body: JSON.stringify(pending.map(row => row.id))})).status, 204)
  assert.deepEqual(await (await get('/feedback/pending', {headers: relayHeaders})).json(), [])
  const cardTool = listed.result.tools.find(tool => tool.name === 'character_card')
  const listedResources = await (await post('/mcp',
    {jsonrpc: '2.0', id: 1, method: 'resources/list'}, authHeaders)).json()
  assert.ok(listedResources.result.resources.some(row =>
    row.uri === cardTool._meta['openai/outputTemplate'] && row.mimeType === 'text/html+skybridge'))
  const overview = async name => (await (await post('/mcp', {jsonrpc: '2.0', id: 6, method: 'tools/call',
    params: {name, arguments: {view: 'overview'}}}, authHeaders)).json()).result.structuredContent
  const characterCard = await overview('character_card')
  assert.ok(characterCard.card)
  assert.deepEqual(characterCard, await overview('character'))
  assert.ok(listed.result.tools.every(t => t.annotations.title && !/character \/ sources/.test(t.description)))
  const oversizedId = await (await post('/mcp', {jsonrpc: '2.0', id: '测'.repeat(60000), method: 'tools/list'}, authHeaders)).text()
  assert.ok(Buffer.byteLength(oversizedId) < 240)
  assert.equal(JSON.parse(oversizedId).error.code, -32600)
  const auctions = await (await post('/mcp', {jsonrpc:'2.0', id:7, method:'tools/call', params:{name:'my_auctions'}}, authHeaders)).json()
  assert.deepEqual(auctions.result.structuredContent.listings, [])
  const quests = await (await post('/mcp', {jsonrpc:'2.0', id:3, method:'tools/call', params:{name:'quests', arguments:{}}}, authHeaders)).json()
  assert.equal(quests.result.structuredContent.count, 0)
  assert.equal(quests.result.structuredContent.status, 'known')
  const questdb = {source: 't', generation: Date.now(), quests: {1: {n: 'Only Quest', l: 10}}, npcs: {}, objects: {}, items: {},
    gear: {version: 1, items: {9: ['测试项链', 3, 61, 1, 4, 0, 'Neck', '任务奖励|海加尔山', 1, 0]}, rank: {}}}
  assert.equal((await post('/questdb', questdb, authHeaders, 'PUT')).status, 401)
  assert.equal((await post('/questdb', {x: 1}, {Authorization: 'Bearer ' + write}, 'PUT')).status, 400)
  assert.equal((await post('/questdb', questdb, {Authorization: 'Bearer ' + write}, 'PUT')).status, 204)
  const chain = await (await post('/mcp', {jsonrpc:'2.0', id:4, method:'tools/call', params:{name:'quest_chain', arguments:{quest: 'only'}}}, authHeaders)).json()
  assert.equal(chain.result.structuredContent.target.name, 'Only Quest')
  const gearOut = await (await post('/mcp', {jsonrpc:'2.0', id:5, method:'tools/call', params:{name:'gear_upgrades', arguments:{id: 'test'}}}, authHeaders)).json()
  assert.equal(gearOut.result.structuredContent.status, 'unknown') // gear stored, but no equipment for this character
  assert.match(gearOut.result.structuredContent.reason, /equipment/)
  const nx = {...questdb, generation: questdb.generation + 1, gear: null, quests: {1: {n: 'New Only Quest', l: 10}}}
  assert.equal((await post('/questdb', nx, writeHeaders, 'PUT')).status, 204)
  assert.equal((await post('/questdb', questdb, writeHeaders, 'PUT')).status, 409)
  const at = Math.floor(Date.now() / 1000) - 10
  const headers = {Authorization: 'Bearer ' + write}
  const farmEvent = (key, eventTime, kind, data) => ({key, eventTime, kind, data})
  const farm = {id: 'test', events: [
    farmEvent('zone', at - 300, 'location', {zone: 'Test Field'}),
    farmEvent('loot', at - 300, 'moneyLoot', {copper: 10000}),
    farmEvent('death', at, 'death', {}),
    farmEvent('expired', at - 15 * 86400, 'moneyLoot', {copper: 9000000}),
    farmEvent('oversize', at, 'location', {zone: '测'.repeat(800)}),
  ]}
  const encounter = {key: '1:9:123', id: 1, instance: 'Test Dungeon', encounter: 'Test Boss',
    eventTime: at, start: at - 20, duration: 20, damage: 1100, petDamage: 400, petDamageObserved: true,
    deaths: 1, abilities: [], sourceGUID: 'Private-GUID',
    raid: {players: [
      {name: 'Groupmate', damage: 3000, healing: 0, deaths: [[15847, 12.5]], takenBy: [[15847, 900, 1]], avoidable: [[18435, 2]],
        guid: 'Player-1-0000ABCD'},
      {name: 'Fixtureowner', self: true, damage: 1100, petDamage: 400, healing: 250, overheal: 50, interrupts: 1,
        interrupted: [[18392, 1]]}],
    totals: {damage: 4500, healing: 250, overheal: 50, absorbs: 0, deaths: 1, unattributedPetDamage: 0},
    abilities: [[18435, 1800, 3, 2]], pace: {bucketSeconds: 30, dps: [225]},
    spells: [[15847, 'Tail Sweep'], [18435, 'Flame Breath'], [18392, 'Fireball']]}}
  const combat = {id: 'test', encounters: [encounter, {...encounter, key: 'old', eventTime: at - 15 * 86400}]}
  liveState.characters.test.sections.stats = {eventTime: at, data: {rangedCrit: 25}}
  liveState.characters.test.sections.pvp = {eventTime: at, data: {rank: 3}}
  liveState.characters.test.sections.macros = {eventTime: at, data: {items: [{id: 1, name: 'Test', body: '/cast Test'}]}}
  for (const doc of [{...liveState, farm, combat}, {...liveState, farm, combat}, liveState]) {
    assert.equal((await post('/live', doc, headers, 'PUT')).status, 204)
  }
  const call = async (name, args = {}) => (await (await post('/mcp',
    {jsonrpc: '2.0', id: 8, method: 'tools/call', params: {name, arguments: args}}, authHeaders)).json()).result
  assert.equal((await call('quest_chain', {quest: 'only'})).structuredContent.target.name, 'New Only Quest')
  assert.match((await call('gear_upgrades')).structuredContent.reason, /Gear data is unavailable/i)
  assert.equal((await post('/live', {...liveState, heartbeat: {...liveState.heartbeat, at: at - 60}}, headers, 'PUT')).status, 409)
  const farmResult = (await call('activity', {view: 'farm', days: 7})).structuredContent
  assert.equal(farmResult.sample.days, 7)
  assert.equal(farmResult.sample.minutes, 0)
  assert.deepEqual(farmResult.sessions, [])
  assert.deepEqual(farmResult.shortSessions.map(s => [s.minutes, s.copper.rawLoot, s.deaths]), [[5, 10000, 1]])
  assert.equal(farmResult.totals.copper.rawLoot, 10000)
  assert.equal(farmResult.upgrade_per_gold.status, 'unknown')
  const char = JSON.parse((await call('character', {id: 'test'})).content[0].text)
  assert.equal(char.live.stats.rangedCrit, 25)
  assert.equal(char.live.macros, undefined)
  const macros = (await call('character', {id: 'test', includeLoadout: true})).structuredContent.live.macros.items
  assert.equal(macros.length, 1)
  assert.equal(macros[0].body, undefined)
  assert.equal(macros[0].name, undefined)
  const info = (await call('whoami')).structuredContent
  assert.equal(info.sources.combatAndFarmHistory.combat.count, 1)
  assert.deepEqual(info.tools.combat, ['encounters', 'group'])
  assert.equal((await call('pvp_status')).structuredContent.rank, 3)
  const fights = (await call('my_combat')).structuredContent.encounters
  assert.deepEqual(fights.map(r => [r.dps, r.petDps]), [[55, 20]])
  assert.ok(!JSON.stringify(fights).includes('Private-GUID'))
  assert.ok(!/Groupmate|Fixtureowner|"raid"/.test(JSON.stringify(fights)), 'owner summaries never carry the group section')
  const group = (await call('combat', {view: 'group'})).structuredContent
  assert.deepEqual(group.players.map(p => [p.name, p.dps, p.self ?? false]), [['Groupmate', 150, false], ['Fixtureowner', 75, true]])
  assert.deepEqual(group.deaths, [[12.5, 'Groupmate', 15847, 'Tail Sweep']])
  assert.equal(group.encounter.key, '1:9:123')
  assert.ok(!/Player-1-|"guid"/i.test(JSON.stringify(group)), 'no GUID leaves the account')
  const shared = (await call('combat', {view: 'group', anonymous: true})).structuredContent
  assert.deepEqual(shared.players.map(p => p.name), ['Player 1', 'Player 2'])
  assert.ok(!/Groupmate|Fixtureowner/.test(JSON.stringify(shared)), 'anonymous view replaces every name')
  assert.equal((await call('combat', {view: 'group', encounter: 'missing'})).structuredContent.status, 'unknown')
  assert.equal(info.sources.combatAndFarmHistory.raid.count, 1)

  const ns = await mf.getDurableObjectNamespace('LIVE')
  const stub = ns.get(ns.idFromName('owner'))
  assert.equal((await stub.getCombat('test')).encounters[0].petDamageObserved, true)
  // An encounter stored without its group breakdown gains it when a newer companion sends the rebuilt row.
  const {raid: _group, ...summaryOnly} = {...encounter, key: '1:9:rebuilt', eventTime: at - 5}
  assert.equal((await post('/live', {...liveState, combat: {id: 'test', encounters: [summaryOnly]}}, headers, 'PUT')).status, 204)
  assert.equal((await stub.getRaid('test', '1:9:rebuilt')).encounters.some(row => row.key === '1:9:rebuilt'), false)
  assert.equal((await post('/live', {...liveState, combat: {id: 'test', encounters: [{...summaryOnly, raid: encounter.raid}]}},
    headers, 'PUT')).status, 204)
  assert.equal((await stub.getRaid('test', '1:9:rebuilt')).encounters.find(row => row.key === '1:9:rebuilt').raid.players.length, 2)
  const expiry = Math.floor(at * 1000) + 14 * 86400_000 + 1
  const scheduled = await stub.raidRetention()
  assert.equal(scheduled.count, 2)
  assert.equal(scheduled.next, expiry - 5000, 'wake at the earlier rebuilt encounter expiry')
  const partial = await stub.raidRetention(expiry - 5000)
  assert.equal(partial.count, 1)
  assert.equal(partial.next, expiry, 'keep the unexpired group and wake at its own deadline')
  assert.equal((await stub.getCombat('test')).encounters.filter(row => row.duration === 20).length, 2)
  const news = ns.get(ns.idFromName('official-news-US'))
  const fixtureNewsUrl = 'https://us.forums.blizzard.com/en/wow/t/987654321/1'
  await news.seedNews({checkedAt: Date.now(), posts: [{title: 'Fixture hotfix', url: fixtureNewsUrl,
    author_role: 'blue', category: 'WoW: Forever', posted_at: new Date().toISOString(),
    changes: [{heading: 'Hunter', text: 'Synthetic change', tags: ['hunter']}]}]})
  assert.equal((await call('journal', {view: 'news'})).structuredContent.changes[0].url, fixtureNewsUrl)
  assert.equal((await call('readiness', {view: 'raid'})).structuredContent.recent_changes[0].url, fixtureNewsUrl)
  assert.equal(await stub.officialNews(), null)
  assert.equal((await stub.getFarm('test')).events.length, 3, 'retained across state replacement, deduplicated and filtered')
  const bulk = Array.from({length: 8200}, (_, i) => farmEvent('bulk:' + i, at + 1, 'death', {}))
  assert.equal((await post('/live', {...liveState, farm: {id: 'test', events: bulk}}, headers, 'PUT')).status, 204)
  const capped = (await stub.getFarm('test')).events
  assert.equal(capped.length, 8192)
  assert.ok(capped.every(e => e.eventTime === at + 1), 'retained newest events when full')
  const combatBulk = Array.from({length: 260}, (_, i) => ({...encounter, key: 'new:' + i, eventTime: at + 1}))
  assert.equal((await post('/live', {...liveState, combat: {id: 'test', encounters: combatBulk}}, headers, 'PUT')).status, 204)
  assert.equal((await stub.getCombat('test')).encounters.length, 256)
  assert.equal((await stub.historyStatus('test')).raid.count, 256, 'group breakdowns keep the same 256-row cap')
  assert.equal((await stub.getRaid('test')).encounters.length, 10)
  assert.equal((await stub.getRaid('test', '1:9:123')).encounters.length, 10, 'evicted encounters are gone from both tables')
  assert.equal((await stub.get(false)).combat, undefined)
  const rescheduled = await stub.raidRetention(expiry)
  assert.equal(rescheduled.next, expiry + 1000)
  assert.equal(rescheduled.count, 256)
  const expired = await stub.raidRetention(expiry + 1000)
  assert.equal(expired.next, null)
  assert.equal(expired.count, 0)
  assert.equal((await stub.getCombat('test')).encounters.length, 256, 'group expiry leaves owner summaries intact')
  console.log('Live state: Durable Object write/read, write-only credential, quests and quest_chain tools passed.')
  console.log('Farm history: retry, state replacement, retention, size cap and MCP reads passed.')
  console.log('Companion: tool discovery, optional loadout, owner combat retention and PvP passed.')
  console.log('OAuth discovery, registration, owner consent, PKCE, KV read, and write credential separation passed.')
} finally {
  await mf.dispose()
}
