import {enchantName, english, gearSource} from './name-catalog.mjs'
import {ENCHANT_RULE, enchantEffect, orderEnchantOptions, slotOptions} from './enchant-effects.mjs'
import shippedSets from '../data/item_sets.json' with {type: 'json'}
import {blockedInstance, blockedQuest, classicOrigin, unavailableInstance} from './forever-content.mjs'
// gear_upgrades: compares the character's equipped items with DungeonsForeverGear's item list
// (item level, slot, source, BiS rank) and links quest rewards to quest_chain progress.
import { questChain, questAllowedFor } from './quest-tools.mjs'
import { englishItem, inventoryCapture, priceBook, vendorFacts } from './live-tools.mjs'

export const gearTools = [{
  name: 'gear_upgrades',
  title: 'Gear upgrades',
  description: 'Compare equipped gear, usable items already in the bags and bank, and upgrades to obtain. Shows applied enchants with their effect, enchanting options for unenchanted slots, item level, BiS rank and quest reward progress. ' + ENCHANT_RULE,
  inputSchema: {type: 'object', properties: {
    id: {type: 'string', description: 'Character id from summary. Omit for the character currently or last played.'},
    where: {type: 'string', description: 'Zone, dungeon or boss name in Chinese as the game shows it (for example 海加尔山, 黑石塔下层). Part is fine.'},
    source: {type: 'string', enum: ['any', 'quest', 'drop', 'vendor', 'crafted', 'world'], description: 'Where the item comes from. Default any.'},
    slot: {type: 'string', description: 'Only this slot: head, neck, shoulder, back, chest, wrist, hands, waist, legs, feet, finger, trinket, weapon, ranged.'},
    maxRequiredLevel: {type: 'integer', description: 'Highest required level to include. Default the character level + 2, at most 60.'},
    perSlot: {type: 'integer', description: 'Total owned and acquisition options per slot, default 3.'},
    includeDoneQuests: {type: 'boolean', description: 'Also list rewards of quests already turned in. Default false.'},
    lang: {type: 'string', enum: ['zh', 'en'], description: 'Name language. Defaults to English. zh gives Chinese names where available.'},
  }, additionalProperties: false},
  annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
}, {
  name: 'upgrade_per_gold', title: 'Auction upgrades per gold',
  description: 'Show equipped gear and enchants with their effect, and rank usable bind-on-equip upgrades by item-level gain per gold from recent faction listings. Listing prices can change. ' + ENCHANT_RULE,
  inputSchema: {type: 'object', properties: {
    id: {type: 'string', description: 'Character ID from summary. Omit for the owner.'},
    lang: {type: 'string', enum: ['zh', 'en']},
    limit: {type: 'integer', minimum: 1, maximum: 10},
  }, additionalProperties: false},
  annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
}]
export const gearToolNames = new Set(gearTools.map(t => t.name))

// Inventory slot ids -> group compared together.
const INV = {1: 'head', 2: 'neck', 3: 'shoulder', 4: 'shirt', 5: 'chest', 6: 'waist', 7: 'legs', 8: 'feet', 9: 'wrist', 10: 'hands',
  11: 'finger', 12: 'finger', 13: 'trinket', 14: 'trinket', 15: 'back', 16: 'main', 17: 'off', 18: 'ranged', 19: 'tabard'}
const GEAR_SLOT = {Head: 'head', Neck: 'neck', Shoulder: 'shoulder', Chest: 'chest', Waist: 'waist', Legs: 'legs', Feet: 'feet',
  Wrist: 'wrist', Hands: 'hands', Finger: 'finger', Trinket: 'trinket', Back: 'back', 'Two-Hand': 'main', 'Main Hand': 'main',
  'One-Hand': 'main', 'Off Hand': 'off', 'Held In Off-hand': 'off', Shield: 'off', Ranged: 'ranged', Thrown: 'ranged', Relic: 'ranged'}
const LINK_SLOT = {INVTYPE_HEAD: 'head', INVTYPE_NECK: 'neck', INVTYPE_SHOULDER: 'shoulder', INVTYPE_BODY: 'shirt',
  INVTYPE_CLOAK: 'back', INVTYPE_CHEST: 'chest', INVTYPE_ROBE: 'chest', INVTYPE_WAIST: 'waist', INVTYPE_LEGS: 'legs',
  INVTYPE_FEET: 'feet', INVTYPE_WRIST: 'wrist', INVTYPE_HAND: 'hands', INVTYPE_FINGER: 'finger', INVTYPE_TRINKET: 'trinket',
  INVTYPE_WEAPON: 'main', INVTYPE_WEAPONMAINHAND: 'main', INVTYPE_2HWEAPON: 'main', INVTYPE_WEAPONOFFHAND: 'off',
  INVTYPE_HOLDABLE: 'off', INVTYPE_SHIELD: 'off', INVTYPE_RANGED: 'ranged', INVTYPE_RANGEDRIGHT: 'ranged',
  INVTYPE_THROWN: 'ranged', INVTYPE_RELIC: 'ranged', INVTYPE_TABARD: 'tabard'}
