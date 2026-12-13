import {assembleState, callTool, instructions, serverInfo} from './mcp-core.mjs'
import {compactArgumentError, compactScalar, compactView, loadCatalog, query, resolveTool, toolNames, toolRetryHelp, toolRouteError, tools} from './tool-query.mjs'
import {cardResources, readCardResource, returnsCharacterCard} from './character-card.mjs'
import {iconResponse, serverIcons} from './icons.mjs'
import {loadArmory} from './armory.mjs'
import {projectCatalog, projectLive, projectMarket, projectSnapshot} from './live-schema.mjs'
import {feedbackName, submitFeedback} from './feedback.mjs'
import {accountHash, byteLength, clientFamily, outcomeOf, startMetric, timeoutError, usageObject} from './usage-metrics.mjs'

const MAX_LIVE_BYTES = 4 << 20
const MAX_CATALOG_BYTES = 8 << 20
const MAX_SNAPSHOT_BYTES = 16 << 20
const liveStub = env => env.LIVE.get(env.LIVE.idFromName('owner'))
const usageStub = env => env.LIVE.get(env.LIVE.idFromName(usageObject))
const record = d => d !== null && typeof d === 'object' && !Array.isArray(d)
const idKey = id => typeof id === 'string' && /^[\w-]{1,64}$/.test(id)
const optional = (value, check) => value == null || check(value)
const rows = (value, check = record) => Array.isArray(value) && value.every(check)
const cash = value => Number.isSafeInteger(value) && value >= 0
const validGeneration = d => optional(d.generation, value => Number.isSafeInteger(value) && value > 0)
const validMarket = d => [d.scans, d.priceHistory].every(map => record(map) &&
  Object.entries(map).every(([id, value]) => idKey(id) && record(value)))
const validSnapshot = d => Array.isArray(d.characters) && d.characters.length === 1 && d.characters.every(c =>
  record(c) && idKey(c.id) && optional(c.context, record) && optional(c.equipment, rows) &&
  optional(c.copper, cash) && optional(c.context?.money, cash) &&
  [c.bags, c.bank].every(inventory => optional(inventory, value => record(value) && Object.values(value).every(slots => rows(slots)))) &&
  optional(c.questieCompleted, quests => rows(quests, Number.isSafeInteger))) &&
  optional(d.savedUTC, record) &&
  record(d.markets) && Object.values(d.markets).every(record)
const validLive = d => record(d.characters) && Object.entries(d.characters).length <= 1 &&
  optional(d.currentCharacter, id => idKey(id) && Object.hasOwn(d.characters, id)) &&
  Object.entries(d.characters).every(([id, c]) => idKey(id) && record(c) && record(c.sections))
const validCatalog = d => record(d.quests) && Object.values(d.quests).every(record) && record(d.npcs) &&
  optional(d.gear, gear => record(gear) && record(gear.items) && Object.values(gear.items).every(Array.isArray))

export {query}

