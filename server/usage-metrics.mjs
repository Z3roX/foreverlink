import {metricRoute} from './tool-query.mjs'

export const dayMs = 86_400_000
export const usageDays = 30
export const usageObject = 'usage'
export const usageClass = 'CloudUsage'
export const utcDay = (now = Date.now()) => Math.floor(now / dayMs)
const utf8 = new TextEncoder()
export const byteLength = value => utf8.encode(value).byteLength

export function clientFamily(name) {
  if (typeof name !== 'string') return 'other'
  if (/\b(?:chatgpt|openai)\b/i.test(name)) return 'chatgpt'
  if (/\b(?:claude|anthropic)\b/i.test(name)) return 'claude'
  // Coarse families only: the raw client name is never stored.
  if (/\bcursor\b/i.test(name)) return 'cursor'
  if (/\b(?:gemini|google)\b/i.test(name)) return 'gemini'
  if (/\b(?:mistral|le ?chat)\b/i.test(name)) return 'mistral'
  if (/\b(?:copilot|vs ?code|visual studio)\b/i.test(name)) return 'copilot'
  if (/\b(?:windsurf|codeium)\b/i.test(name)) return 'windsurf'
  if (/\bperplexity\b/i.test(name)) return 'perplexity'
  return 'other'
}

export function background(waitUntil, work) {
  const pending = Promise.resolve().then(work).catch(() => {})
  try { waitUntil?.(pending) } catch { /* The write must never affect the caller. */ }
  return pending
}

export async function accountHash(secret, account, purpose) {
  if (typeof secret !== 'string' || secret.length < 32) throw Error('Missing usage salt')
  const key = await crypto.subtle.importKey('raw', utf8.encode(secret), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign'])
  const hash = await crypto.subtle.sign('HMAC', key, utf8.encode(JSON.stringify(['foreverlink', purpose, account])))
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
}

export function startMetric(name, args, client, write, waitUntil) {
  if (!write) return undefined
  const start = performance.now()
  const day = utcDay()
  let timeout = false
  let pull
  return {
    timedOut() { timeout = true },
    pull({outcome, waitMs}) {
      pull = {outcome, waited: waitMs !== undefined, bucket: waitMs === undefined ? 0 : latencyBucket(waitMs)}
    },
    finish(outcome, resultBytes = 0) {
      const row = {day, ...metricRoute(name, args), outcome: timeout && outcome === 'ok' ? 'timeout' : outcome,
        durationMs: Math.max(0, Math.round(performance.now() - start)), resultBytes, client, ...(pull ? {pull} : {})}
      background(waitUntil, () => write(row))
    },
  }
}

export const outcomeOf = ({error, result}) => error ? String(error.code) : result?.isError ? 'tool_error' : 'ok'
export const timeoutError = error => ['TimeoutError', 'AbortError'].includes(error?.name) || error?.code === 'ETIMEDOUT'

// Fixed upper bounds in milliseconds, plus an overflow bucket.
export const latencyBuckets = [1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000]
export function latencyBucket(ms) {
  return latencyBuckets.find(bound => ms <= bound) ?? -1
}
