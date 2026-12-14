// The live wire format comes from companion/live.py, including records produced by the addon.
// Project at the Worker boundary before writing state, market observations, or activity history.
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const number = value => Number.isFinite(value) ? value : undefined
const text = value => typeof value === 'string' && !/^Player-\d+-[0-9a-f]+$/i.test(value) ? value : undefined
const boolean = value => typeof value === 'boolean' ? value : undefined
export const playerName = value => text(value) && value.length <= 128 && !/[\p{Cc}\p{Cf}|]/u.test(value) &&
  Array.from(value.trim()).length <= 64 ? value.trim() || undefined : undefined
const oneOf = (...values) => value => values.includes(value) ? value : undefined
const nullable = project => value => value === null ? null : project(value)
const list = project => value => Array.isArray(value) ? value.map(project).filter(row => row !== undefined) : undefined
const tuple = (required, ...fields) => value => {
  if (!Array.isArray(value) || value.length < required) return undefined
  const output = value.slice(0, fields.length).map((field, i) => fields[i](field))
  if (output.slice(0, required).includes(undefined)) return undefined
  while (output.length && output.at(-1) === undefined) output.pop()
  return output
}
const shape = fields => value => {
  if (!record(value)) return undefined
  const output = {}
  for (const [key, project] of Object.entries(fields)) {
    if (!Object.hasOwn(value, key)) continue
    const projected = project(value[key])
    if (projected !== undefined) output[key] = projected
  }
  return output
}
const dictionary = (validKey, project) => value => {
  if (!record(value)) return undefined
  const entries = []
  for (const [key, entry] of Object.entries(value)) {
    if (!validKey(key)) continue
    const projected = project(entry, key)
    if (projected !== undefined) entries.push([key, projected])
  }
  return Object.fromEntries(entries)
}

const characterId = value => typeof value === 'string' && /^[\w-]{1,64}$/.test(value) ? value : undefined
const itemKey = key => /^\d{1,16}$/.test(key)
const eventKey = value => typeof value === 'string' && /^[\w:.-]{1,96}$/.test(value) ? value : undefined
const house = oneOf('faction', 'neutral')
const source = oneOf('general.log', 'general.log:console', 'combatlog', 'savedvariables')
const positiveNumber = value => Number.isFinite(value) && value > 0 ? value : undefined
const itemStats = dictionary(key => /^[a-z][a-z0-9_]{0,39}$/.test(key),
  value => Number.isFinite(value) && value !== 0 && Math.abs(value) < 1e6 ? value : undefined)
const stats = value => {
  const entries = Object.entries(itemStats(value) ?? {}).slice(0, 40)
  return entries.length ? Object.fromEntries(entries) : undefined
}
const itemDetail = {suffixID: number, suffixName: text, name: text, displayName: text, equipLoc: text,
  setID: positiveNumber, setName: text, subclass: number, itemLevel: positiveNumber, stats}
const equipDetail = shape({...itemDetail, cur: number, max: number, enchant: number, enchantUnknown: boolean, enchantText: text})
const inventoryGear = list(tuple(3, positiveNumber, positiveNumber, shape(itemDetail)))
const equipment = shape({items: list(tuple(2, number, number, equipDetail))})
const stack = tuple(2, number, number)
const bagItemNames = dictionary(key => /^[1-9]\d{0,15}$/.test(key),
  value => text(value) && value.length <= 200 && Array.from(value).length <= 100 ? value : undefined)
const attackPower = shape({base: number, pos: number, neg: number})
const spell = shape({id: number, name: text, rank: number})
const macroSpell = shape({id: number, rank: number})
const talent = shape({name: text, spell: number, tree: text, tier: number, col: number, rank: number, max: number})
const petFields = {
  name: text, family: text, level: number, healthMax: number, happiness: number, damagePercent: number, loyaltyRate: number,
  loyalty: value => number(value) ?? text(value), trainingPoints: number, trainingPointsTotal: number, talentPoints: number,
  abilities: list(shape({spell: number, name: text, rank: number, passive: boolean})),
  actionBar: list(shape({slot: number, name: text, spell: number, rank: number, command: text,
    autocastAllowed: boolean, autocastEnabled: boolean})),
  talents: shape({source: oneOf('GetTalentInfo', 'C_Traits'), unspent: number, talents: list(talent),
    status: oneOf('unavailable'), reason: oneOf('no pet talent API')}),
}
const repair = shape({copper: number, missing: number})
const prices = shape({source: oneOf('Auctionator'), market: oneOf('faction', 'neutral', 'saved'), prices: list(shape({
  id: number, name: text, min: number, ageDays: number, vendor: number, bind: number, otherHouse: boolean,
}))})
const scanDepth = list(stack)
const scan = shape({at: number, market: house,
  items: list(tuple(5, number, number, number, number, number, scanDepth)),
  ref: list(tuple(3, number, number, number)),
  // Older full scans stored entries under numeric item IDs.
  prices: dictionary(itemKey, tuple(2, nullable(number), nullable(number), number, number, scanDepth)),
})
const objective = shape({objectiveText: text, type: oneOf('monster', 'item', 'object', 'event', 'log', 'spell', 'player',
  'money', 'progressbar', 'reputation'), done: boolean, have: number, need: number})
