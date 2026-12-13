import privacy from './privacy.html'
import terms from './terms.html'
import support from './support.html'
import termsZh from './terms-zh.html'
import supportZh from './support-zh.html'
import {iconPath, iconResponse} from '../server/icons.mjs'
import {themed} from './theme.mjs'
import {mcpDenied, uploadPaused} from './account.mjs'
import {armoryName, fetchArmory, NOT_FOUND, parseArmoryName} from '../server/armory.mjs'
import {accountStub, bearer, bodyFields, clientNetwork, codeTTL, connectTTL, credential, digest, empty, fail,
  browserTTL, clientTTL, day, form, identify, InputError, json, linkTTL, liveInterval, mac, noStore, ownerProof, pairingCode, pairPage, pairTTL, pairUses, parsePair, random,
  rateLimited, redirectProvider, registrationProvider, registry, reviewAccess, reviewOnly, sameSecret, scope, uploads, verifySignature, sign, signingKeys, allowedOrigins, callbackSource} from './protocol.mjs'
export {CloudAccount} from './account.mjs'
export {LiveState} from '../server/live-do.mjs'
export {CloudRegistry} from './registry.mjs'
export {CloudUsage} from './usage.mjs'
import {clientFamily} from '../server/usage-metrics.mjs'
import {auctionCoordinator, cnAuctionCoordinator, cnAuctionsEnabled, publicAuctionsEnabled} from './public-auctions.mjs'
export {PublicAuctionMarket} from './public-auctions.mjs'

const clientMethods = ['none', 'client_secret_basic', 'client_secret_post']
const pageHeaders = {
  ...noStore, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
}
function page(html, redirect, status = 200, headers, challenge = false, scriptHash) {
  const action = redirect === 'self' ? "'self'" : redirect ? `'self' ${callbackSource(redirect)}` : "'none'"
  const widget = challenge ? ' script-src https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com;'
    : scriptHash ? ` script-src '${scriptHash}';` : ''
  return new Response(themed(html), {status, headers: {...pageHeaders, ...headers,
    'Content-Security-Policy': `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; form-action ${action}; frame-ancestors 'none'; base-uri 'none';${widget}`,
  }})
}

const uploadDenied = () => fail(401, 'invalid_upload_token', 'A valid companion upload token is required.')
const invalidCode = () => fail(400, 'invalid_grant', 'The code or refresh token is invalid or expired.')
const invalidClient = () => fail(401, 'invalid_client', 'Client authentication failed.', {'WWW-Authenticate': 'Basic realm="ForeverLink"'})

const linkCodeHash = (env, value) => mac(signingKeys(env)[0].secret, 'pair:' + value)
const pairProofs = (env, value) => Promise.all(signingKeys(env).map(({secret}) => mac(secret, 'pair:' + value)))
const ownerToken = (request, env) => identify(env, 'u', bearer(request))

const rateKey = (req, env) => mac(env.CLOUD_RATE_KEY ?? env.CLOUD_SIGNING_KEY, 'rate:' + clientNetwork(req.headers.get('CF-Connecting-IP')))
const rate = async (req, env, kind, human) => registry(env).limit(kind, await rateKey(req, env), human)
const escapeHtml = text => text.replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'})[ch])

async function signup(req, env) {
  if (env.CLOUD_SYNTHETIC_ONLY === '1' && !(env.CLOUD_STAGING_KEY?.length >= 32 &&
      sameSecret(req.headers.get('X-ForeverLink-Staging-Key'), env.CLOUD_STAGING_KEY))) return empty(403)
  const retry = await rate(req, env, 'signup')
  if (retry) return rateLimited('signup_limit', 'New accounts are paused. Try again after the indicated time. 新账号注册暂缓，请在提示的时间后重试。', retry)
  const account = random(16)
  const {value, hash} = await credential(env, 'u', account)
  if (!await accountStub(env, account).create(hash)) return fail(503, 'temporarily_unavailable', 'Try creating the account again.')
  return json(201, {account_id: account, upload_token: value, live_interval_seconds: liveInterval(env)})
}

async function pair(req, env) {
  const token = await ownerToken(req, env)
  if (!token) return uploadDenied()
  const codes = Array.from({length: 3}, pairingCode)
  const hashes = await Promise.all(codes.map(code => linkCodeHash(env, code)))
  const result = await accountStub(env, token.account).pair(token.hash, hashes)
  if (result.denied) return uploadDenied()
  if (result.retry) return rateLimited('pairing_limit', 'Too many pairing codes. Try again later.', result.retry)
  return json(201, {pairing_code: codes[result.index], pairing_id: result.id, expires_in: pairTTL / 1000,
    uses_left: result.uses, active_connections: result.connections})
}

// Lets the companion keep showing its current code while that code still works.
async function pairStatus(req, env) {
  const token = await ownerToken(req, env)
  if (!token) return uploadDenied()
  const result = await accountStub(env, token.account).pairStatus(token.hash)
  if (result.expired) return fail(410, 'account_expired', 'This account has expired. Set up a new account to continue.')
  if (result.denied) return uploadDenied()
  return json(200, {pairing_id: result.id, uses_left: result.uses,
    expires_in: result.expires ? Math.max(0, Math.floor((result.expires - Date.now()) / 1000)) : 0,
    active_connections: result.connections})
}

// A browser linked to an account connects with one click and no code. The companion asks for a one-time link URL
// and opens it in the player's browser, which then keeps a signed cookie for this origin. A link only routes this
// browser's own consent pages to the account; the player still chooses Allow on each one.
const linkCookie = '__Host-flk_link'
const browserMessage = (origin, account, id) => JSON.stringify(['browser', origin, account, id])
const offerMessage = (origin, account, nonce, expires) => JSON.stringify(['link', origin, account, nonce, expires])
async function browserCookie(env, origin, account, id) {
  const value = `${account}.${id}.${await sign(env, browserMessage(origin, account, id))}`
  return `${linkCookie}=${value}; Path=/; Max-Age=${browserTTL / 1000}; Secure; HttpOnly; SameSite=Lax`
}
const clearBrowser = `${linkCookie}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`

async function browserLink(req, env, url) {
  const raw = (req.headers.get('Cookie') ?? '').split(/;\s*/).find(part => part.startsWith(linkCookie + '='))
  const match = /^([\w-]{22})\.([\w-]{22})\.((?:[\w-]{1,24}\.)?[\w-]{43})$/.exec(raw?.slice(linkCookie.length + 1) ?? '')
  if (!match || !await verifySignature(env, browserMessage(url.origin, match[1], match[2]), match[3])) return null
  const details = await accountStub(env, match[1]).linkDetails(match[2])
  return details && {account: match[1], id: match[2], ...details}
}

async function linkOffer(req, env, url) {
  const token = await ownerToken(req, env)
  if (!token) return uploadDenied()
  const nonce = random(16)
  const expires = Date.now() + linkTTL
  const result = await accountStub(env, token.account).linkOffer(token.hash, nonce, expires)
  if (result === 'denied') return uploadDenied()
  if (result === 'limit') return rateLimited('link_limit', 'Too many open browser links. Try again later.', linkTTL / 1000)
  const signature = await sign(env, offerMessage(url.origin, token.account, nonce, expires))
  return json(201, {link_url: `${url.origin}/link?t=${token.account}.${nonce}.${expires}.${signature}`, expires_in: linkTTL / 1000})
}

async function browserLinkPage(req, env, url) {
  const lang = language(req)
  const post = req.method === 'POST'
  if (post && req.headers.get('Origin') !== url.origin) return empty(403)
  const fields = post ? await form(req) : null
  const ticket = post ? fields.t : url.searchParams.get('t')
  const match = /^([\w-]{22})\.([\w-]{22})\.(\d{13})\.((?:[\w-]{1,24}\.)?[\w-]{43})$/.exec(ticket ?? '')
  const valid = match && Number(match[3]) > Date.now() &&
    await verifySignature(env, offerMessage(url.origin, match[1], match[2], Number(match[3])), match[4])
  if (!valid) return linkPage(lang, {status: 403})
  const [, account, nonce] = match
  const stub = accountStub(env, account)
  const current = await browserLink(req, env, url)
  const previous = current?.account === account ? null : current
  if (!post || (previous?.id ?? '') !== (fields.previous ?? '')) {
    const result = await stub.linkOfferDetails(nonce)
    if (!result) return linkPage(lang, {status: 403})
    return linkPage(lang, {...result, ticket, previous, origin: url.origin})
  }
  const id = random(16)
  const result = await stub.redeemLink(nonce, id)
  if (!result) return linkPage(lang, {status: 403})
  return linkPage(lang, {...result, headers: {'Set-Cookie': await browserCookie(env, url.origin, account, id)}})
}