export const feedbackRelay = '/feedback/pending'
export default {async fetch(req, env, ctx) {
  const path = new URL(req.url).pathname
  const icon = iconResponse(req.method, path)
  if (icon) return icon
  const market = path === '/live/market'
  const write = path === feedbackRelay || (['/snapshot', '/live', '/live/market', '/questdb'].includes(path) && req.method === 'PUT')
  const key = write ? env.WRITE_TOKEN : env.READ_TOKEN
  if (!key || key.length < 32 || env.WRITE_TOKEN === env.READ_TOKEN || req.headers.get('Authorization') !== 'Bearer ' + key) {
    return new Response(null, {status: 401})
  }
  if (!write) return handleMcp(req, env, undefined, ctx)
  if (path === feedbackRelay) {
    if (!env.LIVE) return new Response(null, {status: 404})
    if (req.method === 'GET') return Response.json(await usageStub(env).pendingFeedback(), {headers: {'Cache-Control': 'no-store'}})
    if (req.method !== 'DELETE') return new Response(null, {status: 405, headers: {Allow: 'GET, DELETE'}})
    let ids
    try { ids = await readBoundedJson(req, 1024) } catch { return new Response(null, {status: 400}) }
    if (ids instanceof Response) return ids
    if (!Array.isArray(ids) || ids.length > 20 || !ids.every(id => Number.isSafeInteger(id) && id > 0)) return new Response(null, {status: 400})
    await usageStub(env).acknowledgeFeedback(ids)
    return new Response(null, {status: 204})
  }
  const body = await req.arrayBuffer()
  const max = path === '/snapshot' ? MAX_SNAPSHOT_BYTES : path === '/questdb' ? MAX_CATALOG_BYTES : MAX_LIVE_BYTES
  if (body.byteLength > max) return new Response(null, {status: 413})
  let d
  try { d = JSON.parse(new TextDecoder().decode(body)) } catch { return new Response(null, {status: 400}) }
  const upload = normalizeUpload(path, d)
  if (!upload || (!env.LIVE && !upload.kind)) return new Response(null, {status: 400})
  const {kind, doc} = upload
  if (env.LIVE) {
    const stub = liveStub(env)
    const result = kind ? await stub.putDocument(kind, doc) : await stub.put(doc, market)
    if (result === false) return new Response(null, {status: 409})
  } else await env.DATA.put(kind === 'snapshot' ? 'latest' : 'catalog', JSON.stringify(doc))
  return new Response(null, {status: 204})
}}

export function normalizeUpload(path, doc, {hosted = false} = {}) {
  if (!record(doc) || !validGeneration(doc)) return null
  if (path === '/snapshot') return validSnapshot(doc) ? {kind: 'snapshot', doc: hosted ? projectSnapshot(doc) : doc} : null
  if (path === '/questdb') return validCatalog(doc) ? {kind: 'catalog', doc: hosted ? projectCatalog(doc) : doc} : null
  const market = path === '/live/market'
  if (doc.version !== 1 || !(market ? validMarket(doc) : validLive(doc))) return null
  return {doc: market ? projectMarket(doc) : projectLive(doc), market}
}

async function readBoundedJson(req, limit) {
  if (Number(req.headers.get('Content-Length')) > limit) return new Response(null, {status: 413})
  const reader = req.body?.getReader()
  if (!reader) throw Error('Missing request body')
  const buffer = new Uint8Array(limit)
  let size = 0
  while (true) {
    const {done, value} = await reader.read()
    if (done) break
    if (size + value.byteLength > limit) {
      void reader.cancel().catch(() => {})
      return new Response(null, {status: 413})
    }
    buffer.set(value, size)
    size += value.byteLength
  }
  return JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)))
}

export async function handleMcp(req, env, demo, ctx) {
  const url = new URL(req.url)
  if (url.pathname !== '/mcp' || req.method !== 'POST') return new Response(null, {status: 405, headers: {Allow: 'POST'}})
  let m
  try { m = demo ? await readBoundedJson(req, 32 * 1024) : await req.json() }
  catch { return new Response(null, {status: 400}) }
  const options = !demo && m?.method === 'tools/call' && env.LIVE ? {
    metric: startMetric(m.params?.name, record(m.params?.arguments) ? m.params.arguments : {},
      clientFamily(req.headers.get('User-Agent')), async row => {
        const hash = await accountHash(env.USAGE_SALT ?? env.WRITE_TOKEN, env.OAUTH_OWNER_ID ?? 'owner', `usage:${row.day}`)
        await usageStub(env).recordCallMetric(row, hash)
      }, pending => ctx?.waitUntil(pending)),
    saveFeedback: row => usageStub(env).queueFeedback(row),
  } : undefined
  return dispatchMcp(m, url.origin, env, demo, undefined, options)
}

export function measureResult(metric, message, body) {
  if (metric) {
    const bytes = message.result === undefined ? 0 : byteLength(body.slice(body.indexOf(',"result":') + 10, -1))
    metric.finish(outcomeOf(message), bytes)
  }
}

