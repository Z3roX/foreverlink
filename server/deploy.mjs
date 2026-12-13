import {spawnSync} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {parseArgs, stripVTControlCharacters} from 'node:util'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {parse} from 'smol-toml'
import {handle as siteRequest} from '../site/router.mjs'
import {byteLimit, globalByteLimit, globalRequestLimit, integer, liveInterval, protocolLimit, questionLimit, uploadLimit} from '../cloud/protocol.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const configFile = join(root, 'forever.config.json')
const template = join(root, 'examples', 'wrangler.example.toml')
const wranglerFile = join(root, 'wrangler.toml')
const privateMain = 'server/oauth.mjs'
const placeholder = '0'.repeat(32)
const pendingOrigin = 'https://foreverlink.invalid'
const legacyPendingOrigin = 'https://forever-mcp.invalid'
const wranglerDir = join(root, '.wrangler')
const wranglerCli = join(root, 'node_modules/wrangler/bin/wrangler.js')
const demoName = 'foreverlink-demo'
export const cloudName = 'foreverlink-cloud'
const cloudOrigin = 'https://mcp.wowforeverlink.com'
// Existing ChatGPT and Claude connections and saved companion configs still use the original Worker URL.
const cloudLegacyOrigins = 'https://foreverlink-cloud.hubeiqiao.workers.dev'
const cloudOriginShape = /^https:\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+$/
export async function verifySiteDownloads(upstream = fetch) {
  const request = (path, method = 'GET') => siteRequest(new Request('https://wowforeverlink.com' + path, {method}), {upstream})
  const latest = await request('/download/latest')
  if (latest.ok) {
    const tag = (await latest.text()).trim()
    const assets = await Promise.all(['windows', 'mac', 'sha256sums'].map(
      asset => request('/download/' + asset + '?tag=' + encodeURIComponent(tag), 'HEAD')))
    // The guide's AI plugin download may come from an earlier verified release than the helpers.
    const plugin = await request('/download/plugin', 'HEAD')
    if (assets.every(response => response.ok && response.headers.get('X-ForeverLink-Release') === tag) && plugin.ok) return tag
  }
  throw new DeployError('Publish a complete immutable helper release, including ForeverLink-plugin.zip, and verify its manifest before deploying the site.')
}

const usage = 'Use npm run deploy -- with exactly one of --cloud, --staging, --demo, --site or --self-host. Add --dry-run for a local build.'
const wrongWorker = 'The private config already points to another Worker. Use a separate checkout or update the private config first.'
const templateOriginLine = /^OAUTH_ORIGIN = "https:\/\/forever(?:link|-mcp)\.invalid"$/m

class DeployError extends Error {}

export function isWorkerName(name) {
  return typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/.test(name)
}

function withAccountId(raw, accountId) {
  return `account_id = ${JSON.stringify(accountId)}\n${raw}`
}

function withTemplateOrigin(raw, origin) {
  return raw.replace(templateOriginLine, () => `OAUTH_ORIGIN = ${JSON.stringify(origin)}`)
}

export function renderWranglerConfig(raw, {name = 'foreverlink', ownerId, origin = pendingOrigin, accountId}) {
  const rendered = withTemplateOrigin(raw, origin)
    .replace(/^name = "foreverlink"$/m, () => `name = ${JSON.stringify(name)}`)
    .replace(/^main = "\.\.\/server\/oauth\.mjs"$/m, `main = "${privateMain}"`)
    .replace(/^OAUTH_OWNER_ID = "owner"$/m, () => `OAUTH_OWNER_ID = ${JSON.stringify(ownerId)}`)
  return accountId ? withAccountId(rendered, accountId) : rendered
}

// FOREVERLINK_DEMO_DOMAIN adds a custom domain (for example demo.wowforeverlink.com) beside workers.dev.
export function renderDemoConfig(accountId, env = process.env) {
  const domain = env.FOREVERLINK_DEMO_DOMAIN
  if (domain !== undefined && !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    throw new DeployError('Set FOREVERLINK_DEMO_DOMAIN to a lowercase hostname such as demo.example.com.')
  }
  return JSON.stringify({
    name: demoName,
    main: '../../demo/worker.mjs',
    compatibility_date: '2025-06-01',
    workers_dev: true,
    preview_urls: false,
    ...(domain ? {routes: [{pattern: domain, custom_domain: true}]} : {}),
    vars: {DEMO_MODE: '1'},
    ...(accountId ? {account_id: accountId} : {}),
  }, null, 2) + '\n'
}

