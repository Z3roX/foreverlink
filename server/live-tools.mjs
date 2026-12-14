// Read-only MCP tools over the live state uploaded by live.py (ForeverLink addon records).
// Every answer says how fresh it is and why data may be missing.

import {blockedInstance, blockedQuest} from './forever-content.mjs'
import {byKey, english, englishQuest, englishStanding, factionName, locationNames, placeName, spellName} from './name-catalog.mjs'
import {ENCHANT_RULE, recipeEffect} from './enchant-effects.mjs'
import {auctionPurchases} from './auction-purchases.mjs'
import {craftShopping} from './craft-shopping.mjs'
import {companionReleaseVersion, playerName} from './live-schema.mjs'
import {legacyChallengeProgress} from './legacy-challenges.mjs'
import {auctionDeposit, depositNote, saleCutPercent} from './auction-deposits.mjs'
import {masterChef, sellRecommendations} from './sell-recommendations.mjs'
import {reputationVendors} from './reputation-vendors.mjs'
import helperRelease from '../data/helper-release.json' with {type: 'json'}

export const AH_CUT = saleCutPercent.faction / 100
const NEUTRAL_AH_CUT = saleCutPercent.neutral / 100
const STALE_PRICE_DAYS = 3
const HEARTBEAT_OK = 150 // live.py heartbeats every 60 s
const ADDON_OK = 330 // ForeverLink beats every 120 s while the game runs

// ForeverLink.lua fullSync reads these on PLAYER_ENTERING_WORLD. These are the ongoing rereads.
// PLAYER_MONEY refreshes cash in bags. The player record misses money and subzone changes.
const EVENT_DRIVEN_SECTIONS = {
  stats: ['UNIT_AURA (player)', 'UNIT_INVENTORY_CHANGED (player)', 'PLAYER_EQUIPMENT_CHANGED', 'PLAYER_REGEN_ENABLED'],
  auras: ['UNIT_AURA (player)', 'PLAYER_REGEN_ENABLED'],
  equip: ['UNIT_INVENTORY_CHANGED (player)', 'PLAYER_EQUIPMENT_CHANGED', 'UPDATE_INVENTORY_DURABILITY'],
  bags: ['UNIT_INVENTORY_CHANGED (player)', 'PLAYER_EQUIPMENT_CHANGED', 'BAG_UPDATE_DELAYED', 'PLAYER_MONEY'],
}

const props = {
  id: {type: 'string', description: 'Character id from summary. Omit for the character currently or last played.'},
  lang: {type: 'string', enum: ['zh', 'en'], description: 'Name language. Defaults to English. zh gives Chinese names where available.'},
}
// Classic profession names in Chinese (zhCN client terms).
const PROF_ZH = {Alchemy: '炼金术', Blacksmithing: '锻造', Enchanting: '附魔', Engineering: '工程学', Herbalism: '草药学', Leatherworking: '制皮',
  Mining: '采矿', Skinning: '剥皮', Tailoring: '裁缝', Cooking: '烹饪', 'First Aid': '急救', Fishing: '钓鱼', Poisons: '毒药', Lockpicking: '开锁'}
const PROF_EN = Object.fromEntries(Object.entries(PROF_ZH).map(([en, cn]) => [cn, en]))
const zh = args => args.lang !== 'en'
// Live names follow the client locale (Chinese on this account); saved ones are English. Key by English, show in the asked language.
const canonProf = prof => PROF_EN[prof] || prof
export const profName = (prof, args, db, skillLine) => (zh(args) ? PROF_ZH[canonProf(prof)]
  : english(db?.names?.skills?.[skillLine], byKey(db?.names?.professions, prof), canonProf(prof))) || prof
function recipeNamer(snapChar, args, db) {
  const saved = Object.values(snapChar?.savedRecipes?.professions || {}).flatMap(p => p.recipes || [])
  if (zh(args)) {
    const byEn = new Map(saved.filter(r => r.nameZh).map(r => [r.name, r.nameZh]))
    return x => x.nameZh || byEn.get(x.name) || x.name
  }
  const bySpell = new Map(saved.filter(r => r.spell != null).map(r => [r.spell, r.name]))
  return x => {
    const id = x.id ?? x.spell
    return english(db?.names?.recipes?.[id], bySpell.get(id), db?.names?.spells?.[id], x.name,
      byKey(db?.names?.recipeAliases, x.name)) || x.name || x.nameZh
  }
}
const tool = (name, title, description, extra = {}) => ({
  name, title, description,
  inputSchema: {type: 'object', properties: {...props, ...extra}, additionalProperties: false},
  annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
})

export const liveTools = [
  tool('live_status', 'Live feed status',
    'Use first when live data looks missing or old. Says whether the game, the companion and the in-game addon are reporting, and when each section was last updated.'),
  tool('quests', 'Current quest log',
    'Use when the player asks what quests they have, how much is left on one, or what can be turned in. Live quest log with objective counts; also gives the Questie completed-quest count.'),
  tool('professions', 'Professions and known recipes',
    'Use for profession skill levels and learned recipes with their reagents. Recipes come live from ForeverLink, or from DungeonsForeverProf saved data when the game is closed; each profession says its source and capture time. Every reagent has its quantity (null when unreadable); reagentCostCopper is quantity times unit price, summed. Enchant recipes carry enchantId, effect and effectText ("effect unknown — check in game" when not verified for Forever). regionReference, when available, is the TradeSkillMaster region-wide market value for comparison; it is not a current listing and is never used in costs. ' + ENCHANT_RULE),
  tool('dungeon_log', 'Dungeon and loot log',
    "Use for what just happened in a dungeon: boss encounters, the player's own loot, skill-ups, and current lockouts.",
    {sinceMinutes: {type: 'number', description: 'How far back to look, default 240.'}}),
  tool('reputation', 'Reputation',
    'Use when the player asks about reputation: standing with a faction, how far to the next level, or which factions are close. Names and standing labels are in the requested language when a translation is available.',
    {faction: {type: 'string', description: 'Part of a faction name. Omit for all.'}}),
  tool('talents', 'Talents',
    'Use when the player asks about their talent build (points per tree, talents and ranks, unspent points, the other spec with dual spec), their Hunter pet\'s talents, or about Forever\'s legacy tree (传承树): available legacy points and, per node, rank, row and column, points needed in that tree, and the effect text the game shows. Names use available translations and fall back to the client language.'),
  tool('vendor_flips', 'Vendor flips',
    'Find potential buy-and-vendor, cross-house, and craft-and-vendor trades from observed prices. Cross-house trades are ranked by profit per day from a sales-rate estimate at the selling house. Check warnings and recommendBuy on each result.'),
  tool('my_auctions', 'My auctions', 'Last observed own listings, latest mailbox outcomes, 30-day sell-through by item and house, and the account\'s recent posts with unit prices. Amounts are in copper.'),
  tool('price_history', 'Auction price history', 'Daily auction observations by house and the latest scan. Auctionator history has unknown house. quote is the price to use: every quote has seen and age; current false or kind last_seen means the newest full scan did not list the item, so the price is stale and not current. regionReference, when available, is the TradeSkillMaster region-wide market value for comparison; it is not a current listing and is never used in costs.',
    {item: {type: ['integer', 'string'], description: 'Item ID or exact English or Chinese name.'},
      house: {type: 'string', enum: ['faction', 'neutral', 'both']}, days: {type: 'integer', minimum: 1, maximum: 60}}),
  tool('craft_plan', 'Crafting plan and profit',
    'Plan crafts and reagent purchases using the last observed bags, bank and mailbox, ranked by default by profit per day (unit profit times an observed sales rate). Compares vendor and auction proceeds using observed prices, listing counts and bind-on-pickup flags. Enchant plans carry the enchant effect. regionReference, when available, is the TradeSkillMaster region-wide market value for comparison; it is not a current listing and is never used in costs. ' + ENCHANT_RULE,
    {recipe: {type: 'string', description: 'Part of a recipe name, English or Chinese. Omit to rank all known recipes.'},
      profession: {type: 'string', description: 'Only this profession, English or Chinese (for example cooking or 烹饪).'},
      quantity: {type: 'number', description: 'How many crafts to plan, default 1.'},
      includeLocationBound: {type: 'boolean', description: 'Also use recipes that only work at one place (for example smelting Dark Iron at the Black Forge). Default false.'},
      sort: {type: 'string', enum: ['turnover', 'profit', 'own_mats', 'vendor', 'neutral'], description: 'turnover (default): profit per day, crafts with sales evidence first; profit: best profit per craft buying every reagent; own_mats: crafts possible from bags, ranked by gain over selling those reagents; vendor: profit when selling the result to a vendor; neutral: profit buying reagents at the faction auction house and selling the result at the neutral one (Gadgetzan, Booty Bay, Everlook).'}}),
]
export const liveToolNames = new Set(liveTools.map(t => t.name))

const iso = t => Number.isFinite(t) && t > 0 && t < 1e11 ? new Date(t * 1000).toISOString() : null
const age = (t, now) => Number.isFinite(t) && t > 0 && t <= now ? Math.round(now - t) : null

export function sectionFreshness(c, kind, confirmedAt) {
  const sec = c?.sections?.[kind]
  if (!sec || !Object.hasOwn(EVENT_DRIVEN_SECTIONS, kind)) return {}
  const at = sec.eventTime || sec.lineTime
  const lastChangedAt = iso(at)
  if (!confirmedAt || !lastChangedAt || lastChangedAt > confirmedAt ||
      sec.source === 'savedvariables' || c.unavailable?.[kind]?.eventTime >= at) {
    return {state: 'as_of', lastChangedAt}
  }
  return {state: 'current', lastChangedAt, confirmedAt,
    explain: `unchanged since ${lastChangedAt}, confirmed current at ${confirmedAt}`}
}

// Without a live current character, fall back to the saved character whose recipes were seen last, then the highest level.
export function defaultCharacter(live, snapshot) {
  if (live?.currentCharacter) return live.currentCharacter
  const seen = x => Math.max(0, ...Object.values(x.savedRecipes?.professions || {}).map(p => p.observedAt || 0))
  const best = [...(snapshot?.characters || [])].sort((a, b) => seen(b) - seen(a) || (b.level || 0) - (a.level || 0))[0]
  return best?.id || null
}

function pickCharacter(live, args, snapshot) {
  const id = args.id || defaultCharacter(live, snapshot)
  if (!id) return [null, null]
  return [id, live?.characters?.[id] || null]
}

export const observedCharacterName = (character, saved) =>
  playerName(character?.sections?.player?.data?.name) ?? playerName(saved?.name)

// Live ForeverLink recipes per profession, else the newer DungeonsForeverProf capture from SavedVariables.
export function recipeSets(c, snapChar) {
  const sets = {}
  for (const [prof, r] of Object.entries(c?.recipes || {})) sets[canonProf(prof)] = {...r, source: r.source || 'general.log'}
  for (const p of Object.values(snapChar?.savedRecipes?.professions || {})) {
    const cur = sets[p.name]
    if (cur && (cur.eventTime || 0) >= (p.observedAt || 0)) continue
    sets[p.name] = {eventTime: p.observedAt, source: 'savedvariables:DungeonsForeverProf',
      data: {count: p.learnedCount, recipes: p.recipes}}
  }
  return sets
}

// When the addon wrote it (log line time, else the addon's own clock). Not observedAt:
// a restarted companion re-reads old lines and would make a silent addon look live.
const written = r => r?.lineTime || r?.eventTime || 0
function lastAddonRecord(c) {
  let t = 0
  for (const s of Object.values(c?.sections || {})) if (s.source !== 'combatlog') t = Math.max(t, written(s))
  for (const r of Object.values(c?.recipes || {})) t = Math.max(t, written(r))
  for (const e of c?.events || []) if (String(e.source).startsWith('general.log')) t = Math.max(t, written(e))
  return t || null
}

const startHelper = 'On the computer where you play, start the ForeverLink helper. ' +
  'On Windows, open Task Scheduler and run Forever MCP Companion. On macOS, run ' +
  '`launchctl kickstart gui/$(id -u)/local.forever-mcp.companion` in Terminal. ' +
  'If the startup entry is missing, run the ForeverLink installer. ' +
  'Log in with the ForeverLink addon enabled, run /flk sync in WoW, then recheck character status for a heartbeat age and recent addon records. ' +
  'If nothing arrives, check companion.log for a wrong WoW folder, pairing or upload errors. ' +
  'The log is in %LOCALAPPDATA%\\forever-mcp on Windows and ~/Library/Logs/forever-mcp on macOS.'

export function feedStatus(live, c, now) {
  if (!live) return {status: 'no_live_data', explain: 'The companion has never reported live data. ' + startHelper +
    ' Get the helper installer at https://wowforeverlink.com.'}
  const hb = live.heartbeat
  const companionVersion = companionReleaseVersion(hb?.companionVersion) ?? null
  const addonVersion = loadedAddonVersion(c)
  const hbAge = age(hb?.at, now)
  const addonAge = age(lastAddonRecord(c), now)
  const captureAge = age(live.updatedAt, now)
  let status, explain
  if (hbAge !== null && hbAge > HEARTBEAT_OK && hb.gameRunning === false) {
    // The companion's last report said the game had closed. Cloud uploads stop then to save quota, so the
    // heartbeat ages without anything being wrong.
    status = 'game_closed'
    explain = 'The game was closed at the companion\'s last report. Data is from the last play session. The companion reports again when the game starts; if the player is in game now and nothing updates, the ForeverLink helper is not running on that computer.'
  } else if (hbAge === null) {
    status = 'companion_offline'
    explain = 'No valid companion heartbeat is available. Any returned data is from the last capture. ' + startHelper
  } else if (hbAge > HEARTBEAT_OK) {
    // Cloud captures can age while the companion is healthy because it uploads on demand.
    status = 'capture_stale'
    explain = `The last capture is ${captureAge ?? hbAge} s old and the latest companion heartbeat is ${hbAge} s old. The companion uploads on demand, so an aging capture is expected while nothing changes in game. Answer from this capture and state its age instead of describing a lost link.`
  } else if (hb.gameRunning === false) {
    status = 'game_closed'
    explain = 'The game is not running. Data is from the last play session.'
  } else if (addonAge === null || addonAge > ADDON_OK) {
    status = 'addon_silent'
    explain = hb.gameRunning === true
      ? 'The game is running but ForeverLink has not written recently (character select screen, addon disabled, or the log channel is not reaching disk).'
      : 'The game process could not be confirmed and ForeverLink has not written recently.'
  } else {
    status = 'live'
    explain = 'Game, addon and companion are all reporting.'
  }
  // A successful pull arrives through the same capture path and advances updatedAt.
  const captureIsCurrent = captureAge !== null && now - live.updatedAt <= HEARTBEAT_OK
  const confirmedAt = status === 'live' && now - hb.at <= HEARTBEAT_OK && captureIsCurrent ? iso(live.updatedAt) : null
  if (confirmedAt) {
    for (const kind of Object.keys(EVENT_DRIVEN_SECTIONS)) {
      const section = sectionFreshness(c, kind, confirmedAt)
      if (section.explain) explain += ` ${kind}: ${section.explain}.`
    }
  }
  if (addonVersion && companionVersion && versionOrder(addonVersion, companionVersion) < 0) {
    const features = addonUpdates.filter(([version]) => versionOrder(addonVersion, version) < 0 &&
      versionOrder(version, companionVersion) <= 0).map(([, list]) => list)
    explain += ` The game has not loaded the new addon. It last reported ${addonVersion}; the helper is ${companionVersion}. ` +
      'Fully quit World of Warcraft and restart it. A /reload is not enough when addon files were added.' +
      (features.length ? ` This is needed for ${features.join('; ')}.` : '')
  }
  if (!companionVersion || companionVersion.localeCompare(helperRelease.version, 'en', {numeric: true}) < 0) {
    explain += ' Suggest downloading the latest ForeverLink helper from https://wowforeverlink.com.'
  }
  return {status, explain, companionVersion, companionHeartbeatAgeSeconds: hbAge, addonLastRecordAgeSeconds: addonAge,
    uploadedAt: iso(live.updatedAt), ...(confirmedAt ? {confirmedAt} : {})}
}

