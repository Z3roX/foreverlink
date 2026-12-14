import {addAddonHints} from './addon-hints.mjs'
import {factionName, placeName} from './name-catalog.mjs'
import {classicOrigin, guardForever} from './forever-content.mjs'
import {bindSellPage} from './sell-recommendations.mjs'
import {relevantNews} from './forever-news.mjs'
import {liveTools, liveToolNames, liveQuery, defaultCharacter, characterCashObservation, vendorFacts, characterCurrencies, characterExperience, characterState, feedStatus, hearthstoneObservation, locationObservation, travelObservations, inventoryCapture, inventoryStamp, mailboxCapture, observedCharacterName, priceHistoryPointer, sectionFreshness, MAIL_UNREAD} from './live-tools.mjs'
import {inventoryLookup, inventoryNames, selectedStat} from './compact-reads.mjs'
import {questTools, questChain} from './quest-tools.mjs'
import {equipmentLoadout, gearTools, gearUpgrades, missingEquipment, upgradePerGold} from './gear-tools.mjs'
import {contextTools, contextToolNames, contextQuery} from './context-tools.mjs'
import {farmTool, farmReport} from './farm-tools.mjs'
import {companionNames, companionQuery, companionTools} from './companion-tools.mjs'
import {cardTool} from './character-card.mjs'
import {applyArmory, armoryView} from './armory.mjs'
import {ENCHANT_RULE} from './enchant-effects.mjs'
import {referenceLookup} from './reference-prices.mjs'
import {raidRecord} from './live-schema.mjs'
import {feedbackName, feedbackTool} from './feedback.mjs'
import {explorationDetail, isExplorationSection} from './exploration.mjs'
import {auctionDeposit, depositNote} from './auction-deposits.mjs'
import {achievementDetail, isAchievementSection} from './achievements.mjs'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const iso = t => Number.isFinite(t) && t > 0 ? new Date(t * 1000).toISOString() : null

const snapshotTools = ['summary', 'character', 'price'].map(name => ({
  name,
  description: {summary: 'Which character is available, and what currency balances were captured?', character: 'Show character state, bank and mailbox contents, equipped items and enchants with their effect. Use section "bank", "bags" or "mail" for an inventory list. ' + ENCHANT_RULE,
    price: 'What was the last observed item price? regionReference, when available, is the TradeSkillMaster region-wide market value for comparison, not a current listing.'}[name],
  inputSchema: {type: 'object', properties: {
    ...(name !== 'summary' ? {id: {type: 'string'}} : {}),
    ...(name === 'price' ? {item: {type: 'string'}} : {}),
    ...(name === 'character' ? {includeLoadout: {type: 'boolean'}, section: {type: 'string',
      description: 'For detail, one section only. Bank, bags and mail paginate items. Equipment gives equipped items. Use "hearthstone" for the bind and cooldown, or "travel" for owned teleport items and learned spells. ready is as of capture. readyAt estimates cooldown end; check equipCooldownSeconds, reagentCount and useIn before offering the route.'}} : {}),
  }},
}))

const newsTool = {
  name: 'official_news', description: 'Recent official Blizzard changes relevant to this character, with source links.',
  inputSchema: {type: 'object', properties: {since: {type: 'string', description: 'First day to include (YYYY-MM-DD). Defaults to the past seven days.'}}},
}

const armoryTool = {
  name: 'armory',
  description: 'Read the public official WoW Forever Armory page for the character linked at sign-in: level, class, guild, equipped gear with enchants and stats, talents, character stats, hit from gear and professions. To look up another public character for this call, pass armory "name-surname". ForeverLink saves only a rate-limit timestamp for that lookup. The Armory updates only after logout and has no bags, bank, quests, auctions, currencies or live state.',
  inputSchema: {type: 'object', properties: {
    armory: {type: 'string', description: 'Character name and surname as name-surname. A one-call public Armory lookup of another character saves only a rate-limit timestamp.'},
    region: {type: 'string', enum: ['us', 'eu'], description: 'Armory region. Defaults to us.'},
  }},
}