export function renderCloudConfig(accountId, env = process.env, staging = false) {
  if (!['0', '1'].includes(env.CLOUD_ENABLED)) throw new DeployError('Set CLOUD_ENABLED explicitly to 0 or 1.')
  const name = staging ? cloudName + '-staging' : cloudName
  const origin = staging ? env.FOREVERLINK_STAGING_ORIGIN : env.FOREVERLINK_CLOUD_ORIGIN || cloudOrigin
  const productionOrigins = [cloudOrigin, env.FOREVERLINK_CLOUD_ORIGIN, cloudLegacyOrigins,
    ...String(env.FOREVERLINK_CLOUD_LEGACY_ORIGINS ?? '').split(/[\s,]+/)]
  if (staging && (!origin || productionOrigins.includes(origin))) throw new DeployError('Set FOREVERLINK_STAGING_ORIGIN to a dedicated staging hostname.')
  if (!cloudOriginShape.test(origin)) {
    throw new DeployError('Set FOREVERLINK_CLOUD_ORIGIN to the canonical HTTPS origin without a trailing slash.')
  }
  // The default legacy origin belongs to the default deployment. A custom primary origin starts without one.
  const legacyList = staging ? '' : env.FOREVERLINK_CLOUD_LEGACY_ORIGINS ?? (env.FOREVERLINK_CLOUD_ORIGIN ? '' : cloudLegacyOrigins)
  const legacy = [...new Set(legacyList.split(/[\s,]+/).filter(Boolean))].filter(value => value !== origin)
  if (legacy.some(value => !cloudOriginShape.test(value))) {
    throw new DeployError('Set FOREVERLINK_CLOUD_LEGACY_ORIGINS to canonical HTTPS origins without trailing slashes, separated by commas.')
  }
  const origins = [origin, ...legacy]
  const isWorkersDev = value => new URL(value).hostname.endsWith('.workers.dev')
  if (origins.some(value => isWorkersDev(value) && !parseWorkersDevOrigin(value, name))) {
    throw new DeployError(`Use the ${name} Worker name in the workers.dev origin.`)
  }
  const workersDev = origins.some(isWorkersDev)
  // Wrangler creates the DNS record and certificate for each custom domain on deploy.
  const routes = origins.filter(value => !isWorkersDev(value)).map(value => ({pattern: new URL(value).hostname, custom_domain: true}))
  return JSON.stringify({
    name,
    main: '../../cloud/worker.mjs',
    compatibility_date: '2026-03-17',
    workers_dev: workersDev,
    preview_urls: false,
    ...(routes.length ? {routes} : {}),
    ...(accountId ? {account_id: accountId} : {}),
    observability: {enabled: true, logs: {enabled: true, invocation_logs: false}, traces: {enabled: false}},
    version_metadata: {binding: 'DEPLOYMENT_VERSION'},
    ...(env.CLOUD_CPU_MS ? {limits: {cpu_ms: integer(env.CLOUD_CPU_MS, 10, 300_000, 10)}} : {}),
    ratelimits: [
      {name: 'ENROLLMENT_RATE', namespace_id: staging ? '41003' : '41001', simple: {limit: 90, period: 60}},
      {name: 'REGISTRATION_RATE', namespace_id: staging ? '41004' : '41002', simple: {limit: 30, period: 60}},
      {name: 'UPLOAD_RATE', namespace_id: staging ? '41008' : '41005', simple: {limit: 20, period: 60}},
      {name: 'MCP_RATE', namespace_id: staging ? '41009' : '41006', simple: {limit: 60, period: 60}},
      {name: 'SOCKET_RATE', namespace_id: staging ? '41010' : '41007', simple: {limit: 10, period: 60}},
      {name: 'CONNECT_RATE', namespace_id: staging ? '41012' : '41011', simple: {limit: 30, period: 60}},
    ],
    secrets: {required: ['CLOUD_SIGNING_KEY', ...(staging ? ['CLOUD_STAGING_KEY'] : [])]},
    rules: [{type: 'Text', globs: ['**/*.html']}],
    vars: {
      CLOUD_ORIGIN: origin,
      ...(legacy.length ? {CLOUD_LEGACY_ORIGINS: legacy.join(',')} : {}),
      CLOUD_ENABLED: env.CLOUD_ENABLED,
      ...(staging ? {CLOUD_SYNTHETIC_ONLY: '1'} : {}),
      CLOUD_LIVE_INTERVAL_SECONDS: String(liveInterval(env)),
      CLOUD_DAILY_QUESTIONS: String(questionLimit(env)),
      CLOUD_DAILY_PROTOCOL: String(protocolLimit(env)),
      CLOUD_DAILY_UPLOADS: String(uploadLimit(env)),
      CLOUD_DAILY_BYTES: String(byteLimit(env)),
      CLOUD_GLOBAL_DAILY_QUESTIONS: String(globalRequestLimit(env, 'read')),
      CLOUD_GLOBAL_DAILY_PROTOCOL: String(globalRequestLimit(env, 'protocol')),
      CLOUD_GLOBAL_DAILY_UPLOADS: String(globalRequestLimit(env, 'upload')),
      CLOUD_GLOBAL_DAILY_STATUS: String(globalRequestLimit(env, 'status')),
      CLOUD_GLOBAL_DAILY_BYTES: String(globalByteLimit(env)),
      ...Object.fromEntries(['CONNECT_LOCAL', 'CLOUD_UPLOADS_PAUSED', 'CLOUD_LIVE_MODE', 'CLOUD_OWNER_RECOVERY', 'CLOUD_OPENAI_CHALLENGE', 'CLOUD_MUSE_CHALLENGE', 'CLOUD_SIGNING_KEY_ID',
        'CLOUD_PREVIOUS_SIGNING_KEY_ID', 'CLOUD_PREVIOUS_SIGNING_KEY_UNTIL', 'CLOUD_SIGNUP_DAILY', 'CLOUD_ARMORY_DAILY',
        'CLOUD_REGISTER_DAILY', 'CLOUD_ENROLLMENT_PAUSED', 'CLOUD_ENROLLMENT_CUTOFF_PERCENT', 'CLOUD_TURNSTILE_SITE_KEY', 'CLOUD_ENROLLMENT_CHALLENGE']
        .filter(key => env[key] !== undefined).map(key => [key, env[key]])),
    },
    durable_objects: {bindings: [
      {name: 'ACCOUNTS', class_name: 'CloudAccount'},
      {name: 'REGISTRY', class_name: 'CloudRegistry'},
      {name: 'USAGE', class_name: 'CloudUsage'},
      {name: 'PUBLIC_AUCTIONS', class_name: 'PublicAuctionMarket'},
    ]},
    migrations: [{tag: 'v1', new_sqlite_classes: ['CloudAccount', 'CloudRegistry']},
      {tag: 'v2-usage', new_sqlite_classes: ['CloudUsage']},
      {tag: 'v3-public-auctions', new_sqlite_classes: ['PublicAuctionMarket']}],
    triggers: {crons: ['17 * * * *']},
  }, null, 2) + '\n'
}