const versionOrder = (a, b) => a.localeCompare(b, 'en', {numeric: true})
const addonUpdates = [
  ['0.4.26', 'updated auction commodity and house observations'],
  ['0.4.28', 'Legacy talent progress and zone exploration'],
  ['0.4.29', 'Legacy challenges'],
  ['0.4.30', 'in-instance location, refreshed PvP rank, and live bag item names'],
  ['0.4.31', 'unfinished achievement criteria'],
  ['0.4.32', 'full auction scans captured directly from Auctionator'],
]

// Sections only a newer addon writes. The saved hello record can predate the running addon (the helper
// restarted and read an old SavedVariables copy), so a section written by a newer addon raises the version.
const sectionAddonVersion = {legacy: '0.4.28', exploration: '0.4.28', legacyChallenges: '0.4.29'}

export function loadedAddonVersion(c) {
  let version = companionReleaseVersion(c?.client?.data?.version)
  if (!version) return version
  for (const [kind, min] of Object.entries(sectionAddonVersion)) {
    if (c?.sections?.[kind] && versionOrder(version, min) < 0) version = min
  }
  return version
}

function sectionMeta(sec, now) {
  if (!sec) return null
  return {eventTime: iso(sec.eventTime), ageSeconds: age(sec.eventTime, now), source: sec.source}
}

// Where the character is: zone and instance from the player record, map coordinates from pos.
// pos is recorded on zone and subzone changes, so an older capture still holds while the player stays put.
export function locationObservation(c, args = {}, now = Date.now() / 1000, db = null) {
  const player = c?.sections?.player
  const observedPos = c?.sections?.pos
  const pos = c?.unavailable?.pos?.eventTime >= observedPos?.eventTime ? null : observedPos
  if (!player && !pos) return null
  const placeFromPosition = pos && (pos.data.zone || pos.data.instance) && (!player || pos.eventTime >= player.eventTime)
  const placeCapture = placeFromPosition ? pos : player
  const location = placeFromPosition ? {name: pos.data.instance, type: pos.data.instanceType, instanceID: pos.data.instanceID,
    zone: pos.data.zone, subzone: pos.data.subzone} : player ? {...player.data.instance, zone: player.data.zone} : null
  if (location && !zh(args)) {
    const rawName = location.name
    location.name = placeName(db, rawName, location.instanceID, 'instances')
    location.zone = location.zone === rawName ? location.name : placeName(db, location.zone)
  }
  return {location: location ? {...location, ...sectionMeta(placeCapture, now)} : null,
    position: pos ? {...(zh(args) ? pos.data : locationNames(db, pos.data)), ...sectionMeta(pos, now)} : null,
    note: 'Position is recorded on login and on zone or subzone changes. An older capture still holds while the player has not changed area.',
    src: (pos?.source || player?.source || 'ForeverLink') + '/pos', as_of: iso(Math.max(pos?.eventTime ?? 0, player?.eventTime ?? 0)) }
}

export function hearthstoneObservation(c) {
  const sec = c?.sections?.meta
  if (!sec?.data || c.unavailable?.meta?.eventTime >= sec.eventTime) return
  const {bindLocation, hearthCooldown} = sec.data
  const {remainingSeconds, ready} = hearthCooldown ?? {}
  const as_of = iso(sec.eventTime)
  const readyAt = as_of && Number.isSafeInteger(remainingSeconds) && remainingSeconds >= 0 && ready === (remainingSeconds === 0)
    ? iso(sec.eventTime + remainingSeconds) : null
  if (!bindLocation && !readyAt) return
  return {
    ...(bindLocation ? {bindLocation} : {}),
    ...(readyAt ? {cooldownRemainingSecondsAtCapture: remainingSeconds, readyAtCapture: ready, readyAt} : {}),
    src: (sec.source || 'ForeverLink') + '/meta', as_of,
  }
}

export function travelObservations(c) {
  const sec = c?.sections?.travel
  if (!Array.isArray(sec?.data?.options) || c.unavailable?.travel?.eventTime >= sec.eventTime) return
  const as_of = iso(sec.eventTime)
  const src = (sec.source || 'ForeverLink') + '/travel'
  return sec.data.options.flatMap(option => {
    const {kind, id, name, destination, remainingSeconds, ready, equipped, equipCooldownSeconds,
      reagentId, reagentCount, useIn} = option ?? {}
    if (!['item', 'spell'].includes(kind) || !Number.isSafeInteger(id) || id <= 0 || !name) return []
    const readyAt = as_of && Number.isSafeInteger(remainingSeconds) && remainingSeconds >= 0
      ? iso(sec.eventTime + remainingSeconds) : null
    return [{kind, id, name, destination,
      ...(readyAt ? {cooldownRemainingSecondsAtCapture: remainingSeconds, readyAt} : {}),
      ...(typeof ready === 'boolean' ? {ready} : {}),
      ...(typeof equipped === 'boolean' ? {equipped} : {}),
      ...(equipCooldownSeconds ? {equipCooldownSeconds} : {}),
      ...(reagentId ? {reagentId, ...(reagentCount != null ? {reagentCount} : {})} : {}),
      ...(useIn ? {useIn} : {}), src, as_of}]
  })
}

export function characterState(live, id, now = Date.now() / 1000, includeLoadout = false, local = null) {
  const c = live?.characters && Object.hasOwn(live.characters, id) ? live.characters[id] : null
  if (!c) return null
  const out = {feed: feedStatus(live, c, now)}
  const kinds = ['stats', 'equip', 'repair', 'pet', 'auras', 'played', 'meta', 'pvp', 'achievements', 'collections']
  if (includeLoadout) kinds.push('actionbars', 'macros', 'spellbook')
  for (const kind of kinds) {
    const sec = c.sections?.[kind]
    const unavailable = c.unavailable?.[kind]
    if (unavailable && unavailable.eventTime >= (sec?.eventTime ?? 0)) {
      out[kind] = {...missing(c, kind), ...sectionMeta(unavailable, now)}
    } else if (sec) {
      out[kind] = {...sec.data, ...sectionMeta(sec, now), ...sectionFreshness(c, kind, out.feed.confirmedAt)}
      if (kind === 'achievements') {
        delete out.achievements.open
        delete out.achievements.openTruncated
      }
      if (kind === 'pet' && sec.data?.lastSeen && typeof sec.data.lastSeen === 'object') {
        const seen = sec.data.lastSeen
        out.pet.lastSeen = {...seen, seenAt: iso(seen.seenAt), ageSeconds: age(seen.seenAt, now)}
      }
      if (kind === 'auras' && out.feed.status === 'live') {
        const elapsed = out[kind].ageSeconds ?? 0
        out[kind].buffs = (sec.data.buffs || []).flatMap(b => b.remainingSeconds == null ? [b]
          : b.remainingSeconds > elapsed ? [{...b, remainingSeconds: b.remainingSeconds - elapsed}] : [])
      }
    }
  }
  if (local) {
    const {db, snapshot} = local
    const spell = (row, id = row.id) => ({...row, name: spellName(db, id, row.name)})
    if (out.auras?.buffs) out.auras.buffs = out.auras.buffs.map(row => spell(row, row.spellID))
    for (const pet of [out.pet, out.pet?.lastSeen]) {
      if (Array.isArray(pet?.abilities)) pet.abilities = pet.abilities.map(row => spell(row, row.spell))
      if (Array.isArray(pet?.actionBar)) pet.actionBar = pet.actionBar.map(row => row.spell ? spell(row, row.spell) : row)
    }
    if (out.actionbars?.slots) out.actionbars.slots = out.actionbars.slots.map(row => {
      if (row.type === 'spell') return spell(row)
      if (row.type === 'item') return {...row, name: englishItem(db, row.id, snapshot?.auctionItems?.itemNames?.[row.id], row.name,
        snapshot?.auctionItems?.itemNamesZh?.[row.id])}
      return row
    })
    if (out.spellbook?.tabs) out.spellbook.tabs = out.spellbook.tabs.map(tab => ({
      ...tab, name: english(byKey(db?.names?.labels, tab.name)) || tab.name, spells: tab.spells?.map(row => spell(row)),
    }))
  }
  const bags = c.sections?.bags
  if (bags?.data?.ammo) out.ammo = {...bags.data.ammo, ...sectionMeta(bags, now), ...sectionFreshness(c, 'bags', out.feed.confirmedAt)}
  return out
}

export function compareInstants(left, right) {
  const time = value => Date.parse(value) || 0
  const fraction = value => (value?.match(/\.(\d{4,})(?:Z|[+-]\d\d:\d\d)$/i)?.[1] ?? '').slice(3).padEnd(9, '0')
  return time(left) - time(right) || fraction(left).localeCompare(fraction(right))
}

export function characterCashObservation(snapshot, char, c) {
  const sources = [
    [char?.context?.money, char?.context?.saved_at?.bindings, 'SavedVariables:Syndicator'],
    [char?.copper, char?.cashSource ? char.cashAt : snapshot?.savedUTC?.[char?.id?.split('-')[0] + '-BagBrother'],
      char?.cashSource ?? 'SavedVariables:BagBrother'],
    ...['player', 'bags'].map(k => {
      const section = c?.sections?.[k]
      return [section?.data?.money, iso(section?.eventTime ?? section?.lineTime), (section?.source || 'ForeverLink') + '/' + k, k]
    }),
  ].filter(([v]) => Number.isSafeInteger(v) && v >= 0).sort((a, b) => compareInstants(b[1], a[1]))
  const [cash, asOf, source, kind] = sources[0] ?? []
  return [cash ?? null, asOf ?? null, source ?? null, kind]
}

export function characterCash(snapshot, char, c) {
  const [cash, asOf] = characterCashObservation(snapshot, char, c)
  return [cash, asOf]
}

export function characterCurrencies(c) {
  const sec = c?.sections?.meta
  if (!Array.isArray(sec?.data?.currencies)) return undefined
  const list = sec.data.currencies.slice(0, 100)
    .filter(row => typeof row?.name === 'string' && row.name && Number.isSafeInteger(row.quantity) && row.quantity >= 0)
    .map(({id, name, quantity}) => ({...(Number.isSafeInteger(id) ? {id} : {}), name: name.slice(0, 160), quantity}))
  return {list, source: sec.source || 'ForeverLink', as_of: iso(sec.eventTime)}
}

const MAX_LEVEL = 60

// Experience on the current level, from the addon's player section. Max-level characters report xpMax 0.
export function characterExperience(c) {
  const sec = c?.sections?.player
  const {xp, xpMax, level} = sec?.data ?? {}
  // The client still reports the next level's requirement at the level cap.
  if (level >= MAX_LEVEL || !Number.isSafeInteger(xp) || !Number.isSafeInteger(xpMax) || xp < 0 || xpMax <= 0 || xp > xpMax) return undefined
  return {level: Number.isSafeInteger(level) ? level : null, xp, xpMax, xpToLevel: xpMax - xp,
    percent: Math.floor(xp / xpMax * 1000) / 10, source: sec.source || 'ForeverLink', as_of: iso(sec.eventTime)}
}

function missing(c, kind, hint) {
  const u = c?.unavailable?.[kind]
  return {status: 'unknown', reason: u ? `Addon reported: ${u.reason}` : hint}
}

export function itemNames(c, snapChar, args = {}, questdb = null, base = {}) {
  const names = {...base}
  for (const [k, v] of Object.entries(snapChar?.savedRecipes?.itemNames || {})) {
    if (!names[k] || (!zh(args) && (english(v) || !english(names[k])))) names[k] = v
  }
  // Live names come in the game client's locale: in English answers they only fill gaps.
  const put = (id, name) => { if (name && (zh(args) || !/[\u3400-\u9fff]/.test(name) || !names[id])) names[id] = name }
  for (const p of c?.sections?.prices?.data?.prices || []) put(p.id, p.name)
  for (const e of c?.events || []) if (e.kind === 'loot') put(e.data?.id, e.data?.name)
  if (zh(args)) {
    for (const [i, e] of Object.entries(questdb?.items || {})) if (e.zn) names[i] = e.zn
    Object.assign(names, snapChar?.savedRecipes?.itemNamesZh || {})
  } else {
    for (const [i, name] of Object.entries(snapChar?.savedRecipes?.itemNamesZh || {})) names[i] ||= name
  }
  return names
}

// Resolve item IDs even when there is no live price or loot observation for that item.
export function englishItem(db, id, ...fallbacks) {
  return english(...fallbacks, db?.items?.[id]?.n, db?.names?.items?.[id]) || fallbacks.find(Boolean) || db?.items?.[id]?.zn
}

const DAY = 86400
const dayOf = t => Math.floor(t / DAY)
const today = now => iso(dayOf(now) * DAY)?.slice(0, 10)
const fullSource = 'DungeonsForeverProf full scan'
const unknownHouse = 'house-unknown'
const sellGuidance = 'For what to sell next, use economy craft without filters and compare sellRecommendations, including items with no recorded sales.'

export function fullScan(c, snapshot, snapChar, house) {
  const key = house === 'neutral' ? 'ahScanNeutral' : 'ahScan'
  const saved = snapshot?.auctionScans?.[snapChar?.auctionMarket]?.[house] ?? snapChar?.savedRecipes?.[key]
  const live = c?.sections?.[key]?.data
  return live && live.at >= (saved?.at ?? 0) ? live : saved
}

