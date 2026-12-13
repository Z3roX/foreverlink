import assert from 'node:assert/strict'
import {test} from 'node:test'
import fixture from '../demo/character.json' with {type: 'json'}
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {handleMcp} from '../server/worker.mjs'

// Cached ChatGPT clients rely on these names, template URIs and card fields.
// The names include the flat catalog in 0.4.0 (7142b6e), before views (fab9960).
// A changed widget HTML needs a new URI.
const shippedTools = [
  'activity', 'attunements', 'character', 'character_card', 'combat', 'craft_plan',
  'dungeon_log', 'economy', 'equipment', 'farm_report', 'gear_upgrades', 'income',
  'journal', 'live_status', 'loadout_audit', 'my_auctions', 'my_combat', 'net_worth',
  'next_steps', 'price', 'price_history', 'professions', 'pvp_status', 'quest_chain',
  'quests', 'raid_ready', 'readiness', 'reputation', 'reputation_plan', 'summary',
  'talents', 'upgrade_per_gold', 'vendor_flips', 'whoami',
]
const cachedWidgets = [
  ['ui://foreverlink/character-card-v1.html', 'text/html;profile=mcp-app'],
  ['ui://foreverlink/character-card-skybridge-v1.html', 'text/html+skybridge'],
]
const toolsWithCachedTemplate = ['character']

const env = {DATA: {get: key => ({latest: fixture.snapshot, catalog: fixture.db})[key]}}
async function rpc(method, params, bindings = env) {
  const response = await handleMcp(new Request('https://fixture.example/mcp', {
    method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
  }), bindings)
  assert.equal(response.status, 200)
  const {result, error} = await response.json()
  assert.equal(error, undefined, error?.message)
  return result
}

test('tools/call accepts every shipped name and tools/list advertises the current tools', async () => {
  const id = fixture.snapshot.characters[0].id
  const argumentsByName = {
    character: {id},
    character_card: {view: 'overview'},
    price: {id, item: '16000'},
    price_history: {item: '16000'},
    quest_chain: {quest: '5121'},
  }
  for (const name of shippedTools) {
    const result = await rpc('tools/call', {name, arguments: argumentsByName[name] ?? {}})
    assert.ok(result && !result.isError, name)
    const {content, structuredContent} = result
    assert.ok(structuredContent && typeof structuredContent === 'object' && !Array.isArray(structuredContent), name)
    assert.equal(content?.[0]?.type, 'text', name)
    assert.ok(JSON.parse(content[0].text), name)
  }
  const {tools} = await rpc('tools/list')
  assert.deepEqual(tools.map(tool => tool.name),
    ['character', 'journal', 'equipment', 'economy', 'activity', 'readiness', 'combat', 'professions', 'character_card', 'send_feedback'])
})

test('cached widget URIs still resolve and fresh clients only mount character_card', async () => {
  for (const [uri, mimeType] of cachedWidgets) {
    const {contents: [widget]} = await rpc('resources/read', {uri})
    assert.equal(widget.uri, uri)
    assert.equal(widget.mimeType, mimeType)
    assert.match(widget.text, /function render\(output\)/)
  }
  const {tools} = await rpc('tools/list')
  const templateUris = [tool => tool._meta?.ui?.resourceUri, tool => tool._meta?.['openai/outputTemplate']]
  for (const [index, uriOf] of templateUris.entries()) {
    assert.deepEqual(tools.filter(uriOf).map(tool => [tool.name, uriOf(tool)]), [['character_card', cachedWidgets[index][0]]])
  }
})

test('the card fits alongside full pages and large character detail', async () => {
  const {snapshot, live, db, now} = structuredClone(fixture)
  const saved = snapshot.characters[0]
  const {sections} = live.characters[saved.id]
  const rows = Array.from({length: 49}, (_, i) => [50000 + i, 1])
  const names = Object.fromEntries(rows.map(([id]) => [id, '草'.repeat(280) + id]))
  snapshot.auctionItems.itemNamesZh = names
  const capture = data => ({source: 'general.log', eventTime: now - 1, data})
  sections.bags = capture({items: rows})
  sections.bank = capture({items: rows})
  sections.mail = capture({mails: rows.map(row => ({kind: 'own_character', days: 7, items: [row]}))})
  saved.questieCompleted = Array.from({length: 30000}, (_, i) => i + 1)
  const input = assembleState(snapshot, live, db)
  const env = {LIVE: {idFromName: () => 'fixture', get: () => ({
    callTool: (name, args, options) => callTool(name, args, input, now, options),
  })}}
  const detail = args => rpc('tools/call', {name: 'character', arguments: {view: 'detail', lang: 'zh', ...args}}, env)
  const checkSize = result => {
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 48 * 1024)
    assert.ok(result.structuredContent.card.equipment.length <= 6)
  }
  for (const section of ['bags', 'bank', 'mail']) {
    const found = []
    for (const offset of [0, 24, 48]) {
      const result = await detail({section, offset})
      checkSize(result)
      assert.equal(result.structuredContent.page, undefined, section + ' keeps its full page')
      const page = result.structuredContent[section]
      assert.equal(page.nextOffset, offset === 48 ? undefined : offset + 24, section)
      assert.ok(page.items.every(item => item.name === '草'.repeat(100)), section)
      found.push(...page.items.map(item => item.id))
    }
    assert.deepEqual(found, rows.map(([id]) => id), section)
  }
  const large = await detail({})
  checkSize(large)
  assert.ok(large.structuredContent.page?.truncated)
})

test('every character view and section supplies the cached v1 widget fields', async () => {
  const {tools} = await rpc('tools/list')
  const overview = await rpc('tools/call', {name: 'character_card', arguments: {view: 'overview'}})
  for (const name of toolsWithCachedTemplate) {
    const {inputSchema} = tools.find(tool => tool.name === name)
    const calls = [{}, ...inputSchema.properties.view.enum.map(view => ({view})),
      ...['bags', 'bank', 'mail', 'equipment', 'stats', 'hearthstone', 'travel'].map(section => ({view: 'detail', section}))]
    for (const args of calls) {
      const label = name + ' ' + JSON.stringify(args)
      const result = await rpc('tools/call', {name, arguments: args})
      const {card} = result.structuredContent
      assert.ok(card, label + ' must supply structuredContent.card')
      assert.deepEqual(card, overview.structuredContent.card, label)
      assert.deepEqual([card.name, card.level, card.class], [fixture.snapshot.characters[0].name ?? null, 60, 'HUNTER'], label)
      for (const key of ['race', 'itemLevel', 'copper', 'resistances', 'equipment']) assert.ok(Object.hasOwn(card, key), key)
      assert.equal(card.raid, undefined)
      assert.ok(card.resistances && !Array.isArray(card.resistances))
      assert.ok(card.equipment.length > 0 && card.equipment.length <= 6)
      for (const item of card.equipment) {
        assert.equal(typeof item.name, 'string')
        for (const key of ['itemLevel', 'quality']) assert.ok(item[key] === null || Number.isFinite(item[key]), key)
      }
    }
  }
})
