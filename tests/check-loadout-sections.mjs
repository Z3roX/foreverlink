import assert from 'node:assert/strict'
import {test} from 'node:test'
import {companionQuery} from '../server/companion-tools.mjs'
import {projectLive} from '../server/live-schema.mjs'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {resolveTool} from '../server/tool-query.mjs'

const id = 'synthetic-owner'
const now = 1796410000
const sec = data => ({data, eventTime: now - 10, source: 'general.log'})
const knowledge = {spells: [
  {ids: [75], name: 'Auto Shot', level: 1}, {ids: [5384], name: 'Feign Death', level: 30},
  {ids: [136], name: 'Mend Pet', level: 12}, {ids: [883], name: 'Call Pet', level: 10},
  {ids: [3044, 14281], name: 'Arcane Shot', level: 6},
], rotations: {bm: [3044], mm: [3044], surv: [3044]}, sources: {}}
const sections = job => ({
  player: sec({class: job, level: 60}),
  talents: sec({active: 1, groups: [{group: 1, trees: [{points: 31}, {points: 20}, {points: 0}]}]}),
  spellbook: sec({tabs: [{name: 'General', spells: [{id: 6673, name: 'Battle Shout', rank: 1}, {id: 5242, name: 'Battle Shout', rank: 2}]}]}),
  actionbars: sec({slots: [{slot: 1, type: 'spell', id: 6673, name: 'Battle Shout'}, {slot: 2, type: 'macro', id: 1}]}),
  macros: sec({items: [{id: 1, name: 'Shout', body: '/cast Battle Shout'}]}),
})
const liveFor = job => ({currentCharacter: id, heartbeat: {at: now, gameRunning: true}, characters: {[id]: {sections: sections(job)}}})
const snapshot = job => ({characters: [{id, job, level: 60}], knowledge})

test('a warrior loadout audit gives no Hunter specialization or Hunter training advice', () => {
  const audit = companionQuery(snapshot('WARRIOR'), liveFor('WARRIOR'), 'loadout_audit', {}, now)
  assert.equal(audit.status, 'known')
  assert.equal(audit.spec, null)
  assert.deepEqual(audit.missing, [])
  assert.deepEqual(audit.unlearned, [])
  assert.equal(audit.autoShot, undefined)
  assert.match(audit.classNote, /Hunter/)
  assert.deepEqual(audit.lowerRank.map(row => [row.used, row.highest]), [[6673, 5242]])
  assert.equal(audit.occupiedSlots, 2)
})

test('a hunter loadout audit keeps its specialization and training advice', () => {
  const audit = companionQuery(snapshot('HUNTER'), liveFor('HUNTER'), 'loadout_audit', {}, now)
  assert.equal(audit.spec, 'bm')
  assert.ok(audit.unlearned.some(row => row.id === 5384))
  assert.equal(audit.classNote, undefined)
})

const read = args => {
  const live = projectLive(liveFor('WARRIOR'))
  return callTool(resolveTool('character', args), args, assembleState(null, live), now).structuredContent
}

for (const section of ['actionbars', 'macros', 'spellbook']) {
  test(`character detail answers section ${section} from the live capture`, () => {
    const result = read({view: 'detail', section})
    assert.ok(result[section], JSON.stringify(result))
    assert.equal(result.why, undefined)
    assert.equal(result.as_of, new Date((now - 10) * 1000).toISOString())
    assert.equal(result[section].as_of, new Date((now - 10) * 1000).toISOString())
  })
}

test('detail sections carry the loadout rows themselves', () => {
  assert.equal(read({view: 'detail', section: 'actionbars'}).actionbars.slots.length, 2)
  const macro = read({view: 'detail', section: 'macros'}).macros.items[0]
  assert.equal(macro.id, 1)
  assert.equal(macro.body, undefined, 'macro text stays private')
  assert.equal(read({view: 'detail', section: 'spellbook'}).spellbook.tabs[0].spells.length, 2)
})
