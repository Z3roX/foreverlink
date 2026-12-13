import {inventoryLookup} from './compact-reads.mjs'
import {buildCompactResult} from './evidence.mjs'
import {auctionCost, englishItem, priceBook, profName, recipeSets, vendorFacts} from './live-tools.mjs'
import {validAuctionItem} from './public-auctions.mjs'
import {isEnchantQuery} from './wuxian-recipes.mjs'

const fold = value => String(value ?? '').normalize('NFKC').trim().toLowerCase()
const itemIdOf = value => /^(?:item:)?\d{1,9}$/.test(fold(value)) && validAuctionItem(Number(fold(value).replace('item:', '')))
  ? Number(fold(value).replace('item:', '')) : null
const recipeIdOf = value => /^recipe:\d{1,9}$/.test(fold(value)) ? itemIdOf(fold(value).slice(7)) : null
const enchants = prof => prof === 333
const isRecipeRead = name => ['craft_plan', 'price', 'inventory_lookup'].includes(name)

function ownerRecipe(sets, recipe) {
  return Object.values(sets).some(set => set.data.recipes?.some(row =>
    (row.spell ?? row.id) === recipe.spell || (recipe.product?.item && row.item === recipe.product.item &&
      [row.name, row.nameZh].some(name => name && [recipe.name, recipe.nameEn].includes(name)))))
}

function catalogName(input, id) {
  return input.snapshot?.auctionItems?.itemNamesZh?.[id] ?? input.db?.items?.[id]?.zn ?? null
}

function eligibleForFallback(name, args, out, input, saved) {
  if (!isRecipeRead(name) || args.offset > 0 || ['ambiguous', 'truncated', 'not_in_forever'].includes(out.status)) return false
  if (name === 'craft_plan') {
    return Boolean(args.recipe || args.item) && out.status === 'unknown' && !out.recipe &&
      (!args.profession || typeof args.profession === 'string')
  }
  const id = itemIdOf(args.item) || out.item
  return [args.item, out.name, catalogName(input, id), saved?.savedRecipes?.itemNamesZh?.[id]].some(isEnchantQuery)
}

function availability(recipe, live, sets, lang, db) {
  const {profession, skillLine} = recipe
  const skills = live?.sections?.skills?.data?.skills
  const known = Object.entries(sets).some(([name, set]) => set.data.skillLine === skillLine || profName(name, {lang: 'zh'}) === profession)
  const skill = skills?.find(row => row.skillLine === skillLine || profName(row.name, {lang: 'zh'}) === profession)
  const label = profName(profession, {lang}, db, skillLine)
  if (!known && skills && !skill) return {canCraft: false, craftNote: enchants(skillLine)
    ? 'Player cannot craft: needs an enchanter.' : 'Player cannot craft: needs a player with ' + label + '.'}
  if (skill && recipe.skillLevels.learn && skill.rank < recipe.skillLevels.learn) {
    return {canCraft: false, craftNote: 'Player cannot craft: profession skill is below the learning requirement.'}
  }
  return {canCraft: null, craftNote: known || skill ? 'This recipe was not captured as learned.'
    : 'Profession and learned recipe are unobserved. Ask a crafter to confirm.'}
}

function craftDetails(recipe, sets, live, saved, input, args, now) {
  const {snapshot, db, owner} = input
  const quantity = Number.isFinite(args.quantity) && args.quantity >= 1 ? Math.floor(args.quantity) : 1
  const book = priceBook(live, snapshot, saved, now, 'faction', recipe.reagents.map(row => row.item))
  const vendors = vendorFacts(live, saved, snapshot)
  const cost = (item, count) => {
    if (count === null) return null
    const vendor = vendors[item]?.buy
    const auction = auctionCost(book[item], count)
    return vendor > 0 && (auction === null || vendor * count < auction)
      ? {copper: vendor * count, source: 'vendor'} : auction === null ? null : {copper: auction, source: 'auction'}
  }
  const reagents = recipe.reagents.map(row => {
    const {item, qty} = row
    const stock = inventoryLookup(snapshot, input.live, {id: owner, item, lang: args.lang ?? 'zh'}, now, db)
    const need = qty * quantity
    const toBuy = stock.observedTotal === null ? null : Math.max(0, need - stock.observedTotal)
    const all = cost(item, need)
    const missing = cost(item, toBuy)
    const name = args.lang === 'en' ? englishItem(db, item, snapshot?.auctionItems?.itemNames?.[item], row.name) || row.name : row.name
    return {...row, name, need, toBuy, have: {total: stock.observedTotal, bags: stock.bags, bank: stock.bank, mail: stock.mail},
      stockStatus: stock.status, unitCost: all ? {copper: all.copper / need, source: all.source} : null, auction: book[item] ?? null,
      costForNeed: all?.copper ?? null, costForMissing: missing?.copper ?? null}
  })
  const total = field => reagents.every(row => row[field] !== null) ? reagents.reduce((sum, row) => sum + row[field], 0) : null
  const reagentCostCopper = total('costForNeed'), missingReagentCostCopper = total('costForMissing')
  const {name, nameEn, ...record} = recipe
  return {status: reagentCostCopper === null || reagents.some(row => row.stockStatus !== 'known') ? 'partial' : 'known',
    ...record, recipe: args.lang === 'en' ? nameEn ?? name : name, name, ...(nameEn ? {nameEn} : {}), quantity,
    ...availability(recipe, live, sets, args.lang ?? 'zh', db), reagentsComplete: true, reagents,
    reagentCostCopper, missingReagentCostCopper, copper: {allReagentsCost: reagentCostCopper, buyMissingReagents: missingReagentCostCopper}}
}

