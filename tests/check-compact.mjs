import assert from 'node:assert/strict'
import {test} from 'node:test'
import demo from '../demo/worker.mjs'
import demoData from '../demo/character.json' with {type: 'json'}
import {assembleState, callTool, mergeMarket} from '../server/mcp-core.mjs'
import {handleMcp} from '../server/worker.mjs'
import {fixture} from './eval/fixture.mjs'

const now = Date.parse('2026-12-10T00:00:00Z') / 1000
const at = offset => new Date((now + offset) * 1000).toISOString()
const request = (name, args) => new Request('https://fixture.example/mcp', {method: 'POST', body: JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'tools/call', params: {name, arguments: args},
})})
const capture = (offset, data) => ({eventTime: now + offset, source: 'general.log', data})
const synthetic = (mutate = () => {}) => {
  const {snapshot, live, db, market, id} = fixture(now)
  const sections = live.characters[id].sections
  Object.assign(sections, {
    stats: capture(-60, {rangedCrit: 19.25, resistances: {fire: 55}, hitModifier: 3, ratingBonus: {rangedHit: 1.5}, itemHitPercent: 2}),
    bank: capture(-180, {items: [[2453, 6]]}),
    mail: capture(-120, {shown: 2, total: 2, mails: [
      {days: 7, items: [[2453, 4]]}, {days: 7, cod: 100, items: [[2453, 25]]}, {days: 0, items: [[2453, 50]]},
    ]}),
  })
  const extras = {}
  mutate({snapshot, live, db, sections, market, extras})
  const input = assembleState(snapshot, mergeMarket(live, market), db, extras)
  const env = {LIVE: {idFromName: () => 'fixture', get: () => ({
    callTool: (name, args, options) => callTool(name, args, input, now, options),
  })}}
  return (name, args) => handleMcp(request(name, args), env)
}
const sample = (name, args) => demo.fetch(request(name, args), {DEMO_MODE: '1'})
const invoke = async (call, name, args) => {
  const response = await call(name, args)
  assert.equal(response.status, 200)
  const body = await response.text()
  const {result, error} = JSON.parse(body)
  assert.equal(error, undefined, error?.message)
  assert.equal(result.content[0].type, 'text')
  return {bytes: Buffer.byteLength(body), data: result.structuredContent, text: JSON.parse(result.content[0].text)}
}
const stamp = row => {
  assert.ok(row.src, 'observation source')
  assert.ok(Number.isFinite(Date.parse(row.as_of)), 'observation timestamp')
}
const cash = {view: 'wealth', focus: 'cash'}
const stat = {view: 'detail', section: 'stats', stat: 'rangedCrit'}
const hit = {view: 'raid', focus: 'hit'}
const craft = item => ({view: 'craft', focus: 'cost', item})
const inventory = item => ({view: 'inventory', item})

test('a current capture confirms unchanged stats, hit, bags and cash without redating their observations', async () => {
  const call = synthetic(({sections}) => {
    sections.stats.eventTime = now - 300
    sections.bags.eventTime = now - 30
    sections.bags.data.money = 12345
  })
  const explain = `unchanged since ${at(-300)}, confirmed current at ${at(0)}`
  for (const [tool, args] of [['character', stat], ['readiness', hit]]) {
    const {data, text} = await invoke(call, tool, args)
    assert.deepEqual(text, data)
    assert.deepEqual([data.state, data.lastChangedAt, data.confirmedAt, data.as_of, data.explain],
      ['current', at(-300), at(0), at(-300), explain])
    assert.doesNotMatch(data.explain, /\bstale\b|\bold\b|not real[ -]time/i)
  }
  const full = (await invoke(call, 'character', {view: 'detail', section: 'stats'})).data
  assert.equal(full.stats.explain, explain)
  assert.deepEqual(full.evidence.find(row => row.src === 'general.log/stats'),
    {src: 'general.log/stats', as_of: at(-300), state: 'current', lastChangedAt: at(-300), confirmedAt: at(0), explain})
  const sources = (await invoke(call, 'character', {view: 'sources'})).data
  assert.equal(sources.sources.live.stats.explain, explain)
  const cashResult = (await invoke(call, 'economy', cash)).data
  assert.equal(cashResult.cash_copper, 12345)
  assert.equal(cashResult.state, 'current')
  const stock = (await invoke(call, 'economy', inventory('2453'))).data
  assert.equal(stock.bags.state, 'current')
  assert.equal(stock.bags.explain, `unchanged since ${at(-30)}, confirmed current at ${at(0)}`)
  assert.equal(stock.bank.confirmedAt, undefined)
  assert.equal(stock.mail.confirmedAt, undefined)
})

