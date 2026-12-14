import {execFile, spawn} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtemp, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {parseArgs} from 'node:util'
import {Server} from '@modelcontextprotocol/sdk/server/index.js'
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js'
import {CallToolRequestSchema, ErrorCode, ListResourcesRequestSchema, ListToolsRequestSchema, McpError,
  ReadResourceRequestSchema} from '@modelcontextprotocol/sdk/types.js'
import {assembleState, callTool, instructions, mergeMarket, needsMarket, serverInfo} from './mcp-core.mjs'
import {withForeverRecipe} from './forever-recipe-result.mjs'
import {WuxianRecipeCache} from './wuxian-recipes.mjs'
import {compactArgumentError, compactScalar, compactView, loadCatalog, needsCatalog, needsEquipmentNames, needsNews, resolveTool, toolNames, toolRetryHelp, toolRouteError, tools} from './tool-query.mjs'
import {FARM_DAYS} from './farm-tools.mjs'
import {newsRegion} from './forever-news.mjs'
import {cardResources, readCardResource, returnsCharacterCard} from './character-card.mjs'
import {ArmoryCache, loadArmory} from './armory.mjs'
import {feedbackName, submitFeedback} from './feedback.mjs'
import {byteLength, clientFamily, outcomeOf, startMetric, timeoutError} from './usage-metrics.mjs'
import {localUsage} from './local-usage.mjs'

const {values: options} = parseArgs({options: {
  config: {type: 'string'}, 'state-dir': {type: 'string'}, 'no-companion': {type: 'boolean'}, health: {type: 'boolean'},
}})
const root = fileURLToPath(new URL('../', import.meta.url))
const configPath = resolve((options.config ?? resolve(root, 'forever.config.json')).replace(/^~(?=\/|\\)/, homedir()))
const config = await readJson(configPath) ?? {}
const stateDir = resolve(dirname(configPath), (options['state-dir'] ?? config.state_dir ?? '.forever-state')
  .replace(/^~(?=\/|\\)/, homedir()))
const python = config.python ?? process.env.FOREVER_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3')

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw Error('Could not read ForeverLink’s local JSON state.')
  }
}

// Older catalog files can be used with --no-companion. Read the installed names and enchants once per process.
let localNames
function readLocalNames() {
  if (options['state-dir'] && !options.config) return null
  const command = python.replace(/^~(?=\/|\\)/, homedir())
  return localNames ??= promisify(execFile)(command, [resolve(root, 'companion', 'name_catalog.py'), configPath],
    {maxBuffer: 8 * 1024 * 1024, timeout: 15000, windowsHide: true, env: {...process.env, PYTHONDONTWRITEBYTECODE: '1'}})
    .then(({stdout}) => JSON.parse(stdout)).catch(() => null)
}