export function parseWorkersDevOrigin(output, name) {
  if (!isWorkerName(name)) return null
  const pattern = new RegExp(`^https://${name}\\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.workers\\.dev$`)
  return stripVTControlCharacters(output).split('\n').map(line => line.trim()).find(line => pattern.test(line)) ?? null
}

export function resolveAccountId(identity, configuredId) {
  if (configuredId) return configuredId
  if (identity.accounts?.length > 1) {
    throw new DeployError('Use npm run deploy -- --account-id <id> or set CLOUDFLARE_ACCOUNT_ID to choose a Cloudflare account.')
  }
  const accountId = identity.accounts?.[0]?.id
  if (!accountId) throw new DeployError('Set CLOUDFLARE_ACCOUNT_ID or pass --account-id <id> to select a Cloudflare account.')
  return accountId
}

function legacyPrivateEntrypoint(main) {
  if (main === 'oauth.mjs' || main === './oauth.mjs' || main === '.\\oauth.mjs') return privateMain
}

function wrangler(args, {config = wranglerFile, accountId, entrypoint, allowMissingWorker = false} = {}) {
  const env = {...process.env, WRANGLER_WRITE_LOGS: 'false', WRANGLER_LOG: 'log', WRANGLER_SEND_METRICS: 'false'}
  if (accountId) env.CLOUDFLARE_ACCOUNT_ID = accountId
  const login = args[0] === 'login'
  if (args[0] === 'deploy') {
    // Wrangler 4.171.1 auto-registers workers.dev in agent sessions. Keep registration in the dashboard.
    const agentMarkers = ['OPENCODE', 'OPENCODE_BIN_PATH', 'OPENCODE_SERVER', 'OPENCODE_APP_INFO', 'OPENCODE_MODES',
      'CLAUDECODE', 'PAGER', 'ANTIGRAVITY_AGENT', 'ANTIGRAVITY_PROJECT_ID', 'GEMINI_CLI', 'CODEX_THREAD_ID',
      'REPLIT_MODE', 'AIDER_API_KEY', 'npm_config_yes', 'CODEIUM_EDITOR_APP_ROOT', 'CRUSH', 'AGENT', 'AI_AGENT',
      'AMP_CURRENT_THREAD_ID', 'AUGMENT_AGENT', 'QWEN_CODE', 'GIT_PAGER', 'PI_CODING_AGENT']
    for (const marker of agentMarkers) delete env[marker]
    if (env.HOME === '/home/jules' && env.USER === 'swebot') delete env.USER
  }
  const commandArgs = entrypoint ? [args[0], entrypoint, ...args.slice(1)] : args
  const result = spawnSync(process.execPath, [wranglerCli, ...commandArgs, '--config', config], {
    cwd: root, encoding: 'utf8', stdio: login ? 'inherit' : 'pipe', windowsHide: true, env,
  })
  if (result.error || result.status !== 0) {
    if (allowMissingWorker && /\[code: (?:10007|10090)\]/.test(stripVTControlCharacters(result.stderr ?? ''))) return '[]'
    if (args[0] === 'deploy' && /register a workers\.dev subdomain before publishing to workers\.dev|or register a workers\.dev subdomain here:/i.test(
      stripVTControlCharacters(`${result.stdout ?? ''}\n${result.stderr ?? ''}`))) {
      throw new DeployError('Enable a workers.dev subdomain in the Cloudflare dashboard under Workers & Pages, then rerun npm run deploy.')
    }
    const command = args[0] === 'kv' ? args.slice(0, 3).join(' ') : args[0]
    throw new DeployError(`Wrangler failed at ${command}. Check your account, configuration and network.`)
  }
  return result.stdout ?? ''
}