const SLOT_ZH = {head: '头部', neck: '项链', shoulder: '肩部', chest: '胸部', waist: '腰部', legs: '腿部', feet: '脚', wrist: '手腕',
  hands: '手', finger: '戒指', trinket: '饰品', back: '披风', main: '主手/双手', off: '副手', ranged: '远程', shirt: '衬衣', tabard: '战袍'}
const ARMOR_ZH = {0: '其他', 1: '布甲', 2: '皮甲', 3: '锁甲', 4: '板甲', 6: '盾牌', 7: '圣契', 8: '神像', 9: '图腾'}
const NO_ARMOR_TYPE = new Set(['Back', 'Neck', 'Finger', 'Trinket']) // every class wears these; cloaks are all cloth
const ARMOR_EN = {0: 'misc', 1: 'cloth', 2: 'leather', 3: 'mail', 4: 'plate', 6: 'shield', 7: 'libram', 8: 'idol', 9: 'totem'}

// Classic proficiencies: armor subclasses and weapon subclasses each class can equip.
const CAN = {
  WARRIOR: {a: [0, 1, 2, 3, 4, 6], w: [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 13, 15, 16, 18]},
  PALADIN: {a: [0, 1, 2, 3, 4, 6, 7], w: [0, 1, 4, 5, 6, 7, 8]},
  HUNTER: {a: [0, 1, 2, 3], w: [0, 1, 2, 3, 6, 7, 8, 10, 13, 15, 16, 18]},
  ROGUE: {a: [0, 1, 2], w: [2, 3, 4, 7, 13, 15, 16, 18]},
  PRIEST: {a: [0, 1], w: [4, 10, 15, 19]},
  SHAMAN: {a: [0, 1, 2, 3, 6, 9], w: [0, 1, 4, 5, 10, 13, 15]},
  MAGE: {a: [0, 1], w: [7, 10, 15, 19]},
  WARLOCK: {a: [0, 1], w: [7, 10, 15, 19]},
  DRUID: {a: [0, 1, 2, 8], w: [4, 5, 10, 13, 15]},
}
const CLASS_ID = {WARRIOR: 1, PALADIN: 2, HUNTER: 3, ROGUE: 4, PRIEST: 5, SHAMAN: 7, MAGE: 8, WARLOCK: 9, DRUID: 11}
const RANK_KEY = {head: ['head'], neck: ['neck'], shoulder: ['shoulder'], back: ['back'], chest: ['chest'], wrist: ['wrist'],
  hands: ['hands'], waist: ['waist'], legs: ['legs'], feet: ['feet'], finger: ['finger', 'finger2'], trinket: ['trinket', 'trinket2'],
  main: ['main'], off: ['off'], ranged: ['ranged']}
const SLOT_ARG = {weapon: ['main', 'off'], ring: ['finger'], cloak: ['back']}
// Translate inventory positions to the profession catalog's enchantSlot keys.
const ENCHANT_SLOT = {1: 'head', 2: 'neck', 3: 'shoulder', 5: 'chest', 6: 'waist', 7: 'legs', 8: 'boots',
  9: 'bracer', 10: 'gloves', 11: 'ring', 12: 'ring', 15: 'cloak', 18: 'ranged'}
const CLASSIC_ENCHANT_SLOTS = ['head', 'legs', 'chest', 'cloak', 'bracer', 'gloves', 'boots', 'weapon_1h', 'weapon_2h', 'shield', 'ranged']
const SCOPE_WEAPONS = [2, 3, 18] // bow, gun, crossbow

function enchantSlots(slot, row, detail) {
  const loc = detail.equipLoc, type = row?.[6]
  if (slot === 16) return [type === 'Two-Hand' || loc === 'INVTYPE_2HWEAPON' ? 'weapon_2h' : 'weapon_1h']
  if (slot === 17) {
    if (type === 'Shield' || loc === 'INVTYPE_SHIELD') return ['shield']
    if (type === 'Held In Off-hand' || loc === 'INVTYPE_HOLDABLE') return ['offhand']
    return row?.[4] === 2 || loc === 'INVTYPE_WEAPON' || loc === 'INVTYPE_WEAPONOFFHAND' ? ['weapon_1h'] : []
  }
  if (slot === 18 && !SCOPE_WEAPONS.includes(detail.subclass ?? (row?.[4] === 2 ? row[5] : null))) return []
  return ENCHANT_SLOT[slot] ? [ENCHANT_SLOT[slot]] : []
}