async function readState(name, now, args = {}, renderCard = false) {
  const lang = args.lang ?? 'zh'
  const scalar = compactScalar(name, args)
  const [savedSnapshot, live, catalog, market] = await Promise.all([
    readJson(resolve(stateDir, 'latest.json')),
    readJson(resolve(stateDir, 'live-state.json')),
    (renderCard || (!scalar && loadCatalog(name))) ? readJson(resolve(stateDir, 'catalog.json')) : null,
    !scalar && needsMarket.has(name) ? readJson(resolve(stateDir, 'live-market.json')) : null,
  ])
  const active = live?.currentCharacter
  const owner = active && Object.hasOwn(live?.characters ?? {}, active) ? active : savedSnapshot?.characters?.[0]?.id
  // SavedVariables can still describe the previous character after the companion follows a live login.
  const savedCharacter = savedSnapshot?.characters?.find(character => character.id === owner)
  const snapshot = savedCharacter ? {...savedSnapshot, characters: [savedCharacter]} : null
  const liveState = live && {...live, currentCharacter: owner ?? null}
  function history(kind, rows) {
    const captured = live?.[kind]
    const events = captured?.id === owner ? captured?.[rows] ?? [] : []
    return {id: owner ?? null, [rows]: events.filter(event => event.eventTime >= now - FARM_DAYS * 86400 && event.eventTime <= now + 60)}
  }
  const farm = history('farm', 'events')
  const combat = history('combat', 'encounters')
  const histories = Object.fromEntries([['farm', farm.events], ['combat', combat.encounters]].map(([kind, rows]) => [
    kind, {count: rows.length, as_of: rows.length ? new Date(rows.at(-1).eventTime * 1000).toISOString() : null},
  ]))
  const region = newsRegion(snapshot?.region ?? live?.region)
  const news = !scalar && needsNews.has(name) ? await readJson(resolve(stateDir, `forever-news-${region}.json`)).catch(() => null) : null
  const needsNames = !scalar && lang !== 'zh' && needsCatalog(name) && !catalog?.names
  const needsEnchants = !scalar && needsEquipmentNames.has(name) && !catalog?.names?.enchants
  const names = needsNames || needsEnchants ? await readLocalNames() : null
  const db = names ? {...catalog, names: {...names, ...catalog?.names}} : catalog
  const input = assembleState(snapshot, liveState && mergeMarket(liveState, market), db, {farm, combat, histories, news})
  // Pending batches are applied through the retained history fields, as in the Worker.
  if (input.live) {
    delete input.live.farm
    delete input.live.combat
  }
  return input
}

