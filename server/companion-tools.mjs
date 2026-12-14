import {byKey, english, placeName, spellName} from './name-catalog.mjs'
import {blockedInstance, classicOrigin, foreverRaids, gateBeforeOpen, instanceInfo, raidSummary, unavailableInstance} from './forever-content.mjs'
import { characterCashObservation, characterExperience, characterState, defaultCharacter, feedStatus, itemNames, observedCharacterName, profName, sectionFreshness } from './live-tools.mjs'
import {equipmentLoadout} from './gear-tools.mjs'
import {ENCHANT_RULE} from './enchant-effects.mjs'
import {statCaptures} from './compact-reads.mjs'

const tool = (name, title, description, properties = {}) => ({
  name, title, description,
  inputSchema: {type: 'object', properties, additionalProperties: false},
  annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
})
const lang = {type: 'string', enum: ['zh', 'en'], description: 'Name language. Defaults to English. zh gives Chinese names where available.'}
export const companionTools = [
  tool('whoami', 'Character and data sources', 'Orient a new client with the owner, available tools and their data freshness.'),
  tool('loadout_audit', 'Hunter loadout audit', 'Review equipped gear and enchants with their effect, missing Hunter abilities, lower ranks on bars or macros, unknown macro spells and remaining ammo. ' + ENCHANT_RULE,
    {lang, spec: {type: 'string', enum: ['bm', 'mm', 'surv'], description: 'Optional Hunter specialization override.'}}),
  tool('raid_ready', 'Raid readiness', 'See announced Forever raids, entry requirements, reputation gates and observed character readiness.',
    {lang, instance: {type: 'string', description: 'A Forever raid name, such as Barrow Deeps, Hyjal Summit or Onyxia.'}}),
  tool('my_combat', 'My encounter performance', 'Read damage, DPS, abilities, deaths, casts and idle time, mana, damage taken, boss versus adds damage, anonymous group rank and addon-reported threat from completed encounters with attributable owner or pet activity.',
    {lang, limit: {type: 'integer', minimum: 1, maximum: 20}, instance: {type: 'string'}}),
  tool('raid_combat', 'Group encounter breakdown', 'Read one completed boss encounter for every member of the player’s own party or raid: damage, healing and overheal, deaths with the killing ability, damage taken, interrupts, dispels, activity, hits from creature abilities that struck several members, and group pace. Never covers players outside the group.',
    {lang, encounter: {type: 'string', description: 'Encounter key from the encounters view or otherEncounters. Defaults to the latest.'},
      anonymous: {type: 'boolean', description: 'Replace member names with Player 1..N by damage, for screenshots and sharing.'}}),
  tool('pvp_status', 'PvP status', 'Read the owner’s honorable kills, current rank, progress, honor and Forever rank thresholds.'),
]
const COMBAT_FIELD_GUIDE = 'Times are seconds from the pull. casts: total and perMinute count the player’s successful casts; ' +
  'activePct is the share of the fight not idle, where idle is any gap beyond 2.5 s between the player’s casts, cast starts, swings ' +
  'or shots (a cast start to its own cast success counts as active; channels and movement can read as idle). ' +
  'mana.pct is mana percent at the end of each bucketSeconds window (null where no sample), below10At is when mana first fell under 10%, ' +
  'gains counts mana energize events to the player such as potions. taken is damage the player took by source ability (id 0 Melee, -1 environment); ' +
  'killedBy is the last hit before each death. split divides player and pet damage between the boss (the creature the whole group damaged ' +
  'most, or one named like the encounter) and adds. rank is the player’s place by player+pet damage among all players seen in the log, ' +
  'with sharePct of the group total; no other player is identified. threat is the addon’s reading of the player’s own threat ' +
  'against the target and boss units: maxPct is the highest scaled threat percent (100 means the player pulled aggro), ' +
  'aggroCount how many times the player became the one being attacked, samples the number of reads (at most two a second).'
const MANA_NOTES = {
  advanced_log_off: 'No mana data: turn on Advanced Combat Logging in System > Network for mana curves.',
  no_mana_samples: 'The advanced combat log was on but recorded no mana for the player (not a mana user, or no own casts were logged).',
}
const THREAT_NOTE = 'Not reported. Threat needs a ForeverLink addon 0.4.10 or newer and a game client with UnitDetailedThreatSituation.'
const RAID_FIELD_GUIDE = 'One encounter, members of the player’s own party or raid only (from the combat log’s group flags); ' +
  'players outside the group are never recorded. Times are seconds from the pull. damage excludes overkill; petDamage is the ' +
  'member’s pets, guardians and totems. healing is effective healing (amount minus overheal); absorbs are shield absorbs credited ' +
  'to the caster. takenBy rows are [spellId, name, damage, hits] (spellId 0 Melee, -1 environment); deaths rows are ' +
  '[spellId, name, at] for the last hit before each death (null when unknown); interrupted rows are [spellId, name, count] ' +
  'for the enemy casts the member interrupted. The group deaths timeline rows are [at, player, spellId, name], first 10 in order. avoidable lists creature abilities that hit at least two members; a member’s ' +
  'avoidable rows are [spellId, hits] on those abilities, which may or may not be avoidable: judge per ability. activePct uses ' +
  'the same 2.5 s idle rule as the player’s own casts and counts time after death as idle. pace.dps is group damage per second ' +
  'in each bucketSeconds window. No class or role is recorded. self marks the player. Players are ordered by damage plus pet damage, ' +
  '15 per page: pass offset nextOffset for the rest.'