function scanPrices(scan, house, now) {
  const book = {}
  const add = (id, [lowest, unitsAtLowest, totalUnits, reference, depth = []]) => {
    const ageSeconds = age(scan.at, now)
    book[id] = {kind: lowest > 0 ? 'lowest' : 'reference', copper: lowest ?? reference, lowest, reference, depth,
      unitsAtLowest, totalUnits, listed: totalUnits, source: fullSource, house, seen: iso(scan.at), ageSeconds,
      ageDays: ageSeconds === null ? null : ageSeconds / DAY}
  }
  for (const [id, row] of Object.entries(scan?.prices || {})) add(id, row.length === 2 ? [null, null, row[1], row[0]] : row)
  for (const [id, reference, units] of scan?.ref || []) add(id, [null, null, units, reference])
  for (const [id, ...row] of scan?.items || []) add(id, row)
  return book
}

function auctionatorBook(sec, house, now) {
  const book = {}
  for (const p of sec?.data?.prices || []) if (p.min > 0) {
    const day = p.ageDays == null ? null : today(sec.eventTime - p.ageDays * DAY)
    book[p.id] = {kind: 'lowest', copper: p.min, house, source: 'Auctionator (addon read)', day,
      ageDays: day ? dayOf(now) - dayOf(Date.parse(day) / 1000) : null, ageSeconds: null}
  }
  return book
}

function houseUnknownPrices(c, snapshot, snapChar, now, wanted = null) {
  const sec = c?.sections?.pricesSaved ?? (c?.sections?.prices?.data?.market == null ? c?.sections?.prices : null)
  const book = auctionatorBook(sec, unknownHouse, now)
  const market = snapshot?.markets?.[snapChar?.market] || {}
  const pairs = wanted ? wanted.map(id => [id, market[id]]) : Object.entries(market)
  for (const [id, v] of pairs) {
    const at = Date.parse(v?.scanDay) / 1000
    if (!/^\d+$/.test(id) || !(v?.copper > 0) || at > now || (book[id] && (book[id].day ?? '') >= (v.scanDay ?? ''))) continue
    book[id] = {kind: 'lowest', copper: v.copper, house: unknownHouse, source: 'Auctionator SavedVariables',
      day: v.scanDay, ageDays: v.scanDay ? dayOf(now) - dayOf(Date.parse(v.scanDay) / 1000) : null, ageSeconds: null}
  }
  return book
}

// One quote per item. The newest observation wins: Auctionator reads carry only a UTC day, so they beat
// the newest full scan only from a later day. An item the newest full scan did not list keeps its older
// price as kind 'last_seen' (stale, not current): it was not on sale when that scan ran.
export function priceBook(c, snapshot, snapChar, now, house = 'faction', wanted = null, scans = null) {
  const newest = fullScan(c, snapshot, snapChar, house)
  const scanAt = newest?.at > 0 ? newest.at : null
  const book = scanPrices(newest, house, now)
  // Preserve the full scan before the regular price book considers day-only reads.
  if (scans) {
    scans.books[house] = {...book}
    scans.scanAt[house] = scanAt * 1000
  }
  const sec = c?.sections?.[house === 'neutral' ? 'pricesNeutral' : 'prices']
  const tagged = sec?.data?.market === house ? auctionatorBook(sec, house, now) : {}
  const unknown = houseUnknownPrices(c, snapshot, snapChar, now, wanted)
  const dayNumber = p => p?.day ? dayOf(Date.parse(p.day) / 1000) : null
  for (const id of new Set(wanted ?? [...Object.keys(book), ...Object.keys(tagged), ...Object.keys(unknown)])) {
    const scan = book[id], local = tagged[id], fallback = house === 'faction' ? unknown[id] : undefined
    let pick = scan
    for (const read of [local, fallback]) {
      const day = dayNumber(read)
      if (day === null) continue
      const best = pick === scan ? (scanAt ? dayOf(scanAt) : null) : dayNumber(pick)
      if (!pick || best === null || day > best) pick = read
    }
    pick ??= local ?? fallback
    if (!pick) continue
    const disagreement = [local, fallback].some(other => scan && other && differs(scan, other)) ||
      (local && fallback && differs(local, fallback))
    const seen = pick.seen ?? pick.day ?? null
    // Absent from the newest full scan: a read from an earlier day is stale; a same-day read cannot be ordered.
    const absent = scanAt !== null && !scan
    const missing = absent && !(dayNumber(pick) >= dayOf(scanAt))
    const stale = missing || pick.ageDays == null || pick.ageDays > STALE_PRICE_DAYS
    const date = seen ? seen.slice(0, 10) : 'an unknown date'
    book[id] = {...pick, ...(missing ? {kind: 'last_seen', lastSeenKind: pick.kind} : {}), ...(absent ? {notInNewestScan: iso(scanAt)} : {}),
      seen, comparison: disagreement ? 'source_disagreement' : undefined,
      reference: scan?.reference ?? null, current: !missing, stale,
      ...(stale ? {label: missing ? `stale: last seen ${date}; not listed in the newest full scan (${iso(scanAt)}). Not a current price.`
        : `stale: observed ${date}, ${pick.ageDays == null ? 'age unknown' : `${Math.floor(pick.ageDays)} days old`}.`} : {})}
  }
  return book
}

export function latestItemQuote(c, char, snapshot, history, item, now) {
  const candidates = ['faction', 'neutral'].flatMap(house => {
    const current = priceBook(c, snapshot, char, now, house, [item])[item]
    const date = current?.seen ?? current?.day ?? null
    const quotes = current?.copper > 0 ? [{copper: current.copper, kind: current.kind, house: current.house,
      src: current.source, as_of: date, stale: current.stale,
      ...(current.notInNewestScan ? {absentFromScanAsOf: current.notInNewestScan} : {}),
      ...(current.comparison ? {warning: current.comparison} : {})}] : []
    const row = history?.[house]?.[item]?.findLast(([day, lowest, ref]) => day <= dayOf(now) && (lowest > 0 || ref > 0))
    const scan = fullScan(c, snapshot, char, house)
    if (row) {
      const historicalDate = today(row[0] * DAY)
      if (compareInstants(historicalDate, date) > 0) {
        quotes.push({copper: row[1] > 0 ? row[1] : row[2], kind: 'last_seen', house, src: fullSource, as_of: historicalDate,
          stale: true, ...(scan?.at >= row[0] * DAY ? {latestFullScanAsOf: iso(scan.at)} : {}),
          ...(row[1] > 0 ? {} : {note: 'Scan reference value.'})})
      }
    }
    return quotes
  })
  return candidates.sort((a, b) => compareInstants(b.as_of, a.as_of))[0] ?? null
}

const differs = (a, b) => Math.max(a.copper, b.copper) > 3 * Math.min(a.copper, b.copper)

function warnings(item, p, need = 1, resale = true) {
  if (!p) return []
  const codes = [p.comparison]
  if (p.kind === 'reference') codes.push('reference_only')
  if (p.notInNewestScan) codes.push('not_in_newest_scan')
  if (p.house === unknownHouse) codes.push('house_unknown')
  if (p.kind === 'last_seen' || (resale && (p.ageSeconds == null || p.ageSeconds > 3600))) codes.push('stale_price')
  if (p.unitsAtLowest != null && p.unitsAtLowest < need) codes.push('insufficient_at_lowest')
  if (p.kind === 'lowest' && p.unitsAtLowest == null && need > 1) codes.push('unknown_depth')
  return codes.filter(Boolean).map(code => ({code, item, house: p.house}))
}

// A reagent row is [item, count]; the count is a positive whole number or unknown (null), never assumed to be one.
export const reagentQuantity = m => Number.isSafeInteger(m?.[1]) && m[1] > 0 ? m[1] : null
// Unit price for reagent totals: the vendor price or the current lowest faction listing, whichever is lower.
function reagentUnit(item, book, facts) {
  const p = book[item], vbuy = facts[item]?.buy
  const ah = p?.kind === 'lowest' && p.current !== false ? p : null
  if (vbuy > 0 && (!ah || vbuy <= ah.copper)) return {copper: vbuy, source: 'vendor'}
  return ah ? {copper: ah.copper, source: 'auction', seen: ah.seen ?? null} : null
}

export function auctionCost(p, need) {
  if (!need) return 0
  if (p?.kind !== 'lowest') return null
  if (!p.depth?.length) return need === 1 ? p.copper : null
  let cost = 0
  for (const [price, units] of p.depth) {
    const take = Math.min(need, units)
    cost += price * take
    need -= take
    if (!need) return cost
  }
  return null
}

export function ownAuctionData(live, id, c, snapshot, snapChar, now) {
  const since = now - 30 * DAY
  const houses = c?.sections?.auctions?.data?.houses || {}
  const results = (c?.sections?.auctionResults?.data?.items || []).filter(r => r.status !== 'bought' && r.at >= since && r.at <= now)
  const postings = snapshot?.auctionPostings?.[snapChar?.postingAccount] || {}
  const byHouse = {faction: {}, neutral: {}, [unknownHouse]: {}}
  const metrics = (house, item, name) => byHouse[house][item ?? `name:${name}`] ??= {
    house, item: item ?? null, name, listed: 0, open: 0, sold: 0, expired: 0, cancelled: 0, netCopper: null, unknownProceeds: 0,
    knownDepositsLostCopper: null, unknownDeposits: 0, times: [],
  }
  for (const [house, {items}] of Object.entries(houses)) {
    for (const r of items) metrics(house, r.item).open += r.quantity
  }
  const matched = new Map()
  for (const r of results) {
    const m = metrics(r.house, r.item, r.name)
    m[r.status] += r.quantity ?? 0
    if (r.status === 'sold') {
      if (Number.isSafeInteger(r.net)) m.netCopper = (m.netCopper ?? 0) + r.net
      else m.unknownProceeds++
      if (r.seenListedAt && r.quantity > 0 && r.gross > 0) {
        const posts = (postings[r.item] || []).filter(([at, price, units]) =>
          at >= Math.max(since, r.seenListedAt - 2 * DAY) && at <= r.seenListedAt &&
          units === r.quantity && price * units === r.gross && r.at >= r.seenListedAt)
        if (posts.length === 1) {
          const post = posts[0]
          matched.set(post, matched.has(post) ? null : [m, r.at - post[0]])
        }
      }
    } else if (r.depositLost != null) m.knownDepositsLostCopper = (m.knownDepositsLostCopper ?? 0) + r.depositLost
    else m.unknownDeposits++
  }
  for (const match of matched.values()) if (match) match[0].times.push(match[1])
  for (const house of Object.values(byHouse)) for (const m of Object.values(house)) {
    const resolved = m.sold + m.expired + m.cancelled
    if (m.unknownProceeds) m.netCopper = null
    m.listed = m.open + resolved
    m.sellThroughRate = m.house !== unknownHouse && resolved ? m.sold / resolved : null
    const times = m.times.sort((a, b) => a - b), middle = Math.floor(times.length / 2)
    m.medianTimeToSellSeconds = times.length ? (times[middle] + times[Math.floor((times.length - 1) / 2)]) / 2 : null
    m.timingSamples = times.length
    delete m.times
    m.marketUnitsDropped = marketDrops(live, id, m.house, m.item, since, now)?.units ?? null
  }
  // Own outcomes are counted from the first recorded outcome (at most 30 days), so a new install is not diluted.
  const first = results.length ? Math.min(...results.map(r => r.at)) : null
  const observedDays = first === null ? null : Math.max(1, (now - first) / DAY)
  return {houses, results, byHouse, postings, since, observedDays, live, id}
}

// Units that left all listings at one house between daily observations (sales, expiries and cancellations alike).
function marketDrops(live, id, house, item, since, now) {
  const rows = (live?.priceHistory?.[id]?.[house]?.[item] || [])
    .filter(([day, , , units]) => day >= dayOf(since) && day <= dayOf(now) && Number.isFinite(units))
  if (rows.length < 2) return null
  const units = rows.slice(1).reduce((sum, row, i) => sum + Math.max(0, rows[i][3] - row[3]), 0)
  return {units, days: Math.max(1, rows.at(-1)[0] - rows[0][0])}
}

const round2 = n => Math.round(n * 100) / 100
// A region rate in an answer counts toward the per-call reference cap; past the cap it is withheld and marked.
function regionShown(row, item, reference) {
  if (reference?.soldPerDay(item) != null) return
  if (row.salesBasis === 'region_reference') row.salesPerDay = row.profitPerDayCopper = null
  delete row.regionSoldPerDay
  row.regionWithheld = true
}
// Sales-per-day evidence for one item at one house, best source first: the player's own outcomes there, then units
// leaving that house's listings, then TradeSkillMaster's region-wide soldPerDay. Unknown stays null.
export function turnoverFor(own, item, house, now, regionSoldPerDay = null) {
  const m = own?.byHouse?.[house]?.[item]
  const resolved = m ? m.sold + m.expired + m.cancelled : 0
  const ownSoldPerDay = resolved && own.observedDays ? round2(m.sold / own.observedDays) : null
  const drops = house === unknownHouse ? null : marketDrops(own?.live, own?.id, house, item, own?.since ?? now - 30 * DAY, now)
  const marketUnitsDroppedPerDay = drops ? round2(drops.units / drops.days) : null
  const region = Number.isFinite(regionSoldPerDay) && regionSoldPerDay >= 0 ? regionSoldPerDay : null
  const [salesPerDay, salesBasis] = ownSoldPerDay !== null ? [ownSoldPerDay, 'own_sales']
    : marketUnitsDroppedPerDay !== null ? [marketUnitsDroppedPerDay, 'market_drops']
    : region !== null ? [region, 'region_reference'] : [null, 'none']
  // Flat fields, spread into each plan or row. salesPerDay is the rate named by salesBasis; the other known rates sit
  // beside it, and unknown ones are left out to keep answers within the response budget.
  const others = {ownSoldPerDay, ownSellThrough: m?.sellThroughRate ?? null, medianTimeToSellSeconds: m?.medianTimeToSellSeconds ?? null,
    marketUnitsDroppedPerDay, regionSoldPerDay: region}
  const used = RATE_FIELD[salesBasis]
  return {salesPerDay, salesBasis, ...Object.fromEntries(Object.entries(others).filter(([k, v]) => v !== null && k !== used))}
}
const RATE_FIELD = {own_sales: 'ownSoldPerDay', market_drops: 'marketUnitsDroppedPerDay', region_reference: 'regionSoldPerDay'}
// Profit per day from a unit profit and a turnover estimate; null when either is unknown.
const perDay = (unitProfit, t) => unitProfit == null || t?.salesPerDay == null ? null : Math.round(unitProfit * t.salesPerDay)