async function main() {
  if (options.health) {
    const now = Date.now() / 1000
    const input = await readState('whoami', now)
    const character = input.snapshot?.characters?.find(row => row.id === input.owner)
    const saved = typeof character?.job === 'string' && character.job.trim() !== '' &&
      Number.isSafeInteger(character.level) && character.level > 0
    const capture = input.live?.characters?.[input.owner]?.sections?.player
    const liveLog = capture?.source === 'general.log'
    const heartbeat = input.live?.heartbeat
    const game = heartbeat?.gameRunning === false ? 'closed' : heartbeat?.gameRunning === true ? 'running' : 'unknown'
    const heartbeatAge = now - (heartbeat?.at ?? 0)
    const freshHeartbeat = heartbeatAge >= -60 && heartbeatAge < 150
    const captureAge = now - capture?.eventTime
    const recentCapture = captureAge >= -60 && captureAge < 330
    const staleCapture = Number.isFinite(captureAge) && captureAge >= 330
    // The addon deduplicates unchanged player records but sends periodic beats for that character.
    const beat = input.live?.characters?.[input.owner]?.sections?.beat
    const beatAge = beat?.source === 'general.log' ? now - beat.eventTime : NaN
    const activeBeat = game === 'running' && liveLog && beatAge >= -60 && beatAge < 330 && beatAge <= captureAge
    const closedWithStaleCapture = game === 'closed' && staleCapture
    const livePlayer = liveLog && (recentCapture || activeBeat) && typeof capture.data?.class === 'string' &&
      capture.data.class.trim() !== '' && Number.isSafeInteger(capture.data.level) && capture.data.level > 0
    const resolved = saved || livePlayer
    console.log(JSON.stringify({snapshot: saved, character: resolved ? 'resolved' : 'unresolved', game,
      capture: staleCapture ? 'stale' : liveLog ? 'live-log' : capture ? 'saved-variables' : 'missing',
      captureAgeSeconds: Number.isFinite(captureAge) ? Math.max(0, Math.round(captureAge)) : null,
      addonHeartbeatAgeSeconds: Number.isFinite(beatAge) ? Math.max(0, Math.round(beatAge)) : null,
      companionHeartbeat: freshHeartbeat,
      ...(saved && freshHeartbeat && closedWithStaleCapture ? {hint: 'Log in and run /reload for a fresh capture.'} : {})}))
    if (!resolved || !freshHeartbeat || (!recentCapture && !activeBeat && !closedWithStaleCapture)) process.exitCode = 1
    return
  }

  let companion
  function stopCompanion() { if (companion?.exitCode === null && !companion.killed) companion.kill() }
  if (!options['no-companion'] && !options['state-dir']) {
    const command = python.replace(/^~(?=\/|\\)/, homedir())
    companion = spawn(command, [resolve(root, 'companion', 'companion.py'), '--local', '--config', configPath],
      {stdio: ['ignore', 'ignore', 'inherit'], windowsHide: true, env: {...process.env, FOREVER_NEWS_NODE: process.execPath}})
    companion.on('error', () => console.error('Could not start Python. Set python to its absolute path in forever.config.json.'))
    companion.on('exit', code => { if (code) console.error('Companion exited. Check ForeverLink’s setup and restart the MCP server.') })
  }
  const armoryPath = resolve(stateDir, 'armory.json')
  const armory = new ArmoryCache({read: () => readJson(armoryPath),
    async write(value) {
      const staging = await mkdtemp(resolve(stateDir, '.armory-'))
      const replacement = resolve(staging, 'record.json')
      try {
        await writeFile(replacement, JSON.stringify(value), {mode: 0o600})
        await rename(replacement, armoryPath)
      } finally { await rm(staging, {recursive: true, force: true}) }
    }})
  await armory.migrate().catch(() => {})
  const usage = localUsage(stateDir)
  const recipes = new WuxianRecipeCache()
  const server = new Server(serverInfo, {capabilities: {tools: {}, resources: {}}, instructions})
  server.setRequestHandler(ListToolsRequestSchema, () => ({tools}))
  server.setRequestHandler(ListResourcesRequestSchema, () => ({resources: cardResources}))
  server.setRequestHandler(ReadResourceRequestSchema, ({params}) => {
    const result = readCardResource(params.uri)
    if (!result) throw new McpError(ErrorCode.InvalidParams, 'Unknown resource')
    return result
  })
  server.setRequestHandler(CallToolRequestSchema, async ({params}) => {
    const args = params.arguments ?? {}
    const metric = startMetric(params.name, args, clientFamily(server.getClientVersion()?.name), usage.record)
    const name = resolveTool(params.name, args)
    if (name === feedbackName) {
      const reply = await submitFeedback(args, {toolNames, serverVersion: serverInfo.version, save: usage.feedback})
      metric.finish(outcomeOf(reply), reply.result ? byteLength(JSON.stringify(reply.result)) : 0)
      if (reply.error) throw new McpError(reply.error.code, reply.error.message)
      return reply.result
    }
    try {
      if (!name) throw new McpError(ErrorCode.InvalidParams, toolRouteError(params.name, args))
      const problem = compactArgumentError(name, args)
      if (problem) throw new McpError(ErrorCode.InvalidParams, problem)
      const now = Date.now() / 1000
      const renderCard = !compactView(name, args) && returnsCharacterCard(params.name)
      const input = await readState(name, now, {lang: 'en', ...args}, renderCard)
      input.armory = await loadArmory(name, args, armory, {hasAddon: Boolean(input.owner), renderCard})
      const result = await withForeverRecipe(callTool, request => recipes.resolve(request), name, args, input, now, {renderCard})
      metric.finish(outcomeOf({result}), byteLength(JSON.stringify(result)))
      return result
    } catch (error) {
      const timedOut = timeoutError(error)
      metric.finish(timedOut ? 'timeout' : String(ErrorCode.InvalidParams))
      if (error instanceof McpError) throw error
      throw new McpError(ErrorCode.InvalidParams, timedOut ? 'The read timed out. Retry the same tool call.' : toolRetryHelp)
    }
  })
  server.onclose = stopCompanion
  process.stdin.once('end', () => { stopCompanion(); void server.close() })
  process.once('SIGTERM', () => { stopCompanion(); void server.close() })
  await server.connect(new StdioServerTransport())
}

await main().catch(() => {
  console.error('ForeverLink startup or health check failed.')
  process.exitCode = 1
})
