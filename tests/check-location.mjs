import assert from 'node:assert/strict'
import {test} from 'node:test'
import {projectLive} from '../server/live-schema.mjs'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {resolveTool} from '../server/tool-query.mjs'

const id = 'fixture-owner'
const captured = 1796400000
const now = captured + 1080
const record = (data, eventTime) => ({source: 'general.log', eventTime, data})
const live = {currentCharacter: id, characters: {[id]: {sections: {
  pos: record({mapID: 1444, map: 'Feralas', x: 0.45, y: 0.52}, captured),
  bags: record({items: [[6948, 1]]}, now - 5),
}}}}
const read = args => callTool(resolveTool('character', args), args, assembleState(null, projectLive(live)), now).structuredContent

test('character detail section location returns the captured map position with its age', () => {
  for (const section of ['location', 'pos', 'position']) {
    const {location} = read({view: 'detail', section})
    assert.equal(location.position.mapID, 1444)
    assert.equal(location.position.x, 0.45)
    assert.equal(location.position.ageSeconds, 1080)
    assert.equal(location.as_of, new Date(captured * 1000).toISOString())
    assert.match(location.note, /zone or subzone changes/)
  }
})

test('location without any capture says so instead of a bare unknown section', () => {
  const args = {view: 'detail', section: 'location'}
  const out = callTool(resolveTool('character', args), args, assembleState(null, projectLive({currentCharacter: id,
    characters: {[id]: {sections: {bags: record({items: []}, now)}}}})), now).structuredContent
  assert.equal(out.why, 'No location capture is available yet')
})

test('a saved instance location returns its name even without a map or coordinates', () => {
  const instance = {zone: 'Fixture Depths', instance: 'Fixture Depths', instanceID: 123, instanceType: 'party'}
  const sections = {player: record({zone: 'Fixture Forest'}, captured - 30),
    pos: {source: 'savedvariables', eventTime: captured, data: instance}}
  const state = assembleState(null, projectLive({currentCharacter: id, characters: {[id]: {sections}}}))
  const args = {view: 'detail', section: 'location'}
  const {location} = callTool(resolveTool('character', args), args, state, now).structuredContent
  assert.deepEqual([location.location.name, location.location.zone, location.location.instanceID],
    ['Fixture Depths', 'Fixture Depths', 123])
  assert.equal(location.position.x, undefined)
  assert.equal(location.position.y, undefined)
})