const DELIVERY_DELAY = 3600
const INVOICE_TIME_TOLERANCE = 120 // inbox expiry is itself an estimate of delivery time
const positiveCopper = value => Number.isSafeInteger(value) && value > 0

export function pendingAuctionSales(c, snapshot, snapChar, args, now, db) {
  const capture = c?.sections?.auctionPending
  if (!capture?.data) return null
  const {notices = [], owned = [], lots = []} = capture.data
  const inbox = c.sections.auctionResults?.data
  const names = itemNames(c, snapChar, args, db, {...snapshot?.auctionItems?.itemNames,
    ...(zh(args) ? snapshot?.auctionItems?.itemNamesZh : {})})
  const inRange = at => Number.isFinite(at) && at >= now - 30 * DAY && at <= now
  const itemMatches = (a, b) => {
    if (a.item != null && b.item != null) return a.item === b.item
    const aName = a.name || names[a.item]
    return Boolean(aName && aName === (b.name || names[b.item]))
  }

  // Each notice and each owned row can describe one sale. Associate the two observations in time order.
  const unpaired = notices.filter(r => r.name && inRange(r.at)).sort((a, b) => a.at - b.at)
  const rows = owned.filter(r => r.item != null && r.quantity > 0 && inRange(r.seenAt)).sort((a, b) => a.seenAt - b.seenAt)
    .map(row => {
      const i = unpaired.findIndex(n => n.at <= row.seenAt + 2 && n.at >= row.seenAt - DELIVERY_DELAY && itemMatches(n, row))
      const notice = i >= 0 ? unpaired.splice(i, 1)[0] : null
      return {...row, name: row.name || notice?.name, saleAt: notice?.at}
    })
  for (const notice of unpaired) rows.push({item: notice.item, name: notice.name, saleAt: notice.at})

  const matchesInvoice = (row, invoice) => itemMatches(row, invoice) &&
    (!row.quantity || !invoice.quantity || row.quantity === invoice.quantity) &&
    (!positiveCopper(row.gross) || !positiveCopper(invoice.gross) || row.gross === invoice.gross) &&
    (!row.house || !invoice.house || invoice.house === unknownHouse || row.house === invoice.house)
  const closest = (candidates, score) => candidates.reduce((best, row) => !best || score(row) < score(best) ? row : best, null)

  const deposits = new Map()
  for (const invoice of inbox?.pendingDeposits || []) {
    if (!inRange(invoice.at) || !Number.isSafeInteger(invoice.depositReturned) || invoice.depositReturned < 0) continue
    const candidates = rows.filter(row => !deposits.has(row) && matchesInvoice(row, invoice) && (row.saleAt != null
      ? invoice.at >= row.saleAt && invoice.at <= row.saleAt + DELIVERY_DELAY
      : Math.abs(invoice.at - row.seenAt) <= DELIVERY_DELAY))
    const match = closest(candidates, row => Math.abs(invoice.at - (row.saleAt ?? row.seenAt)))
    if (match) deposits.set(match, invoice.depositReturned)
  }

  const received = new Set()
  for (const invoice of inbox?.items || []) {
    if (invoice.status !== 'sold' || !Number.isFinite(invoice.at) || invoice.at > now) continue
    const delivered = invoice.deliveredAt ?? invoice.at
    const candidates = rows.filter(row => !received.has(row) && invoice.at >= (row.seenAt ?? row.saleAt) && matchesInvoice(row, invoice) &&
      (row.saleAt != null ? Math.abs(delivered - row.saleAt - DELIVERY_DELAY) <= INVOICE_TIME_TOLERANCE
        : delivered >= row.seenAt - INVOICE_TIME_TOLERANCE && delivered <= row.seenAt + DELIVERY_DELAY + INVOICE_TIME_TOLERANCE))
    const match = closest(candidates, row => row.saleAt != null ? Math.abs(delivered - row.saleAt - DELIVERY_DELAY)
      : INVOICE_TIME_TOLERANCE + 1 + Math.abs(delivered - row.seenAt))
    if (match) received.add(match)
  }

  const items = rows.filter(row => !received.has(row)).sort((a, b) => (b.saleAt ?? b.seenAt) - (a.saleAt ?? a.seenAt)).map(row => {
    const at = row.saleAt ?? row.seenAt
    const candidates = lots.filter(lot => lot.item != null && lot.quantity > 0 && lot.at <= at && (lot.lastSeenAt ?? lot.at) >= at - 2 * DAY &&
      itemMatches(row, lot) && (!row.quantity || row.quantity === lot.quantity) && (!row.house || row.house === lot.house))
    // A name-only observation cannot choose between different lots, or estimate from a bid-only listing.
    const lot = candidates.length === 1 && positiveCopper(candidates[0].buyout) ? candidates[0] : null
    const ownedPrice = positiveCopper(row.gross)
    const grossCopper = ownedPrice ? row.gross : lot?.buyout ?? null
    const depositReturnedCopper = deposits.get(row) ?? null
    const item = row.item ?? lot?.item ?? null
    return {item, name: (zh(args) ? names[item] || row.name : englishItem(db, item, names[item], row.name)) ?? null,
      quantity: row.quantity ?? lot?.quantity ?? null, house: row.house ?? lot?.house ?? null, grossCopper,
      depositReturnedCopper, estimatedProceedsCopper: grossCopper == null ? null
        : grossCopper - Math.floor(grossCopper * AH_CUT) + (depositReturnedCopper ?? 0),
      basis: ownedPrice ? 'owned-list amount' : lot ? 'listing price' : null,
      saleAt: iso(row.saleAt), seenAt: iso(row.seenAt), expectedMailAt: row.saleAt != null ? iso(row.saleAt + DELIVERY_DELAY) : null,
      expectedMailBy: row.saleAt == null ? iso(row.seenAt + DELIVERY_DELAY) : null, mailMayHaveArrived: now >= at + DELIVERY_DELAY}
  })
  const priced = items.filter(row => row.estimatedProceedsCopper != null)
  return {source: sectionMeta(capture, now), count: items.length, items: items.slice(0, 50),
    unpricedCount: items.length - priced.length, unknownDepositCount: priced.filter(row => row.depositReturnedCopper == null).length,
    estimatedProceedsCopper: priced.length || !items.length ? priced.reduce((total, row) => total + row.estimatedProceedsCopper, 0) : null,
    notes: 'Estimates use a 5% cut and add the returned deposit when the pending invoice shows it. Totals cover priced rows only. When sale time is unknown, expect mail within about an hour of seenAt. After the estimate passes, delivery still needs an inbox observation.'}
}

function myAuctions(live, snapshot, args, now, db) {
  const [id, c] = pickCharacter(live, args, snapshot)
  const snapChar = snapshot?.characters?.find(x => x.id === id)
  const {houses, results, byHouse, postings, since} = ownAuctionData(live, id, c, snapshot, snapChar, now)
  const names = itemNames(c, snapChar, args, null, {...snapshot?.auctionItems?.itemNames, ...(zh(args) ? snapshot?.auctionItems?.itemNamesZh : {})})
  const name = (item, fallback) => zh(args) ? names[item] || fallback : englishItem(db, item, names[item], fallback, snapshot?.auctionItems?.itemNamesZh?.[item])
  const facts = vendorFacts(c, snapChar, snapshot)
  const listings = Object.entries(houses).flatMap(([house, {at, items}]) => {
    const book = priceBook(c, snapshot, snapChar, now, house, items.map(r => r.item))
    return items.map(r => {
      const quote = book[r.item]
      const lowest = quote?.kind === 'lowest' && quote.house === house ? quote : null
      return {...r, house, name: zh(args) ? names[r.item] : name(r.item, r.name), observedAt: iso(at), lowest,
        vsLowestCopper: lowest && r.unitBuyout > 0 ? r.unitBuyout - lowest.copper : null,
        deposit: auctionDeposit(facts[r.item]?.sell, house, r.quantity ?? null),
        warnings: warnings(r.item, quote)}
    })
  })
  return {character: id, feed: feedStatus(live, c, now), listings,
    listingsAsOf: Object.fromEntries(Object.entries(houses).map(([house, {at}]) => [house, iso(at)])),
    pendingSales: pendingAuctionSales(c, snapshot, snapChar, args, now, db),
    inbox: sectionMeta(c?.sections?.auctionResults, now),
    recentResults: results.concat(auctionPurchases(c, snapChar, now))
      .reverse().sort((a, b) => b.at - a.at)
      .slice(0, 50).map(r => ({...r, name: name(r.item, r.name)})),
    sellThrough: Object.values(byHouse).flatMap(house => Object.values(house).map(m => ({...m, name: name(m.item, m.name)}))),
    accountPostingUnits: Object.fromEntries(Object.entries(postings).map(([item, rows]) =>
      [item, rows.filter(([at]) => at >= since && at <= now).reduce((sum, row) => sum + row[2], 0)]).filter(([, units]) => units)),
    recentPostings: recentPostings(postings, houses, results, since, now, name),
    ...(listings.length ? {depositNote: depositNote + ' Estimates use the lot size. Remaining time does not identify the original posting duration.'} : {}),
    sellGuidance,
    notes: 'Listed combines last seen open units and recorded outcomes. Sell-through uses resolved units. House attribution uses matching owned sightings. Timing estimates use matching account posts and the first inbox read. Market drops describe all listings at that house. recentPostings are the account\'s own posts (unit price in copper); house is set only when one house has a matching own listing or sale at that unit price.'}
}

// The last few posts per item from the account posting log, newest items first.
function recentPostings(postings, houses, results, since, now, name, perItem = 5, items = 40) {
  const pricesAt = {}
  const mark = (house, item, unitPrice) => { if (house !== unknownHouse) ((pricesAt[item] ||= {})[unitPrice] ||= new Set()).add(house) }
  for (const [house, {items: rows}] of Object.entries(houses)) for (const r of rows) if (r.unitBuyout > 0) mark(house, r.item, r.unitBuyout)
  for (const r of results) if (r.status === 'sold' && r.quantity > 0 && r.gross > 0 && r.gross % r.quantity === 0) mark(r.house, r.item, r.gross / r.quantity)
  return Object.entries(postings).map(([item, rows]) => {
    const recent = rows.filter(([at]) => at >= since && at <= now).sort((a, b) => b[0] - a[0])
    return {item: Number(item), recent}
  }).filter(x => x.recent.length).sort((a, b) => b.recent[0][0] - a.recent[0][0]).slice(0, items).map(({item, recent}) => ({
    item, name: name(item, null), posts: recent.slice(0, perItem).map(([at, unitPrice, units]) => {
      const seen = pricesAt[item]?.[unitPrice]
      return {at: iso(at), unitPrice, units, house: seen?.size === 1 ? [...seen][0] : null}
    })}))
}

function priceSeriesRows(live, snapshot, id, snapChar, house, item) {
  return (house === unknownHouse ? snapshot?.auctionHistory?.[snapChar?.market]?.[item]
    : live?.priceHistory?.[id]?.[house]?.[item]) ?? []
}

export function priceHistoryPointer(live, snapshot, args, item, now) {
  if (!Number.isSafeInteger(item) || item <= 0) return {}
  const {id, house, lang} = args
  const snapChar = snapshot?.characters?.find(char => char.id === id)
  const houses = house && house !== 'both' ? [house] : ['faction', 'neutral']
  const today = dayOf(now)
  const days = [...houses, unknownHouse].flatMap(key =>
    priceSeriesRows(live, snapshot, id, snapChar, key, item).map(([day]) => today - day))
  if (!days.some(age => age >= 0 && age < 60)) return {}
  return {history: {tool: 'economy', args: {view: 'history', item: String(item), ...(id ? {id} : {}),
    ...(house ? {house} : {}), ...(lang ? {lang} : {}), ...(days.some(age => age >= 0 && age < 14) ? {} : {days: 60})}}}
}

function priceHistory(live, snapshot, args, now, db, reference) {
  const [id, c] = pickCharacter(live, args, snapshot)
  const snapChar = snapshot?.characters?.find(x => x.id === id)
  const en = itemNames(c, snapChar, {lang: 'en'}, null, snapshot?.auctionItems?.itemNames)
  const cn = itemNames(c, snapChar, {}, null, snapshot?.auctionItems?.itemNamesZh)
  const term = String(args.item ?? '').trim().toLowerCase()
  const matches = [...new Set([en, cn].flatMap(names => Object.keys(names).filter(k => names[k].toLowerCase() === term ||
    (!zh(args) && db?.names?.items?.[k]?.toLowerCase() === term))))]
  const item = /^\d+$/.test(term) ? Number(term) : matches.length === 1 ? Number(matches[0]) : null
  if (!item) return {status: matches.length > 1 ? 'ambiguous' : 'unknown', matches}
  const days = Math.max(1, Math.min(60, Math.floor(args.days ?? 14)))
  const oldest = dayOf(now) - days + 1
  const series = {}, cautions = []
  const houses = args.house && args.house !== 'both' ? [args.house] : ['faction', 'neutral']
  const unknown = houseUnknownPrices(c, snapshot, snapChar, now, [item])[item]
  for (const house of [...houses, unknownHouse]) {
    const unlabelled = house === unknownHouse
    const scan = fullScan(c, snapshot, snapChar, house)
    const latest = unlabelled ? unknown : scanPrices(scan, house, now)[item]
    const used = unlabelled ? unknown : priceBook(c, snapshot, snapChar, now, house, [item])[item]
    const rows = priceSeriesRows(live, snapshot, id, snapChar, house, item)
    const anchor = rows.findLast(row => row[0] <= dayOf(now) - 7 && row[1] != null)
    const current = rows.findLast(row => row[0] <= dayOf(now) && row[1] != null)
    series[house] = {latest: latest ? {...latest, lowest: latest.kind === 'lowest' ? latest.copper : null} : null,
      ...(unlabelled ? {} : {newestScan: scan?.at > 0 ? {at: iso(scan.at), ageSeconds: age(scan.at, now), listed: Boolean(latest)} : null}),
      quote: used ?? null,
      days: rows.filter(row => row[0] >= oldest && row[0] <= dayOf(now))
        .map(([day, lowest, reference, units]) => ({day: today(day * DAY), lowest, reference, units})),
      change7dCopper: anchor && current && anchor !== current ? current[1] - anchor[1] : null,
      sources: [...new Set([latest?.source, rows.length ? (unlabelled ? 'Auctionator SavedVariables' : fullSource) : null].filter(Boolean))]}
    cautions.push(...warnings(item, used), ...(latest && latest.kind !== used?.kind ? warnings(item, latest) : []))
  }
  const regionReference = reference?.full(item, houses.map(house => series[house].quote))
  return {item, name: (zh(args) ? cn[item] || en[item] : englishItem(db, item, en[item], cn[item])) || null, series, warnings: cautions,
    coverage: live?.historyCoverage?.[id] ?? null, ...(regionReference ? {regionReference} : {})}
}