function linkPage(lang, {label, saved, ticket, previous, origin, status = 200, headers}) {
  const t = strings[lang] ?? strings.en
  const character = label ? t.character(escapeHtml(label)) : saved ? t.saveReceived : t.waitingForSave
  const [title, body] = ticket ? [t.confirmLinkTitle, character]
    : status === 200 ? [t.linkedTitle, t.linkedBody] : [t.expiredTitle, t.expiredBody]
  const confirmation = ticket ? `
  ${previous ? alert(t.replaceLink(previous.label && escapeHtml(previous.label))) : ''}
  <form method="post" action="/link">
    <input type="hidden" name="t" value="${ticket}">
    ${previous ? `<input type="hidden" name="previous" value="${previous.id}">` : ''}
    <div class="actions"><button class="primary" type="submit">${t.confirmLink}</button></div>
  </form>
  <details>
    <summary>${t.copyLink}</summary>
    <label for="copy-browser-link">${t.copyLinkHint}</label>
    <input id="copy-browser-link" readonly value="${escapeHtml(origin + '/link?t=' + encodeURIComponent(ticket))}">
  </details>` : ''
  return page(`<!doctype html>
<html lang="${t.lang}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<link rel="icon" href="/favicon.png" type="image/png">
<main class="consent">
  <h1>${title}</h1>
  <p>${body}</p>
  ${!ticket && status === 200 && label ? `<p>${character}</p>` : ''}
  ${confirmation}
</main></html>`, ticket ? 'self' : undefined, status, {...headers, 'Content-Language': t.lang, Vary: 'Accept-Language',
    ...(ticket ? {'Referrer-Policy': 'strict-origin'} : {})})
}

async function rotate(req, env) {
  const token = await ownerToken(req, env)
  if (!token) return uploadDenied()
  const id = req.headers.get('Idempotency-Key')
  if (id !== null && !/^[A-Za-z0-9_-]{22,96}$/.test(id)) return fail(400, 'invalid_request', 'Invalid rotation request identifier.')
  const revoke = new URL(req.url).searchParams.getAll('revoke_connections')
  if (revoke.length > 1 || (revoke.length && !['true', 'false'].includes(revoke[0]))) throw new InputError(400)
  const revokeConnections = revoke[0] === 'true'
  const key = id && await digest(id)
  const next = await credential(env, 'u', token.account, '-', key ? token.hash + ':' + key : undefined)
  const changed = await accountStub(env, token.account).rotate(token.hash, next.hash, key, revokeConnections)
  return changed ? json(200, {upload_token: next.value}) : uploadDenied()
}

async function revokeConnections(req, env) {
  const token = await ownerToken(req, env)
  return token && await accountStub(env, token.account).revokeConnections(token.hash) ? empty(204) : uploadDenied()
}

async function remove(req, env) {
  const signed = await ownerToken(req, env)
  const token = signed ?? (env.CLOUD_OWNER_RECOVERY === '1' ? await ownerProof(bearer(req)) : null)
  if (!token) return uploadDenied()
  // A valid signed token for a previously deleted account makes retrying deletion safe.
  const result = await accountStub(env, token.account).remove(token.hash)
  return result === 'denied' || (!signed && result === 'missing') ? uploadDenied() : empty(204)
}

async function recoverOwner(req, env) {
  const proof = await ownerProof(bearer(req))
  if (!proof) return uploadDenied()
  const next = await credential(env, 'u', proof.account, '-', 'recover:' + proof.hash)
  if (!await accountStub(env, proof.account).recover(proof.hash, next.hash)) return uploadDenied()
  return json(200, {upload_token: next.value})
}

async function register(req, env, url) {
  const retry = await rate(req, env, 'register')
  if (retry) return rateLimited('registration_limit', 'Too many registrations. Try again later.', retry)
  const data = await bodyFields(req, 'application/json')
  const redirectUris = data.redirect_uris
  if (!registrationProvider(redirectUris)) {
    return fail(400, 'invalid_redirect_uri',
      'Register up to six callbacks for one supported provider (ChatGPT, Claude, Gemini, Grok, Perplexity, Le Chat, Meta AI, Cursor, VS Code, Glama, WorkBuddy, CodeBuddy) or loopback addresses. Loopback addresses can accompany a provider other than Glama.')
  }
  const method = data.token_endpoint_auth_method ?? 'client_secret_basic'
  if (!clientMethods.includes(method) || (data.grant_types !== undefined &&
    (!Array.isArray(data.grant_types) || !data.grant_types.includes('authorization_code') ||
      data.grant_types.some(grant => !['authorization_code', 'refresh_token'].includes(grant)))) ||
    (data.response_types !== undefined && (!Array.isArray(data.response_types) ||
      data.response_types.length !== 1 || data.response_types[0] !== 'code'))) {
    return fail(400, 'invalid_client_metadata', 'Use authorization code with PKCE and a supported client authentication method.')
  }
  const clientId = random(16)
  const secret = method === 'none' ? null : random()
  await registry(env).register(clientId, {redirectUris, method, secret: secret && await digest(secret),
    origin: url.origin})
  return json(201, {client_id: clientId, client_id_issued_at: Math.floor(Date.now() / 1000),
    ...(secret ? {client_secret: secret, client_secret_expires_at: 0} : {}),
    redirect_uris: redirectUris, token_endpoint_auth_method: method,
    grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], scope})
}

// Clients and grants belong to the origin that issued them. Records from before multi-origin support have none.
const sameIssuer = (record, url) => record.origin === undefined || record.origin === url.origin

// Older client records contain a single redirect string.
const registeredRedirect = (client, redirect) => typeof redirect === 'string' &&
  (client?.redirectUris?.includes(redirect) ?? client?.redirect === redirect)

const validId = value => typeof value === 'string' && /^[\w-]{22}$/.test(value)

const alert = message => message ? `<p class="alert" role="alert">${message}</p>` : ''