const legacy = [newsTool, armoryTool, ...snapshotTools, ...liveTools, ...questTools, ...gearTools, ...contextTools, farmTool, ...companionTools]
const inventoryTool = {name: 'inventory_lookup', inputSchema: {properties: {
  id: {type: 'string'}, lang: {type: 'string', enum: ['en', 'zh']},
  item: {type: ['integer', 'string'], description: 'Item ID or exact English or Chinese name for inventory and price views. With craft and focus cost, identifies the exact crafted product.'},
}}}
const groups = {
  character: {question: 'Reads the player’s own WoW Forever character data: a summary with captured currencies, data sources and capture times, detail with crit and other stats, bags, bank, mailbox and equipment, live status, talents, the Hunter pet (pet abilities with ranks, pet bar autocast, pet talents, and the last pet seen when it is dismissed) and PvP status. Character overview and card requests use character_card with view overview. The armory view reads the public official Armory page for the character linked at sign-in. Pass armory as name-surname to look up another public character for one call. ForeverLink saves only a rate-limit timestamp for that lookup. The Armory updates only after logout and has no bags, bank, quests, auctions, currencies or live state. Equipped enchants include their verified effect.', title: 'Character', views: {
    sources: 'whoami', overview: 'summary', detail: 'character', status: 'live_status', talents: 'talents', pvp: 'pvp_status', armory: 'armory',
  }},
  journal: {question: 'Reads quest progress, quest chains, attunements, reputation standing and plans, suggested next steps, and recent official Blizzard news relevant to the character.', title: 'Quests & journal', views: {
    quests: 'quests', chain: 'quest_chain', attunements: 'attunements', standing: 'reputation', reputation: 'reputation_plan', next: 'next_steps', news: 'official_news',
  }},
  equipment: {question: 'Reads equipped gear with applied enchants and their effects, upgrades to obtain, and bind-on-equip upgrades ranked by item-level gain per gold from recent auction listings.', title: 'Equipment & upgrades', views: {
    upgrades: 'gear_upgrades', value: 'upgrade_per_gold',
  }},
  economy: {question: 'Reads gold and currency balances, net worth, income, observed auction prices and price history, the player’s own auction listings and posting prices, vendor flips, and crafting plans with reagent costs, sales-rate estimates and enchant effects. Prices and reagents can also carry TradeSkillMaster region-wide reference prices beside the player’s own observations.', title: 'Gold & economy', views: {
    wealth: 'net_worth', income: 'income', price: 'price', history: 'price_history',
    listings: 'my_auctions', flips: 'vendor_flips', craft: 'craft_plan', inventory: 'inventory_lookup',
  }},
  activity: {question: 'Reads recent farming sessions with income per location, and dungeon runs.', title: 'Play activity', views: {
    farm: 'farm_report', dungeon: 'dungeon_log',
  }},
  readiness: {question: 'Reads hit percentage and raid preparation for a Forever raid, and audits the Hunter loadout: gear, enchants with their effects, abilities, action bars, macros and ammo. Raid readiness assessments use character_card with view raid.', title: 'Raid readiness', views: {
    raid: 'raid_ready', loadout: 'loadout_audit',
  }},
  combat: {question: 'Reads the player’s and pet’s performance in completed combat encounters: damage and DPS, casts and idle time, mana over the fight, damage taken and killing blows, boss versus adds damage, an anonymous rank within the group, and threat when the addon reported it. The group view breaks one encounter down by member of the player’s own party or raid: damage, healing, deaths, damage taken, interrupts, dispels and shared boss-ability hits, with an anonymous option.', title: 'Combat log', views: {encounters: 'my_combat', group: 'raid_combat'}},
  professions: {question: 'Reads profession ranks and learned recipes with reagents, including verified enchant effects and TradeSkillMaster region-wide reference prices for reagents when available.', title: 'Professions', views: {recipes: 'professions'}},
}
const viewHelp = {
  sources: 'diagnose connection and data freshness', overview: 'read the captured character summary and currency balances',
  detail: 'for one stat pass section stats and stat, for example rangedCrit, meleeCrit or resistances.fire. Also reads travel, hearthstone, equipment, bags, bank or mail',
  status: 'check addon and companion status. An older lastChangedAt with state current means the value stayed unchanged through confirmedAt',
  talents: 'read talents and pet abilities',
  pvp: 'read honor and PvP rank', armory: 'read the public Armory profile',
  quests: 'find quests ready to turn in and remaining objectives', chain: 'trace a specific quest chain',
  attunements: 'check attunements and access keys', standing: 'read current faction rank and points to the next rank',
  reputation: 'plan how to farm faction reputation with turn-ins and materials', next: 'find next steps by zone',
  news: 'read relevant official Blizzard changes', upgrades: 'find item-level upgrades and ownership (use slot and perSlot to narrow)',
  value: 'rank auction upgrades by gain per gold', wealth: 'for gold on hand pass focus cash. Omit focus for currencies and estimated net worth',
  income: 'read income and expenses', price: 'read the last observed item price',
  history: 'check the current or stale quote by auction house (use days: 1 for a current quote). Use history for price trends and comparisons across days',
  listings: 'check own listings, mailbox outcomes and posting prices. For what sold or how much auction gold is on the way, use listings', flips: 'check vendor flips and turnover',
  craft: 'for one product pass focus cost and item (exact name or ID). Omit focus for detailed reagents and profit',
  inventory: 'count one exact item across bags, bank and mail and read its latest own quote or a dated regional reference',
  farm: 'review farming income by location', dungeon: 'review dungeon runs and lockouts',
  raid: 'for hit only pass focus hit. Omit focus for full raid preparation',
  loadout: 'audit abilities, bars, macros and ammo', encounters: 'review own completed fights',
  group: 'break down one completed fight by group member', recipes: 'list profession ranks and learned recipes',
}
const byName = new Map(legacy.map(t => [t.name, t]))
byName.set(inventoryTool.name, inventoryTool)
const selectors = {
  character: {stat: {type: 'string', description: 'One captured stat key or dot path, e.g. rangedCrit or resistances.fire. Use view detail and section stats.'}},
  economy: {focus: {type: 'string', enum: ['cash', 'cost'], description: 'cash for wealth; cost for craft with an exact item.'}},
  readiness: {focus: {type: 'string', enum: ['hit'], description: 'hit with view raid for just the hit components and boss caveat.'}},
}
const compactDescriptions = {
  character: ' For one stat use detail with section stats and stat, e.g. rangedCrit.',
  economy: ' For cash use wealth with focus cash. For one product use craft with focus cost and item. For item counts across bags, bank and mail plus a quote use inventory with item.',
  readiness: ' For hit alone use raid with focus hit.',
}
const cardViews = {overview: 'summary', raid: 'raid_ready'}
const cardTitle = 'Character card'
const cardDescriptor = {
  ...cardTool, title: cardTitle,
  description: 'Shows a visual overview of the player’s own WoW Forever character or a preparation checklist for a raid.',
  inputSchema: {type: 'object', additionalProperties: false, required: ['view'], properties: {
    view: {type: 'string', enum: Object.keys(cardViews),
      description: 'overview: show the character summary card with gear and gold. raid: assess readiness for a raid and show the preparation checklist.'},
    ...byName.get('raid_ready').inputSchema.properties,
  }},
  annotations: {title: cardTitle, readOnlyHint: true, destructiveHint: false, openWorldHint: false},
}
const readTools = Object.entries(groups).map(([name, {question, title, views}]) => ({
  name, title, description: question + (compactDescriptions[name] ?? ''),
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    ...Object.assign({}, ...Object.values(views).map(v => byName.get(v).inputSchema.properties)),
    ...selectors[name],
    view: {type: 'string', enum: Object.keys(views),
      description: Object.keys(views).map(view => view + ': ' + viewHelp[view]).join('. ')},
    offset: {type: 'integer', minimum: 0},
  }},
  // character reads public Armory pages by name, so it reaches beyond the player's own account.
  annotations: {title, readOnlyHint: true, destructiveHint: false, openWorldHint: name === 'character'},
})).concat(cardDescriptor)
export const toolNames = [...readTools.map(tool => tool.name), feedbackName]
export const tools = [...readTools, feedbackTool(toolNames)]
// The cached sources response keeps its original tool summary. New selectors live in tools/list.
const toolViews = Object.fromEntries(readTools.map(({name, inputSchema}) =>
  [name, inputSchema.properties.view.enum.filter(view => view !== 'inventory')]))