function sourceKind(src) {
  if (src.startsWith('任务奖励')) return 'quest'
  if (src.startsWith('商人')) return 'vendor'
  if (src.includes('专业制作')) return 'crafted'
  if (src.startsWith('世界掉落')) return 'world'
  return src ? 'drop' : 'unknown'
}

function usable(row, job) {
  const can = CAN[job]
  if (!can) return false
  const [, , , , cls, sub, , , , mask] = row
  if (mask && CLASS_ID[job] && Math.floor(mask / 2 ** (CLASS_ID[job] - 1)) % 2 !== 1) return false
  return cls === 4 ? can.a.includes(sub) : can.w.includes(sub)
}

const gearIndexes = new WeakMap()

export function primeGearIndex(gear) {
  if (!gear?.items) return null
  if (gearIndexes.has(gear)) return gearIndexes.get(gear)
  const bySlot = new Map()
  const entries = Object.entries(gear.items).flatMap(([id, row]) => {
    const slot = GEAR_SLOT[row[6]]
    if (!slot) return []
    const entry = [id, row, slot, sourceKind(row[7] || '')]
    if (!bySlot.has(slot)) bySlot.set(slot, [])
    bySlot.get(slot).push(entry)
    return [entry]
  })
  const index = {entries, bySlot}
  gearIndexes.set(gear, index)
  return index
}

// Best BiS rank per spec for this class, e.g. {bm: 1, mm: 2}.
function bisRank(gear, job, slot, itemId) {
  const out = {}
  for (const [spec, slots] of Object.entries(gear.rank?.[String(job).toLowerCase()] || {})) {
    for (const k of RANK_KEY[slot] || []) {
      for (const [id, r] of slots[k] || []) if (id === itemId && (out[spec] === undefined || r < out[spec])) out[spec] = r
    }
  }
  return Object.keys(out).length ? out : null
}

// Compare the newest usable addon record with the BagBrother equipment list.
function equipped(snapChar, liveChar, snapshot, liveOnly) {
  const live = liveChar?.sections?.equip
  const saved = !liveOnly && snapChar?.readiness?.equip
  const useSaved = Array.isArray(saved?.data?.items) &&
    (!Array.isArray(live?.data?.items) || saved.eventTime > (live.eventTime ?? 0))
  const sec = useSaved ? saved : live
  const bagBrother = !liveOnly && snapChar?.equipment?.length ? snapChar.equipment : null
  const savedKey = snapChar?.id ? snapChar.id.split('-')[0] + '-BagBrother' : null
  const savedAt = Date.parse(snapshot?.savedUTC?.[savedKey]) / 1000 || 0
  const liveItems = Array.isArray(sec?.data?.items) ? sec.data.items.map(([slot, id, capture]) => {
    const detail = typeof capture === 'number' ? {itemLevel: capture} : capture ?? {}
    return {...detail, slot, id, ...(!detail.enchantUnknown ? {enchant: detail.enchant || null} : {})}
  }) : null
  if (liveItems && (!bagBrother || (sec.eventTime || 0) >= savedAt)) {
    const from = useSaved || sec.source === 'savedvariables' ? 'ForeverLink saved equipment' : 'ForeverLink live equipment'
    const src = useSaved ? 'Owner snapshot/ForeverLink/equip' : (sec.source || 'ForeverLink') + '/equip'
    const at = sec.eventTime ? new Date(sec.eventTime * 1000).toISOString() : null
    return {items: liveItems, from, src, at}
  }
  if (bagBrother) return {items: withLiveDetail(bagBrother, liveItems), from: 'BagBrother saved equipment',
    src: 'SavedVariables:BagBrother', at: snapshot?.savedUTC?.[savedKey] ?? null,
    note: 'Saved at /reload, logout or exit; items swapped since then are not shown.'}
  return null
}

export function missingEquipment(liveChar) {
  const reason = liveChar?.unavailable?.equip ? 'The addon reported equipment collection was unavailable.'
    : 'No equipment has been captured.'
  return `Gear data is unavailable. ${reason} Log in to this character with ForeverLink enabled, run /reload and then /flk sync, ` +
    'and check character sources for an equip timestamp and a reporting helper. If collection remains unavailable, update the addon and helper.'
}

