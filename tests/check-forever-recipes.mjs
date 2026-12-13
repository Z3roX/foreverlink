import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {resolveTool} from '../server/tool-query.mjs'
import {projectLive} from '../server/live-schema.mjs'
import {WuxianRecipeCache, RECIPE_TTL} from '../server/wuxian-recipes.mjs'
import {WuxianAuctionCache} from '../server/wuxian-auctions.mjs'
import {withForeverRecipe} from '../server/forever-recipe-result.mjs'
import {withPublicMarket} from '../server/public-market-results.mjs'

const start = Date.parse('2026-12-13T12:00:00Z')
const now = start / 1000
const owner = 'fixture-owner'
const recipeRows = [
  [7376, 13419, '附魔披风 - 初级敏捷', '敏捷+3', 110, 273482, [[10998, '次级星界精华', 1]]],
  [7667, 13882, '附魔披风 - 次级敏捷', '敏捷+3', 225, 273528, [[11174, '次级虚空精华', 1]]],
  [7681, 13941, '附魔胸甲 - 状态', '所有属性+3', null, 273540,
    [[11178, '大块强光碎片', 1], [11176, '梦境之尘', 1], [11175, '强效虚空精华', 1]], '附魔胸甲 - 属性'],
  [51809, 1219587, '附魔披风 - 敏捷', '敏捷+5', 300, 273604,
    [[16203, '强效不灭精华', 3], [16204, '幻影之尘', 9], [7078, '火焰精华', 1]]],
  [11395, 20025, '附魔胸甲 - 强效属性', '所有属性+4', 300, 273558, [[16203, '强效不灭精华', 4]]],
]
const markdown = ([id, spell, name, effect, learn, scroll, mats, scrollName = name]) => [
  '# ' + name, '', '| 专业 | [附魔](https://wuxianwow.com/profession/333) |', '| 配方 ID | ' + id + ' |',
  '| 法术 ID | ' + spell + ' |', '| 效果 | ' + effect + ' |', '| 学习需求（橙） | ' + (learn ?? '客户端未填') + ' |',
  '| 技能区间 | 245 变黄 · 265 变绿 · 285 变灰 |', '', '## 材料', '',
  ...mats.map(([item, name, qty]) => `- [${name}](https://wuxianwow.com/item/${item}) · ×${qty}`),
  '', '## 教授此配方的物品', '', `- [${scrollName}](https://wuxianwow.com/item/${scroll}) · 需要等级 1`,
  '', '---', '- 来源：国服客户端 1.60.1.71346', '',
].join('\n')

const input = () => assembleState({region: 'US', characters: [{id: owner, faction: 'Alliance'}], markets: {}}, {
  currentCharacter: owner, characters: {[owner]: {sections: {
    skills: {data: {skills: [{name: 'Mining', skillLine: 186, rank: 100}]}},
    ahScan: {data: {at: now - 120, market: 'faction', items: [[11174, 225, 1, 4, 300, [[225, 1], [300, 3]]]]}},
  }}},
})
const mcp = input => ({jsonrpc: '2.0', id: 1, result: {content: [{type: 'text', text: JSON.stringify(input)}]}})
function fixture() {
  const map = new Map()
  const kv = {get: key => map.get(key), put: (key, value) => map.set(key, value), delete: key => map.delete(key),
    list: ({prefix}) => new Map([...map].filter(([key]) => key.startsWith(prefix)))}
  const calls = []
  let time = start
  const fetchImpl = async (url, req) => {
    assert.equal(req.headers['User-Agent'], 'ForeverLink (+https://github.com/hubeiqiao/foreverlink)')
    const path = new URL(url).pathname
    calls.push(path === '/mcp' ? JSON.parse(req.body).params : path)
    if (path === '/mcp') {
      const {name, arguments: args} = calls.at(-1)
      if (name === 'search') {
        assert.equal(args.kind, 'recipe')
        return Response.json(mcp({outcome: 'empty', results: []}))
      }
      assert.equal(name, 'recipes')
      assert.deepEqual(args, {profession: '附魔', limit: 100, offset: args.offset})
      const rows = args.offset ? recipeRows.slice(2) : recipeRows.slice(0, 2)
      return Response.json(mcp({outcome: 'ok', has_more: args.offset === 0, results: rows.map(([id, , title, effect]) =>
        ({id: 'recipe:' + id, title, effect, profession: '附魔'}))}))
    }
    const id = Number(path.match(/\/(\d+)\.md$/)?.[1])
    if (path.startsWith('/item/')) {
      const row = recipeRows.find(row => row[5] === id)
      if (!row) return new Response(null, {status: 404})
      return new Response(`# ${row[2]}\n\n| 物品 ID | ${id} |\n\n## 教授配方 · 附魔\n\n- [${row[2]}](https://wuxianwow.com/recipe/${row[0]})\n\n---\n`)
    }
    const row = recipeRows.find(row => row[0] === id)
    return row ? new Response(markdown(row)) : new Response(null, {status: 404})
  }
  const make = () => new WuxianRecipeCache(kv, fetchImpl, () => time)
  const cache = make()
  const run = (args, state = input(), resolver = cache) =>
    withForeverRecipe(callTool, request => resolver.resolve(request), resolveTool('economy', args), args, state, now)
  return {cache, calls, kv, make, run, time: value => { time = value }}
}