const positive = value => Number.isSafeInteger(value) && value > 0 ? value : undefined
const whole = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined
// One inbox letter: stock only. A sender name survives only for the account's own characters.
const mailLetter = shape({kind: oneOf('auction_expired', 'auction_cancelled', 'auction_sold', 'auction_outbid', 'auction_won',
  'own_character', 'player', 'system'), days: value => number(value) >= 0 ? value : undefined, money: positive, cod: positive,
  returned: boolean, from: value => typeof value === 'string' && value.length > 0 && value.length <= 64 ? text(value) : undefined,
  items: list(tuple(2, positive, positive))})
const mailRow = value => {
  const row = mailLetter(value)
  if (!row?.kind) return undefined
  if (row.kind !== 'own_character') delete row.from
  return row
}
const actionSlot = shape({slot: number, type: oneOf('spell', 'item', 'macro'), id: number, name: text})
const achievementEncoder = new TextEncoder()
const achievementText = value => text(value) !== undefined && achievementEncoder.encode(value).byteLength <= 512 ? value : undefined
const achievementQuantity = value => Number.isFinite(value) && Math.abs(value) < 2 ** 53 ? value : undefined
const achievementCriterion = shape({name: achievementText, have: achievementQuantity, need: achievementQuantity})
const openAchievement = shape({id: positive, name: achievementText, category: achievementText,
  done: whole, total: whole, criteriaTruncated: boolean})
const achievementTotals = shape({completed: number, total: number, points: number, openTruncated: boolean})

function achievements(value) {
  const result = achievementTotals(value)
  if (!result || !Array.isArray(value.open)) return result
  // Match the addon budget, including room for the wrapper and truncation flag.
  let remaining = 144 * 1024 - 256
  result.open = []
  for (const source of value.open) {
    const row = openAchievement(source)
    if (!row?.id) continue
    if (result.open.length === 256) {
      result.openTruncated = true
      break
    }
    if (Array.isArray(source.criteria)) {
      row.criteria = source.criteria.slice(0, 64).map(achievementCriterion).filter(entry => entry && Object.keys(entry).length)
      if (source.criteria.length > 64) row.criteriaTruncated = true
    }
    const size = achievementEncoder.encode(JSON.stringify(row)).byteLength + 1
    if (size > remaining) {
      result.openTruncated = true
      break
    }
    result.open.push(row)
    remaining -= size
  }
  return result
}

