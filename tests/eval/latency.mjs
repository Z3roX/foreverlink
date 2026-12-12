import { fixture } from './fixture.mjs'

const root = process.argv[2] ?? 'http://127.0.0.1:8791'
const repetitions = Number(process.argv[3] ?? 20)
const {id, snapshot, live, db, market} = fixture(Math.floor(Date.now() / 1000), true)
snapshot.generation = db.generation = Date.now()
const write = 'w'.repeat(40), read = 'r'.repeat(40)
const send = (path, token, body, method) => fetch(root + path, {
  method, headers: {Authorization: 'Bearer ' + token, 'Content-Type': 'application/json'}, body: JSON.stringify(body),
})
for (const [path, doc] of [['/snapshot', snapshot], ['/questdb', db], ['/live', live], ['/live/market', market]]) {
  const response = await send(path, write, doc, 'PUT')
  if (response.status !== 204) throw Error(path + ' ' + response.status)
}
const rpc = async (method, params) => (await (await send('/mcp', read, {jsonrpc: '2.0', id: 1, method, params}, 'POST')).json())
const listing = await rpc('tools/list')
const tools = [...listing.result.tools.map(x => x.name), ...(process.env.FOREVER_BENCH_ALIASES || '').split(',').filter(Boolean)]
const args = {id, item: '2453', quest: '7848', instance: 'MC', limit: 5}
const routes = {character: 'detail', journal: 'quests', equipment: 'upgrades', economy: 'price', activity: 'farm', readiness: 'raid', combat: 'encounters', professions: 'recipes', character_card: 'overview'}
const out = {}
for (const name of tools) {
  const argumentsForTool = name === 'character_card' ? {view: routes[name]} : {...args, view: routes[name]}
  const times = []
  for (let i = 0; i < repetitions + 2; i++) {
    const started = performance.now()
    const response = await rpc('tools/call', {name, arguments: argumentsForTool})
    if (response.error) throw Error(name + ': ' + response.error.message)
    if (i >= 2) times.push(performance.now() - started)
  }
  times.sort((a, b) => a - b)
  out[name] = {p50: +times[Math.ceil(times.length / 2) - 1].toFixed(2), p95: +times[Math.ceil(times.length * .95) - 1].toFixed(2)}
}
console.log(JSON.stringify({repetitions, warmups: 2, bytes: {snapshot: Buffer.byteLength(JSON.stringify(snapshot)), questdb: Buffer.byteLength(JSON.stringify(db))},
  tools: listing.result.tools.length, latency: out}, null, 2))