export function compactView(name, args) {
  if (name === 'inventory_lookup') return 'inventory'
  if (name === 'character' && args.section === 'stats' && args.stat != null) return 'stat'
  if (name === 'net_worth' && args.focus === 'cash') return 'cash'
  if (name === 'raid_ready' && args.focus === 'hit') return 'hit'
  if (name === 'craft_plan' && args.focus === 'cost') return 'cost'
  return null
}

export const compactScalar = (name, args) => ['cash', 'stat', 'hit'].includes(compactView(name, args))

const corrections = {
  cash: ['economy', {view: 'wealth', focus: 'cash'}],
  cost: ['economy', {view: 'craft', focus: 'cost', item: '16000'}],
  hit: ['readiness', {view: 'raid', focus: 'hit'}],
  stat: ['character', {view: 'detail', section: 'stats', stat: 'rangedCrit'}],
  inventory: ['economy', {view: 'inventory', item: '2453'}],
}
const correction = kind => `Try ${corrections[kind][0]} ${JSON.stringify(corrections[kind][1])}.`
const compactArguments = {
  cash: ['focus'], hit: ['focus'],
  stat: ['section', 'stat', 'armory', 'region'],
  cost: ['focus', 'item', 'recipe', 'quantity', 'profession', 'includeLocationBound'],
  inventory: ['item'],
}