const sections = {
  player: shape({name: playerName, class: text, race: text, faction: text, region: number, level: number, money: number,
    zone: text, subzone: text, xp: number, xpMax: number,
    instance: shape({name: text, type: text, difficultyID: number, difficulty: text, instanceID: number})}),
  pos: shape({mapID: number, map: text, x: number, y: number, instance: text, instanceType: text, instanceID: number,
    localMap: text, zone: text, subzone: text}),
  recentDamageTaken: shape({rows: value => Array.isArray(value) ? value.slice(0, 12).flatMap(row => {
    const hit = shape({npc: playerName, spell: playerName, total: positive, hits: positive, lastAt: positiveNumber})(row)
    return hit && Object.keys(hit).length === 5 ? [hit] : []
  }) : undefined}),
  quests: shape({count: number, quests: list(shape({id: number, title: text, level: number, zone: text,
    complete: boolean, failed: boolean, readyForTurnIn: boolean, objectives: list(objective), objectiveSummary: text}))}),
  skills: shape({skills: list(shape({name: text, rank: number, max: number, skillLine: number, bonus: number, kind: text}))}),
  bags: shape({money: number, items: list(stack), gear: inventoryGear, itemNames: bagItemNames,
    ammo: shape({id: number, count: number, usesAmmo: boolean})}),
  bank: shape({items: list(stack), gear: inventoryGear}),
  mail: shape({shown: whole, total: whole, unresolved: whole, mails: list(mailRow)}),
  lockouts: shape({lockouts: list(shape({name: text, resetIn: number, difficulty: text, raid: boolean, bosses: number, killed: number}))}),
  prices, pricesNeutral: prices, pricesSaved: prices,
  equip: equipment, repair,
  rep: shape({factions: list(shape({id: number, name: text, group: text, groupID: number, standing: number, label: text,
    value: number, min: number, max: number})), collapsed: list(text)}),
  offers: shape({npcs: list(shape({npc: number, t: number, since: number, lvl: number, q: list(number), full: boolean})),
    nextWeeklyReset: number}),
  talents: shape({active: number, unspent: number, source: oneOf('C_ClassTalents', 'GetTalentInfo'),
    groups: list(shape({group: number, trees: list(shape({name: text, points: number, talents: list(talent)}))}))}),
  legacy: shape({available: number, total: number, spent: number, earned: number, max: number, trees: list(shape({id: number, name: text, spent: number,
    nodes: list(shape({id: number, rank: number, max: number, x: number, y: number, needSpent: number, spell: number,
      name: text, desc: text}))}))}),
  legacyChallenges: shape({items: list(shape({id: positive, completed: boolean, date: positive,
    wasEarnedByMe: boolean, accountWide: boolean, criteriaCount: whole,
    criteria: list(shape({i: positive, id: positive, done: boolean, have: number, need: number}))}))}),
  exploration: shape({zones: list(shape({mapID: whole, artID: whole, explored: list(whole)}))}),
  stats: shape({rangedAP: attackPower, meleeAP: attackPower, rangedCrit: number, meleeCrit: number,
    hitModifier: number, rangedHitModifier: number, itemHitPercent: number, armor: number, healthMax: number, manaMax: number,
    rangedDamage: shape({min: number, max: number, speed: number}), attackSpeed: shape({main: number, off: number}),
    attributes: shape({strength: number, agility: number, stamina: number, intellect: number, spirit: number}),
    resistances: shape({holy: number, fire: number, nature: number, frost: number, shadow: number, arcane: number}),
    ratingBonus: shape({meleeHit: number, rangedHit: number, spellHit: number, meleeCrit: number, rangedCrit: number,
      spellCrit: number, meleeHaste: number, rangedHaste: number, spellHaste: number, defense: number,
      expertise: number, dodge: number, parry: number, block: number})}),
  auras: shape({buffs: list(shape({name: text, spellID: number, remainingSeconds: number}))}),
  meta: shape({bindLocation: text, ridingRank: number, currencies: list(shape({id: number, name: text, quantity: number})),
    hearthCooldown: shape({remainingSeconds: number, ready: boolean})}),
  travel: shape({options: list(shape({kind: oneOf('item', 'spell'), id: number, name: text, destination: text,
    remainingSeconds: number, ready: boolean, equipped: boolean, equipCooldownSeconds: number,
    reagentId: number, reagentCount: number, useIn: text}))}),
  pet: shape({present: boolean, ...petFields, lastSeen: shape({seenAt: number, ...petFields})}),
  pvp: shape({honorableKills: shape({lifetime: number, session: number, yesterday: number, week: number}),
    rank: number, rankName: text, rankProgress: number, weekHonor: number, yesterdayHonor: number, honor: number, honorMax: number}),
  achievements,
  collections: shape({mounts: number, companionPets: number, battlePets: number, toys: number}),
  played: shape({totalSeconds: number, levelSeconds: number}),
  beat: shape({t: number}),
  ah: shape({market: house, open: number, close: number, zone: text, subzone: text, mapID: number, npc: number}),
  ahScan: scan, ahScanNeutral: scan,
  auctions: shape({houses: dictionary(house, shape({at: number, items: list(shape({
    item: number, quantity: number, buyout: number, unitBuyout: number, timeLeft: number,
  }))}))}),
  auctionPending: shape({notices: list(shape({item: number, name: text, at: number})),
    owned: list(shape({item: number, name: text, quantity: number, gross: number, house: oneOf('faction', 'neutral'), seenAt: number})),
    lots: list(shape({item: number, name: text, quantity: number, buyout: number, house: oneOf('faction', 'neutral'), at: number, lastSeenAt: number}))}),
  auctionResults: shape({items: list(shape({status: oneOf('sold', 'expired', 'cancelled', 'bought'), item: number,
    name: text, quantity: number, gross: number, depositReturned: number, cut: number, net: number, depositLost: number, pricePaid: number,
    at: number, deliveredAt: number, house: oneOf('faction', 'neutral', 'house-unknown'), seenListedAt: number})),
    pendingDeposits: list(shape({item: number, name: text, quantity: number, gross: number, depositReturned: number, at: number}))}),
  actionbars: shape({slots: list(value => {
    const slot = actionSlot(value)
    if (slot?.type === 'macro') delete slot.name
    return slot
  })}),
  macros: shape({items: list(shape({id: number, scope: oneOf('account', 'character'), icon: number,
    spells: list(value => number(value) ?? macroSpell(value)), unresolved: number}))}),
  spellbook: shape({tabs: list(shape({name: text, spells: list(spell)}))}),
}

