import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import snapshotWorker, { feedbackRelay, handleMcp } from './worker.mjs'
import {iconPath, iconResponse} from './icons.mjs'
export { LiveState } from './live-do.mjs'
import {REFERENCE_OBJECT} from './reference-prices.mjs'

const readScope = 'mcp:read'
const chatgptRedirect = 'https://chatgpt.com/connector_platform_oauth_redirect'
const pageHeaders = (redirectOrigin, styleHash) => ({
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': `default-src 'none'; img-src 'self'; style-src 'sha256-${styleHash}'; form-action 'self' ${redirectOrigin}; frame-ancestors 'none'; base-uri 'none'`,
  'Referrer-Policy': 'same-origin',
})

const consentStyles = `
  :root {
    color-scheme: light dark;
    --background: #f3f5fa;
    --surface: #fff;
    --text: #14213a;
    --muted: #47566f;
    --border: #d5dbea;
    --subtle: #edf2fa;
    --accent: #254cba;
    --button-text: #fff;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --background: #101623;
      --surface: #181f2f;
      --text: #ebf0fb;
      --muted: #bac6dd;
      --border: #3b4760;
      --subtle: #222d44;
      --accent: #adc0ff;
      --button-text: #102358;
    }
  }
  *, *::before, *::after { box-sizing: border-box; }
  body {
    margin: 0;
    min-height: 100vh;
    display: grid;
    place-items: center;
    padding: clamp(1rem, 5vw, 3rem);
    font: 1rem/1.55 system-ui, sans-serif;
    color: var(--text);
    background: var(--background);
  }
  main {
    width: min(100%, 36rem);
    padding: clamp(1.25rem, 5vw, 2.5rem);
    border: 1px solid var(--border);
    border-radius: 1rem;
    background: var(--surface);
  }
  h1 { margin: 0; font-size: clamp(1.55rem, 5vw, 2rem); line-height: 1.15; }
  p { margin: .75rem 0; }
  .host { margin: .75rem 0 1.5rem; font-size: 1.1rem; }
  code { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
  dl { margin: 1.25rem 0; padding: .75rem 1rem; border-radius: .625rem; background: var(--subtle); }
  dl div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: .15rem 1rem; padding: .25rem 0; }
  dt, .hint { color: var(--muted); }
  dd { margin: 0; font-weight: 600; min-width: 0; }
  label { display: block; margin-top: 1.4rem; font-weight: 650; }
  .hint { margin: .25rem 0 .6rem; font-size: .9rem; }
  input, button { min-height: 2.75rem; border-radius: .45rem; font: inherit; }
  input {
    width: 100%;
    padding: .55rem .75rem;
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
  }
  .actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .6rem; margin-top: 1.5rem; }
  button { border: 1px solid var(--border); padding: .45rem 1.2rem; color: var(--text); background: var(--surface); cursor: pointer; }
  .allow { border-color: var(--accent); background: var(--accent); color: var(--button-text); font-weight: 650; }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
`

const escapeHtml = value => value.replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char])