test('stats stay as of their recorded change when the feed cannot confirm them', async () => {
  for (const [heartbeat, updatedAt, gameRunning, source] of [
    [-151, 0, true, 'general.log'], [0, -151, true, 'general.log'],
    [0, 0, false, 'general.log'], [0, 0, true, 'savedvariables'],
  ]) {
    const call = synthetic(({live, sections}) => {
      live.heartbeat.at = now + heartbeat
      live.heartbeat.gameRunning = gameRunning
      live.updatedAt = now + updatedAt
      sections.stats.eventTime = now - 300
      sections.stats.source = source
    })
    const {data} = await invoke(call, 'character', stat)
    assert.deepEqual([data.state, data.as_of, data.confirmedAt], ['as_of', at(-300), undefined])
  }
})

const cases = [
  ['Gold', 'economy', cash, 500, () => [['economy', {view: 'wealth'}]], (data, isDemo) => {
    stamp(data)
    assert.equal(data.cash_copper, isDemo ? demoData.snapshot.characters[0].copper : 1500000)
  }],
  ['Ranged crit', 'character', stat, 800, () => [['character', {view: 'detail', section: 'stats'}]], (data, isDemo) => {
    assert.equal(data.stat, 'rangedCrit')
    assert.equal(data.unit, 'percent')
    assert.equal(data.value, isDemo ? null : 19.25)
    assert.equal(data.status, isDemo ? 'unknown' : 'known')
    stamp(data)
  }],
  ['Hit', 'readiness', hit, 1500, () => [['readiness', {view: 'raid'}]], (data, isDemo) => {
    stamp(data)
    assert.equal(data.totalPercent, isDemo ? 5 : 6.5)
    assert.equal(data.hitModifier, isDemo ? 5 : 3)
    assert.equal(data.rangedHitRatingBonus, isDemo ? null : 1.5)
    assert.equal(data.itemHitPercent, isDemo ? null : 2)
    assert.equal(data.status, isDemo ? 'partial' : 'known')
    assert.match(data.note, /weapon skill/i)
  }],
  ['Craft cost', 'economy', craft, 3000, item => [['economy', {view: 'craft', item}]], (data, isDemo, [legacy]) => {
    stamp(data)
    assert.equal(data.product.item, isDemo ? 16000 : 13457)
    assert.equal(data.quantity, 1)
    assert.equal(data.reagentCostCopper, isDemo ? 7800 : 400)
    assert.equal(data.reagentCostCopper, legacy.plans[0].reagentCostCopper)
    assert.equal(data.missingReagentCostCopper, legacy.plans[0].missingReagentCostCopper)
    for (const key of ['missingReagentCostCopper', 'canCraftFromBags', 'canCraftFromObservedStock', 'stock', 'priceSources', 'warnings']) {
      assert.ok(Object.hasOwn(data, key), key)
    }
    assert.ok(data.priceSources.length)
    data.priceSources.forEach(stamp)
    stamp(data.stock.bags)
  }],
  // Bag freshness adds two timestamps and an explanation in both MCP representations.
  ['Stock + quote', 'economy', inventory, 1550, item => [
    ...['bags', 'bank', 'mail'].map(section => ['character', {view: 'detail', section}]),
    ['economy', {view: 'history', days: 1, item}],
  ], (data, isDemo) => {
    assert.equal(data.item, isDemo ? 16000 : 2453)
    stamp(data.bags)
    stamp(data.bank)
    stamp(data.quote)
    assert.ok(data.quote.copper > 0)
    if (isDemo) assert.deepEqual(data.mail, {count: null, src: null, as_of: null})
    else {
      stamp(data.mail)
      assert.deepEqual([data.bags.count, data.bank.count, data.mail.count, data.observedTotal], [8, 6, 4, 18])
      assert.deepEqual([data.bags.as_of, data.bank.as_of, data.mail.as_of], [at(-60), at(-180), at(-120)])
      assert.equal(data.mail.codExcluded, 25)
    }
  }],
]
const table = []
for (const [fixtureName, call, isDemo] of [['Eval', synthetic(), false], ['Demo', sample, true]]) {
  for (const [label, tool, spec, max, legacy, check] of cases) test(fixtureName + ' ' + label, async () => {
    const item = String(isDemo ? 16000 : label === 'Craft cost' ? 13457 : 2453)
    const baseline = await Promise.all(legacy(item).map(([name, args]) => invoke(call, name, args)))
    const before = baseline.reduce((sum, result) => sum + result.bytes, 0)
    const {bytes, data, text} = await invoke(call, tool, typeof spec === 'function' ? spec(item) : spec)
    table.push({fixture: fixtureName, question: label, before, after: bytes, target: '< ' + max})
    assert.ok(bytes < max, `${bytes} B should be less than ${max} B`)
    assert.deepEqual(text, data)
    assert.equal(data.card, undefined)
    assert.equal(data.demo, isDemo || undefined)
    check(data, isDemo, baseline.map(result => result.data))
  })
}
test.after(() => console.table(table))