const capture = {eventTime: nullable(number), lineTime: nullable(number), observedAt: number, source}
const captured = data => {
  const project = shape({...capture, data})
  return value => record(value?.data) ? project(value) : undefined
}
const recipes = captured(shape({profession: text, rank: number, max: number, skillLine: number, count: number,
  recipes: list(shape({id: number, name: text, item: number, min: number, max: number, mats: list(stack)}))}))
const sinks = ['clog', 'clog-nopad', 'clog-padded', 'chat', 'hiddenchat', 'frame', 'console', 'whisper']
const capabilities = new Set((
  'C_QuestLog.GetQuestObjectives GetQuestLogLeaderBoard C_QuestLog.GetInfo GetProfessions GetSkillLineInfo ' +
  'C_TradeSkillUI.GetAllRecipeIDs C_TradeSkillUI.GetRecipeSchematic GetTradeSkillInfo GetCraftInfo ' +
  'C_Container.GetContainerItemInfo GetSavedInstanceInfo ConsoleEcho C_Log.LogMessage LoggingChat LoggingCombat ' +
  'issecretvalue Auctionator.API.v1.GetAuctionPriceByItemID UnitRangedAttackPower UnitAttackPower GetRangedCritChance ' +
  'GetCritChance GetHitModifier GetRangedHitModifier UnitRangedDamage UnitAttackSpeed UnitStat UnitArmor UnitResistance UnitHealthMax ' +
  'UnitPowerMax UnitManaMax GetCombatRatingBonus GetInventoryItemLink GetInventoryItemDurability GetRepairAllCost ' +
  'C_Item.GetItemStats GetItemStats C_Item.GetItemSetInfo GetItemSetInfo ' +
  'UnitCreatureFamily GetPetHappiness GetPetLoyalty GetPetTalentPoints GetPetTrainingPoints C_PetInfo.GetPetHappiness ' +
  'C_PetInfo.GetPetLoyalty C_PetInfo.GetPetTrainingPoints HasPetSpells GetSpellBookItemName C_SpellBook.HasPetSpells ' +
  'Enum.SpellBookSpellBank.Pet C_Spell.GetSpellSubtext GetPetActionInfo GetUnspentTalentPoints Enum.TraitConfigType ' +
  'C_Traits.GetConfigsByType C_UnitAuras.GetAuraDataByIndex UnitBuff GetBindLocation C_CurrencyInfo.GetCurrencyListInfo ' +
  'GetCurrencyListInfo GetActionInfo GetNumMacros GetMacroInfo GetNumSpellTabs GetSpellTabInfo GetSpellBookItemInfo ' +
  'C_SpellBook.GetNumSpellBookSkillLines C_SpellBook.GetSpellBookItemInfo C_SpellBook.IsSpellBookItemLowRank UnitUsesAmmo ' +
  'UnitGUID GetPVPLifetimeStats GetPVPSessionStats GetPVPYesterdayStats GetPVPThisWeekStats UnitPVPRank GetPVPRankInfo ' +
  'GetPVPRankProgress UnitHonor GetHonorCurrency GetNumCompletedAchievements GetTotalAchievementPoints GetNumCompanions ' +
  'C_MountJournal.GetMountIDs C_MountJournal.GetMountInfoByID C_PetJournal.GetNumPets C_ToyBox.GetNumLearnedToys ' +
  'GetInboxNumItems GetInboxHeaderInfo GetInboxItem GetInboxItemLink GetInboxInvoiceInfo'
).split(' '))
const client = captured(shape({version: text, build: number, sinks: list(oneOf(...sinks)),
  caps: dictionary(key => capabilities.has(key), boolean), chatLogging: boolean, combatLogging: boolean}))
