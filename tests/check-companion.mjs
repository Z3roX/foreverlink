import assert from 'node:assert/strict'
import { companionQuery } from '../server/companion-tools.mjs'
import { callTool } from '../server/mcp-core.mjs'
import { resolveTool, tools } from '../server/tool-query.mjs'
import { characterState, liveQuery } from '../server/live-tools.mjs'
import { COMBAT_RECORD_BYTES, RAID_RECORD_BYTES, combatRecord, projectLive, raidRecord } from '../server/live-schema.mjs'

const now = 1796410000
const id = 'synthetic-owner'
const sec = data => ({data, eventTime: now - 10, source: 'general.log'})
const char = {id, job: 'HUNTER', level: 60, copper: 12345, questieCompleted: [],
  context: {saved_at: {attune: new Date((now - 100) * 1000).toISOString()}}}
const snapshot = {characters: [char], goals: {raid_dates: [{date: '2026-12-09', instance: 'Barrow Deeps'}]}, knowledge: {
  spells: [
    {ids: [75], name: 'Auto Shot', nameZh: '自动射击'},
    {ids: [3044, 14281], name: 'Arcane Shot', nameZh: '奥术射击'},
    {ids: [1499], name: 'Freezing Trap', nameZh: '冰冻陷阱'},
  ], rotations: {mm: [75, 3044, 1499]}, ranks: {4: {points: 1200}}, sources: {},
  raids: {MoltenCore: {items: [16665, 220001]}},
}}
const c = {sections: {
  player: sec({class: 'HUNTER', level: 60}),
  spellbook: sec({tabs: [{name: 'Marks', spells: [{id: 75, name: 'Auto Shot'}, {id: 14281, name: 'Arcane Shot', rank: 2}, {id: 1499, name: 'Freezing Trap'}]}]}),
  actionbars: sec({slots: [{slot: 1, type: 'spell', id: 3044}, {slot: 2, type: 'macro', id: 1}]}),
  macros: sec({items: [{id: 1, name: 'Test', body: '/cast Auto Shot\n/cast Unknown Shot'}]}),
  bags: sec({items: [[13457, 1]], ammo: {id: 3030, count: 400}}),
  equip: sec({items: [[2, 10, {cur: 5, max: 40}]]}),
  stats: sec({resistances: {fire: 50}}), pet: sec({present: true, happiness: 2, loyalty: 'Loyal'}),
  auras: sec({buffs: [{spellID: 22888, name: 'Rallying Cry', remainingSeconds: 3600}]}),
  pvp: sec({rank: 3, rankProgress: 0.4}),
  ahScan: sec({at: now, items: [[13457, 300, 4, 4, 300, [[300, 4]]]]}),
}}
const live = {currentCharacter: id, heartbeat: {at: now, gameRunning: true}, characters: {[id]: c}}
const call = (name, args = {}, options = {}) => companionQuery(snapshot, live, name, args, now, options)

function hunterAuditAccountsForShotsAndActivePet() {
  const spells = [75, 14281, 5384, 136, 883].map(id => ({id, name: String(id)}))
  const auditSnapshot = {...snapshot, knowledge: undefined}
  const auditLive = (slot, present) => ({...live, characters: {[id]: {sections: {...c.sections,
    spellbook: sec({tabs: [{spells}]}), actionbars: sec({slots: [{slot: 1, type: 'spell', id: slot}]}),
    pet: sec({present}),
  }}}})
  const audit = (slot, present) => companionQuery(auditSnapshot, auditLive(slot, present), 'loadout_audit', {}, now)
  assert.deepEqual(audit(14281, true).missing.map(s => s.id), [5384, 136])
  assert.deepEqual(audit(14281, true).autoShot, {bound: false, triggeredByBoundShot: true})
  assert.deepEqual(audit(1499, false).missing.map(s => s.id), [75, 5384, 136, 883])
  assert.deepEqual(audit(883, false).missing.map(s => s.id), [75, 5384, 136])
}