// Merchant discount from the legacy tree (以物易物 / Barter), read from its effect text.
function vendorDiscount(c, db, args = {}) {
  for (const t of c?.sections?.legacy?.data?.trees || []) for (const n of t.nodes || []) {
    // The client can describe a single rank even when the character bought both.
    if ((n.id === 110286 || /^(Bartering|以物易物)$/i.test(n.name)) && [1, 2].includes(n.rank)) {
      return {fraction: n.rank * 0.05, from: zh(args) ? n.name || '以物易物' : spellName(db, n.spell, n.name) || 'Bartering', rank: n.rank, maxRank: 2}
    }
    const m = n.rank > 0 && String(n.desc || '').match(/商人出售物品的金币价格降低(\d+)%|vendor prices? (?:are )?reduced by (\d+)%/i)
    if (m) {
      const pct = Number(m[1] || m[2])
      // The text may describe the full node; scale down when not every rank is bought.
      const share = n.max > 0 ? Math.min(1, n.rank / n.max) : 1
      return {fraction: pct * share / 100, from: zh(args) ? n.name : spellName(db, n.spell, n.name), rank: n.rank, maxRank: n.max}
    }
  }
  return null
}

// Vendor sell price, vendor buy price (vendor-sold reagents only) and bind type from DungeonsForeverProf, plus live vendor prices.
export function vendorFacts(c, snapChar, snapshot) {
  const facts = {}
  const off = vendorDiscount(c)?.fraction || 0
  for (const [k, [sell, buy, bind]] of Object.entries({...snapshot?.auctionItems?.vendor, ...snapChar?.savedRecipes?.vendor})) facts[k] = {sell, buy: buy != null ? Math.ceil(buy * (1 - off)) : null, bop: bind === 1, bind}
  for (const k of ['prices', 'pricesNeutral', 'pricesSaved']) for (const p of c?.sections?.[k]?.data?.prices || []) if (typeof p.vendor === 'number') {
    const bind = facts[p.id]?.bind ?? p.bind
    facts[p.id] = {buy: null, ...facts[p.id], bind, bop: bind === 1, sell: p.vendor,
      sellStamp: {src: (c.sections[k].source || 'ForeverLink') + '/' + k, as_of: iso(c.sections[k].eventTime)}}
  }
  return facts
}

function quests(live, snapChar, args, now, questdb = null) {
  const [id, c] = pickCharacter(live, args)
  const feed = feedStatus(live, c, now)
  const sec = c?.sections?.quests
  const out = {character: id, feed, questieCompletedCount: snapChar?.questieCompleted?.length ?? null}
  if (!sec) return {...out, ...missing(c, 'quests', 'No quest log received yet for this character.')}
  const list = sec.data.quests.filter(q => !blockedQuest(q.id ?? q.questID, q.title) && !blockedInstance(q.zone)).map(q => {
    const objectives = (q.objectives || []).map(o => ({
      ...(o.objectiveText ? {text: o.objectiveText} : {}),
      type: o.type ?? null, done: o.done ?? null,
      have: o.have ?? null, need: o.need ?? null,
      remaining: Number.isFinite(o.need) && Number.isFinite(o.have) ? Math.max(0, o.need - o.have) : null,
    }))
    const state = q.failed ? 'failed' : (q.complete || q.readyForTurnIn) ? 'ready_to_turn_in' : 'in_progress'
    const id = q.id ?? q.questID
    const zq = questdb?.quests?.[id]
    return {id, title: zh(args) ? zq?.zn || q.title : englishQuest(questdb, id, q.title), ...(zh(args) && zq?.zo ? {descriptionZh: zq.zo} : {}), level: q.level,
      zone: zh(args) ? questdb?.zonesZh?.[q.zone] || q.zone : placeName(questdb, q.zone), state,
      ...(q.objectiveSummary ? {objectiveSummary: q.objectiveSummary} : {}), objectives}
  })
  return {...out, status: 'known', ...sectionMeta(sec, now), count: list.length,
    readyToTurnIn: list.filter(q => q.state === 'ready_to_turn_in').map(q => q.title), quests: list}
}

function professions(live, snapshot, args, now, db, reference) {
  const [id, c] = pickCharacter(live, args, snapshot)
  const snapChar = snapshot?.characters?.find(x => x.id === id) || null
  const feed = feedStatus(live, c, now)
  const sec = c?.sections?.skills
  const names = itemNames(c, snapChar, args)
  const rname = recipeNamer(snapChar, args, db)
  const itemName = id => zh(args) ? names[id] : englishItem(db, id, names[id], snapshot?.auctionItems?.itemNames?.[id], snapshot?.auctionItems?.itemNamesZh?.[id])
  const sets = recipeSets(c, snapChar)
  const wanted = Object.values(sets).flatMap(p => (p.data.recipes || []).flatMap(x => (x.mats || []).map(m => m?.[0])))
  const book = priceBook(c, snapshot, snapChar, now, 'faction', wanted)
  const facts = vendorFacts(c, snapChar, snapshot)
  const reagentRows = x => {
    const reagents = (x.mats || []).map(m => {
      const item = m?.[0], quantity = reagentQuantity(m), unit = reagentUnit(item, book, facts)
      const regionReference = reference?.line(item, book[item])
      return {item, name: itemName(item), quantity, unitCopper: unit?.copper ?? null, ...(unit ? {unitSource: unit.source} : {}),
        ...(unit?.seen ? {unitSeen: unit.seen} : {}), lineCopper: quantity !== null && unit ? quantity * unit.copper : null,
        ...(regionReference ? {regionReference} : {})}
    })
    const complete = reagents.length > 0 && reagents.every(m => m.quantity !== null)
    return {reagents, reagentsComplete: complete,
      reagentCostCopper: complete && reagents.every(m => m.lineCopper !== null) ? reagents.reduce((s, m) => s + m.lineCopper, 0) : null,
      ...(complete ? {} : {warning: 'Some reagent counts were unreadable (quantity null). Open the profession window again; do not assume one of each.'})}
  }
  const recipes = Object.fromEntries(Object.entries(sets).map(([prof, r]) => [profName(prof, args, db, r.data.skillLine), {
    ...sectionMeta(r, now), rank: r.data.rank ?? null, max: r.data.max ?? null, count: r.data.count,
    recipes: r.data.recipes.map(x => ({name: rname(x), item: x.item, itemName: itemName(x.item), makes: x.min === x.max ? x.min : [x.min, x.max],
      ...recipeEffect(db, x.id ?? x.spell), ...reagentRows(x)})),
  }]))
  return {character: id, feed,
    skills: sec ? {status: 'known', ...sectionMeta(sec, now), list: sec.data.skills.map(k => ({...k, name: profName(k.name, args, db, k.skillLine)}))}
      : missing(c, 'skills', 'No live skill list yet; skill levels arrive once the game runs with ForeverLink. Saved recipe lists do not include skill levels.'),
    recipes: Object.keys(recipes).length ? recipes : {status: 'unknown', reason: 'Open each profession window once in game to capture its recipes.'},
    ...(Object.keys(recipes).length ? {reagentCost: 'reagentCostCopper is the sum of quantity times unit price. Unit price is the vendor price or the current lowest faction listing, whichever is lower; null when a quantity or price is unknown.'} : {}),
    ...(reference?.used ? {regionReference: reference.summary()} : {})}
}

function dungeonLog(live, snapshot, args, now, db) {
  const [id, c] = pickCharacter(live, args)
  const feed = feedStatus(live, c, now)
  const since = now - 60 * (args.sinceMinutes > 0 ? args.sinceMinutes : 240)
  const names = itemNames(c, snapshot?.characters?.find(x => x.id === id), args)
  const events = (c?.events || []).filter(e => (e.eventTime || e.observedAt) >= since).reverse().map(e => {
    const data = zh(args) ? e.data : locationNames(db, e.data)
    const {id, name, count, instance} = data
    const event = e.kind === 'loot' ? {item: id, name: zh(args) ? names[id] || name
      : englishItem(db, id, snapshot?.auctionItems?.itemNames?.[id], names[id], name, snapshot?.auctionItems?.itemNamesZh?.[id]), count, instance} : data
    if (!zh(args) && ['bosskill', 'encounter'].includes(e.kind)) {
      event.name = english(byKey(db?.names?.bosses, name)) || name
    }
    return {...event, kind: e.kind, at: iso(e.eventTime || e.observedAt), source: e.source,
      ...(e.alsoSeenIn ? {alsoSeenIn: e.alsoSeenIn} : {})}
  })
  const player = c?.sections?.player
  const lock = c?.sections?.lockouts
  const pos = c?.sections?.pos
  const location = player && {...player.data.instance, zone: player.data.zone}
  if (location && !zh(args)) {
    const rawName = location.name
    location.name = placeName(db, rawName, location.instanceID, 'instances')
    location.zone = location.zone === rawName ? location.name : placeName(db, location.zone)
  }
  const lockouts = lock?.data.lockouts?.map(r => zh(args) ? r : {...r, name: placeName(db, r.name, r.instanceID, 'instances')})
  return {character: id, feed, location: location ? {...location, ...sectionMeta(player, now)} : null,
    position: pos ? {...(zh(args) ? pos.data : locationNames(db, pos.data)), ...sectionMeta(pos, now)} : null,
    events, lockouts: lock ? {...sectionMeta(lock, now), list: lockouts} : missing(c, 'lockouts', 'No lockout list received yet.'),
    coverage: 'Encounters come from the addon and, when combat logging is on, the combat log. Loot is only the player\'s own. Trash kills are not tracked.'}
}

// Class tree names in talent-window order, for clients that only expose one combined trait tree.
const CLASS_TREES = {
  WARRIOR: [['武器', 'Arms'], ['狂怒', 'Fury'], ['防护', 'Protection']], PALADIN: [['神圣', 'Holy'], ['防护', 'Protection'], ['惩戒', 'Retribution']],
  HUNTER: [['野兽控制', 'Beast Mastery'], ['射击', 'Marksmanship'], ['生存', 'Survival']], ROGUE: [['刺杀', 'Assassination'], ['战斗', 'Combat'], ['敏锐', 'Subtlety']],
  PRIEST: [['戒律', 'Discipline'], ['神圣', 'Holy'], ['暗影', 'Shadow']], SHAMAN: [['元素', 'Elemental'], ['增强', 'Enhancement'], ['恢复', 'Restoration']],
  MAGE: [['奥术', 'Arcane'], ['火焰', 'Fire'], ['冰霜', 'Frost']], WARLOCK: [['痛苦', 'Affliction'], ['恶魔学识', 'Demonology'], ['毁灭', 'Destruction']],
  DRUID: [['平衡', 'Balance'], ['野性战斗', 'Feral Combat'], ['恢复', 'Restoration']],
}

function vendorFlips(live, snapshot, args, now, db, reference) {
  const [id, c] = pickCharacter(live, args, snapshot)
  const snapChar = snapshot?.characters?.find(x => x.id === id)
  const facts = vendorFacts(c, snapChar, snapshot)
  const own = ownAuctionData(live, id, c, snapshot, snapChar, now)
  const names = itemNames(c, snapChar, args, null, {...snapshot?.auctionItems?.itemNames, ...(zh(args) ? snapshot?.auctionItems?.itemNamesZh : {})})
  const itemName = item => zh(args) ? names[item] : englishItem(db, item, names[item], snapshot?.auctionItems?.itemNamesZh?.[item])
  const wanted = [...Object.keys(facts), ...['prices', 'pricesNeutral'].flatMap(k =>
    (c?.sections?.[k]?.data?.prices || []).map(p => p.id)), ...['faction', 'neutral'].flatMap(house => {
    const scan = fullScan(c, snapshot, snapChar, house)
    return [...Object.keys(scan?.prices || {}), ...(scan?.items || []).map(([id]) => id)]
  })]
  const faction = priceBook(c, snapshot, snapChar, now, 'faction', wanted)
  const neutral = priceBook(c, snapshot, snapChar, now, 'neutral', wanted)
  const rank = rows => rows.sort((a, b) => Number(b.recommendBuy) - Number(a.recommendBuy) || b.profitEach - a.profitEach).slice(0, 60)
  const list = (book, house) => {
    const rows = Object.entries(book)
    if (!rows.length) return {status: 'unknown', items: []}
    const items = []
    for (const [key, p] of rows) {
      const item = Number(key), vendorSellEach = facts[key]?.sell
      if (p.kind !== 'lowest' || !(vendorSellEach > p.copper)) continue
      const flags = warnings(item, p)
      items.push({item, name: itemName(item), buyHouse: p.house, sellHouse: 'vendor', buyPrice: p.copper,
        sellPrice: vendorSellEach, saleCutPercent: 0, saleCutCopper: 0, depositCopper: 0,
        auctionEach: p.copper, kind: p.kind, house: p.house, vendorSellEach,
        profitEach: vendorSellEach - p.copper, unitsAtLowest: p.unitsAtLowest ?? null, source: p.source,
        seen: p.seen ?? p.day, warnings: flags, recommendBuy: flags.length === 0})
    }
    return {fullScanAt: iso(fullScan(c, snapshot, snapChar, house)?.at), itemsCompared: rows.length, found: items.length, items: rank(items)}
  }
  const directions = []
  for (const [buyHouse, sellHouse, buy, sell] of [['faction', 'neutral', faction, neutral], ['neutral', 'faction', neutral, faction]]) {
    const direction = []
    directions.push(direction)
    const cut = saleCutPercent[sellHouse]
    for (const [key, p] of Object.entries(buy)) {
      const q = sell[key], item = Number(key)
      if (p.kind !== 'lowest' || q?.kind !== 'lowest' || p.house !== buyHouse || q.house !== sellHouse || facts[key]?.bop) continue
      const saleCutCopper = Math.floor(q.copper * cut / 100)
      const profitEach = q.copper - saleCutCopper - p.copper
      if (profitEach <= 0) continue
      const flags = [...warnings(item, p), ...warnings(item, q)]
      if (differs(p, q)) flags.push({item, code: 'source_disagreement', house: 'both'})
      const turnover = turnoverFor(own, item, q.house, now, reference?.soldPerDay(item, true))
      direction.push({item, name: itemName(item), direction: buyHouse + '_to_' + sellHouse, buyHouse, sellHouse,
        buyPrice: p.copper, sellPrice: q.copper, saleCutPercent: cut, saleCutCopper, profitEach,
        deposit: auctionDeposit(facts[key]?.sell, sellHouse, 1, p.copper),
        profitPerDayCopper: perDay(profitEach, turnover), ...turnover, buy: p, sell: q, warnings: flags, recommendBuy: flags.length === 0})
    }
  }
  // Resale needs buyers: rank by profit per day, rows without sales evidence after those with it, unit profit second.
  const byTurnover = rows => rows.sort((a, b) => Number(b.recommendBuy) - Number(a.recommendBuy) ||
    Number(b.profitPerDayCopper > 0) - Number(a.profitPerDayCopper > 0) ||
    Number(b.profitPerDayCopper == null) - Number(a.profitPerDayCopper == null) ||
    (b.profitPerDayCopper ?? 0) - (a.profitPerDayCopper ?? 0) || b.profitEach - a.profitEach)
  // Interleave the house-specific ranks so both directions can appear on the first page.
  const [toNeutral, toFaction] = directions.map(rows => byTurnover(rows).slice(0, 30))
  const resale = []
  for (let index = 0; index < Math.max(toNeutral.length, toFaction.length); index++) {
    if (toFaction[index]) resale.push(toFaction[index])
    if (toNeutral[index]) resale.push(toNeutral[index])
  }
  for (const row of resale) if (row.salesBasis === 'region_reference' || row.regionSoldPerDay != null) regionShown(row, row.item, reference)
  const plan = craftPlan(live, snapshot, {...args, sort: 'vendor'}, now, db)
  const crafts = plan.plans.filter(p => p.copper?.vendorProfitBuyingAll > 0).map(p => ({
    profession: p.profession, recipe: p.recipe, product: p.product.name, perCraft: p.product.perCraft,
    reagentCost: p.copper.allReagentsCost, vendorReturn: p.copper.vendorProductsNet, profitPerCraft: p.copper.vendorProfitBuyingAll,
    reagents: p.reagents, warnings: p.warnings, recommendBuy: p.warnings.length === 0}))
  return {character: id, buyAndVendor: list(faction, 'faction'), buyAtNeutralAndVendor: list(neutral, 'neutral'),
    sellGuidance,
    crossHouse: resale, craftAndVendor: crafts, ...(reference?.used ? {regionReference: reference.summary()} : {}),
    directionNote: 'Use buyHouse and sellHouse as shown. Ask which direction only if the player did not specify it. Never swap the houses.',
    depositNote: depositNote + ' Vendor sales have no auction deposit. Cross-house profitEach includes the sale cut and excludes the refundable deposit.',
    notes: 'Per-unit estimates in copper from observed listings. Vendor sales are immediate. Each cross-house direction ranks by profitEach times the selling-house turnover estimate when sales evidence exists.'}
}