const lootFields = {id: number, count: number, name: text, instance: text, vendor: number, bind: number}
const eventTypes = {
  loot: shape({...lootFields, origin: oneOf('loot', 'push', 'created'), at: number}),
  encounter: shape({phase: oneOf('start', 'end'), id: number, name: text, difficulty: number, size: number,
    success: boolean, at: number, instance: text}),
  bosskill: shape({id: number, name: text, at: number, instance: text}),
  moneyLoot: shape({copper: number, at: number}),
  death: shape({at: number}),
  skillup: shape({skillId: number, from: number, to: number}),
}
const farmTypes = {
  timeline: shape({}),
  location: shape({zone: text, mapID: number, instance: text, instanceID: number}),
  loot: shape(lootFields),
  moneyLoot: shape({copper: number}),
  encounter: shape({instance: text}),
  death: shape({}),
  equip: shape({items: list(tuple(5, number, number, nullable(number), number, number))}),
  repair,
}
const events = (types, recent) => {
  const projections = Object.fromEntries(Object.entries(types).map(([kind, data]) => [kind,
    shape({...capture, kind: oneOf(kind), key: eventKey, alsoSeenIn: list(source), data, ...(recent ? {recent} : {})})]))
  return list(value => typeof value?.kind === 'string' && Object.hasOwn(projections, value.kind) &&
    record(value.data) ? projections[value.kind](value) : undefined)
}
const liveEvents = events(eventTypes)
const farmEvents = events(farmTypes, row => liveEvents([row])[0])
const combat = shape({key: eventKey, id: number, encounter: text, difficulty: number, instance: text, start: number,
  eventTime: number, duration: number, success: boolean, damage: number, petDamage: number, petDamageObserved: boolean,
  deaths: number, petDeaths: number, ownerEvents: number,
  abilities: list(shape({id: number, name: text, pet: boolean, damage: number})),
  casts: shape({total: number, perMinute: number, petTotal: number, activePct: nullable(number), idleSeconds: number,
    longestGapSeconds: number, longestGapAt: number, abilities: list(shape({id: number, name: text, casts: number, firstAt: number}))}),
  mana: nullable(shape({bucketSeconds: number, pct: list(nullable(number)), minPct: number, below10At: nullable(number),
    gains: shape({count: number, total: number})})),
  manaReason: oneOf('advanced_log_off', 'no_mana_samples'),
  taken: shape({total: number, abilities: list(shape({id: number, name: text, damage: number, hits: number})),
    killedBy: list(shape({id: number, name: text, at: number}))}),
  split: shape({owner: shape({boss: number, adds: number}), pet: shape({boss: number, adds: number})}),
  rank: nullable(shape({rank: number, players: number, sharePct: number})),
  threat: nullable(shape({maxPct: number, aggroCount: number, samples: number})),
  raid: shape({
    players: list(shape({name: text, self: boolean, damage: number, petDamage: number, healing: number, overheal: number,
      absorbs: number, taken: number, interrupts: number, dispels: number, casts: number, activePct: number,
      deaths: list(tuple(2, nullable(number), number)), takenBy: list(tuple(3, number, number, number)),
      interrupted: list(tuple(2, number, number)), avoidable: list(tuple(2, number, number))})),
    totals: shape({damage: number, healing: number, overheal: number, absorbs: number, deaths: number, unattributedPetDamage: number}),
    abilities: list(tuple(4, number, number, number, number)),
    pace: shape({bucketSeconds: number, dps: list(number)}),
    spells: list(tuple(2, number, text)),
  }),
})

