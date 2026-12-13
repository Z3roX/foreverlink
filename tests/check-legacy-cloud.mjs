import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..')
// Accept an archived main checkout to regenerate the reference bytes during an explicit baseline audit.
const source = process.argv[2] ?? project
const at = path => pathToFileURL(resolve(source, path))
const server = existsSync(at('server/worker.mjs')) ? 'server' : '.'
const [{default: standard}, {default: demo}, {cardResources}] = await Promise.all([
  import(at(join(server, 'worker.mjs'))), import(at('demo/worker.mjs')), import(at(join(server, 'character-card.mjs'))),
])

const url = 'https://legacy.example'
const read = 'synthetic-read'.padEnd(32, 'r')
const write = 'synthetic-write'.padEnd(32, 'w')
const payload = {version: 1, markets: {}, savedUTC: {}, characters: [{id: 'fixture', job: 'HUNTER'}]}
const state = new Map()
const bindings = {READ_TOKEN: read, WRITE_TOKEN: write, DATA: {
  put: (key, value) => state.set(key, value), get: key => JSON.parse(state.get(key)),
}}
const request = (worker, env, path, {method = 'POST', token, body} = {}) =>
  worker.fetch(new Request(url + path, {method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: token ? {Authorization: 'Bearer ' + token} : {}}), env)
const rpc = (method, params) => ({jsonrpc: '2.0', id: 1, method, params})
const headers = ['Allow', 'Cache-Control', 'Content-Type']

async function fingerprint(response) {
  return [response.status, ...headers.map(name => response.headers.get(name)),
    createHash('sha256').update(await response.text()).digest('hex')]
}

const bytes = {}
bytes.selfHostedAnonymous = await fingerprint(await request(standard, bindings, '/mcp', {body: rpc('tools/list')}))
bytes.selfHostedUpload = await fingerprint(await request(standard, bindings, '/snapshot',
  {method: 'PUT', token: write, body: payload}))
bytes.demoUpload = await fingerprint(await request(demo, {DEMO_MODE: '1'}, '/snapshot', {method: 'PUT', body: payload}))
bytes.demoOff = await fingerprint(await request(demo, {}, '/mcp', {body: rpc('tools/list')}))

for (const [name, worker, env, token] of [
  ['selfHosted', standard, bindings, read], ['demo', demo, {DEMO_MODE: '1'}, undefined],
]) {
  for (const [method, params] of [
    ['initialize', {protocolVersion: '2025-11-25'}],
    ['tools/list'],
    ['resources/list'],
    ['resources/read', {uri: cardResources[0].uri}],
    ['resources/read', {uri: cardResources[1].uri}],
  ]) {
    const key = [name, method, ...(params?.uri ? [params.uri] : [])].join(' ')
    bytes[key] = await fingerprint(await request(worker, env, '/mcp', {token, body: rpc(method, params)}))
  }
}

const hash = createHash('sha256').update(JSON.stringify(bytes)).digest('hex')
if (process.argv[2]) console.log(hash)
else {
  // Synthetic wire responses after the Armory link (character view armory, armory and region arguments, character
  // description), on top of the 0.4.4 tool descriptions (currencies), including the Worker icons, plus the enchant
  // effect rule in the character, equipment, economy, readiness and professions descriptions, plus the read-only
  // Armory lookup wording and openWorldHint on character, and plain descriptions with titles (guidance in instructions),
  // plus the TradeSkillMaster region reference prices in the economy and professions descriptions and the credit rule
  // in the instructions (only initialize and tools/list change), plus the Hunter pet wording (pet abilities with ranks,
  // pet bar autocast, pet talents, last pet seen) in the character description (only tools/list changes), plus the
  // turnover ranking (craft_plan sort turnover, posting prices and sales-rate wording in the economy description) and the
  // turnover, check-before-asking and no-realms guidance in the instructions (only initialize and tools/list change).
  // The one-call Armory privacy wording changes tools/list in both fixtures. Mailbox stock in the character and craft_plan
  // descriptions and the check-before-asking list changes only initialize and tools/list. The boss-fight metrics in the
  // combat description and the matching instructions sentence change only initialize and tools/list. The combat group
  // view (raid_combat: encounter and anonymous arguments, group-breakdown sentences in the combat description and the
  // instructions) changes only initialize and tools/list in both fixtures. Direct view routing, view descriptions,
  // and moving both widget template declarations to character_card change only initialize and tools/list.
  // The character detail hearthstone and travel sections and their guidance change only tools/list in both fixtures.
  // Collapsing the card when a tool result carries no card changes only the widget resource read.
  // Feedback adds one descriptor and one instructions sentence, changing only tools/list and initialize.
  // Compact selectors and the inventory view change initialize and tools/list.
  // Economy listings help advertises pending auction sales in tools/list.
  // Unchanged live section guidance updates initialize and the character status view help in tools/list.
  // Community grounding guidance changes only initialize in the self-host and demo fingerprints.
  // Economy history trend guidance changes only tools/list in both fixtures.
  // Verify-before-correcting and per-ruleset auction house guidance change only initialize.
  // Legacy/exploration routing and the Forever recipe rank instruction change only initialize.
  // The craft shopping-list recommendation changes only initialize.
  // The location routing sentence changes only initialize.
  // Tool-first numeric observations and the recent NPC damage guidance change only initialize.
  // Unfinished achievement section guidance changes only initialize. Tools/list retains the same bytes.
  assert.equal(hash, 'eb402c497f666d3b6abbde27ab1d73991be5f37d6e9f8f590eb55ac60e6526d4')
  console.log('Self-host and demo status, headers and response bytes match the expected wire contract.')
}