const RAID_PAGE = 15
export const companionNames = new Set(companionTools.map(t => t.name))

const iso = t => Number.isFinite(t) && t > 0 ? new Date(t * 1000).toISOString() : null
const latest = values => values.filter(Boolean).sort().at(-1) ?? null
const normalized = s => String(s ?? '').normalize('NFKC').trim().toLowerCase()
const instanceKey = s => normalized(s).replace(/[^\p{L}\p{N}]/gu, '')
const asOf = (c, ...kinds) => latest(kinds.map(k => iso(c?.sections?.[k]?.eventTime)))
const localName = (row, args) => (args.lang !== 'en' && row?.nameZh) || row?.name || null

const FAMILY_KEYS = {'猫科': 'cat', '猫': 'cat', '狼': 'wolf', '野猪': 'boar', '熊': 'bear', '蝙蝠': 'bat', '风蛇': 'windserpent',
  '掠食者': 'ravager', '狐狸': 'fox', '猛禽': 'raptor', '蜘蛛': 'spider', '巨猩猩': 'gorilla', '海龟': 'turtle'}
const HUNTER_SHOTS = new Set([
  3044, 14281, 14282, 14283, 14284, 14285, 14286, 14287, // Arcane Shot
  19434, 20900, 20901, 20902, 20903, 20904, // Aimed Shot
  1978, 13549, 13550, 13551, 13552, 13553, 13554, 13555, 25295, // Serpent Sting
  2643, 14288, 14289, 14290, 25294, // Multi-Shot
  20736, 14274, 15629, 15630, 15631, 15632, // Distracting Shot
  1310687, 1310785, 1310786, // Sniper Shot
  3034, 14279, 14280, 3043, 5116, 19503, 19801, // Other stings and shots
])

function onboarding({live, snapshot, char, id, c, base, tools, db, gear, histories, args}) {
  const liveSections = Object.fromEntries(Object.entries(c?.sections || {}).map(([name, s]) =>
    [name, {as_of: iso(s.eventTime), source: s.source, ...sectionFreshness(c, name, base.feed.confirmedAt)}]))
  for (const [name, s] of Object.entries(c?.recipes || {})) {
    const profession = args.lang === 'en' ? profName(name, args, db, s.data?.skillLine) : name
    liveSections['recipes:' + profession] = {as_of: iso(s.eventTime), source: s.source}
  }
  for (const [name, u] of Object.entries(c?.unavailable || {})) {
    if (!c.sections?.[name] || u.eventTime >= c.sections[name].eventTime) {
      liveSections[name] = {as_of: iso(u.eventTime), status: 'unavailable', reason: u.reason}
    }
  }
  const [cash, cashAt, cashSource] = characterCashObservation(snapshot, char, c)
  const p = c?.sections?.player?.data
  const scans = snapshot?.auctionScans?.[char?.auctionMarket] || {}
  return {
    character: id ? {id, name: observedCharacterName(c, char) ?? null, realm: p?.realm ?? null, level: p?.level ?? char?.level ?? null,
      class: p?.class ?? char?.job ?? null, race: char?.race ?? null, zone: (args.lang === 'en' ? placeName(db, p?.zone,
        p?.zone === p?.instance?.name ? p?.instance?.instanceID : undefined, 'instances') : p?.zone) ?? null,
      copper: cash, cash_as_of: cashAt, cash_source: cashSource,
      ...(characterExperience(c) ? {experience: characterExperience(c)} : {}), goals: snapshot?.goals ?? null} : null,
    status: id ? 'known' : 'unknown', feed: base.feed,
    as_of: latest([cashAt, ...Object.values(liveSections).map(s => s.as_of), ...Object.values(snapshot?.savedUTC || {})]),
    sources: {
      live: liveSections, channels: Object.fromEntries(Object.entries(live?.sources || {}).map(([k, v]) => [k, iso(v.lastLineAt)])),
      snapshotFiles: snapshot?.savedUTC ?? {}, characterSections: char?.context?.saved_at ?? {},
      snapshotStatic: snapshot?.staticSources ?? {}, indexedAddons: snapshot?.knowledge?.sources ?? {},
      savedAuctionScans: Object.fromEntries(Object.entries(scans).map(([house, s]) => [house, iso(s?.at)])),
      questDatabase: db ? {as_of: db.as_of ?? null, build: db.build ?? null} : null,
      gearDatabase: gear ? {as_of: gear.as_of ?? null, version: gear.version ?? null} : null,
      combatAndFarmHistory: histories ?? null,
    },
    addon: c?.client ? {version: c.client.data?.version, build: c.client.data?.build, as_of: iso(c.client.eventTime),
      caps: c.client.data?.caps} : null,
    tools,
  }
}