function raidReadinessUsesDatedCaptures() {
  const stamp = t => new Date(t * 1000).toISOString()
  const saved = (data, age) => ({data, eventTime: now - age})
  const offline = {...snapshot, characters: [{...char, readiness: {
    equip: saved({items: [[2, 10, {cur: 30, max: 40}]]}, 5),
    pet: saved({present: false}, 5),
    stats: saved({hitModifier: 0, ratingBonus: {rangedHit: 1}, resistances: {fire: 20}}, 20),
  }}]}
  const raid = (snapshot, live) => companionQuery(snapshot, live, 'raid_ready', {}, now)
  const savedOnly = raid(offline, null)
  assert.deepEqual([savedOnly.durability.lowestPercent, savedOnly.durability.source, savedOnly.durability.asOf], [75, 'snapshot', stamp(now - 5)])
  assert.deepEqual([savedOnly.pet.present, savedOnly.pet.source, savedOnly.pet.asOf], [false, 'snapshot', stamp(now - 5)])
  assert.deepEqual([savedOnly.hit.hitModifier, savedOnly.hit.source, savedOnly.hit.asOf], [0, 'snapshot', stamp(now - 20)])
  assert.equal(savedOnly.resistances.fire, 20)
  const running = {...live, characters: {[id]: {sections: {...c.sections, stats: sec({hitModifier: 4})}}}}
  assert.deepEqual([raid(snapshot, running).hit.hitModifier, raid(snapshot, running).hit.source], [4, 'live'])
  const closed = raid(offline, {...running, heartbeat: {at: now, gameRunning: false}})
  assert.deepEqual([closed.durability.lowestPercent, closed.pet.present], [75, false])
  assert.deepEqual([closed.hit.hitModifier, closed.hit.source, closed.hit.asOf], [4, 'snapshot', stamp(now - 10)])
  const ratingOnly = {...live, characters: {[id]: {sections: {...c.sections, stats: sec({ratingBonus: {rangedHit: 1}})}}}}
  assert.equal(raid(offline, ratingOnly).hit.hitModifier, 0)
  assert.equal(raid(snapshot, ratingOnly).hit.rangedHitRatingBonus, 1)
  assert.equal(raid(snapshot, ratingOnly).hit.totalPercent, 1)
  assert.equal(raid(snapshot, {...live, characters: {[id]: {sections: {...c.sections, stats: sec({hitModifier: 2, ratingBonus: {rangedHit: 1.8999999761581}, itemHitPercent: 1})}}}}).hit.totalPercent, 4.9)
  assert.equal(raid(snapshot, null).hit, null)
  const equipment = {...snapshot, savedUTC: {'synthetic-BagBrother': stamp(now - 100)},
    characters: [{...char, equipment: [{slot: 3, id: 12, cur: 4, max: 20}]}]}
  assert.equal(raid(equipment, null).durability.lowestPercent, 20)
  const args = {view: 'raid'}
  const {structuredContent} = callTool(resolveTool('readiness', args), args, {owner: id, snapshot: offline}, now)
  assert.equal(structuredContent.hit.src, 'Owner snapshot/ForeverLink/stats')
  assert.equal(structuredContent.hit.as_of, stamp(now - 20))
  const complete = {hitModifier: 2, ratingBonus: {rangedHit: 1.8999999761581}, itemHitPercent: 5.9}
  const completeLive = {...live, characters: {[id]: {sections: {...c.sections, stats: sec(complete)}}}}
  const full = raid(snapshot, completeLive).hit
  const compact = companionQuery(snapshot, completeLive, 'raid_ready', {focus: 'hit'}, now)
  for (const hit of [full, compact]) {
    assert.equal(hit.totalPercent, 9.8)
    assert.equal(hit.totalBasis, 'legacy_estimate')
    assert.match(hit.note, /GetHitModifier\(\).*melee.*rating.*direct.*equip effects/i)
  }
  for (const [modifier, expected] of [[6.9, 8.8], [0, 1.9]]) {
    const native = projectLive({...live, characters: {[id]: {sections: {...c.sections,
      stats: sec({...complete, rangedHitModifier: modifier})}}}})
    const nativeFull = raid(snapshot, native).hit
    const nativeCompact = companionQuery(snapshot, native, 'raid_ready', {focus: 'hit'}, now)
    for (const hit of [nativeFull, nativeCompact]) {
      assert.equal(hit.totalPercent, expected, 'use the native ranged modifier without adding the tooltip subtotal')
      assert.equal(hit.rangedHitModifier, modifier)
      assert.equal(hit.hitModifier, 2)
      assert.equal(hit.itemHitPercent, 5.9)
      assert.equal(hit.totalBasis, 'forever_character_sheet')
      assert.match(hit.note, /GetRangedHitModifier\(\).*GetCombatRatingBonus\(CR_HIT_RANGED\)/i)
    }
  }
}

