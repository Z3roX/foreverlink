import {parseArgs, stripVTControlCharacters} from 'node:util'
import {pathToFileURL} from 'node:url'
import {cloudName} from './deploy.mjs'
import {dayMs, latencyBuckets, usageClass, usageDays, usageObject, utcDay} from './usage-metrics.mjs'

function percentile(buckets, total, fraction) {
  if (!total) return null
  let rank = Math.ceil(total * fraction)
  for (const bucket of [...latencyBuckets, -1]) {
    rank -= buckets.get(bucket) ?? 0
    if (rank <= 0) return bucket
  }
  return null
}

export function aggregateReport(metrics, accounts, feedback, first, last, clients = []) {
  const daily = new Map()
  for (let day = first; day <= last; day++) daily.set(day, {day, accounts: 0, calls: 0, errors: 0, toolViews: new Map(), buckets: new Map()})
  for (const {day, accounts: count} of accounts) {
    if (daily.has(day)) daily.get(day).accounts = count
  }
  const outcomes = new Map()
  for (const {day, tool, view, outcome, bucket, calls} of metrics) {
    const total = daily.get(day)
    if (!total) continue
    const toolView = view === '-' ? tool : `${tool}/${view}`
    total.calls += calls
    total.toolViews.set(toolView, (total.toolViews.get(toolView) ?? 0) + calls)
    total.buckets.set(bucket, (total.buckets.get(bucket) ?? 0) + calls)
    if (outcome !== 'ok') {
      total.errors += calls
      outcomes.set(outcome, (outcomes.get(outcome) ?? 0) + calls)
    }
  }
  const ranked = counts => [...counts].sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
  return {daily: [...daily.values()].map(({buckets, toolViews, ...row}) => ({...row, toolViews: ranked(toolViews),
    p50: percentile(buckets, row.calls, 0.5), p95: percentile(buckets, row.calls, 0.95), p99: percentile(buckets, row.calls, 0.99)})),
  outcomes: ranked(outcomes).slice(0, 5), feedback, clients: clientTotals(clients, first, last)}
}

// Calls per AI client family over the period, from the coarse family recorded with each call.
function clientTotals(rows, first, last) {
  const totals = new Map()
  for (const {day, client, calls} of rows) {
    if (day < first || day > last) continue
    const name = client || 'other'
    totals.set(name, (totals.get(name) ?? 0) + calls)
  }
  return [...totals].sort(([a, n], [b, m]) => m - n || a.localeCompare(b))
}

const date = day => new Date(day * dayMs).toISOString().slice(0, 10)
const duration = bucket => bucket === null ? '—' : bucket === -1 ? '>30000 ms' : `≤${bucket} ms`
const plain = value => stripVTControlCharacters(String(value ?? '')).replace(/[\p{Cc}\p{Cf}]/gu, ' ')

export function formatReport({daily, outcomes, feedback, clients = []}) {
  const lines = ['ForeverLink Cloud usage (UTC)', '']
  for (const {day, accounts, calls, errors, p50, p95, p99, toolViews} of daily) {
    const rate = calls ? `${(100 * errors / calls).toFixed(1)}%` : '0.0%'
    lines.push(`${date(day)}  ${accounts} distinct accounts  ${calls} calls  ${rate} errors  p50 ${duration(p50)}  p95 ${duration(p95)}  p99 ${duration(p99)}`)
    for (const [toolView, count] of toolViews) lines.push(`  ${toolView}: ${count}`)
  }
  lines.push('', 'Calls by AI client', ...(clients.length ? clients.map(([client, count]) => `  ${plain(client)}: ${count}`) : ['  None']))
  lines.push('', 'Top error outcomes', ...(outcomes.length ? outcomes.map(([outcome, count]) => `  ${outcome}: ${count}`) : ['  None']),
    '', 'Latest feedback')
  for (const {timestamp, kind, tool, view, message} of feedback) {
    lines.push(`  ${plain(timestamp)}  ${plain(kind)}  ${plain(tool ?? '-')}${view ? `/${plain(view)}` : ''}  ${plain(message)}`)
  }
  if (!feedback.length) lines.push('  None')
  return lines.join('\n')
}