// The Durable Object stores each encounter as one row of at most COMBAT_RECORD_BYTES UTF-8 bytes.
export const COMBAT_RECORD_BYTES = 6144
// The group breakdown of one encounter is a separate row of at most RAID_RECORD_BYTES UTF-8 bytes.
export const RAID_RECORD_BYTES = 32768
const pick = (value, keys) => value && typeof value === 'object' ? Object.fromEntries(keys.filter(k => Object.hasOwn(value, k)).map(k => [k, value[k]])) : null
export const combatRecord = e => Number.isFinite(e.duration) && e.duration > 0 && Array.isArray(e.abilities) ? {
  ...Object.fromEntries(['id', 'encounter', 'difficulty', 'instance', 'start', 'eventTime', 'duration', 'success',
    'damage', 'petDamage', 'deaths', 'petDeaths', 'ownerEvents'].map(k => [k, e[k]])),
  ...(typeof e.petDamageObserved === 'boolean' ? {petDamageObserved: e.petDamageObserved} : {}),
  abilities: e.abilities.slice(0, 8).map(a => ({id: a.id, name: a.name, pet: a.pet, damage: a.damage})),
  ...(e.casts ? {casts: {...pick(e.casts, ['total', 'perMinute', 'petTotal', 'activePct', 'idleSeconds', 'longestGapSeconds',
    'longestGapAt']), abilities: (e.casts.abilities ?? []).slice(0, 12).map(a => pick(a, ['id', 'name', 'casts', 'firstAt']))}} : {}),
  ...(e.mana ? {mana: {...pick(e.mana, ['bucketSeconds', 'minPct', 'below10At', 'gains']), pct: (e.mana.pct ?? []).slice(0, 60)}} : {}),
  ...(e.manaReason ? {manaReason: e.manaReason} : {}),
  ...(e.taken ? {taken: {total: e.taken.total, abilities: (e.taken.abilities ?? []).slice(0, 8).map(a => pick(a, ['id', 'name', 'damage', 'hits'])),
    killedBy: (e.taken.killedBy ?? []).slice(0, 3).map(a => pick(a, ['id', 'name', 'at']))}} : {}),
  ...(e.split ? {split: pick(e.split, ['owner', 'pet'])} : {}),
  ...(e.rank ? {rank: pick(e.rank, ['rank', 'players', 'sharePct'])} : {}),
  ...(e.threat ? {threat: pick(e.threat, ['maxPct', 'aggroCount', 'samples'])} : {}),
} : null
// Caps mirror companion/raid_history.py: 40 members, 3 deaths / damage-taken sources / interrupted spells each,
// 6 avoidable abilities, 40 pace points and 96 spell names.
const RAID_PLAYER_FIELDS = ['name', 'self', 'damage', 'petDamage', 'healing', 'overheal', 'absorbs', 'taken', 'interrupts',
  'dispels', 'casts', 'activePct']
const clipText = (value, bytes) => typeof value === 'string' ? new TextDecoder().decode(
  new TextEncoder().encode(value).slice(0, bytes)).replace(/\uFFFD+$/, '') : value
// The group breakdown is stored apart from the owner's summary; undefined means the encounter has none.
export const raidRecord = e => {
  const raid = e?.raid
  if (!raid || !Array.isArray(raid.players) || !raid.players.length) return undefined
  if (!(Number.isFinite(e.duration) && e.duration > 0)) return null
  return {
    ...Object.fromEntries(['id', 'encounter', 'difficulty', 'instance', 'start', 'eventTime', 'duration', 'success']
      .map(k => [k, e[k]])),
    raid: {
      players: raid.players.slice(0, 40).map(p => ({...pick(p, RAID_PLAYER_FIELDS), name: clipText(typeof p.name === 'string' ? p.name.split('-')[0] : undefined, 36),
        ...Object.fromEntries([['deaths', 3], ['takenBy', 3], ['interrupted', 3], ['avoidable', 6]]
          .filter(([k]) => Array.isArray(p[k]) && p[k].length).map(([k, n]) => [k, p[k].slice(0, n)]))})),
      ...(raid.totals ? {totals: pick(raid.totals, ['damage', 'healing', 'overheal', 'absorbs', 'deaths', 'unattributedPetDamage'])} : {}),
      abilities: (raid.abilities ?? []).slice(0, 6),
      ...(raid.pace ? {pace: {bucketSeconds: raid.pace.bucketSeconds, dps: (raid.pace.dps ?? []).slice(0, 40)}} : {}),
      spells: (raid.spells ?? []).slice(0, 96).map(([id, name]) => [id, clipText(name, 40)]),
    },
  }
}
const sectionRecords = defs => shape(Object.fromEntries(Object.entries(defs).map(([key, data]) => [key, captured(data)])))
const unavailableSection = shape({...capture, reason: oneOf('collector_unavailable')})
const character = shape({
  sections: sectionRecords(sections),
  recipes: dictionary(key => key.length <= 120 && text(key) !== undefined, (value, key) =>
    key === value?.data?.profession ? recipes(value) : undefined),
  events: liveEvents, errors: list(captured(shape({err: oneOf('collector_failed')}))), client,
  unavailable: dictionary(key => Object.hasOwn(sections, key) || ['recipes', 'combatIdentity'].includes(key), unavailableSection),
})
const marketHistory = dictionary(characterId, dictionary(house,
  dictionary(itemKey, list(tuple(4, number, nullable(number), number, number)))))