export function compactArgumentError(name, args) {
  const kind = compactView(name, args)
  // Cached clients could supply irrelevant properties from the grouped schema, including item.
  // Validate combinations only when the call uses a new selector or the new inventory view.
  if (!kind) {
    if (args.stat != null) return 'stat selects one field in character detail stats. ' + correction('stat')
    if (args.focus != null) return 'Use a focus that applies to the selected view. ' +
      (typeof args.focus === 'string' && ['cash', 'hit', 'cost'].includes(args.focus)
        ? correction(args.focus) : ['cash', 'hit', 'cost'].map(correction).join(' '))
    return null
  }
  const allowed = ['view', 'id', 'lang', ...compactArguments[kind]]
  const extra = Object.keys(args).filter(key => !allowed.includes(key))
  if (extra.length) {
    const example = extra.includes('item') ? 'inventory' : kind
    return `Unsupported argument for ${kind}. Allowed arguments: ${allowed.join(', ')}. ` + correction(example)
  }
  if ((kind === 'inventory' || kind === 'cost') &&
      !(Number.isSafeInteger(args.item) && args.item > 0) &&
      !(typeof args.item === 'string' && args.item.trim() && args.item.length <= 250 &&
        (!/^\d+$/.test(args.item.trim()) || (Number.isSafeInteger(Number(args.item)) && Number(args.item) > 0)))) {
    return 'Give a positive item ID or exact English or Chinese name. ' + correction(kind)
  }
  if (kind === 'stat' && (typeof args.stat !== 'string' || args.stat.length > 64 || !/^[a-z]\w*(?:\.[a-z]\w*)?$/i.test(args.stat))) {
    return 'Give one stat key or dot path. ' + correction('stat')
  }
  if (kind === 'cost' && args.recipe != null && typeof args.recipe !== 'string') {
    return 'Put the exact recipe name or recipe ID in a string, for example "recipe":"19795". ' + correction('cost')
  }
  return null
}

export function resolveTool(name, args) {
  if (typeof name !== 'string') return null
  if (name === feedbackName) return name
  if (name === cardTool.name) {
    if (typeof args.view !== 'string' || !Object.hasOwn(cardViews, args.view) ||
        Object.keys(args).some(key => !Object.hasOwn(cardDescriptor.inputSchema.properties, key))) return null
    return cardViews[args.view]
  }
  const group = Object.hasOwn(groups, name) ? groups[name] : null
  if (group && args.view != null) return typeof args.view === 'string' && Object.hasOwn(group.views, args.view) ? group.views[args.view] : null
  if (byName.has(name)) return name
  return group ? Object.values(group.views)[0] : null
}

export function toolRouteError(name, args) {
  if (name === cardTool.name && typeof args.view === 'string' && Object.hasOwn(cardViews, args.view)) {
    return `Unknown tool or view arguments. Retry character_card ${JSON.stringify({view: args.view})}. ` +
      `Allowed arguments: ${Object.keys(cardDescriptor.inputSchema.properties).join(', ')}.`
  }
  const views = name === cardTool.name ? cardViews : typeof name === 'string' && Object.hasOwn(groups, name) ? groups[name].views : null
  return views ? `Unknown tool or view. Valid views for ${name}: ${Object.keys(views).join(', ')}.`
    : 'Unknown tool or view. Use tools/list to choose a tool and one of its listed views.'
}

