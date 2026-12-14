import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {normalizeUpload, dispatchMcp} from '../server/worker.mjs'
import {resolveTool} from '../server/tool-query.mjs'

const id = 'x-1', at = 1796400005
const snapshot = {savedUTC: {'x-BagBrother': new Date((at + 60) * 1000).toISOString()},
  characters: [{id, name: 'Fixtureprivate', job: 'HUNTER', level: 60, equipment: []}]}
const read = (state, tool, args, renderCard = false) =>
  callTool(resolveTool(tool, args), args, state, at + 61, {renderCard}).structuredContent

test('Addon captures equipment and bag names through the companion and Worker upload projections', () => {
  const dir = mkdtempSync(join(tmpdir(), 'foreverlink-capture-'))
  try {
    const path = join(dir, 'live.json')
    execFileSync('python3', ['tests/make_live_fixture.py', path, 'feedback', '--upload'])
    const wire = JSON.parse(readFileSync(path, 'utf8'))
    assert.equal(wire.characters[id].sections.equip.data.items[0][1], 15411)
    assert.equal(wire.characters[id].sections.bags.data.itemNames[9902453], '测试草药')
    const {doc} = normalizeUpload('/live', wire, {hosted: true})
    const live = assembleState(snapshot, doc)
    const capture = doc.characters[id].sections.equip
    const saved = structuredClone(snapshot)
    saved.characters[0].readiness = {equip: {eventTime: capture.eventTime, data: capture.data}}
    for (const state of [live, assembleState(saved, null)]) {
      const {equipment} = read(state, 'character', {view: 'detail', section: 'equipment'})
      assert.deepEqual([equipment[0].id, equipment[0].enchant.id], [15411, 1503])
      assert.ok(equipment[0].as_of)
      const {enchants, slots} = read(state, 'equipment', {view: 'upgrades'})
      assert.ok(slots.some(slot => slot.current.some(row => row.item === 15411)))
      assert.ok(enchants.as_of)
    }
    const bags = read(live, 'character', {view: 'detail', section: 'bags'}).bags
    assert.equal(bags.items.find(row => row.id === 9902453).name, '测试草药')
    const inv = read(live, 'economy', {view: 'inventory', item: '测试草药'})
    assert.deepEqual([inv.item, inv.name, inv.bags.count], [9902453, '测试草药', 10])
    const {card} = read(live, 'character_card', {view: 'overview'}, true)
    assert.equal(card.name, 'Hunterx')
    assert.equal(card.nameHidden, undefined)
    const {character} = read(live, 'character', {view: 'sources'})
    assert.equal(character.name, 'Hunterx')
    assert.equal(character.nameHidden, undefined)
    assert.equal(read(live, 'character', {view: 'overview'}).characters[0].name, 'Hunterx')
    assert.equal(read(live, 'character', {view: 'status'}).characterName, 'Hunterx')
    assert.doesNotMatch(JSON.stringify(doc), /Dawnbringer/)
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('Status and sources explain a newer helper with an older loaded addon', () => {
  const live = {currentCharacter: id, heartbeat: {at, companionVersion: '0.4.28'},
    characters: {[id]: {client: {data: {version: '0.4.25'}}, sections: {}}}}
  for (const view of ['status', 'sources']) {
    const {feed} = read(assembleState(snapshot, live), 'character', {view})
    assert.match(feed.explain, /0\.4\.25.*0\.4\.28/)
    assert.match(feed.explain, /fully quit.*restart/i)
    assert.match(feed.explain, /\/reload.*enough/)
    assert.match(feed.explain, /Legacy talent progress.*exploration/)
  }
})

test('Combat encounters can answer from recent NPC damage without a boss result', () => {
  const wire = {version: 1, currentCharacter: id, characters: {[id]: {sections: {recentDamageTaken: {
    eventTime: at, source: 'combatlog', data: {rows: [
      {npc: 'Fixture Whelp', spell: 'Fixture Fire', total: 90, hits: 2, lastAt: at, ignored: 'fixture'},
    ]},
  }}}}}
  const {doc} = normalizeUpload('/live', wire, {hosted: true})
  const state = assembleState(snapshot, doc)
  const args = {view: 'encounters'}
  const result = read(state, 'combat', args)
  assert.equal(result.status, 'known')
  assert.deepEqual(result.encounters, [])
  assert.deepEqual(result.recentDamageTaken.rows.map(row => [row.npc, row.spell, row.total, row.hits, row.lastAt]),
    [['Fixture Whelp', 'Fixture Fire', 90, 2, new Date(at * 1000).toISOString()]])
  assert.equal(result.recentDamageTaken.rows[0].ignored, undefined)
  const expired = callTool(resolveTool('combat', args), args, state, at + 601).structuredContent
  assert.equal(expired.recentDamageTaken.status, 'unknown')
})

test('Existing companions can resolve bag names from captured gear and uploaded catalogs', () => {
  const snap = {...snapshot, auctionItems: {itemNamesZh: {11: '目录材料'}}}
  const live = {currentCharacter: id, characters: {[id]: {sections: {
    equip: {data: {items: [[1, 21, {name: 'Fixture Helm'}]]}},
    bags: {data: {items: [[11, 2], [21, 1], [31, 1], [41, 1]], gear: [[31, 1, {name: '装袋长靴'}]]}},
  }}}}
  const input = assembleState(snap, live, {gear: {items: {41: ['目录锁甲']}}})
  const expected = [[11, '目录材料'], [21, 'Fixture Helm'], [31, '装袋长靴'], [41, '目录锁甲']]
  assert.deepEqual(read(input, 'character', {view: 'detail', section: 'bags'}).bags.items.map(row => [row.id, row.name]), expected)
  for (const [item, name] of expected) assert.equal(read(input, 'economy', {view: 'inventory', item}).name, name)
})

test('Missing heartbeat guides the player in both diagnostic views', () => {
  for (const live of [null, {currentCharacter: id, characters: {[id]: {sections: {}}}}]) {
    for (const view of ['status', 'sources']) {
      const {feed} = read(assembleState(snapshot, live), 'character', {view})
      assert.match(feed.explain, /Task Scheduler/)
      assert.match(feed.explain, /launchctl kickstart/)
      assert.match(feed.explain, /\/flk sync/)
    }
  }
})

test('Invalid routes give valid choices without echoing the input', async () => {
  const invalid = async (name, args) => {
    const req = {jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args}}
    const {error} = await (await dispatchMcp(req, 'https://fixture.invalid', {})).json()
    assert.equal(error.code, -32602)
    assert.doesNotMatch(error.message, /Fixtureprivate/)
    return error.message
  }
  assert.match(await invalid('equipment', {view: 'Fixtureprivate'}), /upgrades.*value/)
  assert.match(await invalid('character_card', {}), /overview.*raid/)
  assert.match(await invalid('character_card', {view: 'overview', Fixtureprivate: true}), /"view":"overview"/)
  assert.match(await invalid('Fixtureprivate', {}), /tools\/list/)
})

test('a stale saved hello record does not hide an addon that already writes newer sections', async () => {
  const {loadedAddonVersion} = await import('../server/live-tools.mjs')
  assert.equal(loadedAddonVersion({client: {data: {version: '0.4.28'}}, sections: {legacyChallenges: {data: {}}}}), '0.4.29')
  assert.equal(loadedAddonVersion({client: {data: {version: '0.4.25'}}, sections: {exploration: {data: {}}}}), '0.4.28')
  assert.equal(loadedAddonVersion({client: {data: {version: '0.4.25'}}, sections: {}}), '0.4.25')
})

test('Overview, sources and the card report experience and the live level over a stale saved level', () => {
  const saved = {...snapshot, characters: [{...snapshot.characters[0], level: 6}]}
  const live = {currentCharacter: id, heartbeat: {at, companionVersion: '0.4.31'}, characters: {[id]: {sections: {
    player: {eventTime: at, source: 'general.log', data: {level: 9, xp: 4000, xpMax: 6500, class: 'MAGE'}}}}}}
  const state = assembleState(saved, live)
  const overview = read(state, 'character', {view: 'overview'}, true)
  const row = overview.characters.find(char => char.id === id)
  assert.equal(row.level, 9)
  const {level, xp, xpMax, xpToLevel, percent} = row.experience
  assert.deepEqual({level, xp, xpMax, xpToLevel, percent}, {level: 9, xp: 4000, xpMax: 6500, xpToLevel: 2500, percent: 61.5})
  assert.equal(overview.card.xpPercent, 61.5)
  assert.equal(read(state, 'character', {view: 'sources'}).character.experience.xpToLevel, 2500)
  const maxed = assembleState(saved, {...live, characters: {[id]: {sections: {
    player: {eventTime: at, source: 'general.log', data: {level: 60, xp: 0, xpMax: 217400}}}}}})
  assert.equal(read(maxed, 'character', {view: 'overview'}).characters[0].experience, undefined)
})
