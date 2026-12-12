import assert from 'node:assert/strict'
import {test} from 'node:test'
import {projectLive} from '../server/live-schema.mjs'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {resolveTool} from '../server/tool-query.mjs'

const id = 'fixture-traveler'
const captured = 1796400000
const now = captured + 45
const iso = value => new Date(value * 1000).toISOString()
const record = (data, eventTime = captured) => ({source: 'general.log', eventTime, data})
const fixture = sections => ({currentCharacter: id, characters: {[id]: {sections}}})
function read(live, section) {
  const args = {view: 'detail', ...(section ? {section} : {})}
  const result = callTool(resolveTool('character', args), args, assembleState(null, projectLive(live)), now)
  assert.deepEqual(JSON.parse(result.content[0].text).travel, result.structuredContent.travel)
  return result.structuredContent
}

test('equipped and bagged engineering travel items expose captured cooldown and equip requirements', () => {
  const options = [
    {kind: 'item', id: 18984, name: 'Dimensional Ripper - Everlook', destination: 'Everlook',
      equipped: true, remainingSeconds: 90, ready: false},
    {kind: 'item', id: 18986, name: 'Ultrasafe Transporter: Gadgetzan', destination: 'Gadgetzan',
      equipped: false, equipCooldownSeconds: 30, remainingSeconds: 0, ready: false},
  ]
  const live = fixture({travel: record({options: options.map(row => ({...row, unrelated: 'drop'}))}),
    bags: record({items: [[18986, 1]]}, captured + 20)})
  assert.deepEqual(projectLive(live).characters[id].sections.travel.data.options, options)
  const detail = read(live)
  assert.deepEqual(detail.travel, read(live, 'travel').travel)
  const [ripper, ultrasafe] = detail.travel
  assert.deepEqual(ripper, {kind: 'item', id: 18984, name: options[0].name, destination: 'Everlook',
    cooldownRemainingSecondsAtCapture: 90, ready: false, readyAt: iso(captured + 90), equipped: true,
    as_of: iso(captured), src: 'general.log/travel'})
  assert.equal(ultrasafe.equipCooldownSeconds, 30)
  assert.equal(ultrasafe.equipped, false)
  assert.equal(ultrasafe.ready, false)
  assert.equal(ultrasafe.readyAt, iso(captured))
  const focused = read(live, 'travel')
  assert.deepEqual(focused.evidence, [{src: 'general.log/travel', as_of: iso(captured)}])
  assert.equal(read(live, 'bags').travel, undefined)
})

test('mage portals and teleports keep reagent counts, including zero, and date cooldown end', () => {
  const live = fixture({travel: record({options: [
    {kind: 'spell', id: 3561, name: 'Teleport: Stormwind', destination: 'Stormwind',
      remainingSeconds: 10, ready: false, reagentId: 17031, reagentCount: 2},
    {kind: 'spell', id: 11416, name: 'Portal: Ironforge', destination: 'Ironforge',
      remainingSeconds: 0, ready: false, reagentId: 17032, reagentCount: 0},
    {kind: 'spell', id: 1297659, name: 'Teleport: Dalaran', destination: 'Dalaran', reagentId: 17031},
  ]})})
  const {travel: [teleport, portal, unknown]} = read(live, 'travel')
  assert.deepEqual([teleport.reagentId, teleport.reagentCount, teleport.ready, teleport.readyAt], [17031, 2, false, iso(captured + 10)])
  assert.deepEqual([portal.reagentId, portal.reagentCount, portal.ready, portal.readyAt], [17032, 0, false, iso(captured)])
  assert.equal(unknown.cooldownRemainingSecondsAtCapture, undefined)
  assert.equal(unknown.readyAt, undefined)
  assert.equal(unknown.ready, undefined)
})

test('a hearthstone-only character keeps both detail fields and older addons still validate', () => {
  const meta = record({bindLocation: 'Fixture Inn', hearthCooldown: {remainingSeconds: 0, ready: true}})
  const old = fixture({meta})
  assert.deepEqual(projectLive(old).characters[id].sections, {meta})
  assert.equal(read(old).travel, undefined)
  assert.equal(read(old, 'travel').status, 'unknown')

  const owned = fixture({meta, travel: record({options: [
    {kind: 'item', id: 6948, name: 'Hearthstone', destination: 'Fixture Inn', remainingSeconds: 0, ready: true},
  ]})})
  const {travel, hearthstone} = read(owned)
  assert.equal(travel.length, 1)
  assert.equal(travel[0].destination, hearthstone.bindLocation)
  assert.equal(travel[0].readyAt, hearthstone.readyAt)
  assert.equal(travel[0].ready, true)
  assert.deepEqual(read(fixture({travel: record({options: []})}), 'travel').travel, [])
})
