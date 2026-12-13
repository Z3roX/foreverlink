import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {test} from 'node:test'
import demo from '../demo/worker.mjs'
import {feedbackInput} from '../server/feedback.mjs'
import {localUsage} from '../server/local-usage.mjs'
import {metricRoute, toolNames, tools} from '../server/tool-query.mjs'
import {accountHash, clientFamily, latencyBucket, startMetric, utcDay} from '../server/usage-metrics.mjs'
import {formatReport, readCloudUsage} from '../server/usage-report.mjs'
import {reserveFeedback} from '../server/usage-store.mjs'
import {dispatchMcp} from '../server/worker.mjs'

const report = {kind: 'missing_data', tool: 'character', view: 'detail', message: 'The requested section was unavailable.'}
const day = utcDay(Date.parse('2026-12-12T00:00:00Z'))
const syntheticSalt = 'fixture salt for testing only'.padEnd(32, '.')
const request = (name, args) => ({jsonrpc: '2.0', id: 'fixture', method: 'tools/call', params: {name, arguments: args}})
const post = body => new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify(body)})

test('feedback exposes four fields, rejects invalid input and works in the storage-free demo', async () => {
  const descriptor = tools.at(-1)
  assert.deepEqual(Object.keys(descriptor.inputSchema.properties).sort(), ['kind', 'message', 'tool', 'view'])
  assert.deepEqual(descriptor.inputSchema.properties.tool.enum, tools.map(tool => tool.name))
  assert.equal(descriptor.annotations.readOnlyHint, false)
  assert.deepEqual(feedbackInput(report, toolNames), report)
  for (const args of [{...report, other: 'fixture'}, {...report, message: '😀'.repeat(501)}, {...report, message: '  '},
    {...report, kind: 'other_data'}, {...report, view: 'v'.repeat(41)}, {...report, tool: 'fixture'},
    {...report, message: 'The token is Bearer synthetic-test-credential'}, {...report, message: 'Contact fixture@example.invalid'},
    {...report, message: 'Client at 192.0.2.1'}, {...report, message: '\u001b[2J'}, {...report, view: null}]) {
    assert.equal(feedbackInput(args, toolNames), null)
  }
  assert.equal(feedbackInput({...report, message: 'FixtureName has stale data.'}, toolNames, 'FixtureName'), null)
  assert.ok(feedbackInput({...report, message: '😀'.repeat(500)}, toolNames))
  const demoEnv = new Proxy({}, {get: (_target, prop) => { assert.equal(prop, 'DEMO_MODE'); return '1' }})
  const accepted = await demo.fetch(post(request('send_feedback', report)), demoEnv)
  assert.match((await accepted.json()).result.content[0].text, /without saving/)
  const invalid = await demo.fetch(post(request('send_feedback', {...report, message: 'x'.repeat(501)})), demoEnv)
  assert.equal((await invalid.json()).error.code, -32602)
})

test('feedback quotas are atomic across local instances and reset at UTC midnight', async () => {
  const kv = new Map()
  kv.put = kv.set
  for (let i = 0; i < 10; i++) assert.ok(reserveFeedback(kv, day))
  assert.equal(reserveFeedback(kv, day), false)
  assert.ok(reserveFeedback(kv, day + 1))

  const dir = await mkdtemp(join(tmpdir(), 'foreverlink-feedback-'))
  try {
    const stores = [localUsage(dir), localUsage(dir)]
    const row = {...report, serverVersion: '1.0.0', timestamp: new Date().toISOString()}
    const outcomes = await Promise.all(Array.from({length: 14}, (_, i) => stores[i % 2].feedback({...row, message: `Issue ${i}`})))
    assert.equal(outcomes.filter(Boolean).length, 10)
    const file = join(dir, 'feedback.jsonl')
    let saved = []
    for (let i = 0; saved.length < 10 && i < 50; i++) {
      await delay(10)
      const content = await readFile(file, 'utf8').catch(() => '')
      saved = content.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    }
    assert.equal(saved.length, 10)
    assert.equal(new Set(saved.map(record => record.accountHash)).size, 1)
    assert.match(saved[0].accountHash, /^[\da-f]{64}$/)
    assert.deepEqual(Object.keys(saved[0]).sort(), Object.keys({...row, accountHash: ''}).sort())
  } finally { await rm(dir, {recursive: true, force: true}) }
})

