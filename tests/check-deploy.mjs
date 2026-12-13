import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {parse} from 'smol-toml'
import {greenCI, previousVersions, isWorkerName, parseWorkersDevOrigin, renderCloudConfig, renderDemoConfig, renderWranglerConfig, resolveAccountId} from '../server/deploy.mjs'

const template = await readFile(new URL('../examples/wrangler.example.toml', import.meta.url), 'utf8')
const accountId = 'a'.repeat(32)
const secondId = 'b'.repeat(32)
const name = 'guild-mcp'
const origin = 'https://guild-mcp.example-account.workers.dev'

for (const valid of ['foreverlink', 'forever-mcp', '0', 'a'.repeat(63)]) assert.equal(isWorkerName(valid), true)
for (const invalid of ['', '-guild', 'Guild', 'guild.mcp', 'guild/mcp', 'guild\n', 'a'.repeat(64)]) {
  assert.equal(isWorkerName(invalid), false)
}

const rendered = parse(renderWranglerConfig(template, {name, ownerId: 'owner-0123abcd', origin, accountId}))
assert.equal(rendered.name, name)
assert.equal(rendered.main, 'server/oauth.mjs')
assert.equal(rendered.account_id, accountId)
assert.equal(rendered.vars.OAUTH_OWNER_ID, 'owner-0123abcd')
assert.equal(rendered.vars.OAUTH_ORIGIN, origin)
assert.deepEqual(rendered.kv_namespaces, parse(template).kv_namespaces)
assert.deepEqual(rendered.durable_objects, parse(template).durable_objects)
assert.deepEqual(rendered.triggers, parse(template).triggers)
const defaults = parse(renderWranglerConfig(template, {ownerId: 'owner-00000000'}))
assert.equal(defaults.name, 'foreverlink')
assert.equal(new URL(defaults.vars.OAUTH_ORIGIN).hostname, 'foreverlink.invalid')
assert.equal(defaults.account_id, undefined)
assert.equal(defaults.vars.DEMO_MODE, undefined)

assert.deepEqual(JSON.parse(renderDemoConfig(undefined, {})), {
  name: 'foreverlink-demo', main: '../../demo/worker.mjs', compatibility_date: '2025-06-01',
  workers_dev: true, preview_urls: false, vars: {DEMO_MODE: '1'},
})
assert.equal(JSON.parse(renderDemoConfig(accountId)).account_id, accountId)
assert.deepEqual(JSON.parse(renderDemoConfig(undefined, {FOREVERLINK_DEMO_DOMAIN: 'demo.example.org'})).routes,
  [{pattern: 'demo.example.org', custom_domain: true}])
assert.equal(JSON.parse(renderDemoConfig(undefined, {})).routes, undefined)
assert.throws(() => renderDemoConfig(undefined, {FOREVERLINK_DEMO_DOMAIN: 'https://demo.example.org/'}), /FOREVERLINK_DEMO_DOMAIN/)