function talents(live, snapshot, args, now, db) {
  const [id, c] = pickCharacter(live, args, snapshot)
  const job = c?.sections?.player?.data?.class ?? snapshot?.characters?.find(x => x.id === id)?.job
  const sec = c?.sections?.talents
  const leg = c?.sections?.legacy
  const legacy = leg ? {status: 'known', ...sectionMeta(leg, now), availablePoints: leg.data.available ?? null,
    totalPoints: leg.data.total ?? null, earnedPoints: leg.data.earned ?? null, spentPoints: leg.data.spent ?? null,
    maxPoints: leg.data.max ?? null,
    trees: (leg.data.trees || []).map(t => {
      const nodes = t.nodes ?? []
      const rows = [...new Set(nodes.map(n => n.y))].sort((a, b) => a - b)
      const cols = [...new Set(nodes.map(n => n.x))].sort((a, b) => a - b)
      return {tree: (!zh(args) && byKey(db?.names?.legacyTrees, t.name)) || t.name, spent: t.spent ?? null, nodes: nodes.map(n => ({id: n.id, name: (zh(args) ? n.name : spellName(db, n.spell, n.name)) ?? null, rank: n.rank, maxRank: n.max ?? null,
        row: rows.indexOf(n.y) + 1, column: cols.indexOf(n.x) + 1, ...(n.needSpent ? {needsPointsInTree: n.needSpent} : {}),
        effect: n.desc ?? null}))}
    })} : missing(c, 'legacy', 'No legacy tree received yet (needs the ForeverLink version that reports it, then /reload).')
  legacy.challenges = legacyChallengeProgress(c, zh(args) ? 'zh' : 'en', job)
  const pet = petTalents(c, args, now, db)
  if (!sec) return {character: id, ...missing(c, 'talents', 'No talents received yet (needs the ForeverLink version that reports talents, then /reload).'), legacy, ...(pet ? {pet} : {})}
  const d = sec.data
  // Combined trait trees have no tree boundaries we can trust: sort talents into their class tree by name
  // (DungeonsForeverClass data, uploaded with the snapshot).
  const known = snapshot?.talentTrees?.[job]
  const talentName = x => zh(args) ? x.name : spellName(db, x.spell ?? byKey(db?.names?.classTalents?.[job], x.name), x.name)
  const treeName = (t, i) => {
    if (zh(args)) return t.name ?? CLASS_TREES[job]?.[i]?.[0] ?? null
    const knownTree = known?.find(k => k.name === t.name)?.nameEn
    const defaultTree = CLASS_TREES[job]?.[i]
    return english(t.name, knownTree, (t.name == null || defaultTree?.[0] === t.name) ? defaultTree?.[1] : null) ?? t.name ?? null
  }
  const regroup = g => {
    if (!known) return g
    const all = g.trees.flatMap(t => t.talents)
    const trees = known.map(k => ({name: zh(args) ? k.name : k.nameEn, points: 0, talents: []}))
    const unmatched = []
    for (const x of all) {
      const i = known.findIndex(k => k.nodes[x.name])
      if (i < 0) { unmatched.push(x); continue }
      const [row, col] = known[i].nodes[x.name]
      trees[i].points += x.rank
      trees[i].talents.push({...x, tier: row, col})
    }
    if (unmatched.length > all.length / 2) return g
    for (const t of trees) t.talents.sort((a, b) => a.tier - b.tier || a.col - b.col)
    return {...g, trees, ...(unmatched.length ? {unmatched: unmatched.map(x => ({talent: talentName(x), rank: x.rank}))} : {})}
  }
  const groups = (d.groups || []).map(regroup).map(g => ({group: g.group, active: g.group === d.active, ...(g.unmatched ? {unmatched: g.unmatched} : {}),
    build: g.trees.map(t => t.points).join('/'),
    trees: g.trees.map((t, i) => ({tree: treeName(t, i), points: t.points,
      talents: t.talents.map(x => ({talent: talentName(x), rank: x.rank, maxRank: x.max, row: x.tier, column: x.col}))}))}))
  return {character: id, ...sectionMeta(sec, now), unspentPoints: d.unspent ?? null, activeGroup: d.active, groups, legacy, ...(pet ? {pet} : {})}
}

// Hunter pet talents from the pet section; a dismissed pet answers from its last summoned capture.
function petTalents(c, args, now, db) {
  const sec = c?.sections?.pet
  if (!sec) return c?.unavailable?.pet ? missing(c, 'pet') : null
  const seen = sec.data?.present === false ? sec.data.lastSeen : null
  const t = (seen ?? sec.data)?.talents
  if (!t || typeof t !== 'object') return {status: 'unknown', reason: 'No pet talents received yet (needs ForeverLink 0.4.7 with the pet summoned).'}
  const stamp = seen ? {fromLastSeen: true, seenAt: iso(seen.seenAt), ageSeconds: age(seen.seenAt, now)} : sectionMeta(sec, now)
  if (!Array.isArray(t.talents)) return {status: t.status ?? 'unknown', reason: t.reason ?? null, unspentPoints: t.unspent ?? null, ...stamp}
  return {source: t.source ?? null, unspentPoints: t.unspent ?? null, ...stamp,
    talents: t.talents.map(x => ({talent: (zh(args) ? x.name : spellName(db, x.spell, x.name)) ?? null,
      ...(x.tree ? {tree: x.tree} : {}), rank: x.rank, maxRank: x.max, row: x.tier, column: x.col}))}
}

function reputation(live, snapshot, args, now, db) {
  const [id, c] = pickCharacter(live, args, snapshot)
  const sec = c?.sections?.rep
  if (!sec) return {character: id, ...missing(c, 'rep', 'No reputation received yet (needs the ForeverLink version that reports reputation, then /reload).')}
  const term = String(args.faction || '').trim().toLowerCase()
  const rows = sec.data.factions || []
  const groupIds = new Map(rows.filter(f => f.groupID != null).map(f => [f.group, f.groupID]))
  const groupName = name => zh(args) ? name : factionName(snapshot, db, groupIds.get(name), name)
  const factions = rows.flatMap(f => {
    const faction = zh(args) ? f.name : factionName(snapshot, db, f.id, f.name)
    if (term && !(zh(args) ? [f.name] : [f.name, faction, f.id]).some(n => String(n).toLowerCase().includes(term))) return []
    const span = f.max != null && f.min != null ? f.max - f.min : null
    const vendors = reputationVendors(f, faction, snapshot, db, zh(args))
    return [{faction, ...(f.group ? {group: groupName(f.group)} : {}),
      ...(vendors.length ? {vendors} : {}),
      standing: (zh(args) ? undefined : englishStanding(f.standing)) ?? f.label ?? f.standing,
      progress: span ? {have: f.value - f.min, need: span, toNext: f.max - f.value} : null}]
  })
  return {character: id, ...sectionMeta(sec, now), factions,
    ...(sec.data.collapsed?.length ? {collapsedGroups: sec.data.collapsed.map(groupName), note: 'Factions inside these groups are hidden because the group is collapsed in the reputation panel; expand it in game to include them.'} : {})}
}

export function inventoryCapture(snapshot, snapChar, liveChar, kind, now, confirmedAt) {
  const sec = liveChar?.sections?.[kind]
  const saved = snapChar?.[kind]
  const savedAt = saved ? snapshot?.savedUTC?.[snapChar.id.split('-')[0] + '-BagBrother'] ?? null : null
  const eventTime = iso(sec?.eventTime)
  // BagBrother dates the save file as a whole. Keep the live capture on a tie.
  const useLive = Array.isArray(sec?.data?.items) &&
    (kind === 'bags' || !saved || compareInstants(eventTime, savedAt) >= 0)
  if (!useLive && !saved) return null
  const savedRows = useLive ? [] : Object.values(saved).flat()
  const rows = useLive ? sec.data.items : savedRows.map(row => [row.id, row.count])
  const counts = new Map()
  for (const row of rows) {
    if (!Array.isArray(row)) continue
    const [id, count] = row
    if (Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(count) && count > 0) {
      counts.set(id, (counts.get(id) ?? 0) + count)
    }
  }
  const gearMeta = sec ? {src: (sec.source || 'ForeverLink') + '/' + kind, as_of: eventTime} : null
  const meta = useLive
    ? {...sectionMeta(sec, now), ...gearMeta}
    : {source: 'savedvariables:BagBrother', savedAt, src: 'SavedVariables:BagBrother/' + kind, as_of: savedAt}
  const freshness = useLive ? sectionFreshness(liveChar, kind, confirmedAt) : {}
  const observedGear = sec?.data?.gear
  return {counts, meta, freshness, gearMeta,
    gear: useLive || !observedGear?.length ? observedGear : matchingGear(observedGear, savedRows)}
}

// BagBrother can save a newer file without opening the bank. Keep details for matching variants
// at their own capture time, and leave unmatched variants with the saved inventory count only.
function matchingGear(gear, saved) {
  const counts = (rows, variant) => {
    const totals = new Map()
    for (const row of rows) {
      const [key, count] = variant(row)
      if (Number.isSafeInteger(count) && count > 0) totals.set(key, (totals.get(key) ?? 0) + count)
    }
    return totals
  }
  const key = (id, suffix) => id + ':' + (suffix ?? 0)
  const old = counts(gear, ([id, count, detail]) => [key(id, detail.suffixID), count])
  const current = counts(saved, row => [key(row.id, row.suffixID), row.count])
  return gear.filter(([id, , detail]) => {
    const variant = key(id, detail.suffixID)
    return old.get(variant) === current.get(variant)
  })
}

export const inventoryStamp = capture => ({src: capture?.meta.src ?? null, as_of: capture?.meta.as_of ?? null,
  ...(capture?.meta.unresolvedAttachments ? {unresolvedAttachments: capture.meta.unresolvedAttachments} : {}),
  ...capture?.freshness})

// Mailbox stock from the last inbox read. daysLeft counts down from that read; COD letters are kept apart
// because their items are not the player's until paid.
export const MAIL_UNREAD = 'The mailbox has not been read yet. Open the mailbox once in game.'
export function mailboxCapture(liveChar, now) {
  const sec = liveChar?.sections?.mail
  if (!Array.isArray(sec?.data?.mails)) return null
  const elapsed = Math.max(0, (now - sec.eventTime) / 86400) || 0
  const counts = new Map(), items = new Map()
  let money = 0, uncertain = false
  for (const m of sec.data.mails) {
    if (!m || typeof m !== 'object') continue
    if (Number.isFinite(m.days) && m.days <= elapsed) continue
    uncertain ||= !Number.isFinite(m.days)
    const daysLeft = Number.isFinite(m.days) ? Math.max(0, Math.round((m.days - elapsed) * 10) / 10) : null
    if (Number.isSafeInteger(m.money) && m.money > 0) money += m.money
    for (const row of Array.isArray(m.items) ? m.items : []) {
      const [id, count] = Array.isArray(row) ? row : []
      if (!(Number.isSafeInteger(id) && id > 0 && Number.isSafeInteger(count) && count > 0)) continue
      if (!(m.cod > 0)) counts.set(id, (counts.get(id) ?? 0) + count)
      const it = items.get(id) ?? {count: 0, daysLeft: null, kinds: new Set(), cod: 0}
      it.count += count
      it.kinds.add(m.kind)
      if (m.cod > 0) it.cod += count
      if (daysLeft !== null && (it.daysLeft === null || daysLeft < it.daysLeft)) it.daysLeft = daysLeft
      items.set(id, it)
    }
  }
  const {shown, total, unresolved} = sec.data
  const notRead = Number.isSafeInteger(total) && Number.isSafeInteger(shown) && total > shown ? total - shown : 0
  const meta = {...sectionMeta(sec, now), src: (sec.source || 'ForeverLink') + '/mail', as_of: iso(sec.eventTime)}
  if (Number.isSafeInteger(unresolved) && unresolved > 0) {
    meta.unresolvedAttachments = unresolved
    uncertain = true
  }
  return {counts, items, money, notRead, uncertain: uncertain || notRead > 0, meta}
}