const historyCoverage = dictionary(characterId, dictionary(house, shape({limit: number, wanted: number, missingWanted: number})))
const probeSources = new Set(sinks.flatMap(sink => [sink + '@general.log', sink + '@chatlog']))
const probe = shape({sentAt: number, seen: dictionary(key => probeSources.has(key),
  shape({lineTime: nullable(number), observedAt: number, secondsToDisk: number}))})

export const companionReleaseVersion = value => typeof value === 'string' && /^(?:[0-9]{1,4}\.){2}[0-9]{1,4}$/.test(value)
  ? value : undefined

export const projectLive = shape({
  version: number, generation: number, currentCharacter: nullable(characterId), updatedAt: number,
  region: nullable(oneOf('US', 'KR', 'EU', 'TW', 'CN')),
  heartbeat: shape({at: number, gameRunning: boolean, companionVersion: companionReleaseVersion}),
  sources: dictionary(oneOf('general.log', 'combatlog'), shape({lastLineAt: number})), probe,
  characters: dictionary(characterId, character),
  farm: shape({id: characterId, events: farmEvents}),
  combat: shape({id: characterId, encounters: list(combat)}),
  priceHistory: marketHistory, historyCoverage,
})

export const projectMarket = shape({
  version: number, generation: number,
  scans: dictionary(characterId, sectionRecords({ahScan: scan, ahScanNeutral: scan})),
  priceHistory: marketHistory, historyCoverage,
})

// SavedVariables and addon lookup data use separate documents from live captures.
const keys = key => typeof key === 'string' && key.length > 0 && key.length <= 256
const keyed = project => dictionary(keys, project)
const numeric = project => dictionary(itemKey, project)
const names = keyed(text)
const numbers = keyed(number)
const ids = list(number)
const strings = list(text)
const maybeText = nullable(text), maybeNumber = nullable(number)
const savedSlot = shape({slot: number, id: maybeNumber, count: maybeNumber, enchant: maybeNumber,
  why: text, ...itemDetail})
const inventory = dictionary(key => /^-?\d{1,4}$/.test(key), list(savedSlot))
const savedVendor = numeric(tuple(1, maybeNumber, maybeNumber, maybeNumber))
const savedRecipes = shape({source: text, vendor: savedVendor, itemNames: names, itemNamesZh: names,
  professions: keyed(shape({name: text, nameZh: maybeText, observedAt: maybeNumber, complete: boolean,
    learnedCount: number, windowCount: number, recipes: list(shape({spell: number, name: maybeText,
      nameZh: maybeText, item: maybeNumber, min: maybeNumber, max: maybeNumber, mats: list(stack)}))}))})
const attuneStep = shape({id: text, type: text, name: text, location: maybeText, wowhead: maybeNumber,
  nameZh: text, locationZh: text, count: number, have: number, cost_copper: number})
const savedContext = shape({
  saved_at: shape(Object.fromEntries(['ledger', 'bindings', 'attune', 'reputation', 'runs', 'nit'].map(key => [key, text]))),
  money: maybeNumber, bindings: numeric(shape(Object.fromEntries(['bags', 'bank', 'mail', 'equipped']
    .map(key => [key, shape({bound: number, unbound: number, unknown: number})])))),
  ledger: shape({entries: list(shape({kind: text, t: number, gold_copper: number, item: number, qty: number, item_name: text,
    quest: number, source: oneOf('purchase', 'sell', 'buyback')})), daily: keyed(numbers),
    observed_from: maybeNumber, unreadable_archives: number}),
  attune: list(shape({id: text, name: text, nameZh: maybeText, group: maybeText, percent: number,
    next: list(attuneStep), key_items: ids, hidden_in_addon: boolean})),
  reputation: list(shape({id: number, name: text, value: number, standing: number, min: number, max: maybeNumber})),
  runs: shape({entries: list(shape({enter: number, leave: number, instance: maybeText, counts_toward_window: boolean})),
    window: shape({entries: number, minutes_until_next_slot: maybeNumber, complete: boolean}),
    unattributed_until: maybeNumber, owner_observation_at: maybeNumber}),
})
const savedScan = nullable(shape({at: number, house, prices: numeric(
  tuple(2, maybeNumber, maybeNumber, maybeNumber, number, scanDepth))}))
const knowledge = shape({spells: list(shape({ids, name: text, nameZh: maybeText, level: maybeNumber})),
  rotations: keyed(ids), ranks: numeric(shape({points: maybeNumber, cumulative: maybeNumber})),
  raids: keyed(shape({items: ids})), petAbilities: keyed(list(shape({key: text, name: text, ranks: ids}))),
  encountersZh: names, sources: keyed(names)})