// Choose the highest-ranked supported browser language. Header order breaks ties.
function language(req) {
  const preferences = (req.headers.get('Accept-Language') ?? '').slice(0, 512).split(',')
    .map(value => value.trim().match(/^(en|zh)(?:-[a-z0-9]{1,8})*(?:\s*;\s*q=(0(?:\.\d{1,3})?|1(?:\.0{1,3})?))?$/i))
    .filter(match => match && Number(match[2] ?? 1) > 0)
    .sort((left, right) => Number(right[2] ?? 1) - Number(left[2] ?? 1))
  return preferences[0]?.[1].toLowerCase() ?? 'en'
}
const strings = {
  en: {
    lang: 'en', provider: name => name,
    title: provider => ['Connect ForeverLink', `to ${provider}`],
    dest: host => `After you allow access, you’ll return to <strong class="pill">${host}</strong>`,
    scope: provider => `Allow ${provider} to read your WoW Forever character’s gear, bags, quests, professions, auctions and game activity.`,
    safe: 'It can’t change your character or play the game.',
    character: label => `Character: <strong>${label}</strong>`,
    expires: minutes => `Code works for ${minutes} more minute${minutes === 1 ? '' : 's'}.`,
    code: 'Pairing code',
    approveHere: 'Approve on this computer',
    approveHint: 'Opens ForeverLink on this computer. Install it first from <a href="https://wowforeverlink.com">wowforeverlink.com</a>.',
    pairFallback: 'Approval didn’t work, or your AI is on another device? On your WoW computer, open <strong>ForeverLink Pairing</strong>, click Get pairing code and paste it here.',
    hint: `On the computer where you play, open <strong>ForeverLink Pairing</strong> from its desktop shortcut and copy the code. One code connects up to ${pairUses} apps for ${pairTTL / 60_000} minutes.`,
    allow: 'Allow read access', next: 'Continue', cancel: 'Cancel',
    armory: 'No addon? Use your Armory character', region: 'Region',
    armoryLevel: (level, job) => [`level ${level}`, job].filter(Boolean).join(' '),
    saveReceived: 'Your first save has been received.', waitingForSave: 'Waiting for your first save.', other: 'Use a different character', unlink: 'Unlink this browser',
    confirmLinkTitle: 'Link this browser',
    replaceLink: label => `Confirm to switch this browser from ${label ? `<strong>${label}</strong>` : 'the previous account'}. Their uploads and existing assistant access stay in place.`,
    confirmLink: 'Confirm link',
    copyLink: 'AI in a different web browser? Copy link',
    copyLinkHint: 'Copy this link before confirming and open it in that browser.',
    linkedTitle: 'This browser is linked',
    linkedBody: 'Go back to your AI app and click Connect.',
    expiredTitle: 'This link has expired',
    expiredBody: 'Start a new connection in your AI app. If you need a pairing code, open ForeverLink Pairing on the computer where you play.',
    signInExpired: ['This sign-in expired', 'Go back to your AI app and click Connect again.'],
    signInLimited: ['Too many tries', 'Wait a minute, then click Connect again in your AI app.'],
    signInConnections: ['This account already has 16 connected apps', 'Remove ForeverLink from an app you no longer use, then try again.'],
    signInUnavailable: ['ForeverLink is temporarily unavailable', 'Try again later from your AI app.'],
    messages: {},
  },
  zh: {
    lang: 'zh-CN', provider: name => name === 'a desktop app' ? '桌面应用' : name,
    title: provider => ['将 ForeverLink', `连接到 ${provider}`],
    dest: host => `允许后会返回 <strong class="pill">${host}</strong>`,
    scope: provider => `允许 ${provider} 读取你的《魔兽世界：无限》角色的装备、背包、任务、专业、拍卖和游戏动态。`,
    safe: '它不能修改你的角色，也不能代你玩游戏。',
    character: label => `角色：<strong>${label}</strong>`, expires: minutes => `配对码还能用 ${minutes} 分钟。`,
    code: '配对码',
    approveHere: '在这台电脑上批准',
    approveHint: '会打开这台电脑上的 ForeverLink 客户端，需要先从 <a href="https://wowforeverlink.com/zh">wowforeverlink.com</a> 安装。',
    pairFallback: '批准没成功，或 AI 在另一台设备上？在玩游戏的电脑上打开桌面上的 <strong>ForeverLink Pairing</strong>，点「获取配对码」，粘贴到这里。',
    hint: `在你玩游戏的电脑上，从桌面快捷方式打开 <strong>ForeverLink Pairing</strong>，复制配对码。一个配对码 ${pairTTL / 60_000} 分钟内最多可连接 ${pairUses} 个应用。`,
    allow: '允许读取', next: '继续', cancel: '取消',
    armory: '没装插件？使用英雄榜角色', region: '地区',
    armoryLevel: (level, job, separator = ' ') => {
      const classes = new Map([
        ['Warrior', '战士'], ['Paladin', '圣骑士'], ['Hunter', '猎人'], ['Rogue', '潜行者'],
        ['Priest', '牧师'], ['Shaman', '萨满祭司'], ['Mage', '法师'], ['Warlock', '术士'], ['Druid', '德鲁伊'],
        ['Death Knight', '死亡骑士'], ['Monk', '武僧'], ['Demon Hunter', '恶魔猎手'], ['Evoker', '唤魔师'],
      ])
      return [`${level} 级`, classes.get(job) ?? job].filter(Boolean).join(separator)
    },
    saveReceived: '已收到你的首次存档。',
    waitingForSave: '正在等待首次保存。', other: '使用其他角色', unlink: '取消关联此浏览器',
    confirmLinkTitle: '关联此浏览器',
    replaceLink: label => `确认后，此浏览器将切换到新角色，${label ? `<strong>${label}</strong>` : '原账号'}的存档和现有 AI 授权会保留。`,
    confirmLink: '确认关联',
    copyLink: 'AI 在另一个浏览器的网页里？复制链接',
    copyLinkHint: '请在确认前复制链接，并在那个浏览器中打开。豆包、千问办公、Kimi 工作电脑版不用这一步。',
    linkedTitle: '此浏览器已关联',
    linkedBody: '请回到 AI 应用点「连接」。',
    expiredTitle: '链接已过期',
    expiredBody: '请在 AI 应用里重新发起连接。如果需要配对码，请在玩游戏的电脑上打开 ForeverLink Pairing。',
    signInExpired: ['授权已过期', '请回到 AI 应用，重新点「连接」。'],
    signInLimited: ['尝试次数过多', '请等一分钟，再回 AI 应用重新点「连接」。'],
    signInConnections: ['这个账号已连接 16 个应用', '请先在不用的应用里移除 ForeverLink，再重试。'],
    signInUnavailable: ['ForeverLink 暂时无法使用', '请稍后回到 AI 应用重试。'],
    messages: {
      'This browser is no longer linked. Use a pairing code.': '此浏览器已不再关联。请使用配对码。',
      'That code is invalid or expired. Open ForeverLink Pairing for a new code.': '配对码无效或已过期。请打开 ForeverLink Pairing 获取新的配对码。',
      'That code has expired or used all its connections. Open ForeverLink Pairing for a new code.': '配对码已过期或连接次数已用完。请打开 ForeverLink Pairing 获取新的配对码。',
      'Complete the browser verification, then try again.': '请完成浏览器验证后重试。',
      'New Armory enrollment is temporarily limited. Try again after the indicated time.': '英雄榜新账号注册暂缓，请在提示的时间后重试。',
      'Too many lookups. Try again in a minute.': '查询次数过多，请一分钟后再试。',
      'Enter the character’s name and surname, like Name Surname.': '请输入角色的名字和姓氏，例如 Name Surname。',
      [NOT_FOUND + ' Check the spelling and region.']: '英雄榜只显示 10 级以上并已下线的角色。请检查拼写和地区。',
      'The Armory could not be reached. Try again in a few minutes.': '暂时无法访问英雄榜，请几分钟后再试。',
      'Try again in a few minutes.': '请几分钟后再试。',
      'That confirmation has expired. Enter the character again.': '确认已过期，请重新输入角色。',
      'Too many new accounts. Try again later.': '新账号过多，请稍后再试。',
    },
  },
}
const invalidPairMessage = 'That code is invalid or expired. Open ForeverLink Pairing for a new code.'
const usedPairMessage = 'That code has expired or used all its connections. Open ForeverLink Pairing for a new code.'

// With an entry, the form repeats what was typed and holds the message, so the focus lands beside it.
function armoryForm(t, entry, message, challenge) {
  const region = entry?.region === 'eu' ? 'eu' : 'us'
  const value = typeof entry?.armory === 'string' ? ` value="${escapeHtml(entry.armory.slice(0, 80))}"` : ''
  return `<form class="decide armory" method="post">
    <h2 id="armory-title">${t.armory}</h2>
    ${entry ? alert(message) : ''}
    <input class="name" name="armory" type="text" required${entry ? ' autofocus' : ''}${value} aria-labelledby="armory-title" placeholder="Name Surname" autocomplete="off" autocapitalize="words" autocorrect="off" spellcheck="false" maxlength="49" enterkeyhint="go">
    <div class="region" role="radiogroup" aria-label="${t.region}">
      <label><input type="radio" name="region" value="us"${region === 'us' ? ' checked' : ''}><span>US</span></label>
      <label><input type="radio" name="region" value="eu"${region === 'eu' ? ' checked' : ''}><span>EU</span></label>
    </div>
    ${challenge ? `<div class="cf-turnstile" data-sitekey="${challenge}" data-action="armory" data-language="${t.lang}"></div>` : ''}
    <div class="actions"><button class="quiet" type="submit">${t.next}</button></div>
  </form>`
}

function codeFields(t, entry, autofocus, fallback = false) {
  const label = fallback ? `<p class="hint" id="pair-hint" style="margin-bottom:8px">${t.pairFallback}</p>`
    : `<label for="pair">${t.code}</label>`
  const description = fallback ? '' : `
    <p class="hint" id="pair-hint">${t.hint}</p>`
  return `${label}
    <input class="code" id="pair" name="pair" type="text" required${entry || !autofocus ? '' : ' autofocus'} autocomplete="one-time-code" inputmode="text" enterkeyhint="go" autocapitalize="characters" autocorrect="off" maxlength="8" minlength="8" spellcheck="false"${fallback ? ` aria-label="${t.code}"` : ''} aria-describedby="pair-hint">${description}`
}

const connectHeading = phrases => phrases.map(phrase => `<span class="heading-phrase">${escapeHtml(phrase)}</span>`).join(' ')

