import assert from 'node:assert/strict'
import {test} from 'node:test'
import {liveQuery} from '../server/live-tools.mjs'
import {assembleState} from '../server/mcp-core.mjs'
import {dispatchMcp} from '../server/worker.mjs'

const now = Date.parse('2026-12-13T12:00:00Z') / 1000
const date = new Date(now * 1000).toISOString()
const ids = {shaker: 1, casing: 2, trigger: 3, core: 4, mithrilBar: 5, mithrilOre: 6, powder: 7,
  cloth: 8, goldBar: 9, goldOre: 10, fusing: 11}
const {shaker, casing, trigger, core, mithrilBar, mithrilOre, powder, cloth, goldBar, goldOre, fusing} = ids
const names = ['Salt Shaker', 'Mithril Casing', 'Salt Trigger', 'Gold Power Core', 'Mithril Bar',
  'Mithril Ore', 'Solid Blasting Powder', 'Mageweave Cloth', 'Gold Bar', 'Gold Ore', 'Fusing Agent']
const recipe = (item, mats, min = 1, max = min, name = names[item - 1]) => ({id: item + 100, item, name, mats, min, max})
const capture = data => ({source: 'fixture', eventTime: now, data})
const snapshot = {auctionItems: {
  itemNames: Object.fromEntries(names.map((name, index) => [index + 1, name])),
  vendor: {[fusing]: [1, 25, 0]},
}}
const prices = {[casing]: 1869, [trigger]: 1800, [core]: 400, [mithrilBar]: 1500, [mithrilOre]: 1200,
  [powder]: 1300, [cloth]: 150, [goldBar]: 800, [goldOre]: 500}
const fixture = () => ({currentCharacter: 'fixture', characters: {fixture: {
  sections: {
    bags: capture({items: [[mithrilOre, 7], [goldBar, 1]]}),
    bank: capture({items: [[mithrilOre, 3], [goldOre, 2], [mithrilBar, 4]]}),
    mail: capture({shown: 3, total: 3, mails: [
      {days: 2, items: [[goldOre, 1]]}, {days: 2, cod: 100, items: [[cloth, 10]]}, {days: 0, items: [[cloth, 10]]},
    ]}),
    ahScan: capture({at: now, market: 'faction', items: Object.entries(prices).map(([id, p]) =>
      [Number(id), p, 100, 100, p, [[p, 100]]])}),
  },
  recipes: {
    Engineering: capture({recipes: [recipe(shaker, [[casing, 1], [trigger, 1], [core, 1]]),
      recipe(casing, [[mithrilBar, 3]]), recipe(trigger, [[powder, 1], [cloth, 1]]),
      recipe(powder, [[mithrilOre, 1]]), recipe(core, [[goldBar, 1], [fusing, 1]], 3, 4)]}),
    Mining: capture({recipes: [recipe(mithrilBar, [[mithrilOre, 1]], 1, 1, 'Smelt Mithril'),
      recipe(goldBar, [[goldOre, 1]], 1, 1, 'Smelt Gold')]}),
  },
}}})
const plan = (live, args = {}) => liveQuery(snapshot, live, 'craft_plan',
  {item: shaker, quantity: 10, lang: 'en', ...args}, now)
const example = plan(fixture()).plans[0]
const decisions = Object.fromEntries(example.decisions.map(row => [row.item, row]))
assert.deepEqual(example.shoppingList.items.map(row => [row.item, row.quantity, row.totalCopper, row.source]),
  [[casing, 10, 18690, 'auction'], [cloth, 10, 1500, 'auction'], [fusing, 4, 100, 'vendor']])
assert.equal(example.shoppingList.totalCopper, 20290)
assert.equal(example.missingReagentCostCopper, example.reagentCostCopper, 'legacy direct reagents remain fully costed')
assert.ok(example.reagentCostCopper > example.shoppingList.totalCopper)
assert.deepEqual([decisions[casing].chosen, decisions[casing].buyUnitCopper, decisions[casing].makeUnitCopper,
  decisions[casing].house, decisions[casing].as_of, decisions[casing].savingCopper],
['auction', 1869, 1920, 'faction', date, 12510])
assert.deepEqual([decisions[trigger].chosen, decisions[trigger].buyUnitCopper, decisions[trigger].makeUnitCopper,
  decisions[trigger].via, decisions[trigger].savingCopper], ['craft', 1800, 150, 'Salt Trigger', 16500])
assert.deepEqual([decisions[core].chosen, decisions[core].makeUnitCopper, decisions[core].savingCopper], ['craft', 10, 3900])
assert.deepEqual([decisions[goldBar].need, decisions[goldBar].fromStock, decisions[goldBar].makeUnitCopper], [4, 1, 0])
assert.deepEqual(example.craftSteps.map(row => [row.recipe, row.crafts, row.produces]),
  [['Solid Blasting Powder', 10, 10], ['Salt Trigger', 10, 10], ['Smelt Gold', 3, 3],
    ['Gold Power Core', 4, 12], ['Salt Shaker', 10, 10]])