function combatMarksUnobservedPetDamage() {
  const row = {id: 1, eventTime: now - 2, duration: 10, damage: 1000, deaths: 0, abilities: []}
  const {encounters: [observed, unobserved]} = call('my_combat', {}, {encounters: [
    {...row, petDamage: 0}, {...row, eventTime: now - 1, petDamage: 300},
  ]})
  assert.equal(observed.petDamageObserved, true)
  assert.equal(unobserved.petDamageObserved, false)
  assert.match(unobserved.petDamageNote, /no attributable pet damage/i)
}

function petAbilitiesTalentsAndLastSeen() {
  const details = {family: 'Cat', level: 58,
    abilities: [{spell: 17253, name: 'Fixture Bite', rank: 3}, {spell: 4188, name: 'Fixture Stamina', rank: 2, passive: true}],
    actionBar: [{slot: 1, command: 'PET_ACTION_ATTACK', autocastAllowed: false, autocastEnabled: false},
      {slot: 2, spell: 17253, name: 'Fixture Bite', rank: 3, autocastAllowed: true, autocastEnabled: true}],
    talents: {source: 'GetTalentInfo', unspent: 1, talents: [{name: 'Fixture Cobra Reflexes', tree: 'Ferocity', tier: 1, col: 1, rank: 2, max: 2}]}}
  const withPet = data => ({...live, characters: {[id]: {sections: {...c.sections, pet: sec(data)}}}})
  const summoned = characterState(withPet({present: true, ...details}), id, now).pet
  assert.deepEqual(summoned.abilities.map(a => [a.spell, a.rank]), [[17253, 3], [4188, 2]])
  assert.equal(summoned.actionBar[1].autocastEnabled, true)
  assert.equal(summoned.talents.talents[0].rank, 2)
  const dismissed = characterState(withPet({present: false, lastSeen: {...details, seenAt: now - 3600}}), id, now).pet
  assert.equal(dismissed.present, false)
  assert.deepEqual(dismissed.lastSeen.abilities.map(a => a.rank), [3, 2])
  assert.equal(dismissed.lastSeen.ageSeconds, 3600)
  assert.equal(dismissed.lastSeen.seenAt, new Date((now - 3600) * 1000).toISOString())
  const view = liveQuery(snapshot, withPet({present: false, lastSeen: {...details, seenAt: now - 3600}}), 'talents', {}, now).pet
  assert.deepEqual(view.talents, [{talent: 'Fixture Cobra Reflexes', tree: 'Ferocity', rank: 2, maxRank: 2, row: 1, column: 1}])
  assert.deepEqual([view.unspentPoints, view.fromLastSeen, view.ageSeconds], [1, true, 3600])
  const none = liveQuery(snapshot, withPet({present: true, talents: {status: 'unavailable', reason: 'no pet talent API'}}), 'talents', {}, now).pet
  assert.equal(none.status, 'unavailable')
  assert.match(tools.find(t => t.name === 'character').description, /pet abilities with ranks.*pet talents/)
}