function whoami() {
  try { return JSON.parse(wrangler(['whoami', '--json'])) } catch { return null }
}

async function read(path) {
  try { return await readFile(path, 'utf8') }
  catch (error) { if (error.code === 'ENOENT') return null; throw error }
}

async function replacePrivate(path, contents) {
  const temp = path + '.' + randomBytes(8).toString('hex') + '.tmp'
  try {
    await writeFile(temp, contents, {mode: 0o600, flag: 'wx'})
    await rename(temp, path)
  } finally {
    await rm(temp, {force: true})
  }
}

async function prepareNamespace(raw, config, accountId) {
  const binding = config.kv_namespaces?.find(row => row.binding === 'OAUTH_KV')
  if (!binding || !/^[a-f0-9]{32}$/i.test(binding.id)) throw new DeployError('Set the OAUTH_KV namespace binding in wrangler.toml.')
  if (binding.id !== placeholder) return raw
  const title = `${config.name}-OAUTH_KV`
  const list = () => JSON.parse(wrangler(['kv', 'namespace', 'list'], {accountId}))
  let namespace = list().find(row => row.title === title)
  if (!namespace) {
    wrangler(['kv', 'namespace', 'create', title, '--no-update-config'], {accountId})
    namespace = list().find(row => row.title === title)
  }
  if (!/^[a-f0-9]{32}$/i.test(namespace?.id ?? '')) {
    throw new DeployError('Set OAUTH_KV to the created namespace ID in wrangler.toml, then rerun.')
  }
  const pattern = new RegExp(`(binding\\s*=\\s*["']OAUTH_KV["'][^\\S\\r\\n]*\\r?\\n[ \\t]*id\\s*=\\s*["'])${placeholder}(?=["'])`)
  const updated = raw.replace(pattern, (_, prefix) => prefix + namespace.id)
  if (updated === raw) throw new DeployError('Keep the template’s OAUTH_KV binding and ID on consecutive lines or set its ID manually.')
  await replacePrivate(wranglerFile, updated)
  return updated
}