// BagBrother saves a bare item link: no item level, name or equip location. It usually saves at logout, shortly
// after the last live equip record, so it wins on time. The live detail of the same item in the same slot is still
// valid; durability is not carried over because it can change after that record. The saved enchant wins when the
// link carried one; the live one fills in only when the link was collapsed to a bare item ID.
const LIVE_ITEM_DETAIL = ['itemLevel', 'name', 'equipLoc', 'subclass', 'setID', 'setName']
const LINK_DETAIL = ['displayName', 'suffixID', 'suffixName', 'stats']
function withLiveDetail(saved, live) {
  if (!live?.length) return saved
  const bySlot = new Map(live.map(row => [row.slot, row]))
  return saved.map(row => {
    const match = bySlot.get(row.slot)
    if (!match || row.id == null || match.id !== row.id) return row
    const out = {...row}
    for (const key of LIVE_ITEM_DETAIL) if (out[key] === undefined && match[key] !== undefined) out[key] = match[key]
    if ((row.suffixID ?? 0) === (match.suffixID ?? 0)) {
      for (const key of LINK_DETAIL) if (out[key] === undefined && match[key] !== undefined) out[key] = match[key]
    }
    if (out.enchant === undefined && !match.enchantUnknown) out.enchant = match.enchant
    if (out.enchant != null && out.enchant === match.enchant && match.enchantText) out.enchantText = match.enchantText
    return out
  })
}

const itemAttributes = ({suffixID, suffixName, stats, setID, setName}) => ({
  ...(Number.isSafeInteger(suffixID) && suffixID !== 0 ? {suffixID, ...(suffixName ? {suffixName} : {})} : {}),
  ...(stats && Object.keys(stats).length ? {stats} : {}),
  ...(Number.isSafeInteger(setID) && setID > 0 ? {setID, ...(setName ? {setName} : {})} : {}),
})

function itemName(gear, db, snapshot, char, id, lang, clientName) {
  const items = snapshot?.auctionItems
  const saved = char?.savedRecipes
  const zh = db?.items?.[id]?.zn || items?.itemNamesZh?.[id] || saved?.itemNamesZh?.[id] || gear?.items?.[id]?.[0]
  const en = englishItem(db, id, items?.itemNames?.[id], saved?.itemNames?.[id],
    db?.items?.[id]?.n, db?.names?.items?.[id], english(gear?.items?.[id]?.[0]), clientName, zh)
  if (lang === 'zh') return zh || (clientName && !english(clientName) ? clientName : null) || en || null
  return en || null
}

export function equipmentLoadout(gear, db, snapshot, snapChar, liveChar, lang = 'en', liveOnly = false) {
  const eq = equipped(snapChar, liveChar, snapshot, liveOnly)
  if (!eq) return null
  const stamp = {src: eq.src, as_of: eq.at}
  const items = eq.items.map(detail => {
    const {slot, id, count, cur, max, itemLevel, equipLoc, subclass, why} = detail
    const keys = enchantSlots(slot, gear?.items?.[id], detail)
    const enchantId = detail.enchant
    const enchant = Number.isSafeInteger(enchantId) && enchantId > 0 ? {
      id: enchantId, ...enchantEffect(db, enchantId), source: eq.from, ...stamp,
    } : enchantId === null ? 'none' : undefined
    const enchantLabel = enchant && typeof enchant === 'object' ? enchantName(db, enchantId, lang, keys) : null
    if (enchantLabel) enchant.name = enchantLabel
    // The game's own tooltip line for the applied enchant, as captured.
    if (enchant && typeof enchant === 'object' && detail.enchantText) enchant.text = detail.enchantText
    const suffixID = Number.isSafeInteger(detail.suffixID) && detail.suffixID !== 0 ? detail.suffixID : null
    const displayName = typeof detail.displayName === 'string' ? detail.displayName.slice(0, 320) : null
    const name = (suffixID && displayName) || itemName(gear, db, snapshot, snapChar, id, lang, detail.name || displayName)
    return {slot, id, name, ...itemAttributes(detail),
      ...(count != null ? {count} : {}), ...(cur != null ? {cur} : {}), ...(max != null ? {max} : {}),
      ...(Number.isFinite(itemLevel) && itemLevel > 0 ? {itemLevel} : {}),
      ...(equipLoc ? {equipLoc} : {}), ...(subclass != null ? {subclass} : {}),
      ...(enchant !== undefined ? {enchant} : {}), ...(why ? {why} : {}), ...stamp}
  })
  const {from, at, note} = eq
  return {items, source: {from, at, ...(note ? {note} : {}), ...stamp}}
}