async function consentPage(workerHost, redirect) {
  const bytes = new TextEncoder().encode(consentStyles)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const styleHash = btoa(String.fromCharCode(...new Uint8Array(digest)))
  return new Response(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Allow access to ForeverLink</title>
  <link rel="icon" href="/favicon.png" type="image/png">
  <style>${consentStyles}</style>
</head>
<body>
  <main>
    <h1>Connect ChatGPT to ForeverLink</h1>
    <p class="host"><code>${escapeHtml(workerHost)}</code></p>
    <p>Check that this is your Worker before entering your key.</p>
    <dl>
      <div><dt>Requesting client</dt><dd>ChatGPT</dd></div>
      <div><dt>Redirect host</dt><dd><code>${escapeHtml(redirect.host)}</code></dd></div>
    </dl>
    <p><strong>Read-only access</strong> to your own character’s saved and live data. Nothing can be changed in game.</p>
    <form id="cancel-request" method="post"></form>
    <form method="post">
      <label for="owner">Owner access key</label>
      <p class="hint" id="owner-location">Find <code>owner_token</code> in your private <code>forever.config.json</code>.</p>
      <input id="owner" name="owner" type="password" autocomplete="current-password" aria-describedby="owner-location" required maxlength="256">
      <div class="actions">
        <button type="submit" form="cancel-request" name="decision" value="cancel">Cancel</button>
        <button type="submit" class="allow">Allow</button>
      </div>
    </form>
  </main>
</body>
</html>`, {headers: pageHeaders(redirect.origin, styleHash)})
}

async function ownerMatches(input, secret) {
  if (typeof input !== 'string' || typeof secret !== 'string' || secret.length < 32 || input.length > 256) return false
  const bytes = new TextEncoder()
  const [left, right] = await Promise.all([input, secret].map(value => crypto.subtle.digest('SHA-256', bytes.encode(value))))
  return crypto.subtle.timingSafeEqual(left, right)
}

function authorize(allowedRedirect, redirect) {
  return { async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname !== '/authorize') return new Response(null, {status: 404})
    if (request.method !== 'GET' && request.method !== 'POST') return new Response(null, {status: 405})
    const service = env.OAUTH_PROVIDER
    let flow
    try {
      flow = await service.parseAuthRequest(request)
    } catch {
      return new Response('Invalid authorization request', {status: 400})
    }
    if (flow.redirectUri !== allowedRedirect || flow.codeChallengeMethod !== 'S256' || !flow.codeChallenge || flow.responseType !== 'code') {
      return new Response('Invalid authorization parameters', {status: 400})
    }
    if (request.method === 'GET') return consentPage(url.host, redirect)
    if (request.headers.get('Origin') !== url.origin) return new Response(null, {status: 403})
    let form
    try {
      form = await request.formData()
    } catch {
      return new Response(null, {status: 400})
    }
    if (form.get('decision') === 'cancel') {
      const denied = new URL(allowedRedirect)
      denied.searchParams.set('error', 'access_denied')
      if (flow.state) denied.searchParams.set('state', flow.state)
      if (flow.issuer) denied.searchParams.set('iss', flow.issuer)
      return new Response(null, {status: 302, headers: {Location: denied.href, 'Cache-Control': 'no-store'}})
    }
    if (!await ownerMatches(form.get('owner'), env.OWNER_TOKEN) || env.OWNER_TOKEN === env.WRITE_TOKEN || env.OWNER_TOKEN === env.READ_TOKEN) {
      return new Response('Access denied', {status: 403, headers: {'Cache-Control': 'no-store'}})
    }
    const {redirectTo} = await service.completeAuthorization({
      request: flow, userId: env.OAUTH_OWNER_ID || 'owner', metadata: {}, scope: [readScope], props: {},
    })
    return new Response(null, {status: 302, headers: {Location: redirectTo, 'Cache-Control': 'no-store'}})
  }}
}

export default {
  scheduled(_event, env, ctx) {
    if (!env.LIVE) return
    ctx.waitUntil(Promise.all(['US', 'EU'].map(region =>
      env.LIVE.get(env.LIVE.idFromName('official-news-' + region)).refreshOfficialNews(region))))
    // At most one download per region per day; the object skips the job until then.
    ctx.waitUntil(env.LIVE.get(env.LIVE.idFromName(REFERENCE_OBJECT)).refreshReferencePrices().catch(() => {}))
  },

  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.origin !== env.OAUTH_ORIGIN) return new Response(null, {status: 404})
    const icon = iconResponse(request.method, url.pathname)
    if (icon) return icon
    if (url.pathname === '/snapshot' || url.pathname === '/live' || url.pathname === '/live/market' || url.pathname === '/questdb' || url.pathname === feedbackRelay) return snapshotWorker.fetch(request, env, ctx)
    if (url.pathname === '/mcp' && env.READ_TOKEN?.length >= 32 && request.headers.get('Authorization') === 'Bearer ' + env.READ_TOKEN) {
      return snapshotWorker.fetch(request, env, ctx)
    }
    const redirectUri = env.CHATGPT_REDIRECT_URI || chatgptRedirect
    let redirect
    try { redirect = new URL(redirectUri) } catch { return new Response(null, {status: 503}) }
    if (redirect.protocol !== 'https:' || redirect.username || redirect.password || redirect.hash) {
      return new Response(null, {status: 503})
    }
    const provider = new OAuthProvider({
      apiRoute: '/mcp',
      apiHandler: {fetch: (req, bindings, context) => context.auth?.scope.includes(readScope)
        ? handleMcp(req, bindings, undefined, context)
        : new Response(null, {status: 403})},
      defaultHandler: authorize(redirectUri, redirect),
      authorizeEndpoint: '/authorize',
      tokenEndpoint: '/token',
      clientRegistrationEndpoint: '/register',
      clientRegistrationCallback: ({clientMetadata}) => {
        const uris = clientMetadata.redirect_uris
        if (!Array.isArray(uris) || uris.length !== 1 || uris[0] !== redirectUri) return {code: 'invalid_redirect_uri'}
      },
      accessTokenTTL: 3600,
      refreshTokenTTL: 30 * 86400,
      clientRegistrationTTL: 365 * 86400,
      scopesSupported: [readScope],
      requiredScopes: [readScope],
      resourceMetadata: {
        resource: env.OAUTH_ORIGIN + '/mcp',
        authorization_servers: [env.OAUTH_ORIGIN],
        bearer_methods_supported: ['header'],
      },
    })
    const response = await provider.fetch(request, env, ctx)
    if (request.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server' && response.ok) {
      const metadata = await response.json()
      return Response.json({...metadata, logo_uri: url.origin + iconPath}, {headers: response.headers})
    }
    return response
  }
}