async function deploy({name, 'account-id': requestedAccount}) {
  let raw = await read(wranglerFile)
  const previous = JSON.parse(await read(configFile) ?? '{}')
  if (raw === null) {
    if (previous.worker_origin) throw new DeployError(wrongWorker)
    raw = renderWranglerConfig(await readFile(template, 'utf8'), {
      name, accountId: requestedAccount, ownerId: `owner-${randomBytes(4).toString('hex')}`,
    })
    await writeFile(wranglerFile, raw, {mode: 0o600, flag: 'wx'})
  }
  const config = parse(raw)
  let origin = config.vars?.OAUTH_ORIGIN
  const needsOrigin = origin === pendingOrigin || origin === legacyPendingOrigin
  if (!isWorkerName(config.name) || !/^https:\/\/[a-z0-9.-]+$/.test(origin ?? '') ||
    origin.endsWith('.your-subdomain.workers.dev') || !config.vars?.OAUTH_OWNER_ID ||
    (needsOrigin && !templateOriginLine.test(raw))) {
    throw new DeployError('Set name, OAUTH_ORIGIN and OAUTH_OWNER_ID in wrangler.toml first.')
  }
  if (name && name !== config.name) throw new DeployError('Use --name in a checkout without wrangler.toml to choose a different Worker name.')
  if (origin.endsWith('.workers.dev') && !new URL(origin).hostname.startsWith(config.name + '.')) {
    throw new DeployError('OAUTH_ORIGIN must match the Worker name and your workers.dev subdomain.')
  }
  if (previous.worker_origin && (needsOrigin || previous.worker_origin !== origin)) throw new DeployError(wrongWorker)
  if (requestedAccount && config.account_id && requestedAccount !== config.account_id) {
    throw new DeployError('Use the account_id already set in wrangler.toml or deploy from a separate checkout to change accounts.')
  }
  const generated = () => randomBytes(32).toString('base64url')
  const writeToken = previous.write_token ?? generated()
  const ownerToken = previous.owner_token ?? generated()
  if ([writeToken, ownerToken].some(value => typeof value !== 'string' || value.length < 32 || value.length > 256) ||
      writeToken === ownerToken) throw new DeployError('Set separate valid write_token and owner_token values in your private config.')

  let identity = whoami()
  if (identity?.loggedIn !== true) {
    try { wrangler(['login']) } catch {}
    identity = whoami()
    if (identity?.loggedIn !== true) throw new DeployError('Sign in with npx wrangler login, then rerun npm run deploy.')
  }
  const accountId = resolveAccountId(identity, requestedAccount || config.account_id || process.env.CLOUDFLARE_ACCOUNT_ID)
  if (!config.account_id && (needsOrigin || requestedAccount)) {
    raw = withAccountId(raw, accountId)
    await replacePrivate(wranglerFile, raw)
  }
  raw = await prepareNamespace(raw, config, accountId)

  // Keep the same keys for a retry, and keep the companion on its previous mode until deployment succeeds.
  const configured = {...previous, write_token: writeToken, owner_token: ownerToken}
  if (!needsOrigin) configured.worker_origin = origin
  await replacePrivate(configFile, JSON.stringify(configured, null, 2) + '\n')
  const folder = await mkdtemp(join(wranglerDir, 'secrets-'))
  try {
    const secrets = join(folder, 'bindings.json')
    await writeFile(secrets, JSON.stringify({WRITE_TOKEN: writeToken, OWNER_TOKEN: ownerToken}), {mode: 0o600, flag: 'wx'})
    const deployArgs = ['deploy', '--secrets-file', secrets]
    const deployment = {accountId, entrypoint: legacyPrivateEntrypoint(config.main)}
    if (needsOrigin) {
      // The .invalid origin rejects requests until the second deploy sets the real origin.
      origin = parseWorkersDevOrigin(wrangler(deployArgs, deployment), config.name)
      if (!origin) throw new DeployError('Wrangler did not report a workers.dev URL for the Worker. Check the workers.dev route and rerun npm run deploy.')
      await replacePrivate(wranglerFile, withTemplateOrigin(raw, origin))
    }
    const output = wrangler(deployArgs, deployment)
    if (!/^Current Version ID: /m.test(stripVTControlCharacters(output))) {
      throw new DeployError('Wrangler did not confirm a deployed version. Check your Worker configuration and rerun npm run deploy.')
    }
  } finally {
    await rm(folder, {recursive: true, force: true})
  }
  await replacePrivate(configFile, JSON.stringify({...configured, worker_origin: origin, mode: 'cloudflare'}, null, 2) + '\n')
  console.log(`MCP URL: ${origin}/mcp
In ChatGPT on the web, open Plugins (or Apps), add a custom MCP server and select OAuth.
Use dynamic client registration. If ChatGPT shows a callback, copy that exact URL into CHATGPT_REDIRECT_URI and rerun this command.
Connect and enter owner_token from your private forever.config.json only on your Worker’s consent page.
Run python3 companion/companion.py --once to send the first snapshot, then python3 companion/launch_agent.py --install to keep uploading at sign-in.`)
}