export async function dispatchMcp(m, origin, env, demo, format, {metric, saveFeedback, privateLabel} = {}) {
  if (m instanceof Response) return m
  if (demo && (!record(m) || typeof m.method !== 'string')) return new Response(null, {status: 400})
  if (m?.id === undefined) {
    metric?.finish('-32600')
    return new Response(null, {status: 202})
  }
  if (m.id !== null && !Number.isFinite(m.id) && (typeof m.id !== 'string' || m.id.length > 128)) {
    const invalid = {jsonrpc: '2.0', id: null, error: {code: -32600, message: 'Invalid request ID'}}
    metric?.finish('-32600')
    return format ? format(invalid) : Response.json(invalid)
  }
  const reply = x => {
    const message = {jsonrpc: '2.0', id: m.id, ...x}
    if (format) return format(message, metric)
    if (!metric) return Response.json(message, {headers: {'Cache-Control': 'no-store'}})
    const body = JSON.stringify(message)
    measureResult(metric, message, body)
    return new Response(body, {headers: {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}})
  }
  let result = {}
  if (m.method === 'initialize') result = {
    protocolVersion: ['2025-03-26', '2025-06-18', '2025-11-25'].includes(m.params?.protocolVersion) ? m.params.protocolVersion : '2025-06-18',
    capabilities: {tools: {}, resources: {}},
    serverInfo: {...serverInfo, icons: serverIcons(origin)}, instructions: demo?.instructions ?? instructions,
  }
  else if (m.method === 'tools/list') result = {tools: demo?.tools ?? tools}
  else if (m.method === 'resources/list') result = {resources: cardResources}
  else if (m.method === 'resources/read') {
    result = readCardResource(m.params?.uri)
    if (!result) return reply({error: {code: -32602, message: 'Unknown resource'}})
  }
  else if (m.method === 'tools/call') {
    const args = record(m.params?.arguments) ? m.params.arguments : {}
    if (m.params?.name === feedbackName) return reply(await submitFeedback(args, {
      toolNames, serverVersion: serverInfo.version, demo: Boolean(demo), save: saveFeedback, privateLabel,
    }))
    if (demo && (typeof m.params?.name !== 'string' || (args.view != null && typeof args.view !== 'string'))) {
      return reply({error: {code: -32602, message: toolRouteError(m.params?.name, args)}})
    }
    const name = resolveTool(m.params?.name, args)
    if (!name) return reply({error: {code: -32602, message: toolRouteError(m.params?.name, args)}})
    const problem = compactArgumentError(name, args)
    if (problem) return reply({error: {code: -32602, message: problem}})
    const renderCard = !compactView(name, args) && returnsCharacterCard(m.params.name)
    try {
      if (demo) result = callTool(name, args, demo.state, demo.now, {renderCard})
      else if (env.LIVE) result = await liveStub(env).callTool(name, args, {renderCard})
      else {
        const [snapshot, catalog] = await Promise.all([
          env.DATA.get('latest', 'json'),
          (renderCard || (!compactScalar(name, args) && loadCatalog(name))) ? env.DATA.get('catalog', 'json') : null,
        ])
        const armory = await loadArmory(name, args, {
          read: () => env.DATA.get('armory', 'json'), write: value => env.DATA.put('armory', JSON.stringify(value)),
        }, {hasAddon: Boolean(snapshot?.characters?.length), renderCard})
        result = callTool(name, args, {...assembleState(snapshot, null, catalog), armory}, undefined, {renderCard})
      }
    } catch (error) {
      if (timeoutError(error)) {
        metric?.finish('timeout')
        metric = undefined
        return reply({error: {code: -32602, message: 'The read timed out. Retry the same tool call.'}})
      }
      return reply({error: {code: -32602, message: toolRetryHelp}})
    }
  } else if (m.method !== 'ping') return reply({error: {code: -32601, message: 'Unknown method'}})
  return reply({result})
}
