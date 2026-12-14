import assert from 'node:assert/strict'
import {spawnSync} from 'node:child_process'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js'

const stateDir = await mkdtemp(join(tmpdir(), 'foreverlink-switch-'))
const client = new Client({name: 'Local character switch test', version: '1.0.0'})
const server = fileURLToPath(new URL('../server/local-mcp.mjs', import.meta.url))
const druid = '00112233-00000001'
const warlock = '00112233-00000002'
const now = Date.now() / 1000
const write = (file, value) => writeFile(join(stateDir, file), JSON.stringify(value))
const health = () => spawnSync(process.execPath, [server, '--state-dir', stateDir, '--health'], {encoding: 'utf8'})
const capture = (id, job, level, money) => ({
  currentCharacter: id,
  heartbeat: {at: now, gameRunning: true},
  characters: {[id]: {sections: {
    player: {data: {class: job, level, money}, source: 'general.log', eventTime: now},
    bags: {data: {items: [[money, 1]]}, source: 'general.log', eventTime: now},
  }}},
})

try {
  await write('latest.json', {characters: [{id: druid, job: 'DRUID', level: 38, copper: 111}],
    savedUTC: {}, markets: {}})
  await write('live-state.json', capture(druid, 'DRUID', 38, 111))
  await client.connect(new StdioClientTransport({
    command: process.execPath,
    args: [server, '--state-dir', stateDir],
    stderr: 'inherit',
  }))
  const ask = async args => (await client.callTool({name: 'character', arguments: args})).structuredContent
  assert.equal((await ask({view: 'sources'})).character.id, druid)

  // The companion follows the switch before WoW writes the new character's SavedVariables.
  await write('live-state.json', capture(warlock, 'WARLOCK', 32, 222))
  const active = await ask({view: 'sources'})
  assert.equal(active.character.id, warlock)
  assert.equal(active.character.class, 'WARLOCK')
  assert.equal(active.character.copper, 222)
  assert.doesNotMatch(JSON.stringify(active), /DRUID|00112233-00000001/)
  const detail = await ask({view: 'detail', section: 'bags', id: warlock})
  assert.equal(detail.bags.items[0].id, 222)
  const liveHealth = health()
  assert.equal(liveHealth.status, 0)
  const status = JSON.parse(liveHealth.stdout)
  assert.equal(status.character, 'resolved')
  assert.equal(status.snapshot, false)
  const overview = await ask({view: 'overview'})
  assert.deepEqual(overview.characters.map(({id, job}) => ({id, job})), [{id: warlock, job: 'WARLOCK'}])

  // An unchanged profile can be older than a recent live heartbeat from its owner.
  const quiet = capture(warlock, 'WARLOCK', 32, 222)
  const sections = quiet.characters[warlock].sections
  sections.player.eventTime = now - 3600
  sections.beat = {data: {t: now}, source: 'general.log', eventTime: now}
  await write('live-state.json', quiet)
  const quietHealth = health()
  assert.equal(quietHealth.status, 0)
  assert.equal(JSON.parse(quietHealth.stdout).capture, 'stale')

  // A heartbeat from another character cannot confirm the selected owner.
  quiet.characters[druid] = capture(druid, 'DRUID', 38, 111).characters[druid]
  quiet.characters[druid].sections.beat = sections.beat
  delete sections.beat
  await write('live-state.json', quiet)
  assert.equal(health().status, 1)

  await write('latest.json', {characters: [{id: warlock, job: 'WARLOCK', level: 32, copper: 222}],
    savedUTC: {}, markets: {}})
  await write('live-state.json', capture(druid, 'DRUID', 38, 111))
  assert.equal((await ask({view: 'sources'})).character.id, druid)

  // Installations without a live owner can still read their saved snapshot.
  await rm(join(stateDir, 'live-state.json'))
  assert.equal((await ask({view: 'sources'})).character.id, warlock)
  console.log('Local MCP follows the active character on the same connection while the snapshot is still stale')
} finally {
  await client.close()
  await rm(stateDir, {recursive: true, force: true})
}