function macroReferences(body) {
  return (body || '').split(/\r?\n/).flatMap(line => {
    const [, action, text] = line.match(/^\s*\/(cast|castrandom|castsequence)\s+(.+)$/i) || []
    if (!action) return []
    return text.replace(/\[[^\]]*\]/g, '').replace(/\breset=\S+\s*/gi, '')
      .split(/[;,]/).map(v => v.trim().replace(/^!/, '')).filter(v => v && v.toLowerCase() !== 'null')
  })
}

function audit({snapshot, live, char, c, id, now, args, base, names, db, gear}) {
  const sections = c?.sections || {}
  const bars = sections.actionbars?.data?.slots
  const macros = sections.macros?.data?.items
  const tabs = sections.spellbook?.data?.tabs
  const eq = equipmentLoadout(gear, db, snapshot, char, c, args.lang)
  const out = {...base, as_of: latest([asOf(c, 'actionbars', 'macros', 'spellbook', 'bags'), eq?.source.at]),
    ...(eq ? {equipment: eq.items} : {}),
    ammo: withAmmo(sections.bags?.data?.ammo, names)}
  if (!Array.isArray(tabs) || !Array.isArray(bars)) {
    return {...out, status: 'unknown', reason: 'Loadout audit needs observed action slots and spellbook data.'}
  }

  const catalog = snapshot?.knowledge?.spells || []
  const rotations = snapshot?.knowledge?.rotations || {}
  const families = new Map(), labels = new Map()
  for (const family of catalog) {
    for (const id of family.ids) families.set(id, family)
    for (const name of [family.name, family.nameZh]) if (name) labels.set(normalized(name), family)
  }
  const key = id => families.get(id)?.ids[0] ?? id
  const known = new Map(), knownNames = new Map()
  for (const spell of tabs.flatMap(t => t.spells || [])) {
    const family = labels.get(normalized(spell.name))?.ids[0] ?? key(spell.id)
    if ((known.get(family)?.rank ?? -1) <= (spell.rank ?? 0)) known.set(family, spell)
    if (spell.name) knownNames.set(normalized(spell.name), family)
  }
  const talents = sections.talents?.data
  const trees = talents?.groups?.find(g => g.group === talents.active)?.trees || talents?.groups?.[0]?.trees || []
  const order = trees.map((t, i) => [t.points || 0, ['bm', 'mm', 'surv'][i]]).sort((a, b) => b[0] - a[0])
  // The ability catalog, rotations and specs are Hunter data; other classes get only the rank and macro checks.
  const job = sections.player?.data?.class ?? char?.job
  const hunter = typeof job !== 'string' || job.toUpperCase() === 'HUNTER'
  const spec = hunter ? args.spec ?? (order[0]?.[0] > (order[1]?.[0] ?? 0) ? order[0][1] : null) : null
  const recommended = new Set(hunter ? [75, 5384, 136, 883, ...((spec ? rotations[spec] : null) ?? Object.values(rotations).flat())] : [])
  const using = new Set(), lowerRank = [], unknownMacroSpells = []
  const name = (id, fallback) => localName(families.get(id), args) ??
    (args.lang === 'en' ? spellName(db, id, fallback) : fallback) ?? null
  for (const row of bars) {
    if (row.type !== 'spell') continue
    const family = families.get(row.id)?.ids[0] ?? knownNames.get(normalized(row.name)) ?? row.id
    using.add(family)
    const highest = known.get(family)
    if (highest && row.id !== highest.id) {
      lowerRank.push({slot: row.slot, used: row.id, highest: highest.id, name: name(row.id, highest.name)})
    }
  }
  const boundMacros = new Set(bars.filter(row => row.type === 'macro').map(row => row.id))
  for (const macro of macros || []) for (const reference of new Set(macroReferences(macro.body))) {
    const [, spell, rank] = reference.match(/^(.*?)\s*\(\s*(?:rank|等级|等級)\s*(\d+)\s*\)$/i) || [null, reference, null]
    const family = labels.get(normalized(spell))
    const familyId = family?.ids[0] ?? knownNames.get(normalized(spell))
    const highest = known.get(familyId)
    if (!highest) {
      unknownMacroSpells.push({macro: macro.name, spell: reference.slice(0, 120)})
      continue
    }
    if (boundMacros.has(macro.id)) {
      using.add(familyId)
      if (rank && highest.rank > Number(rank)) {
        lowerRank.push({macro: macro.name, usedRank: Number(rank), highest: highest.id, name: name(highest.id, highest.name)})
      }
    }
  }
  for (const macro of macros || []) {
    if (macro.unresolved > 0) unknownMacroSpells.push({macro: macro.id, spell: null, unresolved: macro.unresolved})
    if (!boundMacros.has(macro.id)) continue
    for (const spell of macro.spells || []) {
      const family = key(spell.id), highest = known.get(family)
      if (!highest) { unknownMacroSpells.push({macro: macro.id, spell: name(spell.id)}); continue }
      using.add(family)
      if (spell.rank && highest.rank > spell.rank) lowerRank.push({macro: macro.id, usedRank: spell.rank,
        highest: highest.id, name: name(highest.id, highest.name)})
    }
  }
  // A bound shot starts Auto Shot. An active pet already satisfies Call Pet's purpose.
  const triggeredByBoundShot = [...using].some(id => HUNTER_SHOTS.has(id))
  const pet = readinessObservation('pet', characterState(live, id, now), char, observedPet)
  const covered = id => using.has(id) || (id === 75 && triggeredByBoundShot) || (id === 883 && pet?.present === true)
  return {...out, status: 'known', spec, sources: {spellbook: asOf(c, 'spellbook'), bars: asOf(c, 'actionbars'),
    macros: asOf(c, 'macros'), knowledge: snapshot?.knowledge?.sources?.DungeonsForeverClass ?? null},
    learned: known.size, occupiedSlots: bars.length, macroCount: macros?.length ?? null,
    ...(hunter && known.has(75) ? {autoShot: {bound: using.has(75), triggeredByBoundShot}} : {}),
    ...(hunter ? {} : {classNote: 'Missing and unlearned ability checks cover Hunters only. Action bars, macros and ranks are audited for every class.'}),
    missing: [...recommended].filter(id => known.has(id) && !covered(id))
      .map(id => ({id: known.get(id).id, name: name(id, known.get(id).name)})).slice(0, 20),
    unlearned: [...recommended].filter(id => families.has(id) && !known.has(id))
      .map(id => ({id, name: name(id), trainingLevel: families.get(id).level || null})).slice(0, 12),
    lowerRank: lowerRank.slice(0, 20), unknownMacroSpells: unknownMacroSpells.slice(0, 20),
  }
}