function enchantSummary(items, db, gear, lang, itemName, job, talents) {
  const supported = new Set([...CLASSIC_ENCHANT_SLOTS, ...(db?.names?.enchantSlots ?? []), 'neck'])
  const enchanted = [], unenchanted = []
  for (const row of items) {
    const {slot, id, enchant, src, as_of} = row
    const slotName = lang === 'zh' ? SLOT_ZH[INV[slot]] : INV[slot]
    const keys = enchantSlots(slot, gear?.items?.[id], row)
    if (enchant && enchant !== 'none') enchanted.push({slot, slotName, enchant, src, as_of})
    else if (enchant === 'none' && id && keys.some(key => supported.has(key))) {
      const found = keys.map(key => slotOptions(db, key, itemName))
      const options = orderEnchantOptions(found.flatMap(x => x.options), job, talents)
      const unverified = found.reduce((n, x) => n + x.unverified, 0)
      unenchanted.push({slot, slotName, src, as_of, ...(options.length ? {options} : {}),
        ...(unverified ? {unverifiedOptions: unverified} : {})})
    }
  }
  return {enchanted, unenchanted, rule: ENCHANT_RULE + ' ' + UNKNOWN_NOTE}
}
const UNKNOWN_NOTE = 'An enchant without effect is not verified for Forever: say effect unknown and check in game. options lists enchanting recipes with a verified effect; unverifiedOptions counts the others.'

const NO_CATALOG = 'Acquisition suggestions need a gear catalog. Equipped and owned gear are based on their recorded captures.'

function ownedGear(gear, bags, bank, name) {
  const bySlot = {}, byItem = new Map()
  for (const [location, capture] of [['bags', bags], ['bank', bank]]) {
    if (!capture) continue
    const remaining = new Map(capture.counts)
    const add = (item, count, detail = {}, stamp = capture.meta) => {
      const catalog = gear?.items?.[item]
      const slot = GEAR_SLOT[catalog?.[6]] ?? LINK_SLOT[detail.equipLoc]
      if (!slot) return
      const label = (detail.suffixID && detail.displayName) || name(item, detail.name ?? detail.displayName)
      const row = {item, name: label, count, location, itemLevel: detail.itemLevel ?? catalog?.[2] ?? null,
        ...itemAttributes(detail), src: stamp.src, as_of: stamp.as_of}
      ;(bySlot[slot] ??= []).push(row)
      if (!byItem.has(item)) byItem.set(item, row)
    }
    for (const [item, count, detail] of capture.gear ?? []) {
      const available = remaining.get(item) ?? 0
      if (count <= 0 || count > available) continue
      add(item, count, detail, capture.gearMeta)
      remaining.set(item, available - count)
    }
    for (const [item, count] of remaining) if (count > 0) add(item, count)
  }
  return {bySlot, byItem}
}

function ownedSets(catalog, equipped, bags, bank, name, lang) {
  const idByItem = new Map(Object.entries(catalog).flatMap(([id, set]) => (set.items ?? []).map(item => [item, Number(id)])))
  const sets = new Map()
  const add = (location, item, detail, stamp) => {
    const setID = detail?.setID ?? idByItem.get(item)
    if (!Number.isSafeInteger(setID) || setID <= 0) return
    const entry = sets.get(setID) ?? {setID, capturedName: detail?.setName, pieces: new Map()}
    entry.capturedName ??= detail?.setName
    sets.set(setID, entry)
    const piece = entry.pieces.get(item) ?? {item, name: detail?.name ?? name(item), locations: [], ...stamp}
    if (!piece.locations.includes(location)) piece.locations.push(location)
    entry.pieces.set(item, piece)
  }
  for (const row of equipped ?? []) add('equipped', row.id, row, {src: row.src, as_of: row.as_of})
  for (const [location, capture] of [['bags', bags], ['bank', bank]]) {
    if (!capture) continue
    const details = new Map((capture.gear ?? []).map(([item, , detail]) => [item, detail]))
    const {src, as_of} = capture.meta
    for (const item of capture.counts.keys()) add(location, item, details.get(item), {src, as_of})
  }
  return [...sets.values()].map(({setID, capturedName, pieces}) => {
    const set = catalog[setID]
    const found = [...pieces.values()]
    const equippedCount = equipped ? found.filter(piece => piece.locations.includes('equipped')).length : null
    const verified = set?.verified === true
    return {setID, name: (lang === 'zh' ? set?.nameZh : undefined) ?? set?.name ?? capturedName ?? null,
      verified, ownedCount: found.length, equippedCount, pieces: found,
      ...(set?.source ? {bonusSource: set.source} : {}),
      ...(set?.bonuses?.length ? {bonuses: set.bonuses.map(([threshold, effect]) => ({
        threshold, ...(verified ? {effect, active: equippedCount === null ? null : equippedCount >= threshold} : {}),
      }))} : {}),
      ...(!verified ? {note: 'Set bonuses unverified for Forever. Check in game.'} : {})}
  })
}