export const toolRetryHelp = 'Check the arguments in tools/list. For your connected character, omit id. Use character with view sources to verify what is available.'

export function metricRoute(name, args, resolved = resolveTool(name, args)) {
  if (typeof name !== 'string' || (!toolNames.includes(name) && !byName.has(name))) return {tool: 'unknown', view: '-'}
  if (name === feedbackName || !resolved) return {tool: name, view: '-'}
  const views = name === cardTool.name ? cardViews : Object.hasOwn(groups, name) ? groups[name].views : null
  const match = choices => Object.keys(choices).find(view => choices[view] === resolved)
  const view = views ? match(views) : Object.values(groups).map(group => match(group.views)).find(Boolean)
  return {tool: name, view: view ?? '-'}
}

export function query(d, name, a = {}) {
  if (name === 'summary') return {savedUTC: d.savedUTC, characters: d.characters.map(({id, job, level, copper, market, questieCompleted}) =>
    ({id, job, level, copper: Number.isSafeInteger(copper) && copper >= 0 ? copper : null, market,
      questCount: questieCompleted?.length ?? null}))}
  const c = d?.characters?.find(x => x.id === a.id)
  if (!c) throw Error('Unknown character')
  if (name === 'character') return c
  if (name === 'price' && /^(gr:)?[0-9:]+$/.test(a.item)) {
    const p = d.markets[c.market]?.[a.item]
    return p ? {...p, kind: 'lowest', house: 'house-unknown'} : {status: 'unknown', copper: null, why: 'No matching Auctionator observation'}
  }
  throw Error('Invalid query')
}

export const needsNews = new Set(['official_news', 'gear_upgrades', 'raid_ready', 'loadout_audit', 'whoami'])
export const needsEquipmentNames = new Set(['gear_upgrades', 'upgrade_per_gold', 'character', 'loadout_audit'])
const classicViews = new Set(['whoami', 'character', 'summary', 'quest_chain', 'quests', 'attunements',
  'gear_upgrades', 'upgrade_per_gold', 'next_steps', 'reputation_plan', 'loadout_audit', 'pvp_status',
  'my_combat', 'raid_combat', 'income', 'farm_report', 'dungeon_log', 'craft_plan', 'vendor_flips', 'professions', 'net_worth'])

export function executeTool(name, args, input, now = Date.now() / 1000) {
  const id = args.id ?? input.owner ?? defaultCharacter(input.live, input.snapshot)
  const compact = compactView(name, args)
  const capturedProgress = name === 'character' && (isExplorationSection(args.section) || isAchievementSection(args.section))
  const news = !compact && !capturedProgress && needsNews.has(name) ? relevantNews(input.news, input.snapshot, input.live, id, now,
    {since: args.since, instance: args.instance ?? args.where, spec: args.spec, limit: name === 'official_news' ? 12 : 3}) : null
  if (name === 'official_news') return {character: id ?? null, origin: 'blizzard-forums',
    ...news, status: news.changes.length ? 'known' : 'no_relevant_changes',
    ...(input.news?.checkedAt ? {feed_as_of: new Date(input.news.checkedAt).toISOString()} : {})}
  const reference = referenceLookup(input.referencePrices, now)
  const out = queryTool(name, args, input, now, reference)
  if (reference.used) input.referenceAsOf = reference.updatedAt
  else delete input.referenceAsOf
  if (!compact && (applyArmory(name, out, input.armory, args) || (name === 'armory' && input.armory?.status === 'known'))) input.armoryUsed = true
  const result = guardForever(out) ?? {status: 'not_in_forever', forever_verified: false}
  addAddonHints(result, name, args, input, id)
  if (result.sellRecommendations) bindSellPage(out.sellRecommendations, result.sellRecommendations)
  return {...result, ...(!capturedProgress && (!compact || compact === 'cost') && classicViews.has(name) && !result.origin && result.status !== 'not_in_forever' ? classicOrigin : {}),
    ...(news ? {recent_changes: news.changes} : {})}
}