function withAmmo(ammo, names) {
  return ammo ? {...ammo, ...(ammo.id ? {name: names[ammo.id] ?? null} : {})} : null
}

function reputationGate(gate, snapshot, char, c, raid, now) {
  const factions = snapshot?.factions_en ?? {}
  const matches = row => [row.name, factions[row.id]].some(name => normalized(name) === normalized(gate.faction))
  const live = c?.sections?.rep
  const observed = live?.data?.factions?.find(matches)
  const saved = char?.context?.reputation?.find(matches)
  const liveAt = iso(live?.eventTime)
  const savedAt = char?.context?.saved_at?.reputation
  const useLive = observed && (!saved || (liveAt || '') >= (savedAt || ''))
  const record = useLive ? observed : saved
  const pending = !record && gateBeforeOpen(raid, gate, now)
  if (pending) return {...gate, standing: null, value: null, as_of: null, ...pending}
  return {...gate, standing: record?.label ?? record?.standing ?? null, value: record?.value ?? null,
    as_of: (useLive ? liveAt : saved && savedAt) ?? null,
    ...(record ? useLive ? {origin: 'live-game'} : classicOrigin : {}),
    gate_status: 'unconfirmed', why: 'The exact reputation threshold has not been verified.'}
}

function readinessObservation(kind, state, char, select, equipment) {
  const recent = state?.[kind]
  const saved = char?.readiness?.[kind]
  const source = recent?.source !== 'savedvariables' && state?.feed?.status === 'live' ? 'live' : 'snapshot'
  const candidates = [
    {data: recent, source, asOf: recent?.eventTime ?? null, src: `${recent?.source || 'ForeverLink'}/${kind}`},
    {data: saved?.data, source: 'snapshot', asOf: iso(saved?.eventTime), src: `Owner snapshot/ForeverLink/${kind}`},
    ...(equipment ? [equipment] : []),
  ]
  return candidates.flatMap(({data, ...stamp}) => {
    const value = select(data)
    return value ? [{...value, ...stamp}] : []
  }).sort((a, b) => (Date.parse(b.asOf) || 0) - (Date.parse(a.asOf) || 0))[0] ?? null
}

