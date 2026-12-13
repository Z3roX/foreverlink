import fs from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {buildToolResult, evidenceFor} from '../../server/evidence.mjs'
import {callTool} from '../../server/mcp-core.mjs'
import {compactArgumentError, compactView, executeTool, resolveTool, tools} from '../../server/tool-query.mjs'
import {fixture} from './fixture.mjs'

const questions = JSON.parse(fs.readFileSync(new URL('./questions.json', import.meta.url), 'utf8'))
const url = process.argv[2]
const now = url ? Math.floor(Date.now() / 1000) : Date.parse('2026-12-10T00:00:00Z') / 1000
const {id, snapshot, live, db, market} = fixture(now, false, {compact: true})
const runtime = structuredClone(live)
Object.assign(runtime.characters[id].sections, market.scans[id])
const inputs = {owner: id, snapshot, live: runtime, db, gear: db.gear, farm: live.farm, combat: live.combat,
  histories: {farm: {count: live.farm.events.length}, combat: {count: live.combat.encounters.length}}}
let catalog
const post = async (path, payload, method, secret) => fetch(url + path, {method, body: JSON.stringify(payload),
  headers: {Authorization: 'Bearer ' + secret.repeat(40), 'Content-Type': 'application/json'}})
if (url) {
  snapshot.generation = db.generation = Date.now()
  for (const [path, payload] of [['/snapshot', snapshot], ['/questdb', db], ['/live', live], ['/live/market', market]]) {
    const reply = await post(path, payload, 'PUT', 'w')
    if (!reply.ok) throw Error(path + ' ' + reply.status)
  }
  const listing = await (await post('/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/list'}, 'POST', 'r')).json()
  if (!listing.result) throw Error('tools/list: ' + JSON.stringify(listing.error))
  catalog = listing.result.tools
}

async function call(spec) {
  const args = {...spec.args, view: spec.view}
  const key = resolveTool(spec.tool, args)
  if (compactView(key, args)) {
    const schema = (catalog ?? tools).find(tool => tool.name === spec.tool)?.inputSchema?.properties
    if (!schema?.view?.enum.includes(spec.view) || Object.keys(args).some(arg => !Object.hasOwn(schema, arg)) ||
        compactArgumentError(key, args)) throw Error('Compact route unavailable: ' + JSON.stringify(spec))
    if (!url) return callTool(key, args, inputs, now).structuredContent
  } else args.id = id
  if (!url) {
    const raw = executeTool(key, args, inputs, now)
    return buildToolResult(raw, evidenceFor(key, raw, inputs, id)).structuredContent
  }
  const modern = catalog.some(t => t.name === 'combat')
  const reply = await post('/mcp', {jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: modern ? spec.tool : key, arguments: args}}, 'POST', 'r')
  const {result} = await reply.json()
  return result?.structuredContent ?? (result ? JSON.parse(result.content[0].text) : null)
}

function pick(row, path) {
  return path.split('.').reduce((v, key) => key === 'length' && Array.isArray(v) ? v.length : v?.[key], row)
}
const cache = new Map()
let pass = 0
for (const q of questions) {
  const responses = []
  for (const spec of q.calls) {
    const key = JSON.stringify(spec)
    if (!cache.has(key)) cache.set(key, await call(spec))
    responses.push(cache.get(key))
  }
  const misses = q.facts.filter(f => {
    const value = pick(responses[f.call ?? 0], f.path)
    if (Object.hasOwn(f, 'contains')) return !value?.includes(f.contains)
    if (f.some) return !Array.isArray(value) || !value.some(row =>
      Object.entries(f.some).every(([path, expected]) => isDeepStrictEqual(pick(row, path), expected)))
    return !isDeepStrictEqual(value, f.equals)
  })
  if (!misses.length) pass++
  console.log(`${misses.length ? 'MISSING' : 'PASS'} ${q.id} ${q.question}` +
    (misses.length ? ` (${misses.map(f => f.path).join(', ')})` : ''))
}
console.log(`${pass}/${questions.length} answerable`)
if (pass !== questions.length && (!url || catalog.some(t => t.name === 'combat'))) process.exitCode = 1