test('craft resolves both cloak names to +3 and keeps lower and higher ranks visible', async () => {
  const f = fixture()
  for (const recipe of ['Cloak - Lesser Agility', '附魔披风 - 次级敏捷', '+3 敏捷 披风', '披风 次级敏捷']) {
    const mcpResult = await f.run({view: 'craft', recipe, lang: 'zh', quantity: 2})
    const {plans: [plan]} = mcpResult.structuredContent
    assert.equal(plan.recipeId, 7667)
    assert.equal(plan.effectText, '敏捷+3')
    assert.equal(plan.forever_verified, true)
    assert.deepEqual(plan.source, {name: '无限图鉴 wuxianwow.com', url: 'https://wuxianwow.com/recipe/7667', clientBuild: '1.60.1.71346'})
    assert.deepEqual(plan.reagents.map(({item, name, qty}) => ({item, name, qty})), [{item: 11174, name: '次级虚空精华', qty: 1}])
    assert.equal(plan.reagentCostCopper, 525)
    assert.equal(plan.canCraft, false)
    assert.equal(plan.craftNote, 'Player cannot craft: needs an enchanter.')
    assert.deepEqual(plan.skillLevels, {learn: 225, yellow: 245, green: 265, grey: 285})
    const minor = plan.siblings.find(row => row.recipeId === 7376)
    assert.match(minor.effectText, /敏捷\+1/)
    assert.equal(minor.effectVerified, false)
    assert.equal(minor.providerEffectText, '敏捷+3')
    assert.equal(plan.siblings.find(row => row.recipeId === 51809).effectText, '敏捷+5')
    assert.equal(mcpResult.content[0].text, JSON.stringify(mcpResult.structuredContent))
  }
  const ambiguous = await f.run({view: 'craft', recipe: '附魔披风'})
  assert.equal(ambiguous.structuredContent.status, 'ambiguous')
  const missingRank = await f.run({view: 'craft', recipe: 'Cloak - Greater Agility'})
  assert.equal(missingRank.structuredContent.status, 'ambiguous')
})

test('chest +3, scroll inventory and price resolve the same recipe through existing views', async () => {
  const f = fixture()
  const {structuredContent: cost} = await f.run({view: 'craft', focus: 'cost', item: '+3 全属性 胸甲'})
  assert.equal(cost.recipeId, 7681)
  assert.equal(cost.skillLevels.learn, null)
  assert.equal(cost.product.item, 273540)
  assert.deepEqual(cost.reagents.map(({item, name, qty}) => [item, name, qty]),
    [[11178, '大块强光碎片', 1], [11176, '梦境之尘', 1], [11175, '强效虚空精华', 1]])
  for (const view of ['inventory', 'price']) {
    const {structuredContent: out} = await f.run({view, item: '附魔胸甲 - 属性', lang: 'zh'})
    assert.equal(out.item, 273540)
    assert.equal(out.foreverRecipe.recipeId, 7681)
  }
  const byId = await f.run({view: 'craft', focus: 'cost', item: 273540})
  assert.equal(byId.structuredContent.recipeId, 7681)
  const notARecipe = await f.run({view: 'craft', recipe: 'Unknown English recipe'})
  assert.equal(notARecipe.structuredContent.status, 'unknown')
})

test('a learned recipe uses the owner capture without an upstream request', async () => {
  const f = fixture()
  const state = input()
  state.live.characters[owner].recipes = {Enchanting: {data: {recipes: [
    {id: 13882, name: 'Enchant Cloak - Lesser Agility', item: 273528, min: 1, mats: [[11174, 1]]},
  ]}}}
  const found = await f.run({view: 'craft', recipe: 'Cloak - Lesser Agility'}, state)
  assert.equal(found.structuredContent.plans[0].recipe, 'Enchant Cloak - Lesser Agility')
  assert.deepEqual(f.calls, [])
})

