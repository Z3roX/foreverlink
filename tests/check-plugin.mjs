// Checks the AI plugin package: manifests for ChatGPT (Agent Plugins) and Claude, the MCP entries, skill
// frontmatter and the tools they name, the absence of secrets, and a reproducible ZIP.
// Usage: node tests/check-plugin.mjs [path/to/ForeverLink-plugin.zip]  (the optional ZIP must match a fresh build)
import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {crc32, inflateRawSync} from 'node:zlib'
import {addonVersion, build, pluginFiles, project, zip} from '../tools/build-plugin.mjs'
import {tools} from '../server/tool-query.mjs'

const MCP_URL = 'https://mcp.wowforeverlink.com/mcp'
const read = path => readFileSync(resolve(project, path), 'utf8')
const toc = read('addon/ForeverLink/ForeverLink.toc').match(/^## Version:\s*(\S+)\s*$/m)[1]
assert.equal(await addonVersion(), toc)
for (const path of ['plugin.json', '.claude-plugin/plugin.json']) {
  assert.ok(!('version' in JSON.parse(read('integrations/plugin/' + path))), `${path}: the build stamps the version from the toc`)
}
const files = await pluginFiles()
const json = name => JSON.parse(files.get(name).toString('utf8'))

// ZIP reader for the central directory written by tools/build-plugin.mjs.
function unzip(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  assert.ok(end >= 0, 'end of central directory')
  const count = buffer.readUInt16LE(end + 10)
  let at = buffer.readUInt32LE(end + 16)
  const entries = new Map()
  for (let i = 0; i < count; i++) {
    assert.equal(buffer.readUInt32LE(at), 0x02014b50, 'central header')
    const method = buffer.readUInt16LE(at + 10), crc = buffer.readUInt32LE(at + 16)
    const packed = buffer.readUInt32LE(at + 20), size = buffer.readUInt32LE(at + 24)
    const nameLength = buffer.readUInt16LE(at + 28), extra = buffer.readUInt16LE(at + 30), comment = buffer.readUInt16LE(at + 32)
    const local = buffer.readUInt32LE(at + 42)
    const name = buffer.subarray(at + 46, at + 46 + nameLength).toString('utf8')
    assert.equal(buffer.readUInt32LE(local), 0x04034b50, name)
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28)
    const raw = buffer.subarray(start, start + packed)
    const data = method === 8 ? inflateRawSync(raw) : method === 0 ? raw : assert.fail(`${name}: compression ${method}`)
    assert.equal(data.length, size, name)
    assert.equal(crc32(data), crc, name)
    assert.ok(!entries.has(name), `duplicate ${name}`)
    entries.set(name, data)
    at += 46 + nameLength + extra + comment
  }
  return entries
}

// Package layout. Both products accept the manifest at the archive root.
// More skills can be dropped into integrations/plugin/skills/<name>/SKILL.md; these three must stay.
const skills = [...files.keys()].filter(f => f.startsWith('skills/'))
for (const skill of ['auction-house-plan', 'personal-fight-review', 'raid-readiness']) assert.ok(skills.includes(`skills/${skill}/SKILL.md`), skill)
assert.ok(skills.every(f => /^skills\/[a-z0-9-]+\/SKILL\.md$/.test(f)), 'one SKILL.md per skill folder')
const expected = ['.claude-plugin/plugin.json', '.mcp.json', 'LICENSE', 'README.md', 'assets/foreverlink-icon.png',
  'assets/foreverlink-logo.png', 'mcp.json', 'plugin.json', ...skills]
assert.deepEqual([...files.keys()], expected)
assert.ok(!readdirSync(resolve(project, 'integrations/plugin')).includes('bin'), 'a top-level bin/ stops Claude from installing the plugin')