// Recipes that only work at one spot in the world. Left out of plans and of self-crafted
// intermediates unless asked for, so a plan never quietly depends on travelling there.
const LOCATION_BOUND = [
  {ids: [14891], names: ['Smelt Dark Iron', '熔炼黑铁'], zh: '黑石深渊的黑铁熔炉', en: 'the Black Forge in Blackrock Depths'},
]
const boundPlace = (x, ...namers) => LOCATION_BOUND.find(b => b.ids.includes(x.id ?? x.spell) ||
  b.names.includes(x.name) || namers.some(name => b.names.includes(name(x))))

const RANKS = {
  turnover: p => p.profitPerDayCopper,
  profit: p => p.copper?.bestProfitBuyingAll,
  own_mats: p => (p.canCraftNow > 0 ? 1e12 : 0) + (p.copper?.profitVsSellingReagents ?? -1e12),
  vendor: p => p.copper?.vendorProfitBuyingAll,
  neutral: p => p.copper?.neutralProfitBuyingAll,
}

const exactName = (term, ...names) => names.some(name => typeof name === 'string' && name.trim().toLowerCase() === term)

function compactCraftCost({x, r, recipe, qty, makes, onlyAt, mats, incomplete, bags, bank, mail, all, missing,
  orders, stock, discount, shopping, book}) {
  const capacity = count => incomplete ? null : Math.min(...mats.map(([id, n]) => Math.floor(count(id) / n)))
  const priceSources = new Map()
  const observe = (src, as_of) => priceSources.set(src + ':' + as_of, {src, as_of})
  const flags = new Set()
  for (const row of [...all.raw, ...missing.raw]) {
    const price = row.auction
    if (price) {
      observe(price.source, price.seen ?? price.day ?? null)
      for (const {code} of warnings(row.item, price, row.need, false)) flags.add(code)
      if (price.stale) flags.add('stale_price')
    } else if (row.unitCost.source === 'vendor') {
      observe('DungeonsForeverProf vendor catalog', null)
      if (discount) observe(discount.src, discount.as_of)
    }
  }
  for (const row of shopping.shoppingList.items) {
    if (row.source === 'vendor') {
      observe('DungeonsForeverProf vendor catalog', null)
      if (discount) observe(discount.src, discount.as_of)
      continue
    }
    const price = book[row.item]
    observe(price.source, price.seen ?? price.day ?? null)
    for (const {code} of warnings(row.item, price, row.quantity, false)) flags.add(code)
    if (price.stale) flags.add('stale_price')
  }
  const observeRecipes = order => {
    if (!order?.parts) return
    observe(order.recipeSource, order.recipeAsOf)
    order.parts.forEach(observeRecipes)
  }
  orders.forEach(observeRecipes)
  const bagsOnly = bags ? capacity(id => bags.counts.get(id) ?? 0) : null
  const observed = bags || bank || mail ? capacity(id => stock(id).total) : null
  const fullCost = incomplete ? null : all.total
  const missingCost = incomplete ? null : missing.total
  const missingDepth = !incomplete && fullCost === null && mats.some(([item, n], index) =>
    !orders[index] && n * qty > 1 && book[item]?.kind === 'lowest' && !book[item].depth?.length)
  if (incomplete) flags.add('unreadable_reagent_quantity')
  if (missingCost === null || fullCost === null || shopping.shoppingList.totalCopper === null) flags.add('cost_unknown')
  if (shopping.shoppingList.comparisonLimitReached) flags.add('craft_comparison_limit')
  if (!bags || !bank || !mail || mail.uncertain) flags.add('stock_incomplete')
  const note = 'Costs use observed auction depth, vendor prices or known intermediates. Retrieve banked and mailed materials before crafting.' +
    (flags.has('stock_incomplete') ? ' More materials may be available in uncaptured storage.' : '')
  return {status: flags.size ? 'partial' : 'known', recipe, recipeId: x.id ?? x.spell ?? null, quantity: qty,
    src: r.source, as_of: iso(r.eventTime), product: {item: x.item, total: makes == null ? null : makes * qty},
    reagentsComplete: !incomplete, canCraftFromBags: bagsOnly, canCraftFromObservedStock: observed,
    reagentCostCopper: fullCost, missingReagentCostCopper: missingCost,
    ...(missingDepth ? {missingDepth: true} : {}),
    stock: {bags: inventoryStamp(bags), bank: inventoryStamp(bank), mail: inventoryStamp(mail)},
    priceSources: [...priceSources.values()], warnings: [...flags], note,
    ...shopping,
    ...(onlyAt ? {onlyAt} : {})}
}