const cloud = JSON.parse(renderCloudConfig(accountId, {FOREVERLINK_CLOUD_ORIGIN: 'https://cloud.example.org', CLOUD_ENABLED: '1'}))
assert.equal(cloud.name, 'foreverlink-cloud')
assert.equal(cloud.main, '../../cloud/worker.mjs')
assert.equal(cloud.account_id, accountId)
assert.equal(cloud.workers_dev, false)
assert.deepEqual(cloud.routes, [{pattern: 'cloud.example.org', custom_domain: true}])
assert.deepEqual(cloud.secrets.required, ['CLOUD_SIGNING_KEY'])
assert.deepEqual(cloud.migrations[0].new_sqlite_classes, ['CloudAccount', 'CloudRegistry'])
assert.deepEqual(cloud.migrations[1].new_sqlite_classes, ['CloudUsage'])
assert.deepEqual(cloud.migrations[2].new_sqlite_classes, ['PublicAuctionMarket'])
assert.ok(cloud.durable_objects.bindings.some(binding => binding.name === 'PUBLIC_AUCTIONS' && binding.class_name === 'PublicAuctionMarket'))
assert.ok(cloud.durable_objects.bindings.some(binding => binding.name === 'USAGE' && binding.class_name === 'CloudUsage'))
assert.equal(cloud.vars.CLOUD_ORIGIN, 'https://cloud.example.org')
assert.equal(cloud.vars.CLOUD_ENABLED, '1')
assert.equal(cloud.vars.CONNECT_LOCAL, undefined)
assert.equal(cloud.ratelimits.find(binding => binding.name === 'CONNECT_RATE').simple.limit, 30)
assert.equal(cloud.observability.logs.invocation_logs, false)
assert.equal(cloud.observability.logs.enabled, true)
assert.equal(cloud.vars.CLOUD_DAILY_UPLOADS, '360')
assert.equal(cloud.vars.CLOUD_DAILY_PROTOCOL, '2000')
assert.equal(cloud.limits, undefined)
assert.equal(cloud.vars.CLOUD_GLOBAL_DAILY_UPLOADS, '12000')
assert.equal(cloud.vars.CLOUD_GLOBAL_DAILY_PROTOCOL, '12000')
const budget = JSON.parse(renderCloudConfig(undefined, {
  CLOUD_ENABLED: '0',
  CLOUD_DAILY_PROTOCOL: '1000',
  CLOUD_GLOBAL_DAILY_PROTOCOL: '8000',
  CLOUD_GLOBAL_DAILY_REQUESTS: '20000',
  CLOUD_GLOBAL_DAILY_BYTES: '1073741824',
  CLOUD_EXEMPT_ACCOUNTS: 'synthetic-account-config-input',
})).vars
assert.equal(budget.CLOUD_GLOBAL_DAILY_UPLOADS, '20000')
assert.equal(budget.CLOUD_DAILY_PROTOCOL, '1000')
assert.equal(budget.CLOUD_GLOBAL_DAILY_PROTOCOL, '8000')
assert.equal(budget.CLOUD_GLOBAL_DAILY_BYTES, '1073741824')
assert.equal(budget.CLOUD_EXEMPT_ACCOUNTS, undefined)
assert.throws(() => renderCloudConfig(undefined, {}), /CLOUD_ENABLED explicitly/)
// The default Cloud deploy serves the custom domain and keeps the original workers.dev host for existing connections.
const hosted = JSON.parse(renderCloudConfig(undefined, {CLOUD_ENABLED: '1'}))
assert.equal(hosted.workers_dev, true)
assert.deepEqual(hosted.routes, [{pattern: 'mcp.wowforeverlink.com', custom_domain: true}])
assert.equal(hosted.vars.CLOUD_ORIGIN, 'https://mcp.wowforeverlink.com')
assert.ok(hosted.vars.CLOUD_LEGACY_ORIGINS.endsWith('.workers.dev'))
const moved = JSON.parse(renderCloudConfig(undefined, {CLOUD_ENABLED: '1', FOREVERLINK_CLOUD_ORIGIN: 'https://cloud.example.org',
  FOREVERLINK_CLOUD_LEGACY_ORIGINS: 'https://foreverlink-cloud.example-account.workers.dev, https://old.example.org,https://cloud.example.org'}))
assert.equal(moved.workers_dev, true)
assert.deepEqual(moved.routes, [{pattern: 'cloud.example.org', custom_domain: true}, {pattern: 'old.example.org', custom_domain: true}])
assert.equal(moved.vars.CLOUD_LEGACY_ORIGINS, 'https://foreverlink-cloud.example-account.workers.dev,https://old.example.org')
const workersOnly = JSON.parse(renderCloudConfig(undefined, {CLOUD_ENABLED: '1', FOREVERLINK_CLOUD_ORIGIN: 'https://foreverlink-cloud.example-account.workers.dev'}))
assert.equal(workersOnly.workers_dev, true)
assert.equal(workersOnly.routes, undefined)
assert.equal(workersOnly.vars.CLOUD_LEGACY_ORIGINS, undefined)
assert.equal(JSON.parse(renderCloudConfig(undefined, {CLOUD_ENABLED: '1', FOREVERLINK_CLOUD_LEGACY_ORIGINS: ''})).workers_dev, false)
assert.throws(() => renderCloudConfig(undefined, {CLOUD_ENABLED: '1', FOREVERLINK_CLOUD_LEGACY_ORIGINS: 'https://old.example.org/'}), /LEGACY_ORIGINS/)
assert.throws(() => renderCloudConfig(undefined, {CLOUD_ENABLED: '1', FOREVERLINK_CLOUD_LEGACY_ORIGINS: origin}), /foreverlink-cloud Worker name/)
assert.throws(() => renderCloudConfig(undefined, {CLOUD_ENABLED: '1', FOREVERLINK_CLOUD_ORIGIN: 'https://example.org/cloud'}), /canonical HTTPS/)
assert.throws(() => renderCloudConfig(undefined, {CLOUD_ENABLED: '1', FOREVERLINK_CLOUD_ORIGIN: origin}), /foreverlink-cloud Worker name/)