test('stat selection preserves zero and can fall back to a saved observation', async () => {
  const call = synthetic(({snapshot, sections}) => {
    delete sections.stats
    snapshot.characters[0].readiness = {stats: capture(-90, {rangedCrit: 0, resistances: {fire: 55}})}
  })
  const {data} = await invoke(call, 'character', stat)
  assert.equal(data.value, 0)
  assert.match(data.src, /snapshot/i)
  assert.equal(data.as_of, at(-90))
  assert.equal((await invoke(call, 'character', {...stat, stat: 'resistances.fire'})).data.value, 55)
})

test('cash works with a live capture before an owner context snapshot exists', async () => {
  const call = synthetic(({snapshot, sections}) => {
    delete snapshot.characters[0].context
    sections.bags = capture(-30, {money: 0, items: []})
  })
  const {data} = await invoke(call, 'economy', cash)
  assert.equal(data.cash_copper, 0)
  assert.equal(data.src, 'general.log/bags')
  assert.equal(data.as_of, at(-30))
})

test('a selected Armory stat preserves the logout caveat and dated source', async () => {
  const call = synthetic(({sections, extras}) => {
    delete sections.stats
    extras.armory = {status: 'known', as_of: at(-3600),
      data: {stats: [{name: 'Attack', stats: [{enum: 'RANGED_CRIT', value: '6%'}]}]}}
  })
  const {data} = await invoke(call, 'character', stat)
  assert.equal(data.value, 6)
  assert.equal(data.src, 'armory')
  assert.equal(data.as_of, at(-3600))
  assert.match(data.note, /logout/)
})

test('isolated gear hit is a dated subtotal with the other components unknown', async () => {
  const call = synthetic(({sections}) => {
    sections.stats = capture(-120, {itemHitPercent: 2})
  })
  const {data} = await invoke(call, 'readiness', hit)
  assert.deepEqual([data.status, data.totalPercent, data.hitModifier, data.rangedHitRatingBonus], ['partial', 2, null, null])
  assert.equal(data.as_of, at(-120))
  assert.match(data.note, /subtotal/)
})

test('exact bilingual names, ambiguity, and catalog-only items with no quote', async () => {
  const call = synthetic(({db}) => {
    db.items[99999] = {n: 'Fixture Moss', zn: '跌打草'}
    db.names = {items: {99998: 'Catalog-only Widget'}}
  })
  const {data: exact} = await invoke(call, 'economy', inventory('bruiseweed'))
  assert.equal(exact.item, 2453)
  const {data: ambiguous} = await invoke(call, 'economy', inventory('跌打草'))
  assert.equal(ambiguous.status, 'ambiguous')
  assert.deepEqual(ambiguous.candidates.map(row => row.item), [2453, 99999])
  const {data: unquoted} = await invoke(call, 'economy', inventory('Catalog-only Widget'))
  assert.equal(unquoted.item, 99998)
  assert.deepEqual(unquoted.quote, {copper: null, src: null, as_of: null})
})