class UsageError extends Error {}

export async function readCloudUsage({account, token, days, last = utcDay(), fetcher = fetch}) {
  const target = `https://api.cloudflare.com/client/v4/accounts/${account}/workers/durable_objects/namespaces`
  const headers = {Authorization: `Bearer ${token}`, 'Content-Type': 'application/json'}
  async function request(suffix, body) {
    const response = await fetcher(target + suffix, {headers, redirect: 'error', signal: AbortSignal.timeout(20_000),
      ...(body ? {method: 'POST', body: JSON.stringify(body)} : {})})
    const payload = await response.json()
    if (!response.ok || !payload.success || !payload.result) throw new UsageError(`Cloudflare usage request failed (HTTP ${response.status}). Check the account and Workers token permissions.`)
    return payload
  }
  let namespace
  for (let page = 1; ; page++) {
    const {result, result_info: info} = await request(`?per_page=100&page=${page}`)
    namespace = result.find(row => row.script === cloudName && row.class === usageClass)
    if (namespace || page >= (info?.total_pages ?? 1)) break
  }
  if (!/^[\da-f]{32}$/i.test(namespace?.id ?? '')) throw new UsageError('ForeverLink Cloud usage storage was not found in this Cloudflare account.')
  const first = last - days + 1
  const {result} = await request(`/${namespace.id}/query/v2`, {durable_object_name: usageObject, jurisdiction: 'none', queries: [
    {sql: `SELECT day, tool, view, outcome, bucket, SUM(calls) AS calls FROM daily_calls
      WHERE day BETWEEN ? AND ? GROUP BY day, tool, view, outcome, bucket`, params: [first, last]},
    {sql: 'SELECT day, COUNT(*) AS accounts FROM daily_accounts WHERE day BETWEEN ? AND ? GROUP BY day', params: [first, last]},
    {sql: 'SELECT timestamp, kind, tool, view, message FROM feedback WHERE timestamp >= ? ORDER BY timestamp DESC, id DESC LIMIT 50',
      params: [new Date(first * dayMs).toISOString()]},
    {sql: 'SELECT day, client, SUM(calls) AS calls FROM daily_calls WHERE day BETWEEN ? AND ? GROUP BY day, client',
      params: [first, last]},
  ]})
  if (result.error || result.results?.length !== 4) throw new UsageError('Cloudflare could not query the usage tables. Try again after the deployed Worker records its first call.')
  const [metrics, accounts, feedback, clients] = result.results.map(({columns, rows}) =>
    rows.map(row => Object.fromEntries(columns.map((column, index) => [column, row[index]]))))
  return aggregateReport(metrics, accounts, feedback, first, last, clients)
}

async function main(args, env) {
  const {values} = parseArgs({args, options: {days: {type: 'string', default: '7'}, json: {type: 'boolean', default: false}}})
  const days = Number(values.days)
  if (!/^\d+$/.test(values.days) || days < 1 || days > usageDays) throw new UsageError('Use npm run usage -- --days <1–30>.')
  const account = env.CLOUDFLARE_ACCOUNT_ID
  const token = env.CLOUDFLARE_API_TOKEN
  if (!/^[\da-f]{32}$/i.test(account ?? '') || !token) throw new UsageError('Set CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN, as for a token-authenticated Cloud deploy.')
  const report = await readCloudUsage({account, token, days})
  console.log(values.json ? JSON.stringify(report, null, 2) : formatReport(report))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.slice(2), process.env) }
  catch (error) {
    console.error(error instanceof UsageError ? error.message : 'Usage report failed. Check the command options and Cloudflare connection.')
    process.exitCode = 1
  }
}