async function deployDemo(dryRun, accountId) {
  const folder = join(wranglerDir, 'demo')
  const config = join(folder, 'wrangler.json')
  const lock = join(folder, 'deploy-lock')
  await mkdir(folder, {recursive: true})
  try { await mkdir(lock) }
  catch (error) {
    if (error.code === 'EEXIST') throw new DeployError('Use one demo deploy per checkout and remove .wrangler/demo/deploy-lock only if it is idle.')
    throw error
  }
  try {
    await replacePrivate(config, renderDemoConfig(accountId))
    if (dryRun) {
      wrangler(['deploy', '--dry-run', '--outdir', join(folder, 'dry-run')], {config})
      console.log('ForeverLink demo dry run passed.')
      return
    }
    const output = wrangler(['deploy'], {config, accountId})
    const origin = parseWorkersDevOrigin(output, demoName)
    if (!origin || !/^Current Version ID: /m.test(stripVTControlCharacters(output))) {
      throw new DeployError('Wrangler did not confirm the demo Worker version and workers.dev URL.')
    }
    console.log(`Demo MCP URL: ${origin}/mcp (no authentication)`)
    if (process.env.FOREVERLINK_DEMO_DOMAIN) console.log(`Demo custom domain: https://${process.env.FOREVERLINK_DEMO_DOMAIN}/mcp`)
  } finally {
    await rmdir(lock)
  }
}

function command(program, args) {
  return spawnSync(program, args, {cwd: root, encoding: 'utf8', timeout: 30_000})
}

export function greenCI(runs, head) {
  return Array.isArray(runs) && runs.some(run => run.headSha === head && run.conclusion === 'success')
}

function releaseHead(skip) {
  const git = command('git', ['rev-parse', 'HEAD'])
  const head = git.stdout?.trim()
  if (git.status !== 0 || !/^[a-f0-9]{40}$/.test(head)) throw new DeployError('Could not read the exact Git HEAD.')
  const status = command('git', ['status', '--porcelain'])
  if (status.status !== 0 || status.stdout.trim()) throw new DeployError('Deploy from a clean checkout so that the artifact matches CI.')
  if (skip) {
    console.warn(`WARNING: skipping the exact-HEAD CI check for ${head}.`)
    return head
  }
  const run = command('gh', ['run', 'list', '--workflow', 'ci.yml', '--commit', head, '--status', 'success', '--json', 'headSha,conclusion'])
  let entries
  try { entries = JSON.parse(run.stdout) } catch {}
  if (run.status !== 0 || !greenCI(entries, head)) throw new DeployError(`CI must have a successful run for ${head}. Emergency override: --skip-ci-check.`)
  return head
}