test('call metrics resolve routes and omit arguments and results, while a failed sink leaves the call intact', async () => {
  assert.deepEqual(metricRoute('character', {}), {tool: 'character', view: 'detail'})
  assert.deepEqual(metricRoute('summary', {}), {tool: 'summary', view: 'overview'})
  assert.deepEqual(metricRoute('fixture-secret', {view: 'fixture-view'}), {tool: 'unknown', view: '-'})
  assert.deepEqual(metricRoute('character', {view: 'fixture-view'}), {tool: 'character', view: '-'})
  assert.deepEqual(metricRoute('send_feedback', {view: 'fixture-view'}), {tool: 'send_feedback', view: '-'})
  assert.deepEqual(['ChatGPT/1', 'Claude Desktop', 'Fixture', 'Cursor/2.1', 'gemini-cli', 'Le Chat', 'Visual Studio Code'].map(clientFamily),
    ['chatgpt', 'claude', 'other', 'cursor', 'gemini', 'mistral', 'copilot'])
  assert.equal(latencyBucket(49), 50)
  const first = await accountHash(syntheticSalt, 'fixture-account', `usage:${day}`)
  assert.equal(await accountHash(syntheticSalt, 'fixture-account', `usage:${day}`), first)
  assert.notEqual(await accountHash(syntheticSalt, 'fixture-account', `usage:${day + 1}`), first)
  assert.notEqual(await accountHash(syntheticSalt, 'fixture-account', 'feedback'), first)

  const result = {content: [{type: 'text', text: 'synthetic result é'}]}
  const live = (callTool) => ({LIVE: {idFromName: value => value, get: () => ({callTool})}})
  const rows = []
  const tasks = []
  const write = row => { rows.push(row); throw Error('synthetic write failure') }
  const message = request('character', {view: 'detail', item: 'synthetic input'})
  const dispatch = (rpc, callTool, pullExpired = false) => {
    const metric = startMetric(rpc.params.name, rpc.params.arguments, 'claude', write, pending => tasks.push(pending))
    if (pullExpired) metric.timedOut()
    return dispatchMcp(rpc, 'https://fixture.example', live(callTool), undefined, undefined, {metric})
  }
  assert.deepEqual((await (await dispatch(message, () => result)).json()).result, result)
  assert.deepEqual((await (await dispatch(message, () => result, true)).json()).result, result)
  assert.equal((await (await dispatch(message, () => { throw new DOMException('fixture', 'TimeoutError') })).json()).error.code, -32602)
  assert.equal((await (await dispatch(request('synthetic name', {view: 'synthetic view'}), () => result)).json()).error.code, -32602)
  await Promise.all(tasks)
  assert.deepEqual(rows.map(({outcome, tool, view, resultBytes}) => [outcome, tool, view, resultBytes]), [
    ['ok', 'character', 'detail', Buffer.byteLength(JSON.stringify(result))],
    ['timeout', 'character', 'detail', Buffer.byteLength(JSON.stringify(result))],
    ['timeout', 'character', 'detail', 0], ['-32602', 'unknown', '-', 0],
  ])
  assert.doesNotMatch(JSON.stringify(rows), /synthetic/)
})

test('authenticated report formats synthetic daily counts, histograms, errors and feedback', async () => {
  const account = 'a'.repeat(32)
  const token = 'synthetic-cloud-api-token'
  const namespace = 'b'.repeat(32)
  const endpoints = []
  const data = await readCloudUsage({account, token, days: 2, last: day, fetcher: async (url, init) => {
    endpoints.push(url)
    assert.equal(new URL(url).origin, 'https://api.cloudflare.com')
    assert.equal(init.headers.Authorization, `Bearer ${token}`)
    assert.equal(init.redirect, 'error')
    if (!init.body) return Response.json({success: true, result: [
      {class: 'CloudUsage', script: 'foreverlink-staging', id: 'c'.repeat(32)},
      {class: 'CloudUsage', script: 'foreverlink-cloud', id: namespace},
    ]})
    const {queries, durable_object_name: name, jurisdiction} = JSON.parse(init.body)
    assert.equal(name, 'usage')
    assert.equal(jurisdiction, 'none')
    assert.equal(queries.length, 4)
    assert.ok(queries.every(({sql}) => sql.startsWith('SELECT ')))
    assert.deepEqual(queries[0].params, [day - 1, day])
    assert.doesNotMatch(queries.map(({sql}) => sql).join('\n'), /account_hash/)
    return Response.json({success: true, result: {results: [
      {columns: ['day', 'tool', 'view', 'outcome', 'bucket', 'calls'], rows: [
        [day, 'character', 'detail', 'ok', 10, 12], [day, 'character', 'detail', 'ok', 25, 5],
        [day, 'character', 'detail', '-32602', 50, 2], [day, 'combat', 'group', 'timeout', 5000, 1],
      ]},
      {columns: ['day', 'accounts'], rows: [[day, 3]]},
      {columns: ['timestamp', 'kind', 'tool', 'view', 'message'], rows: [['2026-12-12T01:00:00Z', 'missing_data', 'character', 'detail', report.message]]},
      {columns: ['day', 'client', 'calls'], rows: [[day, 'chatgpt', 15], [day, 'claude', 4], [day, 'cursor', 1]]},
    ]}})
  }})
  assert.equal(new URL(endpoints[1]).pathname.split('/').at(-3), namespace)
  assert.equal(formatReport(data), `ForeverLink Cloud usage (UTC)

2026-12-11  0 distinct accounts  0 calls  0.0% errors  p50 —  p95 —  p99 —
2026-12-12  3 distinct accounts  20 calls  15.0% errors  p50 ≤10 ms  p95 ≤50 ms  p99 ≤5000 ms
  character/detail: 19
  combat/group: 1

Calls by AI client
  chatgpt: 15
  claude: 4
  cursor: 1

Top error outcomes
  -32602: 2
  timeout: 1

Latest feedback
  2026-12-12T01:00:00Z  missing_data  character/detail  The requested section was unavailable.`)
})

test('metrics add less than 2 ms locally, including result sizing and scheduling a stalled sink', async () => {
  const params = {view: 'detail'}
  const message = request('character', params)
  const fixture = {content: [{type: 'text', text: '测'.repeat(16_000)}]}
  const env = {LIVE: {idFromName: value => value, get: () => ({callTool: () => fixture})}}
  const never = new Promise(() => {})
  const run = async measure => {
    const start = performance.now()
    const metric = measure ? startMetric('character', params, 'other', () => never) : undefined
    const response = await dispatchMcp(message, 'https://fixture.example', env, undefined, undefined, {metric})
    assert.equal(response.status, 200)
    return performance.now() - start
  }
  const overhead = []
  for (let i = 0; i < 300; i++) {
    const baseline = await run(false)
    const tracked = await run(true)
    if (i >= 50) overhead.push(tracked - baseline)
  }
  overhead.sort((a, b) => a - b)
  const p95 = overhead[Math.ceil(overhead.length * 0.95) - 1]
  console.log(`Metrics overhead p95 ${p95.toFixed(3)} ms (250 paired calls, 48 KB synthetic results).`)
  assert.ok(p95 < 2)
})