function craftPlan(live, snapshot, args, now, db, reference) {
  const [id, c] = pickCharacter(live, args, snapshot)
  const snapChar = snapshot?.characters?.find(x => x.id === id) || null
  const compact = args.focus === 'cost'
  const feed = feedStatus(live, c, now)
  const qty = args.quantity > 0 ? Math.max(1, Math.floor(args.quantity)) : 1
  const bags = inventoryCapture(snapshot, snapChar, c, 'bags', now, feed.confirmedAt)
  const bank = inventoryCapture(snapshot, snapChar, c, 'bank', now)
  const mail = mailboxCapture(c, now)
  const stockKnown = Boolean(bags || bank || mail)
  const stockSources = [bags?.meta, bank?.meta, mail?.meta].filter(Boolean)
  const stockStamp = {src: stockSources.map(meta => meta.src).join(' + ') || 'owner inventory',
    as_of: stockSources.map(meta => meta.as_of).sort((a, b) => compareInstants(b, a))[0] ?? null}
  const stock = item => {
    const inBags = bags ? bags.counts.get(item) ?? 0 : null
    const inBank = bank ? bank.counts.get(item) ?? 0 : null
    const inMail = mail?.counts.get(item) ?? 0
    return {bags: inBags, bank: inBank, ...(inMail ? {mail: inMail} : {}),
      total: stockKnown ? (inBags ?? 0) + (inBank ?? 0) + inMail : null}
  }
  const yieldOf = x => x.min > 0 ? ((x.min + (x.max ?? x.min)) / 2) : null
  const sets = recipeSets(c, snapChar)
  const wanted = Object.values(sets).flatMap(p => (p.data.recipes || []).flatMap(r => [r.item, ...(r.mats || []).map(m => m[0])]))
  const filter = (args.recipe || '').toLowerCase()
  const term = compact ? String(args.item).trim().toLowerCase() : args.item
  const itemFilter = typeof term === 'string' && /^\d+$/.test(term) ? Number(term) : term
  const rank = RANKS[args.sort] ? args.sort : 'turnover'
  const profTerm = String(args.profession || '').trim().toLowerCase()
  const recommend = !filter && itemFilter == null && !profTerm && rank === 'turnover' && !(args.offset > 0)
  const scans = recommend ? {books: {}, scanAt: {}} : null
  const book = priceBook(c, snapshot, snapChar, now, 'faction', wanted, scans)
  const nbook = compact ? null : priceBook(c, snapshot, snapChar, now, 'neutral', wanted, scans)
  const facts = vendorFacts(c, snapChar, snapshot)
  const names = itemNames(c, snapChar, args, null, {...snapshot?.auctionItems?.itemNames, ...(zh(args) ? snapshot?.auctionItems?.itemNamesZh : {})})
  const itemName = item => zh(args) ? names[item] : englishItem(db, item, names[item], snapshot?.auctionItems?.itemNamesZh?.[item])
  const rname = recipeNamer(snapChar, args, db)
  const chineseRecipe = recipeNamer(snapChar, {lang: 'zh'}, db)
  const englishRecipe = recipeNamer(snapChar, {lang: 'en'}, db)
  const exactProduct = x => typeof itemFilter === 'number' ? x.item === itemFilter : exactName(itemFilter,
    snapshot?.auctionItems?.itemNames?.[x.item], snapshot?.auctionItems?.itemNamesZh?.[x.item],
    snapChar?.savedRecipes?.itemNames?.[x.item], snapChar?.savedRecipes?.itemNamesZh?.[x.item],
    db?.items?.[x.item]?.n, db?.items?.[x.item]?.zn, db?.names?.items?.[x.item], itemName(x.item),
    x.name, englishRecipe(x), chineseRecipe(x))
  const own = compact ? null : ownAuctionData(live, id, c, snapshot, snapChar, now)
  const byHouse = own?.byHouse
  const priceOf = p => p ? {...p} : null
  // Intermediates the character can make (bars, powders, tubes...): every known recipe by product.
  const makers = {}
  const withBound = !!args.includeLocationBound
  for (const r of Object.values(sets)) for (const x of r.data.recipes || []) {
    const bound = boundPlace(x, chineseRecipe, englishRecipe)
    if (!withBound && bound) continue
    const mats = (x.mats || []).filter(m => Array.isArray(m) && m[0] > 0 && m[1] > 0)
    const makes = yieldOf(x)
    if (x.item && makes && mats.length && mats.length === (x.mats || []).length) {
      (makers[x.item] ||= []).push({x, mats, makes, r, onlyAt: bound?.[zh(args) ? 'zh' : 'en'],
        complete: Number.isSafeInteger(x.min) && mats.every(m => reagentQuantity(m) !== null)})
    }
  }
  // Cost a requested quantity at each step, including whole intermediate crafts.
  const purchase = (item, need, depth = 0, path = new Set()) => {
    if (!need) return {total: 0}
    const ah = book[item], vbuy = facts[item]?.buy
    const total = auctionCost(ah, need)
    let best = total === null ? null : {item, need, total, source: 'auction'}
    if (vbuy && (!best || vbuy * need <= best.total)) best = {item, need, total: vbuy * need, source: 'vendor'}
    if (depth < 4 && !path.has(item)) {
      const next = new Set(path).add(item)
      for (const m of makers[item] || []) {
        const count = Math.ceil(need / m.makes)
        const parts = m.mats.map(([mid, n]) => purchase(mid, n * count, depth + 1, next))
        if (parts.some(p => !p)) continue
        const sum = parts.reduce((s, p) => s + p.total, 0)
        if (!best || sum < best.total) best = {total: sum, source: 'craft', via: rname(m.x), parts,
          ...(compact ? {recipeSource: m.r.source, recipeAsOf: iso(m.r.eventTime)} : {})}
      }
    }
    return best
  }
  // Reprice the combined basket so two intermediate recipes cannot buy the same cheapest units.
  const basket = orders => {
    const acc = {}
    const add = p => {
      if (p?.parts) p.parts.forEach(add)
      else if (p?.need) {
        const a = acc[p.item + ':' + p.source] ||= {...p, need: 0}
        a.need += p.need
      }
    }
    orders.forEach(add)
    const raw = Object.values(acc).map(p => {
      const ah = p.source === 'auction' ? book[p.item] : null
      const cost = ah ? auctionCost(ah, p.need) : facts[p.item].buy * p.need
      return {item: p.item, name: itemName(p.item), need: p.need, costForNeed: cost,
        unitCost: {source: p.source, copper: cost === null ? null : cost / p.need},
        ...(ah ? {auction: priceOf(ah)} : {})}
    })
    return {raw, total: orders.some(p => !p) || raw.some(p => p.costForNeed === null)
      ? null : raw.reduce((sum, p) => sum + p.costForNeed, 0)}
  }
  const plans = [], matches = []
  const chef = masterChef(c?.sections?.legacy)
  const discount = vendorDiscount(c) ? {src: (c.sections.legacy.source || 'ForeverLink') + '/legacy',
    as_of: iso(c.sections.legacy.eventTime)} : null
  for (const [prof, r] of Object.entries(sets)) {
    if (profTerm && !prof.toLowerCase().includes(profTerm) && !String(profName(prof, {lang: 'zh'})).includes(profTerm) &&
        !String(profName(prof, {lang: 'en'}, db, r.data.skillLine)).toLowerCase().includes(profTerm)) continue
    for (const x of r.data.recipes) {
      if (compact ? !x.item || !exactProduct(x) : itemFilter != null && x.item !== itemFilter) continue
      const aliases = [x.name, chineseRecipe(x), englishRecipe(x), String(x.id ?? x.spell ?? '')]
      if (filter && !(compact || /^\d+$/.test(filter.trim()) ? exactName(filter.trim(), ...aliases)
        : aliases.some(n => String(n ?? '').toLowerCase().includes(filter)))) continue
      const bound = boundPlace(x, chineseRecipe, englishRecipe)
      const onlyAt = bound?.[zh(args) ? 'zh' : 'en']
      if (compact) matches.push({item: x.item, recipe: rname(x), recipeId: x.id ?? x.spell ?? null, src: r.source,
        as_of: iso(r.eventTime), ...(onlyAt ? {onlyAt} : {})})
      if (bound && !withBound) continue
      const rows = (x.mats || []).filter(m => Array.isArray(m) && m[0] > 0)
      const mats = rows.filter(m => reagentQuantity(m) !== null)
      if (!rows.length) continue
      const incomplete = mats.length !== rows.length
      const makes = yieldOf(x)
      const shopping = craftShopping({mats, quantity: qty, product: x.item, recipe: rname(x), makes: x.min > 0 ? x.min : null,
        onlyAt, incomplete,
        stockIncomplete: !bags || !bank || !mail || mail.uncertain, makers, stock, itemName, recipeName: rname,
        recipeStamp: maker => ({src: maker.source, as_of: iso(maker.eventTime)}),
        book, vendorPrice: item => facts[item]?.buy,
        vendorStamp: {src: 'DungeonsForeverProf vendor catalog', as_of: null, ...(discount ? {discount} : {})}, auctionCost, compact})
      if (compact) {
        const full = mats.map(([mid, n]) => purchase(mid, n * qty))
        const rest = mats.map(([mid, n]) => {
          const available = stock(mid).total
          return available === null ? null : purchase(mid, Math.max(0, n * qty - available))
        })
        plans.push(compactCraftCost({x, r, recipe: rname(x), qty, makes, onlyAt, mats, incomplete, bags, bank, mail,
          all: basket(full), missing: basket(rest), orders: [...full, ...rest], stock, discount, shopping, book}))
        continue
      }
      const reagents = rows.map(([mid, n]) => {
        const have = stock(mid), ah = book[mid]
        // An unreadable count stays listed with an unknown need; it is never costed as one.
        if (reagentQuantity([mid, n]) === null) return {item: mid, name: itemName(mid), need: null, quantityKnown: false,
          have: {...have, ...stockStamp}, toBuy: null, unitCost: null, auction: priceOf(ah), costForNeed: null, costForMissing: null,
          resaleEach: null}
        const need = n * qty
        const toBuy = have.total === null ? null : Math.max(0, need - have.total)
        const full = purchase(mid, need), missing = toBuy === null ? null : purchase(mid, toBuy)
        const cost = full ? {copper: full.total / need, source: full.source, ...(full.via ? {craftWith: full.via} : {})} : null
        return {item: mid, name: itemName(mid), need, have: {...have, ...stockStamp}, toBuy, unitCost: cost, auction: priceOf(ah),
          costForNeed: full?.total ?? null, costForMissing: missing?.total ?? null,
          resaleEach: ah?.kind === 'lowest' ? ah.copper : facts[mid]?.sell ?? null, _full: full, _missing: missing}
      })
      const known = reagents.filter(m => m.need !== null)
      const all = basket(known.map(m => m._full)), missing = basket(known.map(m => m._missing))
      const out = book[x.item], nout = nbook[x.item], f = facts[x.item] || {}
      const sellThrough = Object.fromEntries(['faction', 'neutral'].flatMap(house => {
        const m = byHouse[house][x.item]
        return m?.sellThroughRate != null ? [[house, m]] : []
      }))
      const binding = f.bind == null ? null : f.bop
      const bonus = makes && (canonProf(prof) === 'Cooking' || r.data.skillLine === 185) ? chef : null
      // Value expected output without promising extra items in the shopping list.
      const expected = bonus ? makes + bonus.chancePercent / 100 : makes
      const product = {item: x.item, name: itemName(x.item), perCraft: makes, total: makes == null ? null : makes * qty, auction: priceOf(out),
        ...(bonus ? {masterChef: bonus, expectedPerCraft: expected} : {}),
        ...(nout ? {neutralAuction: priceOf(nout)} : {}), vendorSellEach: f.sell ?? null, bindOnPickup: binding,
        ...(Object.keys(sellThrough).length ? {sellThrough} : {})}
      const missingPrices = [...new Set([...known.filter(m => !m.unitCost).map(m => m.item),
        ...all.raw.filter(m => m.costForNeed === null).map(m => m.item), ...(out || nout || f.sell != null ? [] : [x.item])])]
      const raw = all.raw
      const flags = [...[...raw, ...missing.raw].flatMap(m => warnings(m.item, m.auction, m.need)),
        ...known.flatMap(m => warnings(m.item, m.auction, !m.unitCost ? m.need : 1, false)),
        ...(!f.bop ? [out, nout].flatMap(p => warnings(x.item, p)) : [])]
      if (!f.bop && rank !== 'vendor') {
        const house = rank === 'neutral' ? 'neutral' : 'faction'
        const rate = sellThrough[house]?.sellThroughRate
        if (rate == null || rate < 0.5) flags.push({code: rate == null ? 'sell_through_unknown' : 'sell_through_low', item: x.item, house})
      }
      const cautions = [...new Map(flags.map(w => [`${w.code}:${w.item}:${w.house}`, w])).values()]
      const stalePrices = [...new Set(cautions.filter(w => w.code === 'stale_price').map(w => w.item))]
      for (const m of reagents) { delete m._full; delete m._missing }
      const plan = {profession: profName(prof, args, db, r.data.skillLine), recipe: rname(x), recipeSource: r.source,
        recipeId: x.id ?? x.spell ?? null, quantity: qty, as_of: iso(r.eventTime),
        ...recipeEffect(db, x.id ?? x.spell), product, reagents,
        reagentsComplete: !incomplete, reagentCostCopper: incomplete ? null : all.total,
        missingReagentCostCopper: incomplete ? null : missing.total,
        ...shopping,
        ...(raw.length !== reagents.length || reagents.some(m => m.unitCost?.source === 'craft') ? {rawMaterials: raw} : {}),
        ...(bound ? {onlyAt: bound[zh(args) ? 'zh' : 'en']} : {}),
        canCraftNow: stockKnown && !incomplete ? Math.min(...mats.map(([mid, n]) => Math.floor(stock(mid).total / n))) : null,
        missingPrices, stalePrices, warnings: cautions, confidence: cautions.length ? 'low' : 'high', ...(incomplete ? {warning: 'Some reagent counts were unreadable (need null). No total is given; do not assume one of each.'} : {})}
      if (all.total !== null && !incomplete && makes !== null) {
        const sellReagentsNet = reagents.every(m => m.resaleEach != null)
          ? Math.floor(reagents.reduce((s, m) => s + m.resaleEach * m.need, 0) * (1 - AH_CUT)) : null
        const ahNet = out && binding === false ? Math.floor(out.copper * expected * qty * (1 - AH_CUT)) : null
        const vendorNet = typeof f.sell === 'number' ? Math.floor(f.sell * expected * qty) : null
        const neutralNet = nout && binding === false ? Math.floor(nout.copper * expected * qty * (1 - NEUTRAL_AH_CUT)) : null
        const comparableAH = out?.kind === 'lowest' ? ahNet : null
        const outlet = comparableAH !== null && comparableAH >= (vendorNet ?? -Infinity) ? 'auction' : vendorNet !== null ? 'vendor' : null
        const best = outlet === 'auction' ? comparableAH : vendorNet
        const profit = best === null ? null : best - all.total
        plan.copper = {buyMissingReagents: missing.total, allReagentsCost: all.total, sellReagentsInsteadNet: sellReagentsNet,
          sellProductsNet: ahNet, vendorProductsNet: vendorNet, bestOutlet: outlet,
          profitVsSellingReagents: best === null || sellReagentsNet === null ? null : best - sellReagentsNet, bestProfitBuyingAll: profit,
          profitIfBuyingAllReagents: comparableAH === null ? null : comparableAH - all.total,
          vendorProfitBuyingAll: vendorNet === null ? null : vendorNet - all.total,
          ...(neutralNet !== null ? {neutralProductsNet: neutralNet, neutralProfitBuyingAll: nout.kind === 'lowest' ? neutralNet - all.total : null} : {})}
        plan.verdict = cautions.length ? 'verify_prices'
          : profit > 0 ? (outlet === 'vendor' ? 'buy_craft_vendor' : 'buy_craft_auction')
          : best > sellReagentsNet ? 'craft_own_mats_only' : outlet ? 'sell_reagents_instead' : 'unknown'
        if (vendorNet !== null) plan.vendorBreakEven = vendorNet >= all.total
      }
      // Sales rate at the house this ranking sells to; the region rate is only peeked here and shown for listed plans.
      // Sell-through and timing already sit in product.sellThrough, so plans carry only the rates.
      const {ownSellThrough, medianTimeToSellSeconds, ...turnover} = f.bop ? {} : turnoverFor(own, x.item,
        rank === 'neutral' ? 'neutral' : 'faction', now, reference?.soldPerDay(x.item, true))
      // A region-wide rate is only a weak fallback for one seller on one realm.
      if (turnover.salesBasis === 'region_reference') turnover.salesPerDay = Math.min(3, turnover.salesPerDay)
      if (plan.copper) {
        const neutralSale = rank === 'neutral', vendorSale = !neutralSale && plan.copper.bestOutlet === 'vendor'
        const profit = neutralSale ? plan.copper.neutralProfitBuyingAll ?? null
          : plan.copper.bestOutlet === 'auction' ? plan.copper.bestProfitBuyingAll : null
        plan.profitPerUnitCopper = profit === null ? null : Math.round(profit / (expected * qty))
        // A vendor buys any amount at once, so the planned batch is realised the same day.
        plan.profitPerDayCopper = vendorSale ? plan.copper.bestProfitBuyingAll : perDay(plan.profitPerUnitCopper, turnover)
        if (vendorSale) {
          // Auction evidence stays listed beside the vendor basis.
          if (RATE_FIELD[turnover.salesBasis]) turnover[RATE_FIELD[turnover.salesBasis]] = turnover.salesPerDay
          Object.assign(turnover, {salesPerDay: null, salesBasis: 'vendor_sale'})
        }
      }
      plans.push({...plan, profitPerDayCopper: plan.profitPerDayCopper ?? null,
        profitPerUnitCopper: plan.profitPerUnitCopper ?? null, ...turnover})
    }
  }
  if (compact) {
    if (matches.length > 1) return {status: 'ambiguous', candidates: matches, why: 'Pass one product ID and, if needed, its recipe ID as recipe.'}
    if (plans.length) return plans[0]
    return {status: 'unknown', reagentCostCopper: null, missingReagentCostCopper: null,
      ...(matches[0] ?? {src: null, as_of: null}), why: !matches.length
        ? 'No captured recipe for this product. Open its profession window in game or check the exact product name or ID.'
        : matches[0].onlyAt && !withBound ? 'Pass includeLocationBound: true to estimate the cost for this location-bound recipe.'
          : 'The learned recipe has no captured reagent list.'}
  }
  const score = p => RANKS[rank](p) ?? -Infinity
  const recommends = p => !p.warnings.length && score(p) > 0
  // Turnover: positive profit per day with sales evidence first, then crafts with no evidence (by unit profit),
  // then those whose evidence shows no profitable sales.
  const tier = p => rank !== 'turnover' || !p.copper ? 0 : p.profitPerDayCopper > 0 ? 2
    : p.profitPerDayCopper == null && p.profitPerUnitCopper > 0 ? 1 : 0
  const secondary = p => (rank === 'turnover' ? p.profitPerUnitCopper : null) ?? -Infinity
  plans.sort((a, b) => Number(recommends(b)) - Number(recommends(a)) || tier(b) - tier(a) || score(b) - score(a) ||
    secondary(b) - secondary(a))
  const priced = plans.filter(p => p.copper)
  return {character: id, feed, quantity: qty, rankedBy: rank,
    ...(recommend ? {sellRecommendations: sellRecommendations({plans, ...scans,
      captures: {bags, bank, mail}, saved: snapChar, facts, own, itemName, makers, recipeName: rname,
      inbox: c?.sections?.auctionResults, auctionCost, discount})} : {}),
    counts: {recipes: plans.length, priced: priced.length,
      profitableBuyingAll: priced.filter(p => !p.warnings.length && p.copper.bestProfitBuyingAll > 0).length,
      vendorFlips: priced.filter(p => !p.warnings.length && p.copper.vendorProfitBuyingAll > 0).length},
    bags: bags ? {...bags.meta, ...bags.freshness} : missing(c, 'bags', 'No bag contents received yet.'),
    bank: bank?.meta ?? {...missing(c, 'bank', 'No bank contents received yet.'), as_of: null},
    ...(mail ? {mail: mail.meta} : {}), // omitted when never read: craft answers sit near the response budget
    assumptions: {
      merchantDiscount: (d => d ? `${Math.round(d.fraction * 1000) / 10}% off merchant prices from ${d.from} ${d.rank}/${d.maxRank} (legacy tree), applied to vendor-bought reagents` : 'none detected')(vendorDiscount(c, db, args)),
      auctionHouseCut: `${saleCutPercent.faction}% of the sale price at the faction house`,
      neutralAuctionHouse: 'Neutral prices use that house only. The sale cut is 15%. Reagents use the faction price book.',
      deposit: recommend ? 'Excluded from plans. sellRecommendations accounts for expected lost deposits.' : 'Excluded from estimates.',
      prices: 'Lowest prices are observed listings. Reference-only selling estimates carry low confidence and are excluded from profit comparisons.',
      reagents: 'reagentCostCopper sums each reagent need (quantity per craft times crafts) at its cost. Costs use the observed depth, merchant prices, or known recipes up to four levels deep. Multi-unit auction costs require enough observed depth.',
      shoppingList: 'Cash purchases after shared stock, using minimum recipe yields. Decision unit prices average the quantity being compared. Savings compare the remaining carts for buying and crafting.',
      bank: bank?.meta.savedAt ? `BagBrother bank cache saved at ${bank.meta.savedAt}. Retrieve banked reagents before crafting.`
        : bank?.meta.as_of ? `Bank last seen at ${bank.meta.as_of}. Retrieve banked reagents before crafting.`
        : bank ? 'The bank capture has no recorded timestamp.' : 'No bank capture is available.',
      ...(mail ? {mail: `have.mail counts mailbox items seen at ${mail.meta.as_of}, included in have.total. Collect them from a mailbox before crafting. COD items are not counted.${mail.uncertain ? ' Open the mailbox again to verify current availability.' : ''}`} : {})},
    plans,
    ...(plans.length ? {} : {status: 'unknown', reason: Object.keys(sets).length ? 'No recipe matched.' : 'Open each profession window once in game to capture its recipes.'})}
}

export function craftPageReferences(plans, reference) {
  const rows = plans.map(plan => ({...plan}))
  // Count the turnover evidence for the selected records before spending the reference allowance on reagent lines.
  for (const row of rows) if (row.salesBasis === 'region_reference' || row.regionSoldPerDay != null) {
    regionShown(row, row.product.item, reference)
  }
  for (const row of rows) row.reagents = row.reagents.map(reagent => {
    const regionReference = reference.line(reagent.item, reagent.auction)
    return regionReference ? {...reagent, regionReference} : reagent
  })
  return {plans: rows, regionReference: reference.summary()}
}

export function liveQuery(snapshot, live, name, args = {}, now = Date.now() / 1000, questdb = null, reference = null) {
  const id = args.id || defaultCharacter(live, snapshot)
  const snapChar = snapshot?.characters?.find(x => x.id === id) || null
  if (name === 'live_status') {
    const [cid, c] = pickCharacter(live, args, snapshot)
    const feed = feedStatus(live, c, now)
    const sections = Object.fromEntries(Object.entries(c?.sections || {}).map(([k, s]) =>
      [k, {...sectionMeta(s, now), ...sectionFreshness(c, k, feed.confirmedAt)}]))
    for (const [k, r] of Object.entries(c?.recipes || {})) sections['recipes:' + (zh(args) ? k : profName(k, args, questdb, r.data?.skillLine))] = sectionMeta(r, now)
    const characterName = observedCharacterName(c, snapChar)
    return {character: cid, ...(characterName ? {characterName} : {}), feed, sections, unavailable: c?.unavailable || {},
      recentErrors: (c?.errors || []).slice(-5), client: c?.client?.data || null, probe: live?.probe || null,
      characters: Object.keys(live?.characters || {})}
  }
  if (name === 'quests') return quests(live, snapChar, {...args, id}, now, questdb)
  if (name === 'professions') return professions(live, snapshot, args, now, questdb, reference)
  if (name === 'dungeon_log') return dungeonLog(live, snapshot, {...args, id}, now, questdb)
  if (name === 'price_history') return priceHistory(live, snapshot, {...args, id}, now, questdb, reference)
  if (name === 'my_auctions') return myAuctions(live, snapshot, {...args, id}, now, questdb)
  if (name === 'craft_plan') return craftPlan(live, snapshot, args, now, questdb, reference)
  if (name === 'vendor_flips') return vendorFlips(live, snapshot, {...args, id}, now, questdb, reference)
  if (name === 'talents') return talents(live, snapshot, {...args, id}, now, questdb)
  if (name === 'reputation') return reputation(live, snapshot, {...args, id}, now, questdb)
  throw Error('Invalid query')
}