function consent(lang, redirect, providerName, message = '', status = 200, headers, confirmation, entry, linked, challenge, local) {
  const t = strings[lang] ?? strings.en
  // A linked browser sees its character and one Allow button. Codes and the Armory stay one click away.
  if (linked && !confirmation && !entry) {
    confirmation = {...linked, ticket: null}
  }
  message = t.messages[message] ?? message
  const provider = t.provider(providerName)
  const title = t.title(provider)
  const reviewerOnly = reviewOnly(redirect)
  const detail = confirmation && (confirmation.label
    ? t.character(escapeHtml(confirmation.label))
    : confirmation.saved ? t.saveReceived : t.waitingForSave + (confirmation.expires
      ? ' ' + t.expires(Math.max(0, Math.ceil((confirmation.expires - Date.now()) / 60_000))) : ''))
  const host = new URL(redirect).host
  return page(`<!doctype html>
<html lang="${t.lang}">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title.join(' '))}</title>
<link rel="icon" href="/favicon.png" type="image/png">
<main class="consent${local ? ' local-consent' : ''}">
  <h1>${connectHeading(title)}</h1>
  <p class="dest">${t.dest(host)}</p>
  <p class="scope">${t.scope(provider)}</p>
  <p class="safe"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.2 2.6 3.3v4.1c0 3.3 2.3 6.1 5.4 7.4 3.1-1.3 5.4-4.1 5.4-7.4V3.3z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="m5.4 8 1.8 1.8 3.4-3.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>${t.safe}</span></p>
  ${confirmation ? `<p class="who">${detail}</p>` : ''}
  ${entry ? '' : alert(message)}
  <form id="cancel" method="post"></form>
  ${local ? `<div class="actions">
    <a class="primary" style="display:grid;place-items:center;min-height:48px;padding:0 20px;border-radius:12px;font-weight:600;text-decoration:none"
      rel="noreferrer" href="${pairPage}?connect#request=${local.id}&amp;handoff=${local.handoff}">${t.approveHere}</a>
  </div>
  <p class="hint approve-hint">${t.approveHint}</p>
  <form class="decide" method="post">
    ${codeFields(t, entry, false, true)}
    <div class="actions">
      <button class="quiet" type="submit">${t.next}</button>
      <button class="quiet" form="cancel" name="decision" value="cancel">${t.cancel}</button>
    </div>
  </form>` : `<form class="decide" method="post">
    ${confirmation ? (confirmation.ticket === null ? '<input type="hidden" name="link" value="1">'
      : `<input type="hidden" name="confirmation" value="${confirmation.ticket}">`) : codeFields(t, entry, true)}
    <div class="actions">
      <button class="primary" type="submit">${confirmation ? t.allow : t.next}</button>
      <button class="quiet" form="cancel" name="decision" value="cancel">${t.cancel}</button>
    </div>
  </form>`}
  ${confirmation?.ticket === null ? `<details class="other">
    <summary>${t.other}</summary>
    <form class="decide" method="post">
      ${codeFields(t, entry, false)}
      <div class="actions"><button class="quiet" type="submit">${t.next}</button></div>
    </form>
    ${armoryForm(t, undefined, '')}
    <form class="unlink" method="post"><button class="quiet" name="unlink" value="1">${t.unlink}</button></form>
  </details>` : confirmation || reviewerOnly ? '' : armoryForm(t, entry, message, challenge)}
</main>${challenge && !confirmation ? '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>' : ''}</html>`,
  redirect, status, {...headers, 'Referrer-Policy': 'same-origin', 'Content-Language': t.lang, Vary: 'Accept-Language'}, Boolean(challenge))
}

function callbackUrl(origin, redirect, state, name, value) {
  const callback = new URL(redirect)
  callback.searchParams.set(name, value)
  if (state !== null) callback.searchParams.set('state', state)
  callback.searchParams.set('iss', origin)
  return callback
}