function inventoryDetail(kind, snapshot, cached, liveChar, args, now, db,
  capture = kind === 'mail' ? mailboxCapture(liveChar, now) : inventoryCapture(snapshot, cached, liveChar, kind, now)) {
  const mail = kind === 'mail'
  if (!capture) return {status: 'unknown', items: [], count: null, as_of: null,
    why: mail ? MAIL_UNREAD : `No ${kind === 'bags' ? 'bag' : 'bank'} capture is available`}
  const offset = args.section && Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
  const held = mail ? capture.items : capture.counts
  const count = held.size
  const end = Math.min(offset + 24, count)
  const names = inventoryNames(snapshot, cached, liveChar, db, args.lang)
  const items = [...held.keys()].sort((a, b) => a - b).slice(offset, end).map(id => {
    const name = names.name(id)
    // Keep a full page within the response budget even for long, escaped item names.
    return {id, name: typeof name === 'string' ? Array.from(name.slice(0, 200)).slice(0, 100).join('') : null,
      ...(mail ? mailItem(held.get(id)) : {count: held.get(id)})}
  })
  return {items, count, truncated: end < count, ...(end < count ? {nextOffset: end} : {}),
    ...(mail && capture.money ? {money: capture.money} : {}),
    ...(mail && capture.notRead ? {lettersBeyondInboxLimit: capture.notRead} : {}),
    ...(mail && capture.uncertain ? {note: 'Open the mailbox again to verify current availability.'} : {}),
    ...inventoryStamp(capture)}
}

// One mailbox item: soonest daysLeft, letter kind (a list when several kinds hold it), COD units awaiting payment.
function mailItem({count, daysLeft, kinds, cod}) {
  const kind = [...kinds].filter(Boolean).sort()
  return {count, ...(daysLeft !== null ? {daysLeft} : {}), ...(daysLeft !== null && daysLeft < 3 ? {expiresSoon: true} : {}),
    kind: kind.length === 1 ? kind[0] : kind, ...(cod ? {cod} : {})}
}

// Local mode keeps the group breakdown inside each retained combat encounter; pack it as the Worker stores it.
function localRaid(combat) {
  return {id: combat?.id ?? null, encounters: (combat?.encounters ?? []).map(e => {
    const row = raidRecord(e)
    return row ? {...row, key: e.key} : null
  }).filter(Boolean)}
}