if (process.argv[2] === 'audit') { hunterAuditAccountsForShotsAndActivePet(); process.exit(0) }
if (process.argv[2] === 'raid') { raidReadinessUsesDatedCaptures(); process.exit(0) }
if (process.argv[2] === 'combat') { combatMarksUnobservedPetDamage(); process.exit(0) }
hunterAuditAccountsForShotsAndActivePet()
raidReadinessUsesDatedCaptures()
combatMarksUnobservedPetDamage()
petAbilitiesTalentsAndLastSeen()

const who = call('whoami', {}, {tools: {readiness: ['raid', 'loadout']}})
assert.equal(who.character.id, id)
assert.ok(who.sources.live.spellbook.as_of)
assert.deepEqual(who.tools.readiness, ['raid', 'loadout'])
const audit = call('loadout_audit', {spec: 'mm'})
assert.deepEqual(audit.missing.map(x => x.id), [1499])
assert.deepEqual(audit.lowerRank.map(x => [x.used, x.highest]), [[3044, 14281]])
assert.deepEqual(audit.unknownMacroSpells.map(x => x.spell), ['Unknown Shot'])
assert.equal(audit.ammo.count, 400)
const {goals, ...withoutGoals} = snapshot
const unscheduled = companionQuery(withoutGoals, live, 'raid_ready', {}, now)
assert.deepEqual(unscheduled.upcoming, [])
assert.match(unscheduled.scheduleHint, /raid_dates.*goals\.json/)
const raid = call('raid_ready', {instance: 'Barrow Deeps'})
assert.equal(raid.scheduleHint, undefined)
assert.equal(raid.attunement.status, 'not_required')
assert.equal(raid.resistances.fire, 50)
assert.equal(raid.durability.low[0].slot, 2)
assert.equal(raid.pet.happiness, 2)
assert.equal(raid.buffs[0].spellID, 22888)
assert.equal(raid.raids[0].gates[0].gate_status, 'not_yet_available')
assert.equal(call('raid_ready', {instance: 'MC'}).status, 'not_in_forever')
assert.equal(call('pvp_status').rankProgress, 0.4)
const combat = call('my_combat', {}, {encounters: [{id: 1, eventTime: now - 1, duration: 10, damage: 1000, petDamage: 300, deaths: 1, abilities: []}]})
assert.equal(combat.encounters[0].dps, 100)
assert.equal(combat.encounters[0].petDps, 30)
assert.equal(combat.encounters[0].threat, null)
assert.match(combat.encounters[0].metricsNote, /older companion/)

function bossMetricsRoundTrip() {
  const metrics = {
    casts: {total: 40, perMinute: 12, petTotal: 3, activePct: 81.5, idleSeconds: 37, longestGapSeconds: 9.2, longestGapAt: 120.4,
      abilities: [{id: 3044, name: 'Arcane Shot', casts: 12, firstAt: 1.2, extra: 'drop'}]},
    mana: {bucketSeconds: 10, pct: [100, null, 41], minPct: 8, below10At: 150.1, gains: {count: 1, total: 1800}},
    taken: {total: 9000, abilities: [{id: 0, name: 'Melee', damage: 6000, hits: 12}], killedBy: [{id: 18435, name: 'Flame Breath', at: 190}]},
    split: {owner: {boss: 30000, adds: 4000}, pet: {boss: 5000, adds: 1000}},
    rank: {rank: 3, players: 38, sharePct: 4.1, others: [{name: 'Someone', damage: 1}]},
    threat: {maxPct: 87.5, aggroCount: 1, samples: 240, unit: 'boss1'},
  }
  const live = projectLive({combat: {id, encounters: [{key: '1:9:1', id: 1084, encounter: 'Onyxia', difficulty: 9, instance: 'Lair',
    start: now - 200, eventTime: now - 1, duration: 199, success: true, damage: 34000, petDamage: 6000, deaths: 1, petDeaths: 0,
    ownerEvents: 50, abilities: [], ...metrics, sourceGUID: 'Player-1-00000001'}]}})
  const packed = combatRecord(live.combat.encounters[0])
  assert.ok(new TextEncoder().encode(JSON.stringify(packed)).length < COMBAT_RECORD_BYTES)
  assert.deepEqual(packed.rank, {rank: 3, players: 38, sharePct: 4.1})
  assert.equal(packed.casts.abilities[0].extra, undefined)
  assert.ok(!JSON.stringify(packed).includes('Player-1'))
  const [fight] = call('my_combat', {lang: 'zh'}, {encounters: [packed]}).encounters
  assert.equal(fight.casts.abilities[0].name, '奥术射击')
  assert.deepEqual(fight.mana.pct, [100, null, 41])
  assert.equal(fight.taken.killedBy[0].name, 'Flame Breath')
  assert.deepEqual(fight.threat, {maxPct: 87.5, aggroCount: 1, samples: 240})
  assert.equal(fight.threatNote, undefined)
  const [noThreat] = call('my_combat', {}, {encounters: [{...packed, threat: undefined}]}).encounters
  assert.equal(noThreat.threat, null)
  assert.match(noThreat.threatNote, /UnitDetailedThreatSituation/)
  const [noMana] = call('my_combat', {}, {encounters: [{...packed, mana: undefined, manaReason: 'advanced_log_off'}]}).encounters
  assert.equal(noMana.mana, null)
  assert.match(noMana.manaNote, /Advanced Combat Logging/)
  assert.equal(noMana.manaReason, undefined)
}
bossMetricsRoundTrip()