const observedPet = data => typeof data?.present === 'boolean' ? data : null

function observedDurability(data) {
  if (!Array.isArray(data?.items)) return null
  const tracked = data.items.filter(Array.isArray).flatMap(([slot, , d]) =>
    Number.isFinite(d?.cur) && Number.isFinite(d.max) && d.max > 0 ? [{slot, percent: Math.round(d.cur / d.max * 100)}] : [])
  return tracked.length ? {observedSlots: tracked.length, lowestPercent: Math.min(...tracked.map(i => i.percent)),
    low: tracked.filter(i => i.percent < 50)} : null
}

const HIT_BOSS_NOTE = 'Apply the weapon skill penalty on raid bosses.'

function hitComponents(data) {
  const hitModifier = Number.isFinite(data?.hitModifier) ? data.hitModifier : null
  const rangedHitModifier = Number.isFinite(data?.rangedHitModifier) ? data.rangedHitModifier : null
  const rangedHitRatingBonus = Number.isFinite(data?.ratingBonus?.rangedHit) ? data.ratingBonus.rangedHit : null
  const itemHitPercent = Number.isFinite(data?.itemHitPercent) ? data.itemHitPercent : null
  // Forever's PaperDollFrame_SetHitChance adds the ranged modifier and rating conversion.
  // Use the legacy estimate only for clients or captures without the ranged API.
  const native = rangedHitModifier !== null
  const parts = native ? [rangedHitModifier, rangedHitRatingBonus] : [hitModifier, rangedHitRatingBonus, itemHitPercent]
  if (parts.every(value => value === null)) return null
  const partial = parts.includes(null)
  const totalPercent = Math.round(parts.reduce((sum, value) => sum + (value ?? 0), 0) * 100) / 100
  const components = native
    ? 'Character sheet: GetRangedHitModifier() (non-rating) + GetCombatRatingBonus(CR_HIT_RANGED). Melee and direct equip hit shown for reference.'
    : 'Legacy estimate: GetHitModifier() (melee non-rating) + ranged rating % + direct physical equip effects. Capture ranged modifier for the sheet total.'
  return {partial, hit: {hitModifier, rangedHitRatingBonus, itemHitPercent, totalPercent,
    ...(native ? {rangedHitModifier} : {}), totalBasis: native ? 'forever_character_sheet' : 'legacy_estimate',
    note: components + ' ' + (partial ? 'Available subtotal. ' : '') + HIT_BOSS_NOTE}}
}

function observedHit(data, ratingOnly = false) {
  const hit = hitComponents(data)?.hit
  if (!hit || (ratingOnly ? hit.rangedHitRatingBonus : hit.rangedHitModifier ?? hit.hitModifier) === null) return null
  return hit
}

function hitOnly(current, saved, confirmedAt) {
  const captures = statCaptures(current, saved, confirmedAt)
  for (const capture of captures) {
    const measured = hitComponents(capture.data)
    if (!measured) continue
    return {status: measured.partial ? 'partial' : 'known', ...measured.hit, src: capture.src, as_of: capture.as_of, ...capture.freshness}
  }
  return {status: 'unknown', totalPercent: null, hitModifier: null, rangedHitRatingBonus: null, itemHitPercent: null,
    src: captures[0]?.src ?? null, as_of: captures[0]?.as_of ?? null, note: HIT_BOSS_NOTE}
}