function authorizationResponse(origin, redirect, state, name, value, headers) {
  const callback = callbackUrl(origin, redirect, state, name, value)
  // Chrome checks form-action against every redirect that follows a form POST. The ChatGPT per-app callback
  // can redirect again inside OpenAI when the browser is signed in, so it is reached by a page that navigates
  // on its own instead of a 302 from the consent form.
  if (callback.protocol === 'https:' && callback.host === 'chatgpt.com' && callback.pathname.startsWith('/connector/oauth/')) {
    const href = escapeHtml(callback.href)
    return new Response(`<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer">
<meta http-equiv="refresh" content="0;url=${href}"><title>Returning to ChatGPT</title>
<p style="font:1rem system-ui;margin:3rem;text-align:center"><a href="${href}">Continue to ChatGPT</a></p>`, {status: 200,
      headers: {...noStore, ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"}})
  }
  return empty(302, {...headers, Location: callback.href, 'Referrer-Policy': 'no-referrer'})
}

const connectCookie = '__Host-flk_connect'
const landingCookie = '__Host-flk_connect_landing'
const companionOrigin = new URL(pairPage).origin
const connectSecret = /^[\w-]{43}$/
const connectGone = () => fail(404, 'connect_unavailable', 'Start a new connection from your assistant.')
const connectEnabled = env => env.CONNECT_LOCAL === '1'

function signInPage(req, status = 403, reason = 'signInExpired', headers) {
  const t = strings[language(req)]
  const [title, message] = t[reason]
  return page(`<!doctype html><html lang="${t.lang}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<link rel="icon" href="/favicon.png" type="image/png">
<main class="consent"><h1>${title}</h1><p>${message}</p></main></html>`,
  undefined, status, {...headers, 'Content-Language': t.lang, Vary: 'Accept-Language'})
}

function readConnectCookie(req, name) {
  const raw = (req.headers.get('Cookie') ?? '').split(/;\s*/).find(part => part.startsWith(name + '='))
  const value = raw?.slice(name.length + 1)
  return connectSecret.test(value ?? '') ? value : null
}

const writeConnectCookie = (name, value, sameSite) =>
  `${name}=${value}; Path=/; Max-Age=${connectTTL / 1000}; Secure; HttpOnly; SameSite=${sameSite}`

function displayText(value, max) {
  if (typeof value !== 'string' || /[\p{Cc}\p{Cf}]/u.test(value)) return null
  const text = value.trim().normalize('NFC')
  return text && text.length <= max ? text : null
}

async function companionConnect(req, env, url) {
  const token = await ownerToken(req, env)
  if (!token) return uploadDenied()
  const {request_id: id, handoff, character_name: character, wow_account: folder} = await bodyFields(req, 'application/json')
  if (!validId(id) || typeof handoff !== 'string' || !connectSecret.test(handoff)) return fail(400, 'invalid_request', 'A connection request and handoff proof are required.')
  const account = accountStub(env, token.account)
  const owner = await account.connectOwner(token.hash)
  if (!owner) return uploadDenied()
  const control = registry(env)
  if (url.pathname === '/v1/connect/request') {
    const summary = await control.connectSummary(id, url.origin, handoff)
    return summary ? json(200, summary) : connectGone()
  }
  const name = displayText(character, 48), wowAccount = displayText(folder, 80)
  if (!name || !wowAccount || /[/\\]/.test(wowAccount)) {
    return fail(400, 'invalid_request', 'The approved character name and WoW account label are required.')
  }
  const claim = await control.claimConnect(id, url.origin, handoff, token.account, owner.generation, signingKeys(env)[0].id)
  if (claim.status === 'gone') return connectGone()
  if (claim.status !== 'ok') return fail(409, 'connect_claimed', 'Start a new connection from your assistant.')
  const result = await account.prepareConnect(id, token.hash, owner.generation, claim, {name, wowAccount})
  if (result !== 'ok') {
    await control.releaseConnect(id, claim.version)
    if (result === 'denied') return uploadDenied()
    if (result === 'snapshot_required' || result === 'character_mismatch') {
      return fail(409, result, 'Upload a snapshot of the approved character before continuing.')
    }
    if (result === 'superseded') return fail(409, 'connect_retry', 'Retry the approval.')
    return connectGone()
  }
  const approval = await control.confirmConnect(id, url.origin, claim.version)
  if (!approval) return fail(409, 'connect_retry', 'Retry the approval or start a new connection.')
  return json(200, approval.finish_origin === url.origin ? {receipt: approval.receipt} : approval)
}

// The confirmation page presses its own Connect button: a same-origin POST that carries the CSRF proof and the
// browser cookie, so /connect/finish validates it exactly like a click. The button stays as the fallback.
const connectFinishScript = "document.getElementById('connect').click();"
let connectFinishHash
const connectFinishScriptHash = async () => connectFinishHash ??= 'sha256-' + btoa(String.fromCharCode(
  ...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(connectFinishScript)))))

async function connectConfirmation(req, {flow, provider}, identity, id, receipt, csrf) {
  const t = strings[language(req)]
  const zh = t.lang === 'zh-CN'
  const title = t.title(t.provider(provider))
  const label = identity.level ? (zh ? t.armoryLevel(identity.level, identity.job, ' · ')
    : [`Level ${identity.level}`, identity.job].filter(Boolean).join(' '))
    : identity.job ?? (zh ? '魔兽世界：无限' : 'World of Warcraft: Forever')
  const host = new URL(flow.redirect).host
  return page(`<!doctype html><html lang="${t.lang}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title.join(' '))}</title>
<link rel="icon" href="/favicon.png" type="image/png">
<style>
.account-summary { padding: 13px 15px; border-radius: 12px;
  border: 1px solid rgba(231,194,124,.23); background: rgba(0,0,0,.16); }
.account-name { display: block; overflow-wrap: anywhere; font-weight: 650; }
.account-details { display: block; overflow-wrap: anywhere; color: #c5b9a3; font-size: .91rem; }
</style>
<main class="consent"><h1>${connectHeading(title)}</h1>
<p class="dest">${t.dest(escapeHtml(host))}</p>
<div class="account-summary">
<strong class="account-name">${escapeHtml(identity.name)} · ${escapeHtml(label)}</strong>
<span class="account-details">${escapeHtml(identity.wowAccount)}</span>
</div>
<form class="actions" method="post" action="/connect/finish">
<input type="hidden" name="request" value="${id}">
<input type="hidden" name="receipt" value="${receipt}">
<input type="hidden" name="csrf" value="${csrf}">
<button class="primary" id="connect" name="decision" value="connect" type="submit">${zh ? '连接' : 'Connect'}</button>
<button class="quiet" name="decision" value="cancel" type="submit">${t.cancel}</button>
</form><script>${connectFinishScript}</script></main></html>`,
  flow.redirect, 200, {'Referrer-Policy': 'origin', 'Content-Language': t.lang, Vary: 'Accept-Language'}, false,
  await connectFinishScriptHash())
}

async function connectFinish(req, env, url) {
  const origin = req.headers.get('Origin')
  const local = origin === companionOrigin
  if ((!local && origin !== url.origin) || url.search) return signInPage(req)
  const cookie = readConnectCookie(req, local ? landingCookie : connectCookie)
  if (!cookie) return signInPage(req)
  const {request: id, receipt, csrf, decision} = await form(req)
  if (!validId(id) || !connectSecret.test(receipt ?? '')) return signInPage(req)
  const control = registry(env)
  if (local) {
    if (csrf || decision) return signInPage(req)
    const pending = await control.finishConnect(id, url.origin, await digest(cookie), receipt)
    if (!pending) return signInPage(req)
    const identity = await accountStub(env, pending.account).connectDetails(id, pending.generation, pending.version)
    if (!identity) return signInPage(req)
    const proof = await sign(env, JSON.stringify(['connect-finish', url.origin, id, receipt, cookie]))
    return connectConfirmation(req, pending, identity, id, receipt, proof)
  }
  if (!csrf || !['connect', 'cancel'].includes(decision)) return signInPage(req)
  const landing = await digest('connect-landing:' + cookie)
  if (!await verifySignature(env, JSON.stringify(['connect-finish', url.origin, id, receipt, landing]), csrf)) return signInPage(req)
  const pending = await control.finishConnect(id, url.origin, await digest(cookie), receipt, decision)
  if (!pending) return signInPage(req)
  const {flow, account, generation, version, keyId} = pending
  if (decision === 'cancel') return authorizationResponse(flow.origin, flow.redirect, flow.state, 'error', 'access_denied')
  if (!signingKeys(env).some(key => key.id === keyId)) return signInPage(req)
  const code = await credential(env, 'c', account, id, await digest(receipt), keyId)
  const result = await accountStub(env, account).finishConnect(id, generation, version, code.hash, keyId)
  if (result === 'limit') return signInPage(req, 409, 'signInConnections')
  if (result !== 'ok') return signInPage(req)
  return authorizationResponse(flow.origin, flow.redirect, flow.state, 'code', code.value)
}

async function authorize(req, env, url) {
  const post = req.method === 'POST'
  if (post && req.headers.get('Origin') !== url.origin) return signInPage(req)
  if (url.search.length > 4096) return signInPage(req, 400)
  const query = url.searchParams
  const id = query.get('client_id'), redirect = query.get('redirect_uri'), state = query.get('state')
  const callbackProvider = redirectProvider(redirect)
  if (new Set(query.keys()).size !== query.size || !validId(id) || !callbackProvider ||
      (state !== null && state.length > 1024)) return signInPage(req, 400)
  const client = await registry(env).client(id)
  if (!registeredRedirect(client, redirect) || !sameIssuer(client, url)) return signInPage(req, 400)
  const challenge = query.get('code_challenge')
  if (query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256' ||
    !challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
    (query.has('scope') && query.get('scope') !== scope) ||
    (query.has('resource') && query.get('resource') !== url.origin + '/mcp')) return signInPage(req, 400)
  const lang = language(req)
  const provider = registrationProvider(client.redirectUris) ?? callbackProvider
  const renderConsent = consent.bind(null, lang, redirect, provider)
  // Glama may only receive the reviewer account, so a linked browser gets no one-click option there.
  const reviewerOnly = reviewOnly(redirect)
  const linked = reviewerOnly ? null : await browserLink(req, env, url)
  const show = (message, status, headers, confirmation, entry) =>
    renderConsent(message, status, headers, confirmation, entry, confirmation ? undefined : linked,
      reviewerOnly ? undefined : challengeKey(env))
  const flow = {client: id, redirect, challenge, origin: url.origin}
  const local = connectEnabled(env) && !reviewerOnly
  const control = registry(env)
  const tuple = {...flow, state, resource: query.get('resource')}
  const transactionId = browser => digest(JSON.stringify([browser, {...tuple, resource: url.origin + '/mcp'}]))
  if (!post) {
    if (!local) return show()
    const nonce = readConnectCookie(req, connectCookie) ?? random()
    const browser = await digest(nonce)
    const landing = await digest('connect-landing:' + nonce)
    const request = linked ? undefined : await control.createConnect(await transactionId(browser), tuple,
      provider, browser, await digest(landing), await rateKey(req, env))
    const response = renderConsent('', 200, {'Set-Cookie': writeConnectCookie(connectCookie, nonce, 'Lax')},
      undefined, undefined, linked, challengeKey(env), request)
    if (request) response.headers.append('Set-Cookie', writeConnectCookie(landingCookie, landing, 'None'))
    return response
  }
  const input = await form(req)
  const nonce = local ? readConnectCookie(req, connectCookie) : null
  const browserProof = nonce ? await digest(nonce) : null
  const transaction = browserProof ? await transactionId(browserProof) : null
  const issue = async (operation, cancel = false) => {
    if (!transaction) return local ? 'closed' : operation()
    const attempt = await control.beginLegacyConnect(transaction, tuple, browserProof, cancel)
    if (!attempt) return 'closed'
    const result = await operation()
    if (result !== 'ok') await control.releaseLegacyConnect(transaction, attempt)
    return result
  }
  if (input.decision === 'cancel') {
    const result = await issue(() => 'ok', true)
    return result === 'ok' ? authorizationResponse(url.origin, redirect, state, 'error', 'access_denied') : signInPage(req)
  }
  if (reviewerOnly && (input.unlink === '1' || input.link === '1')) return renderConsent(invalidPairMessage, 403)
  if (input.unlink === '1') {
    if (local && !transaction) return signInPage(req)
    if (linked) await accountStub(env, linked.account).unlink(linked.id)
    return renderConsent('', 200, {'Set-Cookie': clearBrowser})
  }
  if (input.link === '1') {
    if (!linked) return renderConsent('This browser is no longer linked. Use a pairing code.', 403, {'Set-Cookie': clearBrowser})
    const grant = random(16)
    const code = await credential(env, 'c', linked.account, grant)
    const outcome = await issue(() => accountStub(env, linked.account).linkAuthorize(linked.id, grant, code.hash, {...flow, codeUntil: Date.now() + codeTTL}))
    if (outcome === 'closed') return signInPage(req)
    if (outcome === 'limit') return signInPage(req, 429, 'signInConnections')
    if (outcome !== 'ok') return renderConsent('This browser is no longer linked. Use a pairing code.', 403, {'Set-Cookie': clearBrowser})
    return authorizationResponse(url.origin, redirect, state, 'code', code.value)
  }

  // Reviewer confirmations keep their original OAuth URL binding and never claim a player transaction.
  const ticketMessage = (hash, isReview) => JSON.stringify(['confirm', isReview ? url.href : transaction ?? url.href, hash])
  const invalidPair = () => renderConsent(invalidPairMessage, 403)
  if (Object.hasOwn(input, 'armory') && !Object.hasOwn(input, 'confirmation')) {
    if (local && !transaction) return signInPage(req)
    return reviewerOnly ? invalidPair() : armoryLookup(req, env, url, input, transaction, lang, renderConsent)
  }
  if (typeof input.confirmation === 'string' && armoryTicket.test(input.confirmation)) {
    if (local && !transaction) return signInPage(req)
    return reviewerOnly ? invalidPair() : armoryConfirm(req, env, url, state, input.confirmation, flow, issue, transaction, lang, renderConsent)
  }
  const review = reviewAccess(env)
  if (!Object.hasOwn(input, 'confirmation')) {
    const value = parsePair(input.pair)
    const hashes = value ? await pairProofs(env, value) : []
    const hash = hashes[0]
    const isReview = Boolean(review && value && review.codes.some(code => sameSecret(value, code)))
    if (local && !transaction && !isReview) return signInPage(req)
    const outcome = await control.probePair(await rateKey(req, env), hashes, isReview)
    if (outcome.retry) return signInPage(req, 429, 'signInLimited', {'Retry-After': String(outcome.retry)})
    if ((!outcome.account && !outcome.review) || (reviewerOnly && !outcome.review)) return invalidPair()
    const details = outcome.review
      ? await accountStub(env, review.account).reviewDetails()
      : await accountStub(env, outcome.account).pairDetails(outcome.hash)
    if (!details) return invalidPair()
    const confirmedHash = outcome.hash ?? hash
    const signature = await sign(env, ticketMessage(confirmedHash, Boolean(outcome.review)))
    return renderConsent('', 200, undefined, {...details, ticket: confirmedHash + '.' + signature})
  }
  const proof = /^([\w-]{43})\.((?:[\w-]{1,24}\.)?[\w-]{43})$/.exec(input.confirmation)
  if (!proof) return invalidPair()
  const [, hash, signature] = proof
  // The reviewer ticket carries the hash of the configured code, so it only ever reaches the configured account.
  const isReview = Boolean(review && (await Promise.all(review.codes.map(code => pairProofs(env, code)))).flat()
    .some(candidate => sameSecret(hash, candidate)))
  if (reviewerOnly && !isReview) return invalidPair()
  if ((local && !transaction && !isReview) || !await verifySignature(env, ticketMessage(hash, isReview), signature)) {
    return signInPage(req)
  }
  const account = isReview ? review.account : await control.pairAccount(hash)
  if (!account) return invalidPair()
  const grant = random(16)
  const code = await credential(env, 'c', account, grant)
  const pending = {...flow, codeUntil: Date.now() + codeTTL}
  // A player's own code also links this browser, so the next app connects without one. Reviewer codes never link.
  const browser = isReview ? null : random(16)
  const outcome = isReview
    ? await accountStub(env, account).reviewAuthorize(grant, code.hash, pending)
    : await issue(() => accountStub(env, account).authorize(hash, grant, code.hash, pending, browser))
  if (outcome === 'closed') return signInPage(req)
  if (outcome === 'limit') return signInPage(req, 429, 'signInConnections')
  if (outcome !== 'ok') return renderConsent(usedPairMessage, 403)
  return authorizationResponse(url.origin, redirect, state, 'code', code.value,
    browser ? {'Set-Cookie': await browserCookie(env, url.origin, account, browser)} : undefined)
}

// Armory-only sign-in: look the character up, confirm it, then create an account that holds only that Armory link.
const armoryTicket = /^([\w-]{22})\.((?:[\w-]{1,24}\.)?[\w-]{43})$/
const armoryTicketMessage = (url, account, transaction) => JSON.stringify(['armory', transaction ?? url.href, account])

const challengeKey = env => /^[A-Za-z0-9_-]{10,64}$/.test(env.CLOUD_TURNSTILE_SITE_KEY ?? '') &&
  env.CLOUD_TURNSTILE_SECRET ? env.CLOUD_TURNSTILE_SITE_KEY : undefined

async function humanEnrollment(env, url, token) {
  if (!challengeKey(env) || typeof token !== 'string' || token.length < 1 || token.length > 2048) return false
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST', body: new URLSearchParams({secret: env.CLOUD_TURNSTILE_SECRET, response: token}),
      signal: AbortSignal.timeout(3000),
    })
    const result = await response.json()
    return response.ok && result.success === true && result.hostname === url.hostname && result.action === 'armory'
  } catch { return false }
}