export function gearUpgrades(gear, db, snapshot, live, args = {}, now = Date.now() / 1000, defaultId = null, rewardQuests = null, listings = null) {
  const excluded = blockedInstance(args.where)
  if (excluded) return unavailableInstance(excluded)
  const id = args.id || defaultId
  const snapChar = snapshot?.characters?.find(x => x.id === id) || null
  const liveChar = live?.characters?.[id] || null
  const p = liveChar?.sections?.player?.data
  const job = p?.class ?? snapChar?.job ?? null
  const level = p?.level ?? snapChar?.level ?? null
  const zh = args.lang !== 'en'
  const lang = zh ? 'zh' : 'en'
  const eq = equipmentLoadout(gear, db, snapshot, snapChar, liveChar, lang)
  const noGear = {status: 'unknown', reason: missingEquipment(liveChar)}
  const name = (itemId, captured) => itemName(gear, db, snapshot, snapChar, itemId, lang, captured)
  const wantSlots = args.slot ? (SLOT_ARG[args.slot] || [args.slot]) : null
  const considerOwned = !listings && rewardQuests === null
  const bags = considerOwned ? inventoryCapture(snapshot, snapChar, liveChar, 'bags', now) : null
  const bank = considerOwned ? inventoryCapture(snapshot, snapChar, liveChar, 'bank', now) : null
  const {bySlot: ownedBySlot, byItem: owned} = ownedGear(gear, bags, bank, name)
  const sets = considerOwned ? ownedSets({...shippedSets, ...db?.itemSets}, eq?.items, bags, bank, name, lang) : []
  const ownedInSlot = g => ownedBySlot[g]?.length ? {owned: ownedBySlot[g]} : {}
  const inventorySources = {...(bags ? {bags: bags.meta} : {}), ...(bank ? {bank: bank.meta} : {})}
  if (!eq) {
    const slots = Object.keys(SLOT_ZH).filter(g => (!wantSlots || wantSlots.includes(g)) && ownedBySlot[g])
      .map(g => ({slot: zh ? SLOT_ZH[g] : g, current: [], ...ownedInSlot(g)}))
    if (slots.length || sets.length) return {character: id, ...noGear, slots, ...(sets.length ? {sets} : {}), sources: inventorySources}
    return gear?.items ? {character: id, ...noGear} : noGear
  }
  const eqItems = wantSlots ? eq.items.filter(row => wantSlots.includes(INV[row.slot])) : eq.items
  const enchants = listings ? null : {
    ...enchantSummary(eqItems, db, gear, lang, name, job, liveChar?.sections?.talents?.data), src: eq.source.src, as_of: eq.source.at}

  const source = (itemId, fallback) => zh ? fallback : gearSource(db, itemId, fallback)
  const info = (itemId, displayName = name(itemId), owned = false) => {
    const r = gear?.items?.[itemId]
    if (!r) return {item: itemId, name: displayName, itemLevel: null}
    return {item: itemId, name: displayName, itemLevel: r[2], quality: r[1], requiredLevel: r[3],
      ...(r[4] === 4 && r[5] && !NO_ARMOR_TYPE.has(r[6]) ? {armor: (zh ? ARMOR_ZH : ARMOR_EN)[r[5]]} : {}),
      ...(owned ? {} : {source: source(itemId, r[7]) || null, ...(zh ? {} : {src: 'DungeonsForeverGear'})})}
  }

  // Current items per slot group.
  const current = {}
  for (const row of eqItems) {
    const {slot, id: itemId, itemLevel, name, enchant, src, as_of} = row
    const g = INV[slot]
    if (!g) continue
    const item = info(itemId, name)
    if (Number.isFinite(itemLevel) && itemLevel > 0) item.itemLevel = itemLevel
    ;(current[g] ||= []).push({...item, slot, ...itemAttributes(row), ...(enchant !== undefined ? {enchant} : {}),
      bis: gear ? bisRank(gear, job, g, itemId) : null, src, as_of})
  }
  // Equipment is known without a gear catalog; only the upgrade comparison is missing.
  if (!gear?.items) return {character: id, status: 'known', upgradeStatus: 'unknown', upgradeReason: NO_CATALOG,
    ...(listings ? {equipment: eqItems} : {...(sets.length ? {sets} : {}), enchants,
      slots: Object.keys(SLOT_ZH).filter(g => (!wantSlots || wantSlots.includes(g)) && (current[g] || ownedBySlot[g])).map(g =>
        ({slot: zh ? SLOT_ZH[g] : g, current: current[g] ?? [], ...ownedInSlot(g)}))}),
    sources: {equipment: eq.source, ...inventorySources}}
  // A two-hander in the main hand also fills the off hand.
  const twoHand = (current.main || []).some(x => gear.items[x.item]?.[6] === 'Two-Hand')

  const maxReq = args.maxRequiredLevel ?? Math.min(60, (level || 60) + (listings ? 0 : 2))
  const where = String(args.where || '').trim()
  const kind = args.source && args.source !== 'any' ? args.source : null
  const done = new Set(snapChar?.questieCompleted || [])
  // Without quest data every reward is kept; with it, rewards of quests this race or class cannot take are dropped.
  const questOk = db?.quests ? questAllowedFor(db, snapChar, liveChar) : () => true
  const inLog = new Set((liveChar?.sections?.quests?.data?.quests || []).map(q => q.questID ?? q.id).filter(Boolean))
  const worst = g => {
    const cur = current[g] || []
    const n = g === 'finger' || g === 'trinket' ? 2 : 1
    if (cur.length < n) return 0 // empty slot
    if (cur.some(x => !Number.isFinite(x.itemLevel) || x.itemLevel <= 0)) return null
    return Math.min(...cur.map(x => x.itemLevel))
  }
  const baseBySlot = Object.fromEntries(Object.keys(SLOT_ZH).map(g => [g, worst(g)]))
  const perSlot = Math.max(1, Math.min(10, Math.floor(args.perSlot || 3)))
  const ownedUpgrade = item => Number(Boolean(item.owned && item.gain > 0))
  const order = (a, b) => ownedUpgrade(b) - ownedUpgrade(a) || Number(a.gain === null) - Number(b.gain === null) ||
    a._rank - b._rank || (b.gain ?? 0) - (a.gain ?? 0) || b.quality - a.quality
  // Quest follow-up and auction rankings use acquisition candidates.
  const bySlot = {}
  const auctionUpgrades = []
  const index = listings ? null : primeGearIndex(gear)
  const entries = listings ? Object.keys(listings).filter(id => Object.hasOwn(gear.items, id)).map(id => [id, gear.items[id]])
    : wantSlots ? wantSlots.flatMap(g => index.bySlot.get(g) || []) : index.entries
  for (const [itemId, r, g = GEAR_SLOT[r[6]], k = sourceKind(r[7] || '')] of entries) {
    if (!g || (listings && wantSlots && !wantSlots.includes(g))) continue
    if (r[3] > maxReq || !usable(r, job)) continue
    const item = Number(itemId), ownedItem = owned.get(item)
    if (ownedItem && r[3] > (level ?? 0)) continue
    if (g === 'off' && twoHand) continue
    if ((current[g] || []).some(x => x.item === item)) continue
    let quest = null
    if (!ownedItem) {
      if (where && !r[7]?.includes(where) && (zh || !source(itemId, r[7])?.toLowerCase().includes(where.toLowerCase()))) continue
      if (kind && k !== kind) continue
      // The catalog can index a shared reward under the other faction's quest.
      if (blockedInstance(r[7])) continue
      quest = rewardQuests?.get(item)?.find(q => questOk(q) && !done.has(q)) ?? (r[8] || null)
      if (blockedQuest(quest, db?.quests?.[quest]?.n)) continue
      if (quest && (!questOk(quest) || (done.has(quest) && !args.includeDoneQuests))) continue
    }
    const base = baseBySlot[g]
    const itemLevel = ownedItem?.itemLevel ?? r[2]
    const gain = base === null || !Number.isFinite(itemLevel) ? null : itemLevel - base
    if (listings) {
      if (gain > 0) {
        const p = listings[itemId]
        auctionUpgrades.push({item, name: name(item), slot: r[6], itemLevelGain: gain,
          priceCopper: p.copper, gainPerGold: gain * 10000 / p.copper, seenAt: p.seen})
      }
      continue
    }
    const bis = bisRank(gear, job, g, item)
    if (gain !== null && gain <= 0 && !bis) continue
    const bestRank = bis ? Math.min(...Object.values(bis)) : 99
    const candidates = bySlot[g] ??= []
    const score = {gain, _rank: bestRank, quality: r[1], ...(ownedItem ? {owned: true} : {})}
    if (candidates.length === perSlot && order(score, candidates.at(-1)) >= 0) continue
    candidates.push({...info(item, ownedItem?.name, Boolean(ownedItem)), ...classicOrigin, itemLevel, slot: r[6], ...score, bis,
      ...(ownedItem ? {...itemAttributes(ownedItem), location: ownedItem.location, src: ownedItem.src, as_of: ownedItem.as_of,
        sourceKind: 'owned'} : {sourceKind: k}),
      ...(base === null ? {current_unknown: true} : {}),
      ...(quest ? {quest, questState: done.has(quest) ? 'done' : inLog.has(quest) ? 'in_log' : null} : {}),
      ...(r[3] > (level || 0) ? {needsLevel: r[3]} : {})})
    candidates.sort(order)
    if (candidates.length > perSlot) candidates.pop()
  }
  if (listings) return {character: id, status: 'known', equipment: eqItems, sources: {equipment: eq.source}, upgrades: auctionUpgrades
    .sort((a, b) => b.gainPerGold - a.gainPerGold || a.priceCopper - b.priceCopper || a.item - b.item)
    .slice(0, Math.max(1, Math.min(10, args.limit || 5)))}
  const slots = []
  for (const g of Object.keys(SLOT_ZH)) {
    if (wantSlots && !wantSlots.includes(g)) continue
    const list = bySlot[g] || []
    if (!list.length && !current[g]?.length && !ownedBySlot[g]?.length) continue
    slots.push({slot: zh ? SLOT_ZH[g] : g, current: current[g] || [], ...ownedInSlot(g), upgrades: list.map(({_rank, ...x}) => x)})
  }

  // Chain progress and pickup place for the quest rewards shown (at most 20 chains).
  const chains = {}
  if (db?.quests) {
    const quests = [...new Set(slots.flatMap(s => s.upgrades.map(u => u.quest)).filter(Boolean))].slice(0, 20)
    for (const q of quests) {
      const c = questChain(db, snapshot, live, {id, quest: String(q), lang: args.lang}, now, defaultId)
      if (!c?.steps) continue
      const nx = c.next?.[0]
      chains[q] = {name: c.target?.name, done: c.doneCount, steps: c.stepCount,
        next: nx ? {quest: nx.quest, name: nx.name, state: nx.state, pickUpFrom: nx.pickUpFrom, turnInTo: nx.turnInTo} : null}
    }
  }
  for (const s of slots) for (const u of s.upgrades) if (chains[u.quest]) u.chain = chains[u.quest]

  return {
    character: id, class: job, level, maxRequiredLevel: maxReq,
    ...(where ? {where} : {}), ...(kind ? {source: kind} : {}),
    enchants, slots, ...(sets.length ? {sets} : {}),
    sources: {
      equipment: eq.source,
      ...inventorySources,
      items: {from: 'DungeonsForeverGear addon data', version: gear.version,
        note: 'Gain compares item levels. Stats are available when captured from an owned item link. Check uncaptured stats and equip effects in game.'},
      completed: {from: 'Questie completed-quest history', note: 'Quests turned in since the last /reload still show as not done.'},
    },
  }
}