test('inventory separates missing and partial captures from observed zero and uses a dated reference quote', async () => {
  const call = synthetic(({sections, market, snapshot, extras}) => {
    delete sections.bank
    sections.mail.data.total = 5
    delete market.scans[snapshot.characters[0].id]
    delete snapshot.markets.m[2453]
    extras.referencePrices = {region: 'US', doc: {updatedAt: at(-900), items: {2453: [250]}}}
  })
  const {data} = await invoke(call, 'economy', inventory(2453))
  assert.deepEqual(data.bank, {count: null, src: null, as_of: null})
  assert.equal(data.mail.unreadLetters, 3)
  assert.equal(data.status, 'partial')
  assert.equal(data.observedTotal, 12)
  assert.equal(data.quote.kind, 'reference')
  assert.equal(data.quote.copper, 250)
  assert.equal(data.quote.as_of, at(-900))
  assert.match(data.quote.src, /TradeSkillMaster/)
  assert.match(data.quote.note, /region-wide/i)
})

test('inventory keeps the date of a prior full-scan quote after the item disappears', async () => {
  const call = synthetic(({market, snapshot}) => {
    const id = snapshot.characters[0].id
    market.scans[id].ahScan.data.items = []
    delete snapshot.markets.m[2453]
    market.priceHistory[id] = {faction: {2453: [[Math.floor((now - 86400) / 86400), 260, null, 5]]}}
  })
  const {data} = await invoke(call, 'economy', inventory(2453))
  assert.equal(data.quote.copper, 260)
  assert.equal(data.quote.kind, 'last_seen')
  assert.equal(data.quote.as_of, '2026-12-09')
  assert.equal(data.quote.latestFullScanAsOf, at(-60))
  assert.equal(data.quote.stale, true)
})

test('one exact craft gives candidates and preserves unknown reagent quantities', async () => {
  const call = synthetic(({live, snapshot}) => {
    const {recipes} = live.characters[snapshot.characters[0].id].recipes.Alchemy.data
    recipes.push({...recipes[0], id: 90001, mats: [[2453, null]]})
  })
  const args = craft('Greater Fire Protection Potion')
  const {data: ambiguous} = await invoke(call, 'economy', args)
  assert.equal(ambiguous.status, 'ambiguous')
  assert.deepEqual(ambiguous.candidates.map(row => row.recipeId), [17574, 90001])
  ambiguous.candidates.forEach(stamp)
  const {data: partial} = await invoke(call, 'economy', {...args, recipe: '90001'})
  assert.equal(partial.reagentsComplete, false)
  assert.equal(partial.reagentCostCopper, null)
  assert.equal(partial.canCraftFromBags, null)
  assert.ok(partial.warnings.includes('unreadable_reagent_quantity'))
})

test('incompatible new selectors get a correction and cached ignored arguments still work', async () => {
  const call = synthetic()
  for (const [tool, args, example] of [
    ['economy', {...cash, item: '2453'}, /"view":"inventory","item":"2453"/],
    ['character', {...stat, section: 'bags'}, /"view":"detail","section":"stats","stat":"rangedCrit"/],
    ['economy', {view: 'inventory'}, /"view":"inventory","item":"2453"/],
    ['economy', {view: 'craft', focus: 'cost'}, /"view":"craft","focus":"cost","item":"16000"/],
  ]) {
    const {error} = await (await call(tool, args)).json()
    assert.equal(error?.code, -32602)
    assert.match(error.message, example)
  }
  const cached = await invoke(call, 'economy', {view: 'wealth', item: '2453'})
  assert.deepEqual(cached.data, (await invoke(call, 'economy', {view: 'wealth'})).data)
  const oldCraft = await invoke(call, 'economy', {view: 'craft', item: '13457'})
  assert.equal(oldCraft.data.plans[0].product.item, 13457)
  assert.ok(oldCraft.data.plans[0].reagents.length)
})
