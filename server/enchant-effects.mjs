// Verified enchant effects for WoW Forever. Forever changed many Classic enchants, so names such as
// "Minor" or "Lesser" do not fix an amount: every effect here comes from data/enchant_effects.json,
// built by tools/build_enchant_effects.py from Forever sources. Unverified enchants carry no effect.
import shipped from '../data/enchant_effects.json' with {type: 'json'}

export const ENCHANT_RULE = "Never infer an enchant's stat amount from its name; use effect."
export const UNKNOWN_EFFECT = 'effect unknown — check in game'

const table = db => db?.enchantEffects ?? shipped
const own = (rows, key) => rows && Object.hasOwn(rows, key) ? rows[key] : undefined

// Effect fields for an applied enchant ID.
export function enchantEffect(db, id) {
  const row = own(table(db).enchants, String(id))
  if (row?.verified && row.effect && row.text) {
    const effectSource = row.url ?? row.source
    return {effect: row.effect, effectText: row.text, ...(effectSource ? {effectSource} : {})}
  }
  // No effect key: the amount is unverified for Forever, and effectText says so.
  return {effectText: UNKNOWN_EFFECT, ...(row?.note ? {effectNote: row.note} : {})}
}

// Enchant applied by a crafting spell, or null when the spell is not an enchant recipe.
export function recipeEnchant(db, spell) {
  const enchant = own(table(db).spells, String(spell))?.enchant
  return Number.isSafeInteger(enchant) ? enchant : null
}

// Effect fields for a recipe row; empty for recipes that make items.
export function recipeEffect(db, spell) {
  const enchant = spell == null ? null : recipeEnchant(db, spell)
  return enchant === null ? {} : {enchantId: enchant, ...enchantEffect(db, enchant)}
}

const primaryByClass = {
  WARRIOR: ['strength', 'strength', 'stamina'], PALADIN: ['intellect', 'stamina', 'strength'],
  HUNTER: ['agility', 'agility', 'agility'], ROGUE: ['agility', 'agility', 'agility'],
  PRIEST: ['intellect', 'spirit', 'intellect'], SHAMAN: ['intellect', 'agility', 'intellect'],
  MAGE: ['intellect', 'intellect', 'intellect'], WARLOCK: ['intellect', 'intellect', 'intellect'],
  DRUID: ['intellect', 'agility', 'intellect'],
}
const fallbackPrimary = {PALADIN: 'strength', PRIEST: 'intellect', SHAMAN: 'intellect', DRUID: 'intellect'}
const attributes = new Set(['strength', 'agility', 'stamina', 'intellect', 'spirit'])

export function orderEnchantOptions(options, job, talents) {
  const trees = (talents?.groups?.find(group => group.group === talents.active) ?? talents?.groups?.[0])?.trees ?? []
  const ranked = trees.map((tree, index) => ({index, points: tree.points ?? 0})).sort((a, b) => b.points - a.points)
  const spec = ranked[0]?.points > (ranked[1]?.points ?? 0) ? ranked[0].index : null
  const primary = primaryByClass[job]?.[spec] ?? fallbackPrimary[job] ?? primaryByClass[job]?.[0]
  const rank = stat => stat === primary || stat === 'all_stats' ? 0 : attributes.has(stat) ? 1 : 2
  return options.map(option => {
    const effects = Array.isArray(option.effect) ? option.effect : [option.effect]
    const tier = Math.min(...effects.map(effect => rank(effect.stat)))
    const amount = Math.max(...effects.filter(effect => rank(effect.stat) === tier).map(effect => effect.amount ?? 0))
    return {option, tier, amount}
  }).sort((a, b) => a.tier - b.tier || b.amount - a.amount || a.option.spell - b.option.spell).map(row => row.option)
}

// Enchanting recipes with a verified effect for one catalog slot, with reagents, so slot advice never
// rests on a guessed amount. unverified counts the slot's recipes whose effect is unknown.
export function slotOptions(db, slot, itemName = () => null) {
  const rows = Object.entries(table(db).spells ?? {}).filter(([, row]) => row.slot === slot && row.profession === 'enchanting')
  const options = [], unverified = new Set()
  for (const [spell, row] of rows) {
    const {effect, effectText} = enchantEffect(db, row.enchant)
    if (!effect) { unverified.add(row.name ?? spell); continue }
    options.push({spell: Number(spell), name: row.name ?? null, ...(row.learnedAt != null ? {learnedAt: row.learnedAt} : {}),
      effect, effectText, reagents: (row.reagents ?? []).map(([item, count]) => ({item, count, name: itemName(item) ?? null}))})
  }
  return {options, unverified: unverified.size}
}