function hostedAccount(value) {
  const id = value ?? process.env.CLOUDFLARE_ACCOUNT_ID
  if (!/^[a-f0-9]{32}$/i.test(id ?? '')) throw new DeployError('Set an explicit Cloudflare account ID with --account-id or CLOUDFLARE_ACCOUNT_ID.')
  return id
}

export function previousVersions(deployments) {
  if (!Array.isArray(deployments)) throw new DeployError('Unexpected deployment history from Wrangler.')
  // Wrangler emits the list oldest first.
  const current = deployments.at(-1)
  if (!current) return []
  if (!Array.isArray(current.versions) || !current.versions.length || current.versions.some(({version_id, percentage}) =>
    !/^[a-f0-9-]{36}$/i.test(version_id ?? '') || !Number.isFinite(percentage))) throw new DeployError('Could not resolve the active Worker version.')
  return current.versions.map(({version_id, percentage}) => ({id: version_id, percentage}))
}

async function deployCloud(dryRun, accountId, staging, head, firstDeploy) {
  const folder = join(wranglerDir, staging ? 'staging' : 'cloud')
  const config = join(folder, 'wrangler.json')
  const lock = join(folder, 'deploy-lock')
  await mkdir(folder, {recursive: true})
  try { await mkdir(lock) }
  catch (error) {
    if (error.code === 'EEXIST') throw new DeployError('Use one Cloud deploy per checkout. Remove its deploy-lock only when idle.')
    throw error
  }
  try {
    const raw = renderCloudConfig(accountId, process.env, staging)
    await replacePrivate(config, raw)
    if (dryRun) {
      wrangler(['deploy', '--dry-run', '--outdir', join(folder, 'dry-run')], {config})
      console.log('ForeverLink Cloud dry run passed.')
      return
    }
    const file = staging ? process.env.FOREVERLINK_STAGING_SECRETS_FILE : process.env.FOREVERLINK_CLOUD_SECRETS_FILE
    const {vars, durable_objects: bindings, migrations, name} = JSON.parse(raw)
    const active = previousVersions(JSON.parse(stripVTControlCharacters(
      wrangler(['deployments', 'list', '--json'], {config, accountId, allowMissingWorker: firstDeploy}))))
    if (!firstDeploy && !active.length) throw new DeployError('No previous version found. Use --first-deploy only for a new Worker.')
    if (firstDeploy && active.length) throw new DeployError('The Worker already has a deployment. Omit --first-deploy.')
    const previous = active.map(version => {
      const details = JSON.parse(stripVTControlCharacters(
        wrangler(['versions', 'view', version.id, '--json'], {config, accountId})))
      const bindings = details.resources?.bindings?.filter(binding => binding.type === 'durable_object_namespace')
        .map(({name, class_name, namespace_id, script_name}) => ({name, class_name, namespace_id, script_name}))
      if (!bindings?.length) throw new DeployError('Could not record the existing Durable Object bindings.')
      return {...version, bindings}
    })
    const record = {name, accountId, head, previous, bindings, migrations, at: new Date().toISOString(),
      capacity: Object.fromEntries(Object.entries(vars).filter(([key]) => key.includes('DAILY') || key.endsWith('_PAUSED') || key === 'CLOUD_ENABLED'))}
    const recordFile = join(folder, `release-${Date.now()}.json`)
    await replacePrivate(recordFile, JSON.stringify(record, null, 2) + '\n')
    const output = wrangler(['deploy', ...(file ? ['--secrets-file', file] : [])], {config, accountId})
    const version = /^Current Version ID: ([a-f0-9-]{36})/im.exec(stripVTControlCharacters(output))?.[1]
    if (!version) throw new DeployError('Wrangler did not confirm the ForeverLink Cloud version.')
    await replacePrivate(recordFile, JSON.stringify({...record, version}, null, 2) + '\n')
    console.log(`Rollback record written to ${recordFile}`)
    console.log(`ForeverLink Cloud MCP URL: ${vars.CLOUD_ORIGIN}/mcp`)
    for (const legacy of vars.CLOUD_LEGACY_ORIGINS?.split(',') ?? []) console.log(`Still served for existing connections: ${legacy}/mcp`)
  } finally {
    await rmdir(lock)
  }
}