test('the catalog and recipe pages coalesce, survive cache recreation and obey the shared Beijing-day limit', async () => {
  const f = fixture()
  await Promise.all(Array.from({length: 4}, () => f.run({view: 'craft', recipe: '附魔披风 - 次级敏捷'})))
  const first = f.calls.length
  assert.equal(first, 4)
  await f.run({view: 'craft', recipe: 'Cloak - Lesser Agility'}, input(), f.make())
  assert.equal(f.calls.length, first)
  const budget = f.kv.get('budget')
  f.kv.put('budget', {...budget, count: 299})
  const auction = new WuxianAuctionCache(f.kv, async () => ({outcome: 'no_data'}), () => start)
  await auction.market('cn/pvp/alliance', [], null)
  assert.equal(f.kv.get('budget').count, 300)
  const blocked = await f.run({view: 'craft', recipe: '+3 全属性 胸甲'})
  assert.equal(blocked.structuredContent.status, 'unknown')
  assert.equal(f.calls.length, first)
  f.time(start + 4 * 3600_000)
  assert.equal((await f.run({view: 'craft', recipe: '+3 全属性 胸甲'})).structuredContent.plans[0].recipeId, 7681)
  assert.equal(f.calls.length, first + 1)
  f.time(start + RECIPE_TTL + 1)
  await f.run({view: 'craft', recipe: 'Cloak - Lesser Agility'})
  assert.equal(f.calls.length, first + 5)
})

test('US public market estimates fallback reagents alongside the owner cost', async () => {
  const f = fixture()
  const args = {view: 'craft', focus: 'cost', item: 'Cloak - Lesser Agility'}
  const result = await f.run(args)
  const enriched = await withPublicMarket(result, 'craft_plan', args, input(), null, async ({items, keys}) => {
    assert.ok(keys.includes('us/normal/alliance'))
    assert.ok(items.includes(11174))
    return [{region: 'us', house: 'faction', label: 'US PvP Alliance', selection: 'detected from your scan', observedAt: start - 30_000,
      fetchedAt: start, current: {11174: [250, 260, 300, 8, 5, 0]}, history: {}}]
  }, start)
  assert.equal(enriched.structuredContent.reagentCostCopper, 225)
  assert.equal(enriched.structuredContent.publicMarket.reagentEstimates[0].reagentCostCopper, 300)
})

test('owner purchases survive ingest and never count toward sales', () => {
  const state = input()
  state.live.characters[owner].sections.auctionResults = {eventTime: now - 10, data: {items: [
    {status: 'bought', item: 11174, quantity: 2, pricePaid: 1234, at: now - 30, house: 'house-unknown', seller: 'PrivateSeller'},
    {status: 'bought', item: 11176, name: '梦境之尘', quantity: 1, at: now - 20, house: 'house-unknown'},
    {status: 'sold', item: 11174, quantity: 1, gross: 450, at: now - 50, house: 'faction'},
  ]}}
  state.live.characters['other-owner'] = {sections: {auctionResults: {eventTime: now, data: {items: [
    {status: 'bought', item: 7078, quantity: 10, pricePaid: 4000, at: now, house: 'house-unknown'},
  ]}}}}
  const live = projectLive({version: 1, ...state.live}, owner)
  state.live = live
  state.snapshot.characters[0].context = {ledger: {entries: [
    {kind: 'Invoices', t: now - 9, gold_copper: -1234, item: 11174, qty: 2, source: 'purchase'},
    {kind: 'Invoices', t: now - 8, gold_copper: -675, item: 11178, qty: 1, source: 'purchase'},
  ]}}
  const response = callTool('my_auctions', {view: 'listings'}, state, now)
  const {recentResults, sellThrough} = response.structuredContent
  const purchases = recentResults.filter(row => row.status === 'bought')
  assert.deepEqual(purchases.map(row => [row.item, row.quantity, row.pricePaid]),
    [[11178, 1, 675], [11176, 1, null], [11174, 2, 1234]])
  assert.match(purchases.at(-1).source, /Journalator/)
  assert.deepEqual(sellThrough.map(row => [row.item, row.sold]), [[11174, 1]])
  assert.doesNotMatch(response.content[0].text, /PrivateSeller/)
})