async function armoryLookup(req, env, url, input, transaction, lang, renderConsent) {
  if (env.CLOUD_SYNTHETIC_ONLY === '1') return empty(403)
  const challenge = challengeKey(env)
  const show = (message, status, headers) => renderConsent(message, status, headers, undefined, input, undefined, challenge)
  const human = await humanEnrollment(env, url, input['cf-turnstile-response'])
  if (env.CLOUD_ENROLLMENT_CHALLENGE === '1' && !human) {
    return show('Complete the browser verification, then try again.', 403)
  }
  const retry = await rate(req, env, 'armory', human)
  if (retry) return show('New Armory enrollment is temporarily limited. Try again after the indicated time.', 429, {'Retry-After': String(retry)})
  const region = input.region ?? 'us'
  const link = (region === 'us' || region === 'eu') && parseArmoryName(input.armory, region)
  if (!link) return renderConsent('Enter the character’s name and surname, like Name Surname.', 400, undefined, undefined, input)
  const result = await fetchArmory(link)
  if (result.status === 'not_found') return renderConsent(NOT_FOUND + ' Check the spelling and region.', 404, undefined, undefined, input)
  if (result.status !== 'known') return renderConsent('The Armory could not be reached. Try again in a few minutes.', 503, undefined, undefined, input)
  const account = random(16)
  if (!await accountStub(env, account).armoryPending({link, attemptAt: Date.now(), result})) {
    return renderConsent('Try again in a few minutes.', 503, undefined, undefined, input)
  }
  const {level, class: job} = result.data
  const label = [armoryName(link), strings[lang].armoryLevel(level, job)].join(', ')
  const ticket = account + '.' + await sign(env, armoryTicketMessage(url, account, transaction))
  return renderConsent('', 200, undefined, {label, ticket})
}

async function armoryConfirm(req, env, url, state, ticket, flow, issue, transaction, lang, renderConsent) {
  const {redirect} = flow
  const invalid = () => renderConsent('That confirmation has expired. Enter the character again.', 403)
  const [, account, signature] = armoryTicket.exec(ticket)
  if (!await verifySignature(env, armoryTicketMessage(url, account, transaction), signature)) return invalid()
  if (env.CLOUD_ENROLLMENT_PAUSED === '1') return renderConsent(
    'New Armory enrollment is temporarily limited. Try again after the indicated time.', 429, {'Retry-After': '300'})
  const receipt = account + '.' + random()
  const proof = await digest(receipt)
  const grant = random(16)
  const code = await credential(env, 'c', account, grant)
  const outcome = await issue(() => accountStub(env, account).armorySignup(proof, grant, code.hash, {...flow, codeUntil: Date.now() + codeTTL}))
  if (outcome === 'closed') return signInPage(req)
  if (outcome === 'limit') return signInPage(req, 429, 'signInConnections')
  if (outcome !== 'ok') return invalid()
  const authorization = authorizationResponse(url.origin, redirect, state, 'code', code.value)
  // The regular redirect or ChatGPT continuation URL still uses the registered callback.
  const location = authorization.headers.get('Location') ?? callbackUrl(url.origin, redirect, state, 'code', code.value).href
  const zh = lang === 'zh'
  const title = zh ? '保存删除凭证' : 'Save your deletion receipt'
  return page(`<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<main class="consent"><h1>${title}</h1>
<p>${zh ? '请私下保存此凭证。以后可以用它删除英雄榜账号及所有连接。' : 'Keep this receipt private. It lets you delete your Armory account and all its connections.'}</p>
<pre style="overflow-wrap:anywhere;white-space:pre-wrap"><code>${receipt}</code></pre>
<p><a href="/manage">${zh ? '删除数据页面' : 'Account deletion page'}</a></p>
<div class="actions"><a class="primary" href="${escapeHtml(location)}">${zh ? '继续连接' : 'Continue to your assistant'}</a></div>
</main></html>`)
}

async function manage(req, env, url) {
  const zh = language(req) === 'zh'
  const title = zh ? '删除英雄榜账号' : 'Delete your Armory account'
  const post = req.method === 'POST'
  if (post && req.headers.get('Origin') !== url.origin) return empty(403)
  let deleted = false
  if (post) {
    const {receipt} = await form(req)
    const match = /^([\w-]{22})\.[\w-]{43}$/.exec(receipt?.trim() ?? '')
    if (match) deleted = await accountStub(env, match[1]).removeArmory(await digest(receipt.trim()))
  }
  return page(`<!doctype html><html lang="${zh ? 'zh-CN' : 'en'}"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<main class="consent"><h1>${title}</h1>
${deleted ? `<p>${zh ? '此账号的数据和连接已删除。' : 'This account’s data and connections have been deleted.'}</p>` : `
${post ? alert(zh ? '凭证无效，或账号已删除。' : 'The receipt is invalid or the account has already been deleted.') : ''}
<form method="post" action="/manage"><label>${zh ? '删除凭证' : 'Deletion receipt'}
<input name="receipt" required maxlength="66" autocomplete="off" spellcheck="false"></label>
<div class="actions"><button type="submit">${zh ? '永久删除账号' : 'Permanently delete account'}</button></div></form>`}
</main></html>`, 'self', post && !deleted ? 403 : 200, {'Referrer-Policy': 'same-origin'})
}

function basicCredentials(request) {
  const match = /^Basic ([A-Za-z0-9+/]+={0,2})$/i.exec(request.headers.get('Authorization') ?? '')
  if (!match || match[1].length > 512) return null
  try {
    const value = atob(match[1])
    const delimiter = value.indexOf(':')
    if (delimiter < 0) return null
    return value.split(':', 2).map(piece => decodeURIComponent(piece.replaceAll('+', ' ')))
  } catch { return null }
}

