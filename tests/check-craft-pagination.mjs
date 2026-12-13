import assert from 'node:assert/strict'
import {assembleState, mergeMarket} from '../server/mcp-core.mjs'
import {dispatchMcp} from '../server/worker.mjs'
import {fixture} from './eval/fixture.mjs'

const now = 1797116400
const {id, live, snapshot, db, market} = fixture(now)
const products = Array.from({length: 41}, (_, i) => 91000 + i)
live.characters[id].recipes.Alchemy.data.recipes = products.map(item =>
  ({id: item + 100, name: 'Synthetic recipe ' + item, item, min: 1, max: 1, mats: [[2453, 2]]}))
for (const item of products) snapshot.auctionItems.vendor[item] = [1000, null, 0]
const input = assembleState(snapshot, mergeMarket(live, market), db)
const craft = async args => {
  const response = await dispatchMcp({jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: 'economy', arguments: {view: 'craft', quantity: 5, ...args}}},
  'https://fixture.example', {}, {state: input, now})
  const text = await response.text()
  assert.ok(Buffer.byteLength(text) <= 48 * 1024)
  const {result} = JSON.parse(text)
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
  return result.structuredContent
}

const seen = []
for (let offset = 0; ;) {
  const data = await craft({offset})
  assert.equal(data.counts.recipes, 41)
  assert.ok(data.plans.length > 0)
  assert.ok(data.evidence.some(row => row.src.includes('/recipes/')))
  for (const plan of data.plans) {
    assert.equal(plan.recipeId, plan.product.item + 100)
    assert.equal(plan.quantity, 5)
    assert.equal(plan.reagentCostCopper, 2000)
    assert.equal(plan.copper.allReagentsCost, 2000)
    assert.equal(plan.missingReagentCostCopper, 400)
    assert.equal(plan.copper.buyMissingReagents, 400)
    assert.equal(plan.reagents[0].need, 10)
    assert.equal(plan.product.total, 5)
    assert.equal(plan.confidence, 'low')
    assert.ok(plan.warnings.some(row => row.code === 'sell_through_unknown'))
    assert.ok(plan.src && plan.as_of)
    assert.equal(plan.salesBasis, 'vendor_sale')
    seen.push(plan.product.item)
  }
  const next = data.page?.nextOffset
  if (next === undefined) break
  assert.equal(next, offset + data.plans.length)
  assert.ok(next < products.length)
  offset = next
}
assert.deepEqual(seen, products)
for (const item of [products.at(-1), String(products.at(-1))]) {
  const data = await craft({item})
  assert.deepEqual(data.plans.map(p => p.product.item), [products.at(-1)])
  assert.equal(data.page?.nextOffset, undefined)
}
assert.deepEqual((await craft({item: 2453})).plans, [])
assert.deepEqual((await craft({offset: products.length})).plans, [])
console.log('Crafting pages preserve all 41 synthetic recipes and filter exact product IDs.')
