import assert from 'node:assert/strict'
import {test} from 'node:test'
import {buildToolResult, evidenceFor} from '../../server/evidence.mjs'
import {executeTool, resolveTool, tools} from '../../server/tool-query.mjs'
import {fixture} from '../eval/fixture.mjs'
import {gearUpgrades} from '../../server/gear-tools.mjs'
import {questAllowedFor, questChain} from '../../server/quest-tools.mjs'
import {contextQuery} from '../../server/context-tools.mjs'
import {auctionCost, characterCash, feedStatus, liveQuery} from '../../server/live-tools.mjs'
import registry from '../../data/forever_content.json' with {type: 'json'}
import {blockedInstance} from '../../server/forever-content.mjs'

const NOW = 1796403000
function rng(seed) {
  return n => (((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n)
}
const sample = (seed, large = false) => {
  const f = fixture(NOW - seed, large)
  Object.assign(f.live.characters[f.id].sections, f.market.scans[f.id])
  return {...f, gear: f.db.gear, farm: f.live.farm, combat: f.live.combat}
}
const call = (f, name, args = {}) => executeTool(name, {id: f.id, ...args}, f, NOW)

function walk(value, parent, path = '', sharedCapture = false) {
  if (Array.isArray(value)) return value.forEach((v, i) => walk(v, parent, path + '[' + i + ']', sharedCapture))
  if (value && typeof value === 'object') {
    if (sharedCapture) return Object.entries(value).forEach(([k, v]) => walk(v, parent, path + '.' + k, true))
    assert.equal(typeof value.src, 'string', path)
    assert.ok(value.src.length, path)
    assert.ok(Object.hasOwn(value, 'as_of'), path)
    if (value.as_of === null) assert.equal(typeof value.why, 'string', path)
    else assert.ok(Number.isFinite(Date.parse(value.as_of)), path)
    return Object.entries(value).filter(([k]) => !['src', 'as_of', 'why'].includes(k))
      .forEach(([k, v]) => walk(v, value, path + '.' + k,
        path.endsWith('.legacy.challenges') && ['items', 'byCategory', 'nextEasiest'].includes(k)))
  }
  assert.ok(parent?.src, path)
  if (value === null) assert.ok(parent.why, path)
  if (typeof value === 'number') assert.ok(Number.isFinite(value), path)
}

test('observed_or_unknown and checkout_contract across all advertised views and aliases', () => {
  const random = rng(49394), seen = new Set()
  assert.equal(tools.length, 10)
  for (let i = 0; i < 20; i++) {
    const f = sample(i)
    const c = f.live.characters[f.id]
    if (i % 2) c.sections.legacyChallenges = {eventTime: NOW - i, source: 'general.log',
      data: {items: [{id: 62031, completed: false, criteriaCount: 6, criteria: [{i: 1, done: false, have: 0, need: 1}]}]}}
    for (const key of ['bags', 'equip', 'quests', 'pvp', 'ahScan', 'auras', 'spellbook']) {
      if (random(3) === 0) delete c.sections[key]
    }
    const params = {item: '2453', quest: '90001', instance: 'Barrow Deeps', limit: 4}
    for (const t of tools) for (const view of t.inputSchema.properties.view.enum ?? []) {
      const legacy = resolveTool(t.name, {view})
      assert.ok(legacy)
      assert.equal(resolveTool(legacy, {}), legacy)
      const out = call(f, legacy, params)
      const r = buildToolResult(out, evidenceFor(legacy, out, f, f.id))
      walk(r.structuredContent, null, t.name + '/' + view)
      assert.deepEqual(JSON.parse(r.content[0].text), r.structuredContent)
      seen.add(legacy)
    }
  }
  assert.equal(seen.size, 31)
})

test('unknown branches keep a null value and its reason after removing source documents', () => {
  const random = rng(380)
  for (let i = 0; i < 20; i++) {
    const f = sample(i)
    for (const field of ['live', 'db', 'gear', 'farm', 'combat', 'snapshot']) if (random(2) || i === 0) f[field] = null
    for (const group of tools) for (const view of group.inputSchema.properties.view.enum ?? []) {
      const key = resolveTool(group.name, {view})
      const out = call(f, key, {item: '2453', quest: '90001', instance: 'Barrow Deeps'})
      const result = buildToolResult(out, evidenceFor(key, out, f, f.id)).structuredContent
      walk(result)
      if (result.status === 'unknown') {
        assert.ok(Object.values(result).includes(null), key)
        assert.equal(typeof result.why, 'string', key)
      }
    }
  }
})

test('excluded instances never leak as actionable results from any tool view', () => {
  const fields = ['name', 'instance', 'zone', 'where', 'source', 'target', 'requested_instance', 'text']
  function check(value) {
    if (!value || typeof value !== 'object') return
    if (value.status !== 'not_in_forever') {
      for (const field of fields) assert.equal(blockedInstance(value[field]), undefined, field)
      Object.values(value).forEach(check)
    } else {
      assert.equal(value.forever_verified, false)
      assert.notEqual(value.availability, 'available')
    }
  }
  for (const [i, row] of registry.not_in_forever.entries()) for (const alias of [row.name, ...row.aliases]) {
    const f = sample(i), char = f.snapshot.characters[0]
    f.snapshot.goals.raid_dates.push({date: '2026-12-11', instance: alias})
    char.context.attune.push({name: alias, group: 'RAIDS', percent: 25, next: []})
    char.context.runs.entries.push({instance: alias, enter: NOW - 1000, exit: NOW - 600})
    f.gear.items[101][7] = 'Drop | ' + alias
    f.combat.encounters[0].instance = alias
    f.news = {posts: [{author_role: 'blue', posted_at: new Date((NOW - 10) * 1000).toISOString(),
      title: 'Synthetic raid changes', url: 'https://us.forums.blizzard.com/en/wow/t/987654321/1',
      changes: [{text: alias + ' is available', tags: ['hunter']}, {text: 'Test class tuning', tags: ['hunter']}]}]}
    for (const {name, inputSchema} of tools) for (const view of inputSchema.properties.view.enum ?? []) {
      const key = resolveTool(name, {view})
      check(call(f, key, {quest: alias, item: '2453', instance: alias}))
      check(call(f, key, {quest: '90001', item: '2453'}))
    }
  }
})

test('bounded_mcp_response for multibyte inventories, nested arrays, and large maps', () => {
  for (const size of [50, 500, 5000, 30000]) {
    const f = sample(1)
    f.snapshot.characters[0].questieCompleted = Array.from({length: size}, (_, i) => i + 1)
    f.snapshot.characters[0].bags = {0: Array.from({length: size}, (_, id) => ({id, name: '草'.repeat(90), count: id}))}
    const v = call(f, 'character')
    const r = buildToolResult(v, evidenceFor('character', v, f, f.id))
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 48 * 1024)
    if (size > 64) assert.ok(r.structuredContent.page?.truncated || r.structuredContent.status === 'truncated')
    walk(r.structuredContent)
  }
})

test('lossless_currency preserves exact signed copper and rejects stale/future evidence', () => {
  const random = rng(44)
  for (let i = 0; i < 40; i++) {
    const f = sample(i), lot = random(9501) + 5, quantity = random(19) + 2
    const c = f.live.characters[f.id]
    c.sections.auctions.data.houses.faction.items = [{item: 2453, quantity, buyout: lot, unitBuyout: Math.round(lot / quantity)}]
    assert.equal(call(f, 'net_worth').auctions_copper, lot)
    assert.equal(call(f, 'income').repair_cost_copper, 2000)
    c.sections.auctions.data.houses.faction.items[0].buyout = null
    assert.equal(call(f, 'net_worth').auctions_copper, null)
    f.live.heartbeat.at = NOW * (i % 2 ? 1000 : 1) + 60
    assert.equal(feedStatus(f.live, c, NOW).status, 'companion_offline')
  }
})

test('a stale heartbeat reports its age without guessing whether the companion is connected', () => {
  const random = rng(45)
  for (let i = 0; i < 40; i++) {
    const f = sample(i), c = f.live.characters[f.id]
    const at = NOW - 151 - random(30 * 86400)
    assert.equal(feedStatus({...f.live, heartbeat: {at, gameRunning: false}}, c, NOW).status, 'game_closed')
    for (const gameRunning of [true, undefined]) {
      const feed = feedStatus({...f.live, heartbeat: {at, gameRunning}}, c, NOW)
      assert.equal(feed.status, 'capture_stale')
      assert.equal(feed.companionHeartbeatAgeSeconds, NOW - at)
      assert.ok(feed.explain.includes(`${NOW - at} s old`))
      assert.doesNotMatch(feed.explain, /disconnected|offline|reconnect/i)
    }
  }
})

test('one missed pull can leave an old heartbeat alongside a recent addon record', () => {
  const f = sample(0), c = f.live.characters[f.id]
  const heartbeat = {at: NOW - 150, gameRunning: true}
  assert.equal(feedStatus({...f.live, heartbeat}, c, NOW).status, 'live')
  heartbeat.at--
  const stale = feedStatus({...f.live, heartbeat}, c, NOW)
  assert.equal(stale.status, 'capture_stale')
  assert.equal(stale.uploadedAt, new Date(f.live.updatedAt * 1000).toISOString())
  assert.equal(feedStatus(f.live, c, NOW).status, 'live')
})

test('freshness_by_instant compares fractional times across day and offset boundaries', () => {
  for (let i = 1; i < 40; i++) {
    const old = new Date(Date.UTC(2025, 11, 31, 23, 59, 59, i)).toISOString()
    const utc = old.replace('Z', `${i}0Z`)
    const earlier = `${old.slice(0, -1)}00Z`
    const char = {id: 'acct-owner', copper: 10, context: {money: 20, saved_at: {bindings: earlier}}}
    const snap = {savedUTC: {'acct-BagBrother': utc, 'other-BagBrother': '2027-01-01'}}
    assert.deepEqual(characterCash(snap, char), [10, utc])
    char.context.saved_at.bindings = `2026-01-01T01:59:59.${String(i).padStart(3, '0')}990+02:00`
    assert.deepEqual(characterCash(snap, char), [20, char.context.saved_at.bindings])
  }
})

test('readiness_uses_all_evidence and bounded traversal for mixed-level quest givers', () => {
  const random = rng(818)
  for (let i = 0; i < 28; i++) {
    const f = sample(i), c = f.live.characters[f.id], char = f.snapshot.characters[0]
    delete c.sections.quests
    f.db.quests[90001].s.npc = [1, 2]
    const offset = random(8) + 1
    c.sections.offers = {eventTime: NOW - 10, data: {npcs: [
      {npc: 1, q: [], full: true, lvl: 60, t: NOW - 10},
      {npc: 2, q: [], full: true, lvl: 60 - offset, t: NOW - 9},
    ]}}
    for (let j = 100; j < 240; j++) f.db.quests[j] = {n: 'step ' + j, p1: [90001]}
    const q = questChain(f.db, f.snapshot, f.live, {id: f.id, quest: '90001'}, NOW)
    assert.equal(q.steps.find(s => s.quest === 90001).state, 'available')
    assert.ok(q.steps.length <= 40)
    assert.equal(questAllowedFor({quests: {1: {r: 77, c: 4}}}, {}, null)(1), false)
    f.db.quests[90001].rp = [[529, 150]]
    const missing = random(11)
    const requirements = Array.from({length: 11}, (_, j) => ({item: j + 10, qty: 2}))
    f.snapshot.rep_quests = [{faction: 529, ids: [90001], rep: {529: 150}, requirements, side: i % 2 ? 'A' : 'Alliance'}]
    for (const [j, requirement] of requirements.entries()) char.context.bindings[requirement.item] = {bags: {unknown: j === missing ? 1 : 3}}
    const plan = call(f, 'reputation_plan')
    const entry = plan.factions[0].quests.find(x => x.quest === 90001)
    assert.ok(entry)
    assert.notEqual(entry.materials_owned, true)
    assert.equal(entry.requirementsTotal, 11)
  }
})

test('catalog_and_ranking preserves unknown equipped levels and ready follow-up gains', () => {
  const random = rng(525)
  for (let i = 0; i < 24; i++) {
    const f = sample(i), c = f.live.characters[f.id], char = f.snapshot.characters[0]
    c.sections.equip.data.items[0][1] = 890000 + random(400)
    const out = gearUpgrades(f.gear, f.db, f.snapshot, f.live, {slot: 'neck'}, NOW, f.id)
    assert.equal(out.slots[0].upgrades.find(r => r.item === 101).gain, null)
    const follow = 8200 + i
    char.context.reputation = []
    f.db.quests[90001].nx = follow
    f.db.quests[follow] = {n: 'Next', p1: [90001]}
    f.snapshot.quest_rewards = {[follow]: {items: [101], choice_count: 0}}
    const next = call(f, 'next_steps').groups.flatMap(g => g.steps).find(s => s.kind === 'turn_in')
    assert.equal(next.unlocks.quest, follow)
    assert.equal(next.unlocks.rewards[0].item_level_gain, null)
    const empty = contextQuery(f.snapshot, {characters: {[f.id]: {sections: {}}}}, 'reputation_plan', {}, NOW)
    assert.deepEqual(empty.factions, [])
  }
})

test('indexed gear returns the same top slots as a full eligible sort', () => {
  const random = rng(5303)
  for (let i = 0; i < 28; i++) {
    const f = sample(i), gear = f.gear
    const entries = Array.from({length: 100}, (_, j) => {
      const id = 300 + j, level = 36 + random(34), quality = 1 + random(4), required = 55 + random(10)
      return {id, level, quality, required}
    })
    gear.items = {...gear.items, ...Object.fromEntries(entries.map(x =>
      [x.id, ['Candidate ' + x.id, x.quality, x.level, x.required, 4, 0, 'Neck', '', 0, 0]]))}
    const cap = 1 + random(10)
    const expected = [101, ...entries.filter(x => x.level > 45 && x.required <= 60)
      .sort((a, b) => b.level - a.level || b.quality - a.quality).map(x => x.id)].slice(0, cap)
    const out = gearUpgrades(gear, f.db, f.snapshot, f.live, {slot: 'neck', perSlot: cap}, NOW, f.id)
    assert.deepEqual(out.slots[0].upgrades.map(x => x.item), expected)
  }
})

test('executable_market_basket and unknown craft observations', () => {
  const random = rng(61)
  for (let i = 0; i < 100; i++) {
    const rows = [1, 2, 3].map((k) => [k * 17, random(5) + 1])
    const units = rows.flatMap(([p, qty]) => Array(qty).fill(p))
    const count = random(units.length + 5)
    const expected = count <= units.length ? units.slice(0, count).reduce((s, p) => s + p, 0) : null
    assert.equal(auctionCost({kind: 'lowest', depth: rows}, count), expected)
  }
  const f = sample(2), c = f.live.characters[f.id]
  delete c.sections.bags
  delete f.snapshot.characters[0].bags
  delete c.recipes.Alchemy.data.recipes[0].min
  delete c.recipes.Alchemy.data.recipes[0].max
  delete f.snapshot.auctionItems.itemNames[13457]
  delete f.snapshot.auctionItems.itemNamesZh[13457]
  delete f.snapshot.auctionItems.vendor[13457]
  const plan = liveQuery(f.snapshot, f.live, 'craft_plan', {}, NOW).plans[0]
  assert.equal(plan.canCraftNow, null)
  assert.equal(plan.product.perCraft, null)
  assert.equal(plan.product.bindOnPickup, null)
  const result = buildToolResult(plan, {src: 'fixture', as_of: null, observations: []}).structuredContent
  assert.equal(result.product.name, null)
  assert.ok(result.product.why)
})

test('ledger_coverage_and_run_window distinguish measured zero and unavailable income', () => {
  const random = rng(199)
  for (let i = 0; i < 32; i++) {
    const f = sample(i), char = f.snapshot.characters[0]
    const end = NOW - random(500) - 20, start = end - random(500) - 60
    char.context.runs.entries = [{instance: 'Sample', enter: start, exit: end, source: 'fixture'}]
    char.context.ledger.entries = []
    char.context.ledger.observed_from = i % 2 ? start - 1 : null
    char.context.ledger.unreadable_archives = i % 4 === 3 ? 1 : 0
    const {net_copper: net, runs} = call(f, 'income')
    if (i % 4 === 1) assert.equal(net, 0)
    else assert.equal(net, null)
    assert.notEqual(runs, undefined)
  }
})