function raidReady({snapshot, live, c, char, id, args, now, base, names, db}) {
  const date = iso(now).slice(0, 10)
  const goalDates = snapshot?.goals?.raid_dates ?? []
  const lockouts = c?.sections?.lockouts
  const bindings = char?.context?.bindings
  const owned = item => bindings?.[item] ? Object.values(bindings[item])
    .reduce((total, counts) => total + Object.values(counts || {}).reduce((a, n) => a + (Number(n) || 0), 0), 0) : bindings ? 0 : null
  const raids = foreverRaids.map(raid => ({
    ...raidSummary(raid, now, owned), gates: (raid.gates || []).map(g => reputationGate(g, snapshot, char, c, raid, now)),
    lockout_observed: lockouts?.data?.lockouts?.find(row => instanceInfo(row.name)?.name === raid.name) ?? null,
  }))
  const upcoming = goalDates.map(r => typeof r === 'string' ? {date: r} : r)
    .filter(r => /^\d{4}-\d{2}-\d{2}$/.test(r?.date) && r.date >= date && (!r.instance || raids.some(
      raid => raid.name === instanceInfo(r.instance)?.name &&
        r.date >= raid.opens_at.slice(0, 10)))).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 5)
    .map(r => ({...r, ...(r.instance ? {instance: instanceInfo(r.instance).name} : {})}))
  const requested = args.instance || upcoming.find(r => r.instance)?.instance
  const excluded = blockedInstance(requested)
  if (excluded) return {...base, ...unavailableInstance(excluded), raids, upcoming}
  const profile = raids.find(r => r.name === instanceInfo(requested)?.name)
  if (requested && !profile) return {...base, status: 'unverified_for_forever', forever_verified: false,
    reason: 'The requested instance has no verified Forever raid entry.', raids, upcoming}
  const state = characterState(live, id, now, false, args.lang === 'en' ? {db, snapshot} : null)
  const ammo = withAmmo(state?.ammo, names)
  const savedEquipment = Array.isArray(char?.equipment) && {data: {items: char.equipment.map(row => [row.slot, row.id, row])},
    source: 'snapshot', asOf: snapshot?.savedUTC?.[id.split('-')[0] + '-BagBrother'] ?? null, src: 'SavedVariables:BagBrother/equip'}
  const durability = readinessObservation('equip', state, char, observedDurability, savedEquipment)
  const pet = readinessObservation('pet', state, char, observedPet)
  const hit = readinessObservation('stats', state, char, observedHit) ??
    readinessObservation('stats', state, char, data => observedHit(data, true))
  const stats = readinessObservation('stats', state, char, data => data?.resistances ? {resistances: data.resistances} : null)
  const family = pet?.family && (FAMILY_KEYS[pet.family] ?? instanceKey(pet.family))
  const abilities = family && snapshot?.knowledge?.petAbilities?.[family]
  const level = c?.sections?.player?.data?.level ?? char?.level ?? null
  const selected = profile ?? null
  const meetsLevel = level == null || !selected ? null : level >= selected.level
  const attunement = selected?.attunement ?? {status: 'unknown'}

  return {...base, status: 'known', raids, upcoming, raid: selected, instance: selected?.name ?? null,
    ...(upcoming.length ? {} : {scheduleHint: 'Set upcoming raid_dates in goals.json using examples/goals.example.json as a template.'}),
    level, meets_level: meetsLevel, attunement, ammo, hit,
    durability: durability && {...durability, as_of: durability.asOf,
      repairQuote: state?.repair?.copper != null ? state.repair : null},
    pet: pet && {...pet, ...(abilities?.length ? {possibleAbilities: abilities.slice(0, 8).map(a => ({name: a.name, ...classicOrigin}))} : {})},
    as_of: latest([asOf(c, 'bags', 'auras', 'rep', 'lockouts'), durability?.asOf, pet?.asOf, hit?.asOf, stats?.asOf]),
    resistances: stats?.resistances ?? null, buffs: state?.auras?.buffs ?? null,
    checklist: [
      {check: 'level', status: meetsLevel == null ? 'unknown' : meetsLevel ? 'ready' : 'needs_level'},
      {check: 'attunement', status: attunement.status === 'required' && attunement.item
        ? attunement.owned > 0 ? 'ready' : attunement.owned === 0 ? 'missing_item' : 'unknown' : attunement.status},
      {check: 'durability', status: durability ? (durability.low.length ? 'repair' : 'ready') : 'unknown'},
      {check: 'ammo', status: ammo?.usesAmmo === false ? 'not_applicable' :
        ammo?.count == null ? 'unknown' : ammo.count > 0 ? 'observed' : 'empty'},
      {check: 'pet', status: pet?.present === false ? 'call_pet' :
        pet?.happiness == null ? pet ? 'observed' : 'unknown' : pet.happiness < 3 ? 'feed_pet' : 'ready'},
      {check: 'hit', status: hit ? 'observed' : 'unknown'},
    ],
    notes: 'Raid availability tracks the published launch window. Personal access and lockout eligibility require in-game evidence.',
  }
}

function pvp({snapshot, c, base}) {
  const sec = c?.sections?.pvp
  if (!sec) return {...base, status: 'unknown', as_of: null, reason: 'No live or saved PvP capture. Open the Honor or PvP panel in game, then check again.'}
  const next = Number.isFinite(sec.data.rank) ? snapshot?.knowledge?.ranks?.[sec.data.rank + 1] : null
  return {...base, status: 'known', as_of: iso(sec.eventTime), ...sec.data,
    nextRank: next ? {rank: sec.data.rank + 1, rankPoints: next.points, cumulativeRankPoints: next.cumulative} : null,
    rankSource: snapshot?.knowledge?.sources?.DungeonsForeverPvP ?? null}
}

function recentDamage(c, now) {
  const sec = c?.sections?.recentDamageTaken
  const rows = (sec?.data?.rows ?? []).filter(row => row.lastAt > now - 600 && row.lastAt <= now)
  if (!rows.length) return {status: 'unknown', as_of: null, rows: [],
    reason: 'No recent NPC hits on your character were captured outside a boss encounter. If combat logging is off, type /combatlog in game before the next fight.'}
  return {status: 'known', src: 'combatlog/recentDamageTaken', as_of: iso(sec.eventTime), windowSeconds: 600,
    note: 'Top recorded NPC damage to your character outside bosses over roughly the last 10 minutes of the capture.',
    rows: rows.map(row => ({...row, lastAt: iso(row.lastAt)}))}
}