assert.deepEqual(example.leftovers, [{item: core, name: 'Gold Power Core', quantity: 2}])

const compact = plan(fixture(), {focus: 'cost'})
assert.equal(compact.shoppingList.totalCopper, example.shoppingList.totalCopper)
assert.deepEqual(compact.decisions.map(row => [row.item, row.chosen, row.savingCopper]),
  example.decisions.filter(row => row.via).map(row => [row.item, row.chosen, row.savingCopper]))
for (const args of [{}, {focus: 'cost'}]) {
  const response = await dispatchMcp({jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {name: 'economy', arguments: {view: 'craft', item: shaker, quantity: 10, ...args}}},
  'https://fixture.example', {}, {state: assembleState(snapshot, fixture()), now})
  const {result} = await response.json()
  assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
  const data = args.focus ? result.structuredContent : result.structuredContent.plans[0]
  assert.equal(data.shoppingList.totalCopper, example.shoppingList.totalCopper)
  assert.equal(data.decisions.find(row => row.item === casing).savingCopper, 12510)
}

// Two branches share four ores and the surplus from a whole smelt. The second branch
// has to buy one ore even though each branch could use only owned ore in isolation.
{
  const live = fixture(), {sections, recipes} = live.characters.fixture
  recipes.Engineering.data.recipes = [recipe(shaker, [[casing, 1], [trigger, 1]]),
    recipe(casing, [[mithrilBar, 5]]), recipe(trigger, [[mithrilBar, 5], [cloth, 1]])]
  recipes.Mining.data.recipes = [recipe(mithrilBar, [[mithrilOre, 1]], 2, 2, 'Smelt Mithril')]
  sections.bags.data.items = [[mithrilOre, 3]]
  sections.bank.data.items = [[mithrilOre, 1]]
  sections.ahScan.data.items = sections.ahScan.data.items.filter(([item]) => item !== casing)
  const {plans: [shared]} = plan(live, {quantity: 1})
  assert.deepEqual(shared.shoppingList.items.map(row => [row.item, row.quantity]), [[mithrilOre, 1], [cloth, 1]])
  assert.deepEqual(shared.decisions.filter(row => row.item === mithrilBar).map(row => [row.need, row.fromSurplus]),
    [[5, undefined], [5, 1]])
  assert.deepEqual(shared.craftSteps.filter(row => row.item === mithrilBar).map(row => row.crafts), [3, 2])
  assert.deepEqual(shared.leftovers, [])
}

// Two branches also share the auction ledger, so the second can't use the first's listing depth.
{
  const live = fixture(), {sections, recipes} = live.characters.fixture
  recipes.Engineering.data.recipes = [recipe(shaker, [[casing, 1], [trigger, 1]]),
    recipe(casing, [[cloth, 1]]), recipe(trigger, [[cloth, 1]])]
  sections.ahScan.data.items = [[cloth, 100, 1, 2, 100, [[100, 1], [400, 1]]], [trigger, 250, 1, 1, 250, [[250, 1]]]]
  const {plans: [shared]} = plan(live, {quantity: 1})
  assert.deepEqual(shared.shoppingList.items.map(row => [row.item, row.totalCopper]), [[cloth, 100], [trigger, 250]])
  assert.equal(shared.decisions.find(row => row.item === trigger).savingCopper, 150)
}

if (process.argv.includes('--example')) console.log(JSON.stringify({
  recipe: example.recipe, quantity: example.quantity, shoppingList: example.shoppingList,
  decisions: example.decisions, craftSteps: example.craftSteps, leftovers: example.leftovers,
}, null, 2))
else console.log('Craft shopping compares branches with shared stock, yields and auction depth.')

test('an oversized single craft plan keeps its shopping list instead of returning no plan', async () => {
  const {buildToolResult} = await import('../server/evidence.mjs')
  const evidence = {src: 'fixture', as_of: null, observations: []}
  const bulk = Array.from({length: 400}, (_, i) => ({item: 1000 + i, name: 'Synthetic reagent ' + i, need: 1,
    auction: {copper: i, depth: Array.from({length: 10}, (_, j) => [i + j, j])}, have: {total: 0, bags: 0, bank: 0, mail: 0}}))
  const plan = {recipe: 'Synthetic Shaker', recipeId: 1, as_of: null, product: {item: 9, name: 'Synthetic Shaker'},
    reagents: bulk.slice(0, 6), rawMaterials: bulk, shoppingList: {totalCopper: 123, items: [{item: 1000, quantity: 2, totalCopper: 123}]},
    decisions: [{item: 1000, chosen: 'auction', savingCopper: 5}]}
  const {structuredContent} = buildToolResult({plans: [plan]}, evidence, 0, null, undefined, {craft: {now: 0}})
  assert.equal(structuredContent.plans.length, 1)
  assert.equal(structuredContent.plans[0].shoppingList.totalCopper, 123)
  assert.equal(structuredContent.plans[0].rawMaterials, undefined)
  assert.match(structuredContent.plans[0].trimmed, /shoppingList/)
})
