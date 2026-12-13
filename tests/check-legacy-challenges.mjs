import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import catalog from '../data/legacy-challenges.json' with {type: 'json'}
import {assembleState} from '../server/mcp-core.mjs'
import {projectLive} from '../server/live-schema.mjs'
import {dispatchMcp} from '../server/worker.mjs'

const {challenges} = catalog
const id = 'synthetic-owner'
const now = 1796402000
const sec = (data, eventTime = now - 15) => ({data, eventTime, source: 'general.log'})
const rows = entries => ({items: entries})
const capture = (items, extra = {}) => ({currentCharacter: id, characters: {[id]: {sections: {
  ...(items ? {legacyChallenges: sec(rows(items))} : {}), ...extra,
}}}})
const challenge = id => challenges.find(row => row.id === id)

async function invoke(live, lang = 'zh') {
  const args = {view: 'talents', lang}
  const response = await dispatchMcp({jsonrpc: '2.0', id: 'fixture', method: 'tools/call',
    params: {name: 'character', arguments: args}}, 'https://fixture.example', {}, {state: assembleState(null, live), now})
  assert.equal(response.status, 200)
  const body = await response.text()
  const {error, result} = JSON.parse(body)
  assert.equal(error, undefined)
  assert.deepEqual(JSON.parse(result.content[0].text).legacy.challenges, result.structuredContent.legacy.challenges)
  return {data: result.structuredContent, bytes: Buffer.byteLength(body)}
}

test('the generated Lua includes exactly the 130 IDs for the 65 attributed point challenges', () => {
  assert.equal(catalog.clientBuild, '1.60.1.71346')
  assert.equal(catalog.source.name, '无限图鉴 wuxianwow.com')
  const lua = readFileSync(new URL('../addon/ForeverLink/LegacyChallengeData.lua', import.meta.url), 'utf8')
  const fromLua = [...lua.matchAll(/^  \{ ([0-9, ]+) \},$/gm)].map(match => match[1].split(', ').map(Number))
  assert.deepEqual(fromLua, challenges.map(row => [row.id, ...row.duplicateIds]))
  assert.equal(fromLua.length, 65)
  assert.equal(fromLua.flat().length, 130)
  assert.equal(new Set(fromLua.flat()).size, 130)
  assert.deepEqual(Object.fromEntries(['class', 'profession', 'dungeon', 'raid', 'pvpRank', 'pvpReputation', 'fieldOfHonor', 'adventure']
    .map(category => [category, challenges.filter(row => row.category === category).length])),
  {class: 27, profession: 18, dungeon: 3, raid: 3, pvpRank: 5, pvpReputation: 4, fieldOfHonor: 3, adventure: 2})
  assert.deepEqual([684, 62033, 62034, 62035, 62046].map(id => challenge(id).duplicateIds[0]),
    [64030, 64018, 64019, 64020, 64026])
  assert.equal(challenge(62054).criteriaRequired, 1, 'one faction/class quest variant is required')
  assert.equal(challenge(62046).criteriaRequired, 1, 'one faction reputation is required')
  assert.deepEqual(challenge(62382).criteria[0].name, {zh: '探索艾泽拉斯', en: 'Explore Azeroth'})
  for (const row of challenges) {
    assert.equal(row.sourceUrl, `https://wuxianwow.com/achievement/${row.id}`)
    assert.equal(row.reward.zh, '获得1点传承点数。')
    assert.equal(row.reward.en, 'Earn 1 Legacy Point.')
    assert.ok(row.title.en && row.title.zh && row.description.en && row.description.zh)
    assert.ok(row.criteriaRequired > 0 && row.criteriaRequired <= row.criteria.length)
    for (const criterion of row.criteria) {
      assert.ok(criterion.name.en && criterion.name.zh)
      assert.deepEqual(Object.keys(criterion.ids).map(Number), [row.id, ...row.duplicateIds])
    }
  }
})