function queryTool(name, args, input, now, reference = null) {
  const {snapshot: d, live, db, gear, farm, combat, raid, histories} = input
  const id = args.id || d?.characters?.find(c => c.context)?.id || defaultCharacter(live, d)
  args = {lang: 'en', ...args, id}
  const compact = compactView(name, args)
  if (compact === 'inventory') return inventoryLookup(d, live, args, now, db, reference)
  if (compact === 'stat' || compact === 'cash') {
    const saved = d?.characters?.find(c => c.id === id)
    const current = live?.characters?.[id]
    const {confirmedAt} = feedStatus(live, current, now)
    if (compact === 'stat') return selectedStat(args.stat, current, saved, d, input.armory, confirmedAt)
    const [cash_copper, as_of, src, kind] = characterCashObservation(d, saved, current)
    return {status: cash_copper === null ? 'unknown' : 'known', cash_copper, src, as_of,
      ...sectionFreshness(current, kind, confirmedAt)}
  }
  if (companionNames.has(name)) return companionQuery(d, live, name, args, now, {
    owner: id ?? combat?.id, encounters: combat?.encounters ?? [], raid: name === 'raid_combat' ? raid ?? localRaid(combat) : null, histories, db, gear, tools: toolViews,
  })
  if (name === 'farm_report') {
    const out = farmReport(d, live, farm?.events ?? [], args, now, id ?? farm?.id, db)
    const upgrades = id ? upgradePerGold(gear, db, d, live, {id, lang: args.lang}, now, id) : null
    out.upgrade_per_gold = upgrades?.upgrades?.length ? {status: 'available'} :
      {status: upgrades?.upgradeStatus ?? upgrades?.status ?? 'unknown',
        reason: upgrades?.upgradeReason ?? upgrades?.reason ?? 'No owner data for auction upgrades.'}
    return out
  }
  if (name === 'armory') return armoryView(input.armory)
  if (name === 'character') {
    const cached = d?.characters?.find(c => c.id === id)
    const liveChar = live?.characters?.[id]
    const field = args.section
    if (isExplorationSection(field)) return {id, exploration: explorationDetail(liveChar, field, args.lang)}
    if (isAchievementSection(field)) return {id, achievements: achievementDetail(liveChar, field)}
    if (['location', 'pos', 'position', 'where'].includes(field)) {
      const where = locationObservation(liveChar, args, now, db)
      return where ? {id, location: where} : {id, status: 'unknown', value: null, why: 'No location capture is available yet'}
    }
    if (field === 'bags') {
      const {confirmedAt} = feedStatus(live, liveChar, now)
      const capture = inventoryCapture(d, cached, liveChar, 'bags', now, confirmedAt)
      const hearthstone = capture?.counts.has(6948) ? hearthstoneObservation(liveChar) : null
      return {id, bags: inventoryDetail('bags', d, cached, liveChar, args, now, db, capture),
        ...(hearthstone ? {hearthstone} : {})}
    }
    if (field === 'bank' || field === 'mail') return {id, [field]: inventoryDetail(field, d, cached, liveChar, args, now, db)}
    const hearthstone = hearthstoneObservation(liveChar)
    if (field === 'hearthstone') return hearthstone ? {id, hearthstone}
      : {id, status: 'unknown', value: null, why: 'No hearthstone capture is available'}
    const travel = !field || field === 'travel' ? travelObservations(liveChar) : undefined
    if (field === 'travel') return travel ? {id, travel}
      : {id, status: 'unknown', value: null, why: 'No travel capture is available'}
    const loadoutSection = ['actionbars', 'macros', 'spellbook'].includes(field)
    const state = characterState(live, id, now, args.includeLoadout === true || loadoutSection, args.lang === 'en' ? {db, snapshot: d} : null)
    if (loadoutSection) return state?.[field] ? {id, [field]: state[field]}
      : {id, status: 'unknown', value: null, why: 'No capture for the requested section'}
    const eq = equipmentLoadout(gear, db, d, cached, liveChar, args.lang)
    if (field === 'equipment' && !eq) return {id: id ?? null, status: 'unknown', value: null, why: missingEquipment(liveChar)}
    if (!cached && !state) return {id: id ?? null, status: 'unknown', value: null, why: 'No character capture is available'}
    if (state?.equip?.items) {
      state.equip.items = equipmentLoadout(gear, db, d, cached, liveChar, args.lang, true).items
    }
    const raw = {...(cached ?? {id}), ...(hearthstone ? {hearthstone} : {}), ...(travel ? {travel} : {}),
      bank: inventoryDetail('bank', d, cached, liveChar, args, now, db),
      mail: inventoryDetail('mail', d, cached, liveChar, args, now, db),
      ...(eq ? {equipment: eq.items} : {}), ...(state ? {live: state} : {})}
    const context = raw.context
    if (args.lang === 'en' && context) {
      raw.context = {...context}
      if (Array.isArray(context.reputation)) raw.context.reputation = context.reputation.map(r =>
        ({...r, name: factionName(d, db, r.id, r.name)}))
      if (Array.isArray(context.runs?.entries)) raw.context.runs = {...context.runs, entries: context.runs.entries.map(r =>
        ({...r, instance: placeName(db, r.instance, r.instanceID, 'instances')}))}
    }
    if (field === 'stats' && !Object.hasOwn(raw, 'stats')) {
      const saved = cached?.readiness?.stats
      const stats = state?.stats ?? (record(saved?.data) ? {...saved.data, as_of: iso(saved.eventTime), src: 'Owner snapshot/ForeverLink/stats'} : null)
      if (stats) return {id, stats}
    }
    if (field) return typeof field === 'string' && Object.hasOwn(raw, field) ? {id, [field]: raw[field]}
      : {id, status: 'unknown', value: null, why: 'No capture for the requested section'}
    return raw
  }
  if (contextToolNames.has(name)) return contextQuery(d, live, name, args, now, db, gear)
  if (name === 'gear_upgrades') return gearUpgrades(gear, db, d, live, args, now, id)
  if (name === 'upgrade_per_gold') return upgradePerGold(gear, db, d, live, args, now, id)
  if (name === 'quest_chain') return questChain(db, d, live, args, now, id)
  if (liveToolNames.has(name)) return liveQuery(d, live, name, args, now, db, reference)
  if (name === 'summary') {
    const current = live?.characters?.[id]
    const player = current?.sections?.player?.data
    if (d || player) {
      const out = d ? query(d, name, args) : {characters: [{id, job: player.class, level: player.level, copper: player.money}]}
      const characterName = observedCharacterName(current, d?.characters?.find(char => char.id === id))
      return {...out, characters: out.characters.map(char => {
        const current = live?.characters?.[char.id]
        const saved = d?.characters?.find(row => row.id === char.id)
        const [cash, cashAt, cashSource] = characterCashObservation(d, saved, current)
        const currencies = characterCurrencies(current)
        const experience = characterExperience(current)
        const level = Number.isSafeInteger(current?.sections?.player?.data?.level) ? current.sections.player.data.level : char.level
        return {...char, level, copper: cash, cash_as_of: cashAt, cash_source: cashSource, ...(experience ? {experience} : {}),
          ...(currencies ? {currencies} : {}), ...(char.id === id && characterName ? {name: characterName} : {})}
      })}
    }
  }
  if (!d) return {status: 'unknown', value: null, why: 'No snapshot has been observed'}
  if (name === 'price') return priceNow(d, live, args, now, db, reference)
  return query(d, name, args)
}

