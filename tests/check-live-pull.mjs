import assert from 'node:assert/strict'
import {test} from 'node:test'
import {needsLivePull} from '../cloud/live-pull.mjs'
import {resolveTool, tools} from '../server/tool-query.mjs'

test('advertised views, defaults and cached aliases use the resolved live pull policy', () => {
  const resolve = (name, args = {}) => needsLivePull(resolveTool(name, args), args)
  const immediate = {
    character: ['armory'], journal: ['attunements', 'news'],
    economy: ['income', 'price', 'history', 'listings', 'flips'],
    activity: ['farm', 'dungeon'], combat: ['group'],
  }
  for (const {name, inputSchema} of tools) {
    for (const view of inputSchema.properties.view?.enum ?? []) {
      assert.equal(resolve(name, {view}), !immediate[name]?.includes(view), name + '/' + view)
    }
  }
  for (const section of ['bank', 'mail', 'questieCompleted', 'savedRecipes', 'context']) {
    assert.equal(resolve('character', {view: 'detail', section}), false, section)
    assert.equal(resolve('character', {section}), false, section)
  }
  for (const section of ['player', 'stats', 'bags', 'equipment', 'currency', 'position', 'buffs', 'quests', 'future']) {
    assert.equal(resolve('character', {view: 'detail', section}), true, section)
  }
  assert.equal(resolve('my_combat'), true)
  assert.equal(resolve('my_combat', {instance: 'Onyxia'}), false)
  for (const name of ['price_history', 'my_auctions', 'raid_combat', 'dungeon_log', 'attunements', 'armory', 'official_news']) {
    assert.equal(resolve(name), false, name)
  }
  assert.equal(resolve('activity'), false)
  assert.equal(resolve('economy'), true)
  assert.equal(resolve('character', {view: 'future'}), true)
  assert.equal(needsLivePull('future_view', {}), true)
  assert.equal(resolve('character', {view: 'armory', armory: 'fixture-example'}), false)
  assert.equal(resolve('character', {view: 'detail', section: 'equipment', armory: 'fixture-example'}), true)
})