// Worst case: 40 members with 12-character 3-byte names, every list full, 96 distinct 40-byte spell names, wide numbers.
function groupBreakdownBudget() {
  const big = 999999999, spellName = i => '霜'.repeat(13) + String(i % 10)
  const players = Array.from({length: 45}, (_, i) => ({
    name: '名'.repeat(11) + String.fromCodePoint(0x4e00 + i) + '-Fixturerealm', self: i === 7, damage: big - i, petDamage: big,
    healing: big, overheal: big, absorbs: big, taken: big, interrupts: 9999, dispels: 9999, casts: 99999, activePct: 99.9,
    deaths: [[1000000 + i, 14399.9], [1000001 + i, 14399.9], [null, 14399.9], [5, 1]],
    takenBy: [0, 1, 2, 3].map(j => [2000000 + i * 4 + j, big, 99999]),
    interrupted: [0, 1, 2, 3].map(j => [3000000 + i * 4 + j, 9999]),
    avoidable: Array.from({length: 8}, (_, j) => [4000000 + j, 99999]),
    guid: 'Player-1-0000ABCD'}))
  const encounter = {key: '1084:9:1796409000000', id: 1084, encounter: '雪'.repeat(40), difficulty: 9, instance: '雪'.repeat(40),
    start: now - 14400, eventTime: now - 1, duration: 14399.9, success: true, damage: 1, petDamage: 0, deaths: 0, petDeaths: 0,
    ownerEvents: 1, abilities: [], raid: {players,
      totals: {damage: big * 99, healing: big * 99, overheal: big * 99, absorbs: big * 99, deaths: 120, unattributedPetDamage: big},
      abilities: Array.from({length: 8}, (_, j) => [4000000 + j, big * 40, 99999, 40]),
      pace: {bucketSeconds: 360, dps: Array.from({length: 50}, () => big)},
      spells: Array.from({length: 120}, (_, i) => [2000000 + i, spellName(i)])}}
  const wire = projectLive({combat: {id, encounters: [encounter]}}).combat.encounters[0]
  assert.equal(wire.raid.players[0].guid, undefined)
  const row = raidRecord(wire)
  const bytes = new TextEncoder().encode(JSON.stringify(row)).length
  assert.ok(bytes <= RAID_RECORD_BYTES, bytes)
  assert.equal(row.raid.players.length, 40)
  assert.equal(row.raid.spells.length, 96)
  assert.equal(new TextEncoder().encode(row.raid.players[0].name).length, 36)
  assert.ok(!JSON.stringify(row).includes('Player-1'))
  assert.equal(raidRecord({...wire, raid: undefined}), undefined, 'an encounter without a group section stores no row')
  assert.ok(new TextEncoder().encode(JSON.stringify(combatRecord(wire))).length <= COMBAT_RECORD_BYTES)
  console.log(`worst-case group row: ${bytes} bytes (cap ${RAID_RECORD_BYTES})`)

  const others = Array.from({length: 9}, (_, i) => ({...row, key: '1084:9:179640000000' + i, eventTime: now - 100 - i}))
  const input = {snapshot, live, owner: id, raid: {id, encounters: [{...row, key: encounter.key}, ...others]}}
  const pages = [0, 15, 30].map(offset => callTool('raid_combat', {offset}, input, now))
  for (const page of pages) {
    const size = new TextEncoder().encode(JSON.stringify(page)).length
    assert.ok(size <= 48 * 1024, size)
    assert.equal(page.structuredContent.page, undefined, 'a full page fits without generic truncation')
  }
  const [first, second, third] = pages.map(page => page.structuredContent)
  assert.deepEqual([first.players.length, first.nextOffset, second.nextOffset], [15, 15, 30])
  assert.deepEqual([third.players.length, third.nextOffset, third.playersShown], [10, undefined, [30, 40]])
  assert.equal(first.totals.players, 40)
  assert.deepEqual(first.players[0].name, '名'.repeat(11) + '一')
  assert.equal(first.deaths.length, 10)
  assert.equal(first.avoidable.length, 6)
  assert.equal(first.otherEncounters.length, 5)
  console.log(`group view pages: ${pages.map(page => new TextEncoder().encode(JSON.stringify(page)).length).join(', ')} bytes (budget 49152)`)

  const shared = callTool('raid_combat', {anonymous: true}, input, now).structuredContent
  assert.deepEqual(shared.players.slice(0, 3).map(p => p.name), ['Player 1', 'Player 2', 'Player 3'])
  assert.ok(!JSON.stringify(shared).includes('名'), 'anonymous view shows no member name')
  assert.ok(shared.deaths.every(([, player]) => /^Player \d+$/.test(player)))
  assert.equal(shared.players[7].self, true)
}
groupBreakdownBudget()

