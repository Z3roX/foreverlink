import assert from 'node:assert/strict'
import {Client} from '@modelcontextprotocol/sdk/client/index.js'
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import data from '../demo/character.json' with {type: 'json'}
import demo from '../demo/worker.mjs'
import normal from '../server/worker.mjs'
import {needsMarket} from '../server/mcp-core.mjs'
import {checkIconRoutes, checkServerIcons} from './check-icons.mjs'

const site = 'https://demo.example'
const env = new Proxy({DEMO_MODE: '1'}, {get(target, key) {
  assert.equal(key, 'DEMO_MODE', 'The demo must not access data bindings or credentials')
  return target[key]
}})
const mcp = (method, params) => JSON.stringify({jsonrpc: '2.0', id: 1, method, params})
const post = (worker, bindings, body = mcp('tools/list'), path = '/mcp', headers = {}) =>
  worker.fetch(new Request(site + path, {method: 'POST', headers, body, duplex: 'half'}), bindings)
const fixtureReadKey = 'r'.repeat(40)
const privateEnv = {
  READ_TOKEN: fixtureReadKey,
  DATA: {get: key => ({latest: data.snapshot, catalog: data.db})[key]},
}

await checkIconRoutes(path => demo.fetch(new Request(site + path), env))
assert.equal((await post(demo, env, '{}', '/icon.png')).status, 404)
assert.equal((await post(normal, privateEnv)).status, 401)
assert.equal((await post(normal, privateEnv, undefined, '/mcp?DEMO_MODE=1&demo=1', {'X-Demo-Mode': '1', DEMO_MODE: '1'})).status, 401)
for (const binding of [undefined, '0', true, 1]) {
  assert.equal((await post(demo, {DEMO_MODE: binding}, undefined, '/mcp?DEMO_MODE=1', {'X-Demo-Mode': '1'})).status, 404)
}
for (const path of ['/snapshot', '/live', '/live/market', '/questdb', '/authorize', '/token', '/register']) {
  assert.equal((await demo.fetch(new Request(site + path, {method: 'PUT', body: '{}'}), env)).status, 404, path)
  assert.equal((await post(demo, env, '{}', path)).status, 404, path)
}
assert.equal((await demo.fetch(new Request(site + '/mcp'), env)).status, 405)
assert.equal((await demo.fetch(new Request(site + '/live'), env)).status, 404)
assert.equal((await post(demo, env, undefined, '/mcp', {Origin: 'https://elsewhere.example'})).status, 403)
assert.equal((await post(demo, env, undefined, '/mcp', {Origin: site})).status, 200)
assert.equal((await post(demo, env, '{}', '/mcp', {'Content-Length': '32769'})).status, 413)
assert.equal((await post(demo, env, ' '.repeat(32768))).status, 400)
let cancelled = false
const body = new ReadableStream({
  pull(controller) { controller.enqueue(new Uint8Array(16384)) },
  cancel() { cancelled = true },
})
const tooLarge = await post(demo, env, body, '/mcp', {})
assert.equal(tooLarge.status, 413)
assert.equal(tooLarge.headers.get('Cache-Control'), 'no-store')
assert.ok(cancelled)