async function authenticatedClient(req, env, url, fields) {
  const basic = basicCredentials(req)
  if (req.headers.has('Authorization') && !basic) return null
  const [id, secret] = basic ?? [fields.client_id, fields.client_secret]
  if (!validId(id) || (basic && (fields.client_secret !== undefined ||
      (fields.client_id !== undefined && fields.client_id !== id)))) return null
  const client = await registry(env).client(id)
  if (!client || !sameIssuer(client, url)) return null
  const method = basic ? 'client_secret_basic' : secret === undefined ? 'none' : 'client_secret_post'
  if (client.method !== method || (method !== 'none' &&
      (!secret || secret.length > 128 || client.secret !== await digest(secret)))) return null
  return {id, ...client}
}

async function token(req, env, url) {
  const fields = await form(req)
  const kind = {authorization_code: 'c', refresh_token: 'r'}[fields.grant_type]
  if (kind !== 'c' && kind !== 'r') return fail(400, 'unsupported_grant_type', 'Use authorization code or refresh token.')
  const proof = await identify(env, kind, kind === 'c' ? fields.code : fields.refresh_token)
  if (!proof) return invalidCode()
  const client = await authenticatedClient(req, env, url, fields)
  if (!client) return invalidClient()
  if (fields.scope !== undefined && fields.scope !== scope) return fail(400, 'invalid_scope', 'Only mcp:read is supported.')
  if (fields.resource !== undefined && fields.resource !== url.origin + '/mcp') {
    return fail(400, 'invalid_target', 'The only OAuth resource is this server’s /mcp endpoint.')
  }
  if ((kind === 'c' || fields.redirect_uri !== undefined) && !registeredRedirect(client, fields.redirect_uri)) return invalidCode()
  let challenge
  if (kind === 'c') {
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(fields.code_verifier ?? '')) return invalidCode()
    challenge = await digest(fields.code_verifier)
  }
  const parent = kind === 'r' ? proof.hash : undefined
  const keys = signingKeys(env)
  const minted = await Promise.all(keys.slice(0, kind === 'r' ? 2 : 1).map(async ({id}) => {
    const [access, refresh] = await Promise.all([
      credential(env, 'a', proof.account, proof.grant, parent, id), credential(env, 'r', proof.account, proof.grant, parent, id),
    ])
    return {version: id, access, refresh}
  }))
  const [current, ...previous] = minted.map(({version, access, refresh}) => ({version, access: access.hash, refresh: refresh.hash}))
  const issued = await accountStub(env, proof.account).exchange(proof.grant, {
    kind, hash: proof.hash, client: client.id, redirect: fields.redirect_uri, challenge, origin: url.origin,
  }, {...current, previous})
  const tokens = minted.find(key => key.version === issued?.version)
  if (!tokens) return invalidCode()
  if (client.expires < Date.now() + clientTTL - 7 * day) await registry(env).touchClient(client.id).catch(() => {})
  return json(200, {token_type: 'Bearer', access_token: tokens.access.value, refresh_token: tokens.refresh.value,
    expires_in: Math.max(0, Math.ceil((issued.expires - Date.now()) / 1000)), scope}, {Pragma: 'no-cache'})
}

async function revoke(req, env, url) {
  const fields = await form(req)
  const client = await authenticatedClient(req, env, url, fields)
  if (!client) return invalidClient()
  const kind = fields.token?.[0]
  if (kind === 'a' || kind === 'r') {
    const proof = await identify(env, kind, fields.token)
    if (proof) await accountStub(env, proof.account).revoke(proof.grant, {hash: proof.hash, kind, client: client.id, origin: url.origin})
  }
  return empty(200)
}

function metadata(path, origin) {
  if (path === '/.well-known/oauth-authorization-server') return json(200, {
    issuer: origin, logo_uri: origin + iconPath, authorization_response_iss_parameter_supported: true,
    authorization_endpoint: origin + '/authorize', token_endpoint: origin + '/token',
    registration_endpoint: origin + '/register', revocation_endpoint: origin + '/revoke',
    scopes_supported: [scope], response_types_supported: ['code'], response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: clientMethods, revocation_endpoint_auth_methods_supported: clientMethods,
  })
  if (path === '/.well-known/oauth-protected-resource/mcp' || path === '/.well-known/oauth-protected-resource') {
    return json(200, {resource: origin + '/mcp', authorization_servers: [origin],
      resource_name: 'ForeverLink', scopes_supported: [scope], bearer_methods_supported: ['header']})
  }
}

async function data(req, env, url) {
  const isMcp = url.pathname === '/mcp'
  const socket = url.pathname === '/live/socket'
  const status = url.pathname === '/live/status'
  const origin = req.headers.get('Origin')
  if (origin !== null && origin !== url.origin) return empty(403)
  if (socket && url.search) return empty(400)
  if (socket && (req.method !== 'GET' || req.headers.get('Upgrade')?.toLowerCase() !== 'websocket')) return empty(426)
  if (status && req.method !== 'GET') return empty(405, {Allow: 'GET'})
  if (!isMcp && !socket && !status && req.method !== 'PUT') return empty(405, {Allow: 'PUT'})
  const proof = await identify(env, isMcp ? 'a' : 'u', bearer(req))
  if (!proof) return isMcp ? mcpDenied(url.origin) : uploadDenied()
  if (!isMcp && env.CLOUD_UPLOADS_PAUSED === '1') return uploadPaused()
  const progress = socket ? 'socket' : status ? 'status' : isMcp ? 'read' : 'upload'
  const edge = socket ? env.SOCKET_RATE : isMcp ? env.MCP_RATE : env.UPLOAD_RATE
  if (edge && !(await edge.limit({key: progress + ':' + proof.account})).success) {
    return rateLimited('edge_rate_limit', isMcp
      ? 'ForeverLink received too many requests in one minute. Do not retry before the Retry-After time.'
      : 'Too many requests. Try again in a minute.', 60)
  }
  const stub = accountStub(env, proof.account)
  const renewal = !isMcp && proof.renew && req.headers.get('X-ForeverLink-Key-Renewal') === '1'
    ? await credential(env, 'u', proof.account, '-', 'renew:' + proof.hash) : null
  const owner = renewal ? {'X-Cloud-Renew-Hash': renewal.hash, 'X-Cloud-Renew-Value': renewal.value} : {}
  if (socket) return stub.fetch(new Request(url.origin + url.pathname, {
    headers: {Upgrade: 'websocket', 'X-Cloud-Hash': proof.hash, 'X-Cloud-Key-ID': proof.keyId, ...owner},
  }))
  if (status) return stub.fetch(new Request(url.origin + url.pathname, {headers: {'X-Cloud-Hash': proof.hash}}))
  const limit = isMcp ? 32768 : uploads.get(url.pathname)
  const amount = Number(req.headers.get('Content-Length'))
  if (amount > limit) return empty(413)
  const encoding = (req.headers.get('Content-Encoding') ?? '').trim().toLowerCase()
  if (!isMcp && !['', 'identity', 'gzip'].includes(encoding)) return fail(415, 'invalid_request', 'Check the request format and size.')
  return stub.fetch(new Request(url.origin + url.pathname, {method: req.method,
    body: req.method === 'GET' || req.method === 'HEAD' ? null : req.body,
    // Keep payload streaming at the edge. The account bounds, decodes and validates it once.
    headers: {'X-Cloud-Hash': proof.hash, 'X-Cloud-Grant': proof.grant, ...owner, 'X-Cloud-Encoding': encoding,
      ...(isMcp ? {'X-Cloud-Client': clientFamily(req.headers.get('User-Agent'))} : {}),
      'X-Cloud-Checkpoint': req.headers.get('X-ForeverLink-Live-Checkpoint') === '1' ? '1' : '0',
      'X-Cloud-Game-Closed': req.headers.get('X-ForeverLink-Game-Closed') === '1' ? '1' : '0'},
  }))
}

const secure = {
  'Strict-Transport-Security': 'max-age=31536000',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
}
const metricRoutes = new Set(['/healthz', '/readyz', '/mcp', '/v1/accounts', '/register', '/authorize',
  '/token', '/revoke', '/link', '/manage', '/v1/accounts/me', '/v1/accounts/me/recover', '/live/socket', '/live/status', ...uploads.keys()])
const connectRoutes = new Set(['/connect/finish', '/v1/connect/request', '/v1/connect/approve'])
for (const route of connectRoutes) metricRoutes.add(route)
const quotaReasons = new Set(['daily_request_quota', 'daily_upload_bytes', 'global_daily_requests', 'global_daily_bytes',
  'live_interval', 'signup_limit', 'registration_limit', 'uploads_paused', 'cloud_paused', 'edge_rate_limit'])
const quotaLanes = new Set(['read', 'protocol', 'upload', 'status'])
const version = env => /^[\w.-]{1,64}$/.test(env.DEPLOYMENT_VERSION?.id ?? env.CLOUD_DEPLOYMENT_VERSION ?? '')
  ? env.DEPLOYMENT_VERSION?.id ?? env.CLOUD_DEPLOYMENT_VERSION : 'local'