function combat({encounters, args, snapshot, base, db, c, now}) {
  const spellNames = {}
  const bosses = args.lang === 'en' ? {} : snapshot?.knowledge?.encountersZh || {}
  for (const row of snapshot?.knowledge?.spells || []) for (const id of row.ids) spellNames[id] = localName(row, args)
  const term = instanceKey(args.instance)
  const requested = instanceInfo(args.instance)
  const excluded = blockedInstance(args.instance)
  if (excluded) return {...base, ...unavailableInstance(excluded), encounters: []}
  const instance = r => args.lang === 'en' ? placeName(db, r.instance, r.instanceID, 'instances') : r.instance
  const rows = encounters.filter(r => !blockedInstance(r.instance) &&
    (!term || [r.instance, instance(r)].some(n => instanceKey(n).includes(term)) ||
      (requested && instanceInfo(r.instance)?.name === requested.name)))
    .sort((a, b) => b.eventTime - a.eventTime).slice(0, Math.max(1, Math.min(args.limit || 8, 20)))
  const dps = (damage, duration) => Math.round(damage / duration * 10) / 10
  const named = a => ({...a, name: args.lang === 'en' ? english(spellNames[a.id], db?.names?.spells?.[a.id]) || a.name : spellNames[a.id] || a.name})
  const recentDamageTaken = !term ? recentDamage(c, now) : null
  const recentKnown = recentDamageTaken?.status === 'known'
  return {...base, status: rows.length || recentKnown ? 'known' : 'unknown', as_of: iso(rows[0]?.eventTime) ?? recentDamageTaken?.as_of ?? null,
    ...(recentDamageTaken ? {recentDamageTaken} : {}),
    ...(rows.length || recentKnown ? {} : {reason: 'No completed measured encounter with attributable owner or pet activity.'}),
    ...(rows.length ? {fieldGuide: COMBAT_FIELD_GUIDE} : {}),
    encounters: rows.map(r => {
      const petDamageObserved = r.petDamageObserved ?? (r.petDamage > 0 || r.abilities.some(a => a.pet))
      const {manaReason, raid: _raid, ...rest} = r
      return {...rest, encounter: (args.lang === 'en' && byKey(db?.names?.bosses, r.encounter)) || bosses[r.encounter] || r.encounter,
        instance: instance(r), endedAt: iso(r.eventTime), dps: dps(r.damage, r.duration), petDps: dps(r.petDamage, r.duration),
        petDamageObserved, ...(!petDamageObserved ? {petDamageNote: 'No attributable pet damage was recorded for this encounter.'} : {}),
        abilities: r.abilities.map(named),
        ...(r.casts ? {casts: {...r.casts, abilities: (r.casts.abilities ?? []).map(named)},
          mana: r.mana ?? null, ...(r.mana ? {} : {manaNote: MANA_NOTES[manaReason] ?? MANA_NOTES.advanced_log_off}),
          taken: {...r.taken, abilities: (r.taken?.abilities ?? []).map(named), killedBy: (r.taken?.killedBy ?? []).map(named)},
          rank: r.rank ?? null} : {metricsNote: 'Recorded by an older companion: no casts, mana, damage taken, boss/adds split or rank.'}),
        threat: r.threat ?? null, ...(r.threat ? {} : {threatNote: THREAT_NOTE})}
    }),
  }
}