// Manifests: one identity for both products, version from the addon.
const portable = json('plugin.json'), claude = json('.claude-plugin/plugin.json')
assert.equal(portable.$schema, 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json')
for (const manifest of [portable, claude]) {
  assert.equal(manifest.name, 'foreverlink')
  assert.match(manifest.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  assert.equal(manifest.version, toc, 'plugin version follows addon/ForeverLink/ForeverLink.toc')
  assert.deepEqual(manifest.author, {name: 'Restar', url: 'https://wowforeverlink.com'})
  assert.equal(manifest.homepage, 'https://wowforeverlink.com')
  assert.equal(manifest.repository, 'https://github.com/hubeiqiao/foreverlink')
  assert.equal(manifest.license, 'MIT')
  assert.ok(manifest.description.length > 40 && manifest.description.length <= 1024)
}
for (const key of ['description', 'keywords']) assert.deepEqual(claude[key], portable[key], key)
assert.equal(claude.displayName, 'ForeverLink')
assert.ok(files.has(claude.icon.replace(/^\.\//, '')), 'Claude icon is packaged')
assert.equal(claude.privacyPolicyUrl, 'https://mcp.wowforeverlink.com/privacy')
const ui = portable.extensions['com.openai'].interface
assert.equal(ui.displayName, 'ForeverLink')
assert.equal(ui.developerName, 'Restar')
assert.ok(ui.shortDescription.length <= 30 && ui.longDescription.length <= 4000)
assert.ok(ui.defaultPrompt.length <= 3 && ui.defaultPrompt.every(p => p.length <= 128 && !p.includes('@')))
assert.deepEqual(ui.capabilities, ['Read'])
for (const key of ['websiteURL', 'supportURL', 'privacyPolicyURL', 'termsOfServiceURL']) assert.match(ui[key], /^https:\/\/[^/@#]+(?:\/|$)/, key)
for (const key of ['logo', 'composerIcon']) {
  const png = files.get(ui[key].replace(/^\.\//, ''))
  assert.ok(png, key)
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', key)
  assert.equal(png.readUInt32BE(16), png.readUInt32BE(20), `${key} is square`)
}

// MCP: exactly the hosted server, OAuth handled by the server, nothing per user.
const portableMcp = json('mcp.json'), claudeMcp = json('.mcp.json')
assert.equal(portableMcp.$schema, 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json')
assert.deepEqual(Object.keys(portableMcp.mcpServers), ['foreverlink'])
assert.deepEqual(claudeMcp, {mcpServers: {foreverlink: {type: 'http', url: MCP_URL}}})
const server = portableMcp.mcpServers.foreverlink
assert.equal(server.type, 'streamable-http')
assert.equal(server.url, MCP_URL)
const auth = server.extensions['com.openai'].auth
assert.equal(auth.type, 'oauth')
assert.deepEqual(auth.client, {mode: 'dcr'})
for (const key of ['authorizationUrl', 'tokenUrl', 'registrationUrl', 'resource']) assert.equal(new URL(auth[key]).origin, new URL(MCP_URL).origin, key)
assert.deepEqual(portableMcp.mcpServers, JSON.parse(read('plugins/foreverlink/mcp.json')).mcpServers,
  'same server and OAuth settings as the directory submission package')

// Skills: valid frontmatter, real tools and views, the shared rules.
const tool = new Map(tools.map(t => [t.name, t.inputSchema.properties.view?.enum ?? []]))
const serverText = readdirSync(resolve(project, 'server')).filter(f => f.endsWith('.mjs')).map(f => read('server/' + f)).join('\n')
for (const name of expected.filter(f => f.startsWith('skills/'))) {
  const dir = name.split('/')[1]
  const text = files.get(name).toString('utf8')
  const [, front, body] = text.match(/^---\n([\s\S]*?)\n---\n([\s\S]+)$/) ?? assert.fail(`${name}: frontmatter`)
  const meta = Object.fromEntries(front.split('\n').map(line => line.match(/^(\w+): (.+)$/)?.slice(1) ?? assert.fail(`${name}: ${line}`)))
  assert.deepEqual(Object.keys(meta), ['name', 'description'], name)
  assert.equal(meta.name, dir, 'skill name matches its folder')
  assert.match(meta.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  assert.ok(meta.description.length <= 1024 && /\. Use when /.test(meta.description), `${name}: trigger description`)
  assert.ok(!/claude|chatgpt/i.test(text), `${name}: provider-neutral`)
  assert.match(body, /`character` with `view: "status"`/, `${name}: status check first`)
  assert.ok(body.indexOf('view: "status"') < body.indexOf('##', body.indexOf('## Check') + 2), `${name}: status before anything else`)
  assert.match(body, /`companion_offline`[^\n]*ForeverLink helper[^\n]*reconnect ForeverLink/, `${name}: offline guidance`)
  assert.match(body, /no realms or servers\. Never ask for a realm, server or PvP type/, `${name}: realms`)
  assert.match(body, /Never suggest automation, bots,[^\n]*memory reading/, `${name}: no automation`)
  assert.match(body, /Never call WoW Forever a private server/, `${name}: wording`)
  assert.ok(body.includes('魔兽世界：无限'), `${name}: Chinese game name`)
  for (const [, toolName, view] of body.matchAll(/`([a-z_]+)` with `view: "([a-z]+)"`/g)) {
    assert.ok(tool.get(toolName)?.includes(view), `${name}: ${toolName} view ${view}`)
  }
  for (const [, span] of body.matchAll(/`([A-Za-z_][\w.]*)`/g)) {
    if (tool.has(span)) continue
    for (const part of span.split('.')) assert.ok(new RegExp(`\\b${part}\\b`).test(serverText), `${name}: ${span} is a tool field or value`)
  }
}
const auctionSkill = files.get('skills/auction-house-plan/SKILL.md').toString('utf8')
for (const basis of ['own_sales', 'market_drops', 'region_reference', 'vendor_sale', 'none']) assert.ok(auctionSkill.includes(`\`${basis}\``), basis)
assert.match(read('server/live-tools.mjs'), /sort: \{type: 'string', enum: \['turnover'/, 'craft plan still ranks by turnover by default')
const fightSkill = files.get('skills/personal-fight-review/SKILL.md').toString('utf8')
assert.match(fightSkill, /`combat` with `view: "encounters"`/)
assert.match(fightSkill, /`character` with `view: "talents"`/, 'spec comes from the talents view')
assert.match(fightSkill, /WoW Forever is not Classic Era/)
assert.match(fightSkill, /"unverified for Forever"/)
assert.match(fightSkill, /Never invent/)
const raidSkill = files.get('skills/raid-readiness/SKILL.md').toString('utf8')
assert.match(raidSkill, /`character_card` with `view: "raid"`/)
assert.match(raidSkill, /`readiness` with `view: "raid"`/)

// No secrets or per-user data: every player downloads the same file.
for (const [name, data] of files) {
  if (name.endsWith('.png')) continue
  const text = data.toString('utf8')
  assert.ok(!/[\r\t]/.test(text), `${name}: LF text`)
  assert.ok(!/\b(?:bearer|client_secret|api[_-]?key|owner_token|write_token|cloud_token|password|account[_-]?id)\b/i.test(text), `${name}: secret field`)
  assert.ok(!/[A-Za-z0-9_-]{32,}/.test(text.replace(/https:\/\/\S+/g, '')), `${name}: token-like string`)
  assert.ok(!/[\w.+-]+@[\w-]+\.[\w.]+/.test(text), `${name}: email address`)
  for (const url of text.match(/https?:\/\/[^\s)"'`]+/g) ?? []) {
    assert.match(url, /^https:\/\/(?:mcp\.)?wowforeverlink\.com(?:\/|$)|^https:\/\/github\.com\/hubeiqiao\/foreverlink$|^https:\/\/agent-plugins\.org\/schemas\//, `${name}: ${url}`)
  }
}

// The ZIP holds exactly these files, intact, and rebuilds byte for byte.
const dir = mkdtempSync(join(tmpdir(), 'flk-plugin-'))
const first = readFileSync(await build(join(dir, 'a.zip'))), second = readFileSync(await build(join(dir, 'b.zip')))
assert.ok(first.equals(second) && first.equals(zip(files)), 'reproducible ZIP')
const entries = unzip(first)
assert.deepEqual([...entries.keys()], expected)
for (const [name, data] of entries) {
  assert.deepEqual(data, files.get(name), name)
  assert.ok(!name.includes('\\') && !name.startsWith('/') && !name.split('/').includes('..') && name.split('/').length <= 20, name)
}
assert.ok(first.length < 1024 * 1024, 'small archive')
if (process.argv[2]) assert.ok(readFileSync(resolve(process.argv[2])).equals(first), `${process.argv[2]} matches a fresh build; run node tools/build-plugin.mjs`)

console.log(`plugin ok: ${entries.size} files, version ${toc}, ${first.length} bytes`)