function groupViewSelectsEncounter() {
  const header = {id: 1084, encounter: 'Onyxia', difficulty: 9, instance: 'Lair', start: now - 100, duration: 60, success: false}
  const raid = {players: [{name: 'Bravo', damage: 600, healing: 0}, {name: 'Alpha', damage: 600, healing: 120, overheal: 40},
    {damage: 10}], spells: [[15847, 'Tail Sweep']]}
  const rows = [{...header, key: 'a', eventTime: now - 50, raid}, {...header, key: 'b', eventTime: now - 10, success: true, raid}]
  const view = args => call('raid_combat', args, {raid: {id, encounters: rows}})
  assert.equal(view({}).encounter.key, 'b')
  assert.deepEqual(view({}).otherEncounters.map(r => r.key), ['a'])
  assert.equal(view({encounter: 'a'}).encounter.success, false)
  assert.deepEqual(view({}).players.map(p => p.name), ['Alpha', 'Bravo', 'Player 3'])
  assert.deepEqual([view({}).totals.healing, view({}).totals.overhealPct], [0, 0])
  assert.equal(view({encounter: 'zzz'}).status, 'unknown')
  assert.equal(call('raid_combat', {}, {}).status, 'unknown')
  // Local mode keeps the section inside retained encounters; the owner view never shows it.
  const local = callTool('raid_combat', {}, {snapshot, live, owner: id, combat: {id, encounters: rows.map(r => ({...r,
    damage: 1, petDamage: 0, abilities: []}))}}, now).structuredContent
  assert.equal(local.encounter.key, 'b')
  const owner = call('my_combat', {}, {encounters: rows.map(r => ({...r, damage: 1, petDamage: 0, abilities: []}))})
  assert.ok(!JSON.stringify(owner).includes('Bravo'))
}
groupViewSelectsEncounter()
console.log('companion tools: onboarding, loadout, raid, PvP and combat passed')