async function main(args) {
  let options
  try { options = parseArgs({args, options: {
    name: {type: 'string'}, 'account-id': {type: 'string'}, demo: {type: 'boolean'}, cloud: {type: 'boolean'},
    staging: {type: 'boolean'}, site: {type: 'boolean'}, 'self-host': {type: 'boolean'}, 'dry-run': {type: 'boolean'},
    'skip-ci-check': {type: 'boolean'}, 'first-deploy': {type: 'boolean'},
  }}).values }
  catch { throw new DeployError(usage) }
  if (options.name !== undefined && !isWorkerName(options.name)) {
    throw new DeployError('Use a Worker name of 1–63 lowercase letters, digits or hyphens, starting with a letter or digit.')
  }
  if (options['account-id'] !== undefined && !/^[a-f0-9]{32}$/i.test(options['account-id'])) {
    throw new DeployError('Use a 32-character hexadecimal Cloudflare account ID with --account-id.')
  }
  const targets = ['cloud', 'staging', 'demo', 'site', 'self-host'].filter(target => options[target])
  if (targets.length !== 1) throw new DeployError(usage)
  if (options.name && !options['self-host']) throw new DeployError('--name applies only to --self-host.')
  if (options['first-deploy'] && !(options.cloud || options.staging)) throw new DeployError('--first-deploy applies only to hosted Cloud targets.')
  const dryRun = options['dry-run']
  if (dryRun && options['skip-ci-check']) throw new DeployError('--skip-ci-check applies only to a live deployment.')
  let accountId = options['account-id']
  if (options.cloud || options.staging) {
    if (!['0', '1'].includes(process.env.CLOUD_ENABLED)) throw new DeployError('Set CLOUD_ENABLED explicitly to 0 or 1.')
    if (!dryRun) accountId = hostedAccount(accountId)
    const head = dryRun ? undefined : releaseHead(options['skip-ci-check'])
    return deployCloud(dryRun, accountId, options.staging, head, options['first-deploy'])
  }
  if (!dryRun) releaseHead(options['skip-ci-check'])
  if (options.demo) return deployDemo(dryRun, accountId)
  if (options.site) {
    if (!dryRun) await verifySiteDownloads()
    const config = join(root, 'site', 'wrangler.site.toml')
    const args = dryRun ? ['--dry-run', '--outdir', join(wranglerDir, 'site-dry-run')] : []
    const output = wrangler(['deploy', ...args], {config, accountId})
    if (!dryRun && !/^Current Version ID: /m.test(stripVTControlCharacters(output))) throw new DeployError('Wrangler did not confirm the site version.')
    console.log(dryRun ? 'Site dry run passed.' : 'Site Worker version confirmed.')
    return
  }
  await mkdir(wranglerDir, {recursive: true})
  if (options['dry-run']) {
    const nameArgs = options.name ? ['--name', options.name] : []
    const local = await read(wranglerFile)
    wrangler(['deploy', '--dry-run', '--outdir', join(wranglerDir, 'dry-run'), ...nameArgs], {
      config: local === null ? template : wranglerFile,
      entrypoint: local === null ? undefined : legacyPrivateEntrypoint(parse(local).main),
    })
    console.log('Wrangler dry run passed.')
    return
  }
  const lock = join(wranglerDir, 'deploy-lock')
  try { await mkdir(lock) }
  catch (error) {
    if (error.code === 'EEXIST') throw new DeployError('Use one deploy per checkout and remove .wrangler/deploy-lock only if no deployment is running.')
    throw error
  }
  try { await deploy(options) }
  finally { await rmdir(lock) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(process.argv.slice(2)) }
  catch (error) {
    // Never forward Wrangler logs, TOML parse errors, or secret-bearing command output.
    console.error(error instanceof DeployError
      ? error.message : 'Deployment setup failed. Check your private config files and Wrangler installation.')
    process.exitCode = 1
  }
}