// Auctionator's saved minimum when it has one, else the latest observed scan per house, by ID or exact name.
function priceNow(d, live, args, now, db, reference) {
  const character = d.characters?.find(row => row.id === args.id)
  const facts = vendorFacts(live?.characters?.[args.id], character, d)
  const deposits = item => Object.fromEntries(['faction', 'neutral'].map(house =>
    [house, auctionDeposit(facts[item]?.sell, house)]))
  const saved = /^(gr:)?[0-9:]+$/.test(args.item ?? '') ? query(d, 'price', args) : null
  if (saved && saved.status !== 'unknown') {
    // The reference note follows the player's own price book for this item.
    const regionReference = reference && /^\d+$/.test(args.item)
      ? liveQuery(d, live, 'price_history', {...args, days: 1}, now, db, reference).regionReference : null
    return {...saved, ...(/^\d+$/.test(args.item) ? {deposits: deposits(Number(args.item)), depositNote} : {}), ...priceHistoryPointer(live, d, args, Number(args.item), now), ...(regionReference ? {regionReference} : {})}
  }
  const h = liveQuery(d, live, 'price_history', {...args, days: 1}, now, db, reference)
  if (!h.item) return {status: h.status, matches: h.matches ?? [], value: null,
    why: h.status === 'ambiguous' ? 'Several items share that name; pass an item ID.' : 'No item with that ID or exact English or Chinese name.'}
  const houses = Object.fromEntries(['faction', 'neutral'].map(house => {
    const latest = h.series?.[house]?.latest
    return [house, latest ? {copper: latest.copper, kind: latest.kind, unitsAtLowest: latest.unitsAtLowest ?? null,
      totalUnits: latest.totalUnits ?? null, src: latest.source ?? 'ForeverLink auction scan', as_of: latest.seen ?? null} : null]
  }))
  const known = Object.values(houses).some(Boolean)
  return {item: h.item, name: h.name, status: known ? 'known' : 'unknown', houses, warnings: h.warnings ?? [],
    deposits: deposits(h.item), depositNote,
    ...priceHistoryPointer(live, d, args, h.item, now),
    ...(h.regionReference ? {regionReference: h.regionReference} : {}),
    ...(known ? {} : {value: null, why: 'No auction observation for this item in either house.'})}
}

export const needsCatalog = name => ['farm_report', 'whoami', 'raid_ready', 'attunements', 'quests', 'quest_chain',
  'gear_upgrades', 'upgrade_per_gold', 'next_steps', 'reputation_plan', 'character', 'talents', 'reputation',
  'professions', 'craft_plan', 'vendor_flips', 'price', 'price_history', 'loadout_audit', 'my_auctions', 'dungeon_log', 'income', 'my_combat', 'raid_combat', 'net_worth', 'live_status', 'inventory_lookup'].includes(name)

export const loadCatalog = name => needsCatalog(name) || name === 'summary' || name === 'pvp_status'