const legacyConfig = template.replace('name = "foreverlink"', 'name = "forever-mcp"')
  .replace('https://foreverlink.invalid', 'https://forever-mcp.invalid')
const resumedConfig = parse(renderWranglerConfig(legacyConfig, {ownerId: 'owner-00000000', origin}))
assert.equal(resumedConfig.name, 'forever-mcp')
assert.equal(resumedConfig.vars.OAUTH_ORIGIN, origin)

const deployOutput = `Uploaded guild-mcp (2.15 sec)
Deployed guild-mcp triggers (0.91 sec)
  ${origin}
  schedule: */30 * * * *
Current Version ID: 00000000-0000-4000-8000-000000000000`
assert.equal(parseWorkersDevOrigin(deployOutput, name), origin)
assert.equal(parseWorkersDevOrigin(deployOutput.replace(origin, `\x1b[32m${origin}\x1b[0m`), name), origin)
assert.equal(parseWorkersDevOrigin(deployOutput.replace(origin, 'https://other.example-account.workers.dev'), name), null)
assert.equal(parseWorkersDevOrigin(`${origin}/mcp\n${origin}.example.org\nhttps://preview-${name}.example-account.workers.dev`, name), null)
assert.equal(parseWorkersDevOrigin('You need to register a workers.dev subdomain before publishing to workers.dev', name), null)

const firstAccount = {id: accountId, name: 'Personal'}
const secondAccount = {id: secondId, name: 'Work'}
assert.equal(resolveAccountId({accounts: [firstAccount]}), accountId)
assert.throws(() => resolveAccountId({accounts: [firstAccount, secondAccount]}), /--account-id.*CLOUDFLARE_ACCOUNT_ID/)
assert.equal(resolveAccountId({accounts: [firstAccount, secondAccount]}, secondId), secondId)
assert.equal(resolveAccountId({accounts: []}, accountId), accountId)

console.log('Deploy setup checks passed.')

const staging = JSON.parse(renderCloudConfig(accountId, {
  CLOUD_ENABLED: '1', CONNECT_LOCAL: '1', FOREVERLINK_STAGING_ORIGIN: 'https://staging.example.org',
}, true))
assert.equal(staging.name, 'foreverlink-cloud-staging')
assert.equal(staging.vars.CLOUD_SYNTHETIC_ONLY, '1')
assert.equal(staging.vars.CONNECT_LOCAL, '1')
assert.equal(staging.vars.CLOUD_LEGACY_ORIGINS, undefined)
assert.notEqual(staging.ratelimits[0].namespace_id, hosted.ratelimits[0].namespace_id)
assert.throws(() => renderCloudConfig(accountId, {CLOUD_ENABLED: '1', FOREVERLINK_STAGING_ORIGIN: hosted.vars.CLOUD_ORIGIN}, true), /dedicated/)
assert.equal(greenCI([{headSha: 'other', conclusion: 'success'}, {headSha: 'exact', conclusion: 'failure'}], 'exact'), false)
assert.equal(greenCI([{headSha: 'exact', conclusion: 'success'}], 'exact'), true)
const version = '00000000-0000-4000-8000-000000000000'
assert.deepEqual(previousVersions([{versions: [{version_id: version, percentage: 100}]}]), [{id: version, percentage: 100}])

const previous = '00000000-0000-4000-8000-000000000001'
assert.deepEqual(previousVersions([{versions: [{version_id: previous, percentage: 100}]},
  {versions: [{version_id: version, percentage: 80}, {version_id: previous, percentage: 20}]}]),
  [{id: version, percentage: 80}, {id: previous, percentage: 20}])