function raidView({raid, args, snapshot, base, db}) {
  const spellNames = {}
  for (const row of snapshot?.knowledge?.spells || []) for (const id of row.ids) spellNames[id] = localName(row, args)
  const bosses = args.lang === 'en' ? {} : snapshot?.knowledge?.encountersZh || {}
  const rows = (raid?.encounters ?? []).filter(r => r?.raid && !blockedInstance(r.instance))
    .sort((a, b) => b.eventTime - a.eventTime)
  const chosen = typeof args.encounter === 'string' && args.encounter ? rows.find(r => r.key === args.encounter) : rows[0]
  const others = rows.filter(r => r !== chosen).slice(0, 5).map(r => ({key: r.key, encounter: bossName(r), endedAt: iso(r.eventTime),
    success: r.success ?? null}))
  function bossName(r) { return (args.lang === 'en' && byKey(db?.names?.bosses, r.encounter)) || bosses[r.encounter] || r.encounter }
  if (!chosen) {
    return {...base, status: 'unknown', as_of: null, players: [], otherEncounters: others,
      reason: args.encounter ? 'No group breakdown with that encounter key in the last 14 days.'
        : 'No group breakdown yet. It needs a boss encounter in a party or raid, with combat logging on and the companion running.'}
  }
  const {raid: section, duration} = chosen
  const recorded = Object.fromEntries((section.spells ?? []).map(([id, name]) => [id, name]))
  const spell = id => id === null || id === undefined ? null
    : (args.lang === 'en' ? english(spellNames[id], db?.names?.spells?.[id]) : spellNames[id]) || recorded[id] || null
  const rate = amount => Math.round((amount ?? 0) / duration * 10) / 10
  const ordered = [...section.players].sort((a, b) =>
    ((b.damage ?? 0) + (b.petDamage ?? 0)) - ((a.damage ?? 0) + (a.petDamage ?? 0)) || (b.healing ?? 0) - (a.healing ?? 0))
  const anonymous = args.anonymous === true
  const label = (p, i) => anonymous || !p.name ? `Player ${i + 1}` : p.name
  const players = ordered.map((p, i) => ({name: label(p, i), ...(p.self ? {self: true} : {}),
    damage: p.damage ?? 0, dps: rate((p.damage ?? 0) + (p.petDamage ?? 0)), petDamage: p.petDamage ?? 0,
    healing: p.healing ?? 0, hps: rate(p.healing), overheal: p.overheal ?? 0, absorbs: p.absorbs ?? 0,
    deaths: (p.deaths ?? []).map(([id, at]) => [id, spell(id), at]),
    taken: p.taken ?? 0, takenBy: (p.takenBy ?? []).map(([id, damage, hits]) => [id, spell(id), damage, hits]),
    interrupts: p.interrupts ?? 0, interrupted: (p.interrupted ?? []).map(([id, count]) => [id, spell(id), count]),
    dispels: p.dispels ?? 0, casts: p.casts ?? 0, activePct: p.activePct ?? null,
    avoidable: p.avoidable ?? []}))
  const deaths = players.flatMap(p => p.deaths.map(([id, name, at]) => [at, p.name, id, name]))
    .sort((a, b) => a[0] - b[0]).slice(0, 10)
  const totals = section.totals ?? {}
  const healing = totals.healing ?? 0, overheal = totals.overheal ?? 0
  const offset = Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
  const page = players.slice(offset, offset + RAID_PAGE)
  return {...base, status: 'known', as_of: iso(chosen.eventTime), anonymous,
    encounter: {key: chosen.key, name: bossName(chosen),
      instance: args.lang === 'en' ? placeName(db, chosen.instance, chosen.instanceID, 'instances') : chosen.instance,
      difficulty: chosen.difficulty, success: chosen.success ?? null, endedAt: iso(chosen.eventTime), duration},
    totals: {players: players.length, damage: totals.damage ?? 0, dps: rate(totals.damage), healing, hps: rate(healing),
      overheal, overhealPct: healing + overheal ? Math.round(overheal * 1000 / (healing + overheal)) / 10 : 0,
      absorbs: totals.absorbs ?? 0, deaths: totals.deaths ?? deaths.length, unattributedPetDamage: totals.unattributedPetDamage ?? 0},
    pace: section.pace ?? null, deaths,
    avoidable: (section.abilities ?? []).map(([id, damage, hits, members]) => ({spellId: id, spell: spell(id), damage, hits, members})),
    fieldGuide: RAID_FIELD_GUIDE,
    players: page, playersShown: [offset, offset + page.length],
    ...(offset + RAID_PAGE < players.length ? {nextOffset: offset + RAID_PAGE} : {}),
    otherEncounters: others}
}

export function companionQuery(snapshot, live, name, args = {}, now = Date.now() / 1000, options = {}) {
  const id = options.owner ?? snapshot?.characters?.find(c => c.context)?.id ?? defaultCharacter(live, snapshot)
  const char = snapshot?.characters?.find(c => c.id === id)
  const c = live?.characters?.[id]
  const base = {character: id, feed: feedStatus(live, c, now)}
  if (name === 'raid_ready' && args.focus === 'hit') return hitOnly(c, char, base.feed.confirmedAt)
  const names = itemNames(c, char, args, null,
    {...snapshot?.auctionItems?.itemNames, ...(args.lang === 'en' ? {} : snapshot?.auctionItems?.itemNamesZh)})
  const view = {tools: {}, encounters: [], ...options, snapshot, live, args, now, id, char, c, base, names}
  if (name === 'whoami') return onboarding(view)
  if (name === 'loadout_audit') return audit(view)
  if (name === 'raid_ready') return raidReady(view)
  if (name === 'pvp_status') return pvp(view)
  if (name === 'my_combat') return combat(view)
  if (name === 'raid_combat') return raidView(view)
  throw Error('Invalid companion query')
}
