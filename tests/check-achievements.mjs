import assert from 'node:assert/strict'
import {test} from 'node:test'
import maps from '../data/exploration.json' with {type: 'json'}
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {projectLive} from '../server/live-schema.mjs'

const id = 'achievement-fixture'
const now = 1796402000
const section = data => ({data, source: 'general.log', eventTime: now})
const stv = {id: 781, name: 'Explore Stranglethorn Vale', category: 'Eastern Kingdoms', done: 26, total: 27,
  criteria: [{name: "Zul'Gurub", have: 0, need: 1}]}
const eastern = {id: 62353, name: '探索东部王国', done: 0, total: 1, criteria: [{name: '荆棘谷'}]}
const totals = {completed: 30, total: 111, points: 1}
const fixture = (achievements, exploration) => ({currentCharacter: id, characters: {[id]: {sections: {
  ...(achievements ? {achievements: section(achievements)} : {}),
  ...(exploration ? {exploration: section(exploration)} : {}),
}}}})
const read = (query, live, extra = {}) => callTool('character', {view: 'detail', section: query, ...extra},
  assembleState(null, live), now).structuredContent

test('achievement overview is compact and detail resolves by ID, exact and unique partial titles in either language', () => {
  const live = fixture({...totals, open: [stv, {...eastern, criteriaTruncated: true}]})
  const overview = read('achievements', live).achievements
  assert.deepEqual([overview.completed, overview.total, overview.points], [30, 111, 1])
  assert.deepEqual(overview.open.map(({id, done, total}) => [id, done, total]), [[781, 26, 27], [62353, 0, 1]])
  assert.equal(overview.open[0].category, 'Eastern Kingdoms')
  assert.equal(overview.open[1].criteriaTruncated, true)
  assert.ok(overview.open.every(row => !Object.hasOwn(row, 'criteria')))
  for (const query of ['781', 'Explore Stranglethorn Vale', 'stranglethorn', '探索荆棘谷', '荆棘谷']) {
    const result = read('achievements.' + query, live).achievements
    assert.equal(result.achievement.id, 781, query)
    assert.equal(result.achievement.criteria[0].name, "Zul'Gurub")
    assert.equal(result.status, 'known')
  }
  assert.equal(read('achievements.Explore Eastern Kingdoms', live).achievements.achievement.id, 62353)
  const ambiguous = read('achievements.explore', live).achievements
  assert.equal(ambiguous.status, 'ambiguous')
  assert.deepEqual(ambiguous.matches.map(row => row.id), [781, 62353])
  const absent = read('achievements.Explore Stranglethron Vale', live).achievements
  assert.equal(absent.status, 'not_found')
  assert.equal(absent.matches[0].id, 781)
  assert.equal(read('achievements.781', fixture(totals)).achievements.status, 'unknown')
  assert.equal(Object.hasOwn(read('achievements', fixture(totals)).achievements, 'open'), false)
  assert.deepEqual(read('achievements', fixture({...totals, open: []})).achievements.open, [])
  assert.equal(Object.hasOwn(read(undefined, live).live.achievements, 'open'), false)
})

test('zone achievement criteria remain separate from the map overlay counts and use their own source time', () => {
  const map = maps.maps['1434']
  const live = fixture({...totals, open: [{...stv, name: '探索荆棘谷'}]},
    {zones: [{mapID: 1434, artID: map.artID, explored: Object.keys(map.areas).map(Number)}]})
  live.characters[id].sections.achievements.eventTime -= 20
  const result = read('exploration.Stranglethorn Vale', live)
  assert.equal(result.exploration.remaining, 0)
  assert.deepEqual(result.exploration.missing, [])
  assert.equal(result.exploration.achievement.criteria[0].name, "Zul'Gurub")
  assert.equal(result.exploration.achievement.as_of, new Date((now - 20) * 1000).toISOString())
  assert.ok(result.evidence.some(row => row.src === 'general.log/achievements'))
  assert.equal(read('exploration.荆棘谷', live, {lang: 'zh'}).exploration.achievement.id, 781)
  assert.equal(read('exploration.1434', fixture({...totals, open: [stv]})).exploration.achievement.id, 781)
  assert.equal(Object.hasOwn(read('exploration.Feralas', live).exploration, 'achievement'), false)
})

test('the Worker projection bounds achievement lists, validates values, and keeps a 100-row overview', () => {
  const raw = fixture({...totals, open: [null, {id: 'private'}, {...stv, ignored: 'Private',
    name: '界'.repeat(513), criteria: Array.from({length: 70}, (_, i) =>
      ({name: i === 0 ? '界'.repeat(513) : "Zul'Gurub", have: i, need: 'bad', ignored: 'Private'}))},
  ...Array.from({length: 300}, (_, i) => ({id: 70000 + i, name: 'Fixture Achievement ' + i}))]})
  const projected = projectLive(raw).characters[id].sections.achievements.data
  assert.equal(projected.open.length, 256)
  assert.equal(projected.open[0].id, 781)
  assert.equal(projected.open[0].name, undefined)
  assert.equal(projected.open[0].criteria.length, 64)
  assert.equal(projected.open[0].criteriaTruncated, true)
  assert.deepEqual(projected.open[0].criteria[0], {have: 0})
  assert.equal(projected.openTruncated, true)
  assert.doesNotMatch(JSON.stringify(projected), /Private/)
  const stress = fixture({...totals, open: Array.from({length: 100}, (_, i) => ({
    id: 70000 + i, name: '界'.repeat(170), criteria: Array.from({length: 64}, () => ({name: '界'.repeat(170), have: 0, need: 1})),
  }))})
  const data = projectLive(stress).characters[id].sections.achievements.data
  assert.ok(Buffer.byteLength(JSON.stringify(data)) <= 144 * 1024)
  const live = fixture({...totals, open: projected.open.slice(0, 100)})
  assert.equal(read('achievements', live).achievements.open.length, 100)
  const wide = read('achievements', stress)
  const page = read('achievements', stress, {offset: wide.page.nextOffset})
  assert.equal(page.achievements.open[0].id, 70000 + wide.page.nextOffset)
})