const latency = ms => ms < 50 ? 'lt50ms' : ms < 250 ? 'lt250ms' : ms < 1000 ? 'lt1s' : ms < 3000 ? 'lt3s' : 'gte3s'

async function ready(env) {
  if (env.CLOUD_ENABLED !== '1' || !signingKeys(env).length) return empty(503)
  let timer
  try {
    const checks = Promise.all([registry(env).ready(), accountStub(env, 'readiness-probe-v1').ready()])
    const done = await Promise.race([checks, new Promise(resolve => { timer = setTimeout(() => resolve(null), 1200) })])
    return done?.every(Boolean) ? json(200, {status: 'ready'}) : empty(503)
  } catch { return empty(503) }
  finally { clearTimeout(timer) }
}

const enrollmentRoutes = new Set(['/v1/accounts', '/register', '/authorize', '/link', '/v1/accounts/me/recover'])
async function edgeAllow(req, env, path) {
  if (!enrollmentRoutes.has(path) && !connectRoutes.has(path)) return true
  const binding = connectRoutes.has(path) ? env.CONNECT_RATE : path === '/register' ? env.REGISTRATION_RATE : env.ENROLLMENT_RATE
  if (!binding) return true
  const network = clientNetwork(req.headers.get('CF-Connecting-IP'))
  const key = env.CLOUD_RATE_KEY || env.CLOUD_SIGNING_KEY ? await rateKey(req, env) : await digest(network)
  return (await binding.limit({key: path + ':' + key})).success
}

export default {
  scheduled(event, env, ctx) {
    ctx.waitUntil(registry(env).runCron().then(cron => {
      console.log({route: 'cron', outcome: cron === 'stale' ? 'error' : 'success', version: version(env), cron})
    }, () => console.log({route: 'cron', outcome: 'error', version: version(env), cron: 'failed'})))
    if (publicAuctionsEnabled(env)) {
      ctx.waitUntil(auctionCoordinator(env).runCron(event.scheduledTime).then(
        counts => console.log({route: 'public-auctions-cron', ...counts}),
        () => console.log({route: 'public-auctions-cron', failed: 1})))
    }
    if (cnAuctionsEnabled(env)) {
      ctx.waitUntil(cnAuctionCoordinator(env).runCnCron(event.scheduledTime).then(
        counts => console.log({route: 'cn-auctions-cron', ...counts}),
        () => console.log({route: 'cn-auctions-cron', failed: 1})))
    }
  },

  async fetch(req, env) {
    const started = Date.now()
    const path = new URL(req.url).pathname
    const raw = await route(req, env)
    const response = new Response(raw.body, {status: raw.status, statusText: raw.statusText, headers: raw.headers,
      ...(raw.status === 101 ? {webSocket: raw.webSocket} : {})})
    for (const [name, value] of Object.entries(secure)) {
      if (!response.headers.has(name)) response.headers.set(name, value)
    }
    const toolError = response.headers.get('X-Cloud-Tool-Error') === '1'
    response.headers.delete('X-Cloud-Tool-Error')
    const quotaLane = response.headers.get('X-Cloud-Quota-Lane')
    response.headers.delete('X-Cloud-Quota-Lane')
    if (metricRoutes.has(path)) {
      let quota
      if ([429, 503].includes(response.status) && response.headers.get('Content-Type')?.includes('json')) {
        const reason = (await response.clone().json().catch(() => null))?.error
        if (quotaReasons.has(reason)) quota = reason
      }
      const outcome = toolError ? 'tool_error' : response.status === 429 ? 'limited'
        : response.status >= 500 ? 'error' : response.status >= 400 ? 'rejected' : 'success'
      const lane = response.status === 429 && (quota === 'edge_rate_limit' ? 'edge' : quotaLanes.has(quotaLane) ? quotaLane : null)
      console.log({route: path, outcome, ...(quota ? {quota} : {}), ...(lane ? {lane} : {}),
        latency: latency(Date.now() - started), version: version(env)})
    }
    return response
  },
}

async function route(req, env) {
  const url = new URL(req.url)
  if (!allowedOrigins(env).has(url.origin)) return empty(404)
  const path = url.pathname
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (path === '/healthz') return noBody(req, json(200, {status: 'up'}))
    if (path === '/readyz') return noBody(req, await ready(env))
  }
  const icon = iconResponse(req.method, path)
  if (icon) return icon
  if (req.method === 'GET') {
    if (path === '/privacy') return page(privacy)
    if (path === '/terms') return page(terms)
    if (path === '/zh/terms') return page(termsZh)
    if (path === '/zh/support') return page(supportZh.replaceAll('{{origin}}', url.origin))
    if (path === '/support' || path === '/') return page(support.replaceAll('{{origin}}', url.origin))
    if (path === '/.well-known/openai-apps-challenge' && env.CLOUD_OPENAI_CHALLENGE) {
      return new Response(env.CLOUD_OPENAI_CHALLENGE, {headers: {...noStore, 'Content-Type': 'text/plain'}})
    }
    // Muse (Meta) proves host control by fetching /.well-known/muse-challenge/<token> and expecting muse-challenge=<token>.
    if (/^[0-9a-f]{64}$/.test(env.CLOUD_MUSE_CHALLENGE ?? '') && path === '/.well-known/muse-challenge/' + env.CLOUD_MUSE_CHALLENGE) {
      return new Response('muse-challenge=' + env.CLOUD_MUSE_CHALLENGE, {headers: {...noStore, 'Content-Type': 'text/plain'}})
    }
  }
  const browserSignIn = path === '/authorize' || (path === '/connect/finish' && req.method === 'POST')
  try {
    if (path === '/manage' && ['GET', 'POST'].includes(req.method)) return await manage(req, env, url)
    if (!signingKeys(env).length) return browserSignIn ? signInPage(req, 503, 'signInUnavailable') : empty(503)
    if (path === '/v1/accounts/me/recover' && req.method === 'POST' && env.CLOUD_OWNER_RECOVERY === '1') {
      if (!await edgeAllow(req, env, path)) return rateLimited('edge_rate_limit', 'Too many requests. Try again in a minute.', 60)
      return await recoverOwner(req, env)
    }
    if (path === '/v1/accounts/me' && req.method === 'DELETE') return await remove(req, env)
    if (path === '/v1/accounts/me/revoke-connections' && req.method === 'POST') return await revokeConnections(req, env)
    if (path === '/revoke' && req.method === 'POST') return await revoke(req, env, url)
    if (env.CLOUD_ENABLED !== '1') return browserSignIn ? signInPage(req, 503, 'signInUnavailable')
      : fail(503, 'cloud_paused', 'ForeverLink Cloud is paused.')
    if (connectRoutes.has(path) && (!connectEnabled(env) || req.method !== 'POST')) {
      return browserSignIn ? signInPage(req, 404, 'signInUnavailable') : empty(404)
    }
    if (!await edgeAllow(req, env, path)) return browserSignIn
      ? signInPage(req, 429, 'signInLimited', {'Retry-After': '60'})
      : rateLimited('edge_rate_limit', 'Too many requests. Try again in a minute.', 60)
    if (req.method === 'GET') {
      const document = metadata(path, url.origin)
      if (document) return document
    }
    if (path === '/mcp' || path === '/live/socket' || path === '/live/status' || uploads.has(path)) return await data(req, env, url)
    if (connectRoutes.has(path)) return path === '/connect/finish' ? await connectFinish(req, env, url) : await companionConnect(req, env, url)
    if (path === '/authorize' && ['GET', 'POST'].includes(req.method)) return await authorize(req, env, url)
    if (path === '/v1/pairing' && req.method === 'GET') return await pairStatus(req, env)
    if (path === '/link' && ['GET', 'POST'].includes(req.method)) return await browserLinkPage(req, env, url)
    if (req.method === 'POST') {
      if (path === '/register') return await register(req, env, url)
      if (path === '/token') return await token(req, env, url)
      if (path === '/v1/accounts') return await signup(req, env)
      if (path === '/v1/pairing') return await pair(req, env)
      if (path === '/v1/links') return await linkOffer(req, env, url)
      if (path === '/v1/accounts/me/rotate') return await rotate(req, env)
    }
    return empty(404)
  } catch (error) {
    if (browserSignIn) return error instanceof InputError ? signInPage(req, error.status)
      : signInPage(req, 503, 'signInUnavailable')
    if (error instanceof InputError) return fail(error.status, 'invalid_request', 'Check the request format and size.')
    return fail(503, 'temporarily_unavailable', 'ForeverLink Cloud could not complete the request. Try again later.')
  }
}

const noBody = (req, response) => req.method === 'HEAD' ? empty(response.status, Object.fromEntries(response.headers)) : response
