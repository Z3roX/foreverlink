import assert from 'node:assert/strict'
import {test} from 'node:test'
import {projectLive} from '../server/live-schema.mjs'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {resolveTool} from '../server/tool-query.mjs'

const id = 'fixture-owner'
const captured = 1796400000
const now = captured + 90
const iso = seconds => new Date(seconds * 1000).toISOString()
const bindLocation = 'Fixture Inn'
const record = (data, eventTime) => ({source: 'general.log', eventTime, data})
const fixture = (meta, items = [[6948, 1]]) => ({
  currentCharacter: id,
  characters: {[id]: {sections: {
    meta: record(meta, captured),
    bags: record({items}, now - 5),
  }}},
})
const read = (live, args) => {
  const result = callTool(resolveTool('character', args), args, assembleState(null, projectLive(live)), now)
  assert.deepEqual(JSON.parse(result.content[0].text).hearthstone, result.structuredContent.hearthstone)
  return result.structuredContent
}

test('older meta keeps its bind location in both views and leaves cooldown unknown', () => {
  const meta = {bindLocation}
  const live = fixture(meta)
  assert.deepEqual(projectLive(live).characters[id].sections.meta.data, meta)
  const expected = {bindLocation, as_of: iso(captured), src: 'general.log/meta'}
  const detail = read(live, {view: 'detail'})
  assert.equal(detail.live.meta.bindLocation, bindLocation)
  assert.deepEqual(detail.hearthstone, expected)
  assert.deepEqual(read(live, {view: 'detail', section: 'bags'}).hearthstone, expected)
})

test('detail and bags report a timestamped cooldown, even when the hearthstone is on another page', () => {
  const hearthCooldown = {remainingSeconds: 60, ready: false}
  const live = fixture({bindLocation, hearthCooldown: {...hearthCooldown, unrelated: 'drop'}},
    [...Array.from({length: 24}, (_, i) => [i + 100, 1]), [6948, 1]])
  assert.deepEqual(projectLive(live).characters[id].sections.meta.data, {bindLocation, hearthCooldown})
  const expected = {bindLocation, cooldownRemainingSecondsAtCapture: 60, readyAtCapture: false,
    readyAt: iso(captured + 60), as_of: iso(captured), src: 'general.log/meta'}
  const detail = read(live, {view: 'detail'})
  assert.deepEqual(detail.hearthstone, expected)
  const focused = read(live, {view: 'detail', section: 'hearthstone'})
  assert.deepEqual(focused.hearthstone, expected)
  assert.deepEqual(focused.evidence, [{src: 'general.log/meta', as_of: iso(captured)}])
  const bags = read(live, {view: 'detail', section: 'bags'})
  assert.equal(bags.bags.as_of, iso(now - 5))
  assert.ok(!bags.bags.items.some(item => item.id === 6948))
  assert.deepEqual(bags.hearthstone, expected)
  assert.deepEqual(bags.evidence,
    [{src: 'general.log/bags', as_of: iso(now - 5), state: 'as_of', lastChangedAt: iso(now - 5)}, ...focused.evidence])
  const secondPage = read(live, {view: 'detail', section: 'bags', offset: bags.bags.nextOffset})
  assert.equal(secondPage.bags.items[0].id, 6948)
  assert.deepEqual(secondPage.hearthstone, expected)
  const sources = read(live, {view: 'sources'})
  assert.equal(sources.hearthstone, undefined)
  assert.deepEqual(sources.sources.live.meta, {as_of: iso(captured), source: 'general.log', src: 'general.log'})
})

test('readiness keeps a zero cooldown and bags omit hearthstone details when the item is absent', () => {
  const meta = {bindLocation, hearthCooldown: {remainingSeconds: 0, ready: true}}
  const live = fixture(meta, [[2589, 1]])
  const result = read(live, {view: 'detail', section: 'hearthstone'})
  assert.deepEqual(result.hearthstone, {bindLocation, cooldownRemainingSecondsAtCapture: 0, readyAtCapture: true,
    readyAt: iso(captured), as_of: iso(captured), src: 'general.log/meta'})
  assert.equal(read(live, {view: 'detail', section: 'bags'}).hearthstone, undefined)

  for (const cooldown of [{remainingSeconds: -1, ready: false}, {remainingSeconds: '0', ready: true}]) {
    const {hearthstone} = read(fixture({bindLocation, hearthCooldown: cooldown}), {view: 'detail', section: 'hearthstone'})
    assert.deepEqual(hearthstone, {bindLocation, as_of: iso(captured), src: 'general.log/meta'})
  }
})
