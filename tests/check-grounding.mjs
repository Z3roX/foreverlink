import assert from 'node:assert/strict'
import {test} from 'node:test'
import {assembleState, mergeMarket} from '../server/mcp-core.mjs'
import {dispatchMcp} from '../server/worker.mjs'
import {fixture} from './eval/fixture.mjs'

const now = Date.parse('2026-12-10T00:00:00Z') / 1000
const {id, snapshot, live, db, market} = fixture(now, false, {compact: true})
const {sections} = live.characters[id]
sections.talents = {eventTime: now - 60, source: 'general.log', data: {
  active: 1, unspent: 1, groups: [{group: 1, trees: [{name: 'Marksmanship', points: 5,
    talents: [{name: 'Synthetic Talent', rank: 5, maxRank: 5, tier: 1, col: 1}]}]}],
}}
snapshot.auctionItems.vendor[2453][0] = 300
db.quests[90001].rp = [[529, 250]]
const [encounter] = live.combat.encounters
const raid = {id, encounters: [{...encounter, raid: {players: [{self: true, damage: 12000}]}}]}
const input = assembleState(snapshot, mergeMarket(live, market), db, {combat: live.combat, raid})
const empty = assembleState(null, null)

async function rpc(method, params, state = input) {
  const response = await dispatchMcp({jsonrpc: '2.0', id: 1, method, params}, 'https://fixture.example', {}, {state, now})
  assert.equal(response.status, 200)
  const body = await response.text()
  const {result, error} = JSON.parse(body)
  assert.equal(error, undefined, error?.message)
  return {result, bytes: Buffer.byteLength(body)}
}

function checkGuidance(value) {
  assert.equal(typeof value, 'string')
  assert.match(value, /for advice.*first.*ForeverLink.*then.*web search.*if available/i)
  assert.match(value, /current WoW Forever.*Wowhead.*official forums.*Reddit.*NGA.*Chinese players/i)
  assert.match(value, /prefer.*Forever.*Classic/i)
  assert.match(value, /cite.*sources/i)
  assert.match(value, /if no source is found, say so.*unverified suggestion/i)
  assert.match(value, /never present memory as fact/i)
}

test('initialize tells assistants to ground advice in player data and current community sources', async () => {
  const {result} = await rpc('initialize')
  checkGuidance(result.instructions)
})

for (const [tool, args, alias, hasAdvice] of [
  ['readiness', {view: 'raid'}, 'raid_ready', data => data.checklist.some(row => row.status === 'repair')],
  ['character_card', {view: 'raid'}, null, data => data.card?.raid],
  ['readiness', {view: 'loadout', spec: 'mm'}, 'loadout_audit', data => data.lowerRank.length],
  ['journal', {view: 'chain', quest: '90001'}, 'quest_chain', data => data.next.length],
  ['journal', {view: 'next'}, 'next_steps', data => data.groups.some(group => group.steps.length)],
  ['journal', {view: 'reputation'}, 'reputation_plan', data => data.factions.some(faction => faction.quests.length)],
  ['economy', {view: 'craft'}, 'craft_plan', data => data.plans.length],
  ['economy', {view: 'flips'}, 'vendor_flips', data => data.buyAndVendor.items.length],
  ['equipment', {view: 'upgrades'}, 'gear_upgrades', data => data.slots.some(slot => slot.upgrades.length)],
  ['equipment', {view: 'value'}, 'upgrade_per_gold', data => data.upgrades.length],
  ['combat', {view: 'encounters'}, 'my_combat', data => data.encounters.length],
  ['combat', {view: 'group', anonymous: true}, 'raid_combat', data => data.players.length],
  ['character', {view: 'talents'}, 'talents', data => data.groups.some(group => group.trees.length)],
]) {
  test(tool + '/' + args.view + ' carries grounding in both response formats', async () => {
    for (const name of alias ? [tool, alias] : [tool]) {
      const {result, bytes} = await rpc('tools/call', {name, arguments: args})
      const {structuredContent: data, content} = result
      const fromText = JSON.parse(content[0].text)
      assert.ok(hasAdvice(data), 'fixture must provide advice context')
      assert.match(data.grounding, /for advice.*read ForeverLink first.*then search current Forever guides if able/i)
      assert.match(data.grounding, /Wowhead.*official forums.*Reddit.*NGA.*Chinese players/i)
      assert.match(data.grounding, /prefer Forever to Classic/i)
      assert.match(data.grounding, /cite sources or say none found and flag advice unverified/i)
      assert.match(data.grounding, /never present memory as fact/i)
      assert.doesNotMatch(data.grounding, /[\r\n]/)
      assert.equal(fromText.grounding, data.grounding)
      assert.ok(bytes <= 48 * 1024)
    }
  })
}

test('plain reads and advice views without results omit grounding', async () => {
  for (const [name, args, state] of [
    ['economy', {view: 'wealth', focus: 'cash'}],
    ['character', {view: 'detail', section: 'stats', stat: 'rangedCrit'}],
    ['character', {view: 'detail', section: 'stats'}],
    ['journal', {view: 'quests'}],
    ['readiness', {view: 'raid', focus: 'hit'}],
    ['economy', {view: 'craft', focus: 'cost', item: '13457'}],
    ['readiness', {view: 'raid'}, empty],
    ['journal', {view: 'chain', quest: '99999'}],
    ['journal', {view: 'next'}, empty],
    ['economy', {view: 'craft', offset: 1}],
    ['economy', {view: 'flips'}, empty],
    ['combat', {view: 'encounters', instance: 'No recorded instance'}],
    ['combat', {view: 'group', encounter: 'missing'}],
    ['character', {view: 'talents'}, empty],
  ]) {
    const {result} = await rpc('tools/call', {name, arguments: args}, state)
    const label = name + ' ' + JSON.stringify(args)
    assert.equal(Object.hasOwn(result.structuredContent, 'grounding'), false, label)
    assert.equal(Object.hasOwn(JSON.parse(result.content[0].text), 'grounding'), false, label)
  }
})