const client = new Client({name: 'demo-fixture', version: '1.0.0'})
const transport = new StreamableHTTPClientTransport(new URL(site + '/mcp'), {
  fetch: (input, init) => demo.fetch(new Request(input, init), env),
})
try {
  await client.connect(transport)
  checkServerIcons(client.getServerVersion(), site)
  assert.ok(client.getServerCapabilities().resources)
  assert.doesNotMatch(client.getInstructions(), /start\b[^.]*character[^.]*sources/i)
  const {tools} = await client.listTools()
  for (const key of [tool => tool._meta?.ui?.resourceUri, tool => tool._meta?.['openai/outputTemplate']]) {
    assert.deepEqual(tools.filter(key).map(tool => tool.name), ['character_card'], 'only the card tool may mount a widget')
  }
  assert.deepEqual(tools.map(t => t.name), ['character', 'journal', 'equipment', 'economy', 'activity', 'readiness', 'combat', 'professions', 'character_card', 'send_feedback'])
  const views = [
    'sources overview detail status talents pvp armory', 'quests chain attunements standing reputation next news',
    'upgrades value', 'wealth income price history listings flips craft inventory', 'farm dungeon', 'raid loadout',
    'encounters group', 'recipes', 'overview raid',
  ]
  assert.deepEqual(tools.filter(t => t.annotations.readOnlyHint).map(t => t.inputSchema.properties.view.enum), views.map(v => v.split(' ')))
  for (const tool of tools) {
    assert.deepEqual(tool.annotations, {title: tool.title, readOnlyHint: tool.name !== 'send_feedback', destructiveHint: false,
      openWorldHint: tool.name === 'character'})
    assert.match(tool.description, /synthetic sample character/)
    assert.match(tool.description, /https:\/\/github\.com\/hubeiqiao\/foreverlink/)
    assert.deepEqual(tool._meta.securitySchemes, [{type: 'noauth'}])
  }
  const {resources} = await client.listResources()
  for (const [name, route] of [
    ['character', /overview:.*summary.*detail:.*stats.*crit/i], ['journal', /standing:.*current.*reputation:.*farm/i],
    ['economy', /wealth:.*gold.*history:.*current.*craft:.*cost/i], ['readiness', /raid:.*hit/i],
    ['character_card', /overview:.*card.*raid:.*checklist/i],
  ]) assert.match(tools.find(t => t.name === name).inputSchema.properties.view.description, route)
  const character = tools.find(t => t.name === 'character')
  assert.match(character.description, /character_card with view overview/)
  const renderer = tools.find(t => t.name === 'character_card')
  for (const [uri, mimeType] of [
    [renderer._meta['openai/outputTemplate'], 'text/html+skybridge'],
    [renderer._meta.ui.resourceUri, 'text/html;profile=mcp-app'],
  ]) {
    assert.equal(resources.find(row => row.uri === uri).mimeType, mimeType)
    const {contents: [widget]} = await client.readResource({uri})
    assert.equal(widget.mimeType, mimeType)
    assert.ok(Buffer.byteLength(widget.text) < 25000)
    assert.match(widget.text, /window\.openai\?\.toolOutput/)
    assert.doesNotMatch(widget.text, /\brealm\b/i)
  }
  await assert.rejects(client.readResource({uri: 'ui://foreverlink/missing.html'}), /Unknown resource/)
  for (const args of [{}, {view: 'detail'}, {view: 'armory'}, {view: 'overview', section: 'bank'},
    {view: 'raid', armory: 'other-character'}]) {
    await assert.rejects(client.callTool({name: 'character_card', arguments: args}), /Unknown tool or view/)
  }
  const samples = {}
  for (const tool of tools) for (const view of tool.inputSchema.properties.view.enum ?? []) {
    const args = {view, ...(view === 'raid' ? {instance: 'Onyxia'} : {}), ...(view === 'chain' ? {quest: '5121'} : {}),
      ...(['price', 'history', 'inventory'].includes(view) ? {item: '16000'} : {})}
    const result = await client.callTool({name: tool.name, arguments: args})
    const route = tool.name + '/' + view
    assert.equal(result.structuredContent.demo, true, route)
    assert.equal(Object.hasOwn(result.structuredContent, 'card'), ['character', 'character_card'].includes(tool.name), route)
    assert.equal(JSON.parse(result.content[0].text).demo, true)
    assert.doesNotMatch(result.content[0].text, /"realm"\s*:/i)
    assert.doesNotMatch(JSON.stringify(result.structuredContent), /"realm"\s*:/i)
    samples[tool.name === 'character_card' ? `card_${view}` : view] = result.structuredContent
  }
  assert.ok(Buffer.byteLength(JSON.stringify(samples.sources)) < 8 * 1024, 'sources structured result budget')
  const {src, as_of, why, ...availableViews} = samples.sources.tools
  assert.deepEqual(availableViews, Object.fromEntries(tools.filter(tool => tool.annotations.readOnlyHint)
    .map((tool, i) => [tool.name, views[i].split(' ').filter(view => view !== 'inventory')])))
  assert.equal(needsMarket.has('whoami'), false)
  const targeted = (await client.callTool({name: 'equipment',
    arguments: {view: 'upgrades', slot: 'trinket', perSlot: 1}})).structuredContent
  const ward = result => result.slots.find(s => s.slot === 'trinket').upgrades.find(row => row.item === 12065)
  const upgradeFacts = ({gain, itemLevel, owned, location}) => [gain, itemLevel, owned, location]
  assert.deepEqual(upgradeFacts(ward(targeted)), [59, 60, true, 'bank'])
  assert.deepEqual(upgradeFacts(ward(samples.upgrades)), upgradeFacts(ward(targeted)))
  const {card} = samples.card_overview
  assert.deepEqual([card.name, card.level, card.race, card.class, card.copper, card.itemLevel],
    ['Demohunter', 60, 'NightElf', 'HUNTER', 1843725, 57.6])
  assert.equal(card.equipment.length, 6)
  assert.equal(card.equipment[0].quality, 4)
  assert.equal(samples.raid.attunement.owned, 1)
  assert.equal(samples.raid.ammo.count, 860)
  assert.equal(samples.raid.pet.happiness, 3)
  assert.equal(samples.raid.resistances.fire, 0)
  assert.deepEqual(samples.card_overview, samples.overview)
  const {card: raidCard, ...raidData} = samples.card_raid
  assert.ok(raidCard.raid.checklist.some(row => row.status === 'missing_fire_resistance'))
  assert.deepEqual(raidData, samples.raid)
  assert.match(samples.raid.resistance_note, /Fix before raid/)
  const plan = samples.raid.resistance_plan
  assert.deepEqual(plan.owned_swaps.map(row => [row.item, row.location, row.fire_resistance]),
    [[16309, 'bags', 15], [12065, 'bank', 7], [11311, 'bank', 4]])
  assert.equal(plan.additional_enchant.fire_resistance, 15)
  assert.equal(plan.owned_item_gain, 26)
  assert.equal(plan.reachable_unbuffed, 41)
  for (const location of ['bags', 'bank', 'mail']) {
    const result = await client.callTool({name: 'character', arguments: {view: 'detail', section: location}})
    assert.deepEqual(result.structuredContent.card, card, location)
    const items = result.structuredContent[location].items
    for (const swap of plan.owned_swaps.filter(row => row.location === location)) {
      assert.ok(items.some(item => item.id === swap.item && item.count > 0 && item.name === swap.name))
    }
  }
  assert.deepEqual(samples.quests.readyToTurnIn, ['High Chief Winterfall', 'Hameya’s Plea'])
  assert.equal(samples.recipes.recipes.Engineering.recipes.length, 3)
  const [fight] = samples.encounters.encounters
  assert.deepEqual([fight.rank.rank, fight.split.owner.boss, fight.mana.minPct, fight.threat], [9, 91200, 2, null])
  assert.ok(Buffer.byteLength(JSON.stringify(samples.encounters)) < 12 * 1024)
  assert.equal(samples.recipes.recipes.Mining.recipes.length, 2)
  const [tube] = samples.craft.plans
  assert.equal(tube.recipe, 'Thorium Tube')
  assert.deepEqual([tube.canCraftNow, tube.copper.profitIfBuyingAllReagents, tube.copper.neutralProfitBuyingAll], [5, 7875, 11750])
  for (const house of ['faction', 'neutral']) {
    assert.equal(samples.history.series[house].latest.depth.length, 2)
    assert.ok(samples.listings.listings.some(row => row.house === house))
  }
  const framework = samples.listings.sellThrough.find(row => row.item === 4382 && row.house === 'faction')
  assert.deepEqual([framework.open, framework.sold, framework.expired, framework.sellThroughRate], [2, 1, 9, 0.1])
  assert.equal(samples.farm.zones.length, 3)
  assert.equal(samples.farm.zones[0].zone, 'Winterspring')
  assert.ok(samples.loadout.missing.some(spell => spell.name === 'Tranquilizing Shot'))
} finally {
  await client.close()
}

// Even if a stored record has a name, overview and raid do not expand normal identity disclosure.
const auth = {Authorization: 'Bearer ' + fixtureReadKey}
for (const view of ['overview', 'raid']) {
  const normalReply = await post(normal, privateEnv, mcp('tools/call', {name: 'character_card', arguments: {view}}), '/mcp', auth)
  const {result} = await normalReply.json()
  assert.equal(result.structuredContent.demo, undefined)
  assert.equal(result.structuredContent.card.name, null)
  assert.doesNotMatch(JSON.stringify(result.structuredContent.card), /"realm"\s*:/i)
  assert.doesNotMatch(JSON.stringify(result), /Demohunter/)
}
const normalResource = await post(normal, privateEnv, mcp('resources/list'), '/mcp', auth)
assert.ok((await normalResource.json()).result.resources.some(row => row.mimeType === 'text/html+skybridge'))
console.log('Demo MCP, icons, widget resources, sample outputs, and private route isolation passed.')