// Keep the regular read path authoritative for captured recipes and owner inventory.
export async function withForeverRecipe(call, load, name, args, input, now = Date.now() / 1000, options = {}) {
  const original = call(name, args, input, now, options)
  if (!load || !isRecipeRead(name)) return original
  const {owner, snapshot, db} = input
  const saved = snapshot?.characters?.find(row => row.id === owner)
  const live = input.live?.characters?.[owner]
  const out = original.structuredContent
  if (!eligibleForFallback(name, args, out, input, saved)) return original
  const craft = name === 'craft_plan'
  const itemLookup = (args.item != null && !itemIdOf(args.item) && !recipeIdOf(args.item))
    ? inventoryLookup(snapshot, input.live, {id: owner, item: args.item, lang: 'zh'}, now, db)
    : null
  const raw = args.recipe || args.item
  const recipeId = recipeIdOf(raw) || (args.recipe ? itemIdOf(raw) : null)
  const itemId = itemIdOf(args.item) || itemLookup?.item || out.item || null
  const sets = recipeSets(live, saved)
  if (!craft && itemId && Object.values(sets).some(set => set.data.recipes?.some(row => row.item === itemId))) return original
  const query = args.recipe || (itemId ? catalogName(input, itemId) || itemLookup?.name || args.item : args.item)
  const profession = craft && args.profession ? fold(args.profession).replace(/\b[a-z]/g, c => c.toUpperCase()) : null
  const selected = await load({query: recipeId || itemIdOf(query) ? null : query, recipeId, itemId,
    ...(profession ? {profession: profName(profession, {lang: 'zh'}, db)} : {})}).catch(() => null)
  if (!selected) return original
  if (!selected.recipe) {
    const ambiguous = {status: 'ambiguous', candidates: selected.candidates,
      why: 'Choose the recipe by exact rank or ID after checking its effect.'}
    return buildCompactResult(craft ? ambiguous : {...out, foreverRecipe: ambiguous}, options.replacer)
  }
  const {recipe, siblings} = selected
  const details = craftDetails(recipe, sets, live, saved, input, args, now)
  details.siblings = siblings
  if (ownerRecipe(sets, recipe)) {
    if (!craft) return original
    // A translated or effect-based selector can identify an already captured recipe.
    const captured = call(name, {...args, recipe: String(recipe.spell),
      ...(recipe.product?.item && args.focus === 'cost' ? {item: recipe.product.item} : {})}, input, now, options)
    if (captured.structuredContent.status !== 'unknown' || !args.focus && captured.structuredContent.plans?.length) return captured
    details.canCraft = null
    details.craftNote = 'This recipe is present in the owner’s capture. Check skill and materials before crafting.'
  }
  if (craft) return buildCompactResult(args.focus === 'cost' ? details : {
    character: owner ?? null, quantity: details.quantity, status: details.status, forever_verified: true, plans: [details],
  }, options.replacer)
  const item = recipe.product?.item
  const itemResult = item ? call(name, {...args, item}, input, now, options).structuredContent : out
  return buildCompactResult({...itemResult, ...(item ? {item, name: itemResult.name ?? recipe.product.name} : {}),
    foreverRecipe: details}, options.replacer)
}