test('talents merges duplicate IDs, localizes named criteria and ranks observed unfinished points', async () => {
  const dungeon = challenge(62031)
  const season = {id: 63340, completed: false, criteriaCount: 1, criteria: [{i: 1, done: false, have: 0, need: 1}]}
  const input = capture([
    {id: 684, completed: false, criteriaCount: 1, criteria: [{i: 1, done: false, have: 0, need: 1}]},
    {id: 64030, completed: true, wasEarnedByMe: false, accountWide: true, date: 20261202, title: 'Private fixture'},
    {id: 62046, completed: true, accountWide: false, wasEarnedByMe: false, date: 20261203, criteriaCount: 2,
      criteria: [{i: 1, done: false, have: -500, need: 42000}, {i: 2, done: false, have: 40000, need: 42000}]},
    {id: 64016, completed: false, criteriaCount: 6, criteria: [
      // One reports the DB2 criterion ID, another the CriteriaTree ID. Array order is immaterial.
      {i: 4, id: dungeon.criteria[1].ids[64016][1], done: false, have: 2, need: 3, name: 'Private fixture criterion'},
      {i: 2, id: dungeon.criteria[0].ids[64016][0], done: true, have: 1, need: 1},
    ]},
    {id: 62031, completed: false, criteriaCount: 6, criteria: [{i: 1, id: 99999, done: true, have: 1, need: 1}]},
    season,
    {id: 99999, completed: true},
  ], {legacy: sec({available: 2, total: 3, earned: 3, trees: [{name: '专业', nodes: [{id: 5, name: 'Test node', rank: 1}]}]}, now - 70)})
  const projected = projectLive(input)
  assert.doesNotMatch(JSON.stringify(projected), /Private fixture/)
  const {data} = await invoke(projected)
  const legacy = data.legacy
  const progress = legacy.challenges
  assert.equal(legacy.availablePoints, 2)
  assert.equal(legacy.trees[0].nodes[0].rank, 1)
  assert.equal(legacy.earnedPoints, 3, 'achievement count and Legacy currency are separate observations')
  assert.deepEqual([progress.status, progress.earned, progress.observed, progress.total], ['partial', 1, 4, 65])
  assert.equal(progress.as_of, new Date((now - 15) * 1000).toISOString())
  assert.ok(data.evidence.some(row => row.src === 'general.log/legacyChallenges' && row.as_of === progress.as_of))
  assert.deepEqual(progress.byCategory.raid, {earned: 1, observed: 1, total: 3})
  assert.deepEqual(progress.items.map(row => row.id), [62046, 62031, 63340, 684])
  assert.deepEqual(progress.items[0].criteria.map(row => row.have), [-500, 40000])
  assert.deepEqual(progress.items[1].criteria.slice(0, 3), [
    {name: '怒焰裂谷或领主大厅', done: true, have: 1, need: 1},
    {name: '洛丹伦废墟', done: false, have: 2, need: 3},
    {name: '哀嚎洞穴', done: null, have: null, need: null},
  ])
  assert.deepEqual(progress.items.at(-1), {id: 684, title: '巢穴征服者', category: 'raid', completed: true,
    date: '2026-12-02', accountWide: true, wasEarnedByMe: false})
  assert.deepEqual(progress.nextEasiest.map(row => [row.id, row.progress]), [[62046, 0.952]])
  const en = (await invoke(projected, 'en')).data.legacy.challenges
  assert.equal(en.items[1].title, 'Novice Spelunker')
  assert.equal(en.items[1].criteria[0].name, 'Ragefire Chasm or Hall of Thanes')
})

test('suggestions favor near completions, skip unknown criteria and include reachable alts', async () => {
  const observed = (id, have, need) => ({id, completed: false, criteriaCount: 1, criteria: [{i: 1, done: false, have, need}]})
  const {data} = await invoke(capture([observed(62024, 4, 150), observed(61499, 0, 25),
    observed(61500, 0, 45), {id: 62031, completed: false}], {player: sec({class: 'HUNTER'})}), 'en')
  const {items, nextEasiest} = data.legacy.challenges
  assert.equal(nextEasiest[0].id, 61499)
  assert.match(nextEasiest[0].reason, /Warrior.*25/)
  assert.ok(!nextEasiest.some(row => [61500, 62031].includes(row.id)))
  assert.match(items.find(row => row.id === 61500).reachableBy, /Warrior.*45/)
})

test('missing and incomplete client APIs stay distinguishable from unearned challenges', async () => {
  const missing = (await invoke(capture())).data.legacy.challenges
  assert.deepEqual([missing.status, missing.earned, missing.observed, missing.total], ['unknown', null, 0, 65])
  const {data} = await invoke(capture([
    {id: 62033, completed: false, criteriaCount: 16, criteria: [{i: 1, done: true, have: 1, need: 1}]},
    {id: 64030, completed: true, date: 20260230},
  ]))
  assert.equal(data.legacy.status, 'unknown', 'the tree API can be absent while achievements work')
  const {items, nextEasiest} = data.legacy.challenges
  assert.ok(items[0].criteria.every(row => row.done === null), 'wrong count prevents order-only label matching')
  assert.equal(items[1].date, null)
  assert.equal(Object.hasOwn(items[1], 'accountWide'), false, 'unknown scope remains unset')
  assert.deepEqual(nextEasiest, [])
})

test('all 65 challenges and their criteria fit the 48 KiB response with both locales', async () => {
  const items = challenges.map(row => ({id: row.id, completed: false, accountWide: true, wasEarnedByMe: false,
    criteriaCount: row.criteria.length, criteria: row.criteria.map((c, i) =>
      ({i: i + 1, id: c.ids[row.id][0], done: false, have: 11, need: 12}))}))
  for (const lang of ['en', 'zh']) {
    const {data, bytes} = await invoke(capture(items), lang)
    console.log(`Full ${lang} challenge response: ${bytes} bytes`)
    assert.ok(bytes < 48 * 1024)
    assert.equal(data.legacy.challenges.items.length, 65, 'nested list survives the generic 64 item cap')
    assert.equal(data.legacy.challenges.items.flatMap(row => row.criteria).length, 135)
  }
  const longEffect = '试'.repeat(125)
  const trees = [1, 2, 3].map(tree => ({name: String(tree), nodes: Array.from({length: 10}, (_, i) =>
    ({id: i, rank: 2, x: 1, y: i, desc: longEffect, name: 'Fixture node'}))}))
  const {data, bytes} = await invoke(capture(items, {legacy: sec({trees})}))
  console.log(`Crowded tree and challenge response: ${bytes} bytes`)
  assert.ok(bytes < 48 * 1024)
  assert.equal(data.legacy.trees.flatMap(tree => tree.nodes).length, 30)
  assert.equal(data.legacy.challenges.total, 65)
  assert.ok(data.legacy.challenges.criteriaOmitted || data.legacy.challenges.itemsOmitted)
})