const readiness = sectionRecords({equip: sections.equip, pet: sections.pet, stats: sections.stats})
const savedCharacter = shape({id: characterId, name: text, job: maybeText, level: maybeNumber, copper: maybeNumber, cashSource: oneOf('SavedVariables:BagBrother', 'SavedVariables:ForeverLink identity'), cashAt: text,
  race: maybeText, faction: maybeText, equipment: list(savedSlot), bags: inventory, bank: inventory,
  questieCompleted: nullable(ids), savedRecipes: nullable(savedRecipes), market: nullable(characterId),
  auctionMarket: nullable(characterId), postingAccount: characterId, context: savedContext, readiness})
export const projectSnapshot = shape({
  version: number, generation: number, region: text, savedUTC: names, characters: list(savedCharacter),
  markets: dictionary(characterId, dictionary(key => /^(?:gr:)?[0-9:]+$/.test(key), shape({copper: number, scanDay: maybeText}))),
  auctionScans: dictionary(characterId, shape({faction: savedScan, neutral: savedScan})),
  auctionHistory: dictionary(characterId, numeric(list(tuple(2, number, number, maybeNumber, maybeNumber)))),
  auctionPostings: dictionary(characterId, numeric(list(tuple(3, number, number, number)))),
  auctionItems: shape({vendor: savedVendor, itemNames: names, itemNamesZh: names}),
  talentTrees: keyed(list(shape({name: text, nameEn: text, nodes: keyed(tuple(3, number, number, number))}))),
  goals: shape({gold_target_copper: number, hours_per_day: number, deadline: text, priorities: strings,
    raid_dates: list(value => text(value) ?? shape({date: text, instance: text})(value))}),
  staticSources: names, factions: names, factions_en: names, knowledge,
  rep_npcs: numeric(shape({name: text, map: value => number(value) ?? text(value), x: number, y: number, place: text})),
  rep_quests: list(shape({ids, faction: number, level: maybeNumber, side: maybeText, start: ids, finish: ids,
    requirements: list(shape({item: maybeNumber, nameZh: text, qty: number})), rep: numeric(number)})),
  quest_rewards: numeric(shape({choice_count: number, items: ids})),
})

const questRefs = shape({npc: ids, obj: ids, item: ids})
const quest = shape({n: text, zn: text, l: number, rl: number, r: number, c: number, z: text, nx: number,
  repeatable: boolean, maxl: number, rp: list(tuple(2, number, number)), p1: ids, pg: ids, ex: ids,
  o: text, zo: text, s: questRefs, f: questRefs})
const entity = shape({n: maybeText, zn: text, at: tuple(3, text, maybeNumber, maybeNumber), t: number})
const enchant = {name: maybeText, nameZh: text, spell: number, slot: maybeText}
const catalogNames = shape({
  ...Object.fromEntries(['items', 'quests', 'spells', 'skills', 'recipeAliases', 'recipes', 'professions',
    'places', 'maps', 'instances', 'factionIds', 'bosses', 'labels', 'gearSources', 'legacyTrees'].map(key => [key, names])),
  // read_names groups file timestamps by addon. Keep the most recent stamp without storing paths.
  sources: keyed(value => {
    if (!record(value)) return text(value)
    let latest = 0
    for (const at of Object.values(value)) {
      if (typeof at === 'string' && /^\d{4}-\d\d-\d\dT/.test(at)) latest = Math.max(latest, Date.parse(at) || 0)
    }
    return latest ? {latest: new Date(latest).toISOString()} : undefined
  }),
  enchants: numeric(shape({...enchant, variants: keyed(shape(enchant))})), enchantSlots: strings, classTalents: keyed(numbers),
})
const gear = shape({version: number, as_of: text, generation: number, items: numeric(tuple(7, text, maybeNumber,
  maybeNumber, maybeNumber, number, number, text, maybeText, maybeNumber, maybeNumber)),
  rank: keyed(keyed(keyed(list(tuple(2, number, number)))))})
const itemSets = numeric(shape({name: text, nameZh: text, items: ids, verified: boolean, source: text,
  bonuses: list(tuple(2, positiveNumber, text))}))
export const projectCatalog = shape({
  version: number, generation: number, source: text, build: maybeText, as_of: maybeText,
  quests: numeric(quest), npcs: numeric(entity), objects: numeric(entity),
  items: numeric(shape({n: maybeText, zn: text, d: ids})), zonesZh: names, names: catalogNames, gear: nullable(gear), itemSets,
})