export function upgradePerGold(gear, db, snapshot, live, args = {}, now = Date.now() / 1000, defaultId = null) {
  const id = args.id || snapshot?.characters?.find(c => c.context)?.id || defaultId
  const char = snapshot?.characters?.find(c => c.id === id)
  const c = live?.characters?.[id]
  const facts = vendorFacts(c, char, snapshot)
  const wanted = Object.keys(facts).filter(item => facts[item].bind === 2)
  const listings = Object.fromEntries(Object.entries(priceBook(c, snapshot, char, now, 'faction', wanted)).filter(([item, p]) =>
    facts[item]?.bind === 2 && p.house === 'faction' && p.kind === 'lowest' && p.unitsAtLowest > 0 &&
    p.ageSeconds != null && p.ageSeconds <= 86400))
  if (!Object.keys(listings).length) {
    const eq = equipmentLoadout(gear, db, snapshot, char, c, args.lang)
    return {character: id, status: 'unknown',
      reason: 'No bind-on-equip items with a lowest faction listing and quantity observed in the last 24 hours.',
      ...(eq ? {equipment: eq.items, sources: {equipment: eq.source}} : {})}
  }
  const out = gearUpgrades(gear, db, snapshot, live, {...args, id}, now, id, null, listings)
  if (out.upgrades && !out.upgrades.length) return {...out, reason: 'No observed listings with a positive, measurable item-level gain.'}
  return out
}
