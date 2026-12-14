import {craftPageReferences, feedStatus, profName, sectionFreshness} from './live-tools.mjs'
import {referenceLookup, REFERENCE_SOURCE} from './reference-prices.mjs'
import {needsCatalog, needsEquipmentNames} from './tool-query.mjs'
import {isExplorationSection} from './exploration.mjs'
import {isAchievementSection} from './achievements.mjs'
import {compactSell} from './sell-recommendations.mjs'

// Fields with no capture time keep a null timestamp. Mixed calculations list their input feeds.
const iso = value => {
  if (typeof value === 'string') return /^\d{4}-\d\d-\d\d(?:$|T)/.test(value) && Number.isFinite(Date.parse(value)) ? value : null
  return Number.isFinite(value) && value > 0 && value < 1e11 ? new Date(value * 1000).toISOString() : null
}
const chronology = a => a.filter(Boolean).sort((a, b) => Date.parse(b) - Date.parse(a))
const object = v => v && typeof v === 'object' && !Array.isArray(v)
const token = v => typeof v === 'string' && v.length <= 120 ? v : null
const source = o => token(o.src) || token(o.source) || token(o.recipeSource) ||
  (typeof o.from === 'string' && /^(ForeverLink|BagBrother|Questie|DungeonsForever|Journalator)/.test(o.from) ? token(o.from) : null)
const timeOf = o => iso(o.as_of) || iso(o.asOf) || iso(o.eventTime) || iso(o.observedAt) || iso(o.seenAt) || iso(o.seen) ||
  iso(o.savedAt) || iso(o.endedAt) || iso(o.posted_at) || iso(o.quote_as_of) || iso(o.uploadedAt) || iso(o.at) || iso(o.day)
const liveReads = {
  quests: ['quests'], talents: ['talents', 'legacy', 'legacyChallenges'], pvp_status: ['pvp'], reputation: ['rep'], professions: ['skills'],
  craft_plan: ['prices', 'pricesNeutral', 'pricesSaved', 'ahScan', 'ahScanNeutral', 'legacy', 'auctionResults'],
  price_history: ['ahScan', 'ahScanNeutral', 'prices', 'pricesNeutral'], vendor_flips: ['ahScan', 'ahScanNeutral', 'prices', 'legacy'],
  my_auctions: ['auctions', 'auctionPending', 'auctionResults', 'prices', 'ahScan'], income: ['auctionPending', 'auctionResults'],
  loadout_audit: ['actionbars', 'macros', 'spellbook', 'bags', 'talents', 'equip'],
  raid_ready: ['equip', 'bags', 'pet', 'stats', 'auras', 'rep', 'repair', 'lockouts'],
  reputation_plan: ['rep', 'quests', 'bags', 'ahScan'], reputation: ['rep'], net_worth: ['bags', 'player', 'auctions', 'ahScan', 'meta'],
  summary: ['meta'],
  next_steps: ['quests', 'equip', 'rep'], gear_upgrades: ['equip', 'quests'], upgrade_per_gold: ['equip', 'ahScan'],
  quest_chain: ['quests', 'pos', 'offers'], dungeon_log: ['player', 'lockouts'],
  character: ['stats', 'equip', 'repair', 'pet', 'auras', 'played', 'meta', 'pvp', 'achievements', 'collections', 'bags'],
}
const savedReads = {net_worth: ['bindings', 'ledger'], income: ['ledger', 'runs', 'nit'], farm_report: ['ledger', 'runs'],
  my_auctions: ['ledger'],
  raid_ready: ['reputation'], reputation_plan: ['rep', 'bindings'], attunements: ['attune', 'bindings'], next_steps: ['attune', 'bindings']}
const loadoutSections = ['actionbars', 'macros', 'spellbook']
const useSnapshot = new Set(['summary', 'character', 'professions', 'craft_plan', 'quest_chain', 'gear_upgrades', 'upgrade_per_gold',
  'price', 'price_history', 'net_worth', 'next_steps', 'raid_ready', 'loadout_audit', 'whoami'])
const useQuestDB = new Set(['quests', 'quest_chain', 'reputation_plan', 'next_steps', 'raid_ready', 'whoami'])

export function evidenceFor(name, out, inputs, id, args, now = Date.now() / 1000) {
  const {snapshot, live, db, gear} = inputs
  const c = live?.characters?.[id]
  const char = snapshot?.characters?.find(x => x.id === id)
  const rows = new Map()
  const put = (src, as_of, freshness) => rows.set(src, {...rows.get(src), src, as_of: iso(as_of), ...freshness})
  const feed = out.feed ?? out.live?.feed ?? feedStatus(live, c, now)
  const freshness = kind => sectionFreshness(c, kind, feed.confirmedAt)
  const exploration = name === 'character' && isExplorationSection(args?.section)
  const achievements = name === 'character' && isAchievementSection(args?.section)
  const sectionOnly = name === 'character' && (exploration || achievements || ['bank', 'bags', 'mail', 'hearthstone', 'travel', 'location', 'pos', 'position', 'where', ...loadoutSections].includes(args?.section))
  if (exploration && out.exploration?.as_of) put(out.exploration.src, out.exploration.as_of)
  const achievementCapture = achievements ? out.achievements : out.exploration?.achievement
  if (achievementCapture?.as_of) put(achievementCapture.src, achievementCapture.as_of, freshness('achievements'))
  const inventory = name === 'gear_upgrades' ? out.sources : ['character', 'craft_plan'].includes(name) ? out : null
  for (const kind of ['bank', 'bags', 'mail']) {
    const capture = inventory?.[kind]
    if (capture?.src) {
      const liveSource = (c?.sections?.[kind]?.source || 'ForeverLink') + '/' + kind
      put(capture.src, capture.as_of, capture.src === liveSource ? freshness(kind) : {})
    }
  }
  if (sectionOnly && out.hearthstone?.src) put(out.hearthstone.src, out.hearthstone.as_of)
  if (sectionOnly && out.location?.src) put(out.location.src, out.location.as_of)
  const loadout = sectionOnly && loadoutSections.includes(args.section) ? out[args.section] : null
  if (loadout) put((loadout.src || loadout.source || 'ForeverLink') + '/' + args.section, loadout.as_of ?? loadout.eventTime, freshness(args.section))
  if (Array.isArray(out.travel) && c?.sections?.travel) {
    const {source, eventTime} = c.sections.travel
    put((source || 'ForeverLink') + '/travel', eventTime)
  }
  for (const k of sectionOnly ? [] : liveReads[name] || []) {
    const sec = c?.sections?.[k] ?? c?.unavailable?.[k]
    if (sec) put((sec.source || 'ForeverLink') + '/' + k, sec.eventTime, freshness(k))
  }
  if (name === 'craft_plan' || name === 'professions') {
    for (const [k, r] of Object.entries(c?.recipes || {})) {
      const profession = args?.lang === 'zh' ? k : profName(k, {lang: 'en'}, db, r.data?.skillLine)
      put((r.source || 'ForeverLink') + '/recipes/' + profession, r.eventTime)
    }
    for (const [k, r] of Object.entries(char?.savedRecipes?.professions || {})) put('SavedVariables:DungeonsForeverProf/' + k, r.observedAt)
  }
  for (const k of savedReads[name] || []) {
    const at = char?.context?.saved_at?.[k]
    if (at) put('owner snapshot/' + k, at)
  }
  if (!sectionOnly && useSnapshot.has(name)) {
    for (const [k, at] of Object.entries(snapshot?.savedUTC || {})) if (k.endsWith('-BagBrother') && (!id || k.startsWith(id.split('-')[0]))) put('SavedVariables:BagBrother', at)
  }
  if (name === 'price' && out.scanDay) put('Auctionator SavedVariables/market minimum', out.scanDay)
  if (useQuestDB.has(name) && db) put('QuestieDB', db.as_of)
  if (['gear_upgrades', 'upgrade_per_gold', 'raid_ready', 'next_steps'].includes(name) && gear) put('DungeonsForeverGear', gear.as_of)
  if (name === 'my_combat') put('Durable Object/owner encounter summaries', out.as_of)
  if (name === 'raid_combat') put('Durable Object/group encounter breakdowns', out.as_of)
  if (name === 'farm_report') put('Durable Object/owner farm timeline', out.as_of)
  if (name === 'raid_ready') {
    for (const capture of [out.durability, out.pet, out.hit]) if (capture?.src) put(capture.src, capture.asOf)
  }
  for (const change of (name === 'official_news' ? out.changes : out.recent_changes) ?? []) put(change.url, change.posted_at)
  if (name === 'loadout_audit' || name === 'raid_ready' || name === 'pvp_status') {
    for (const [addon, times] of Object.entries(snapshot?.knowledge?.sources || {})) put(addon, chronology(Object.values(times))[0])
  }
  if (inputs.armoryUsed) put('armory', inputs.armory?.as_of)
  if (inputs.referenceAsOf) put('TradeSkillMaster region prices', inputs.referenceAsOf)
  if (out.feed) put('live companion/heartbeat', live?.heartbeat?.at)
  for (const row of [out, ...(name === 'summary' ? out.characters ?? [] : []), out.character]) {
    if (row?.cash_source && row.cash_as_of) put(row.cash_source, row.cash_as_of)
  }
  if (name === 'reputation' && out.factions?.some(row => row.vendors?.some(vendor => vendor.locationSource === 'QuestieDB'))) {
    put('QuestieDB', db?.as_of)
  }
  const explicitTime = timeOf(out)
  const as_of = explicitTime ?? chronology([...rows.values()].map(r => r.as_of))[0] ?? null
  const nameSources = !exploration && !achievements && needsCatalog(name) && db?.names?.sources
  if (nameSources && (args?.lang !== 'zh' || needsEquipmentNames.has(name))) {
    put(args?.lang === 'zh' ? 'Installed addon name catalog' : 'Installed addon English name catalog',
      chronology(Object.values(nameSources).flatMap(Object.values))[0])
  }
  const observations = [...rows.values()]
  return {src: observations.length ? observations.map(r => r.src).join(' + ') : 'ForeverLink/' + name, as_of, observations}
}

const NULL_REASON = 'No supporting observation for this field'
const MAX_RESPONSE = 48 * 1024
const GEAR_CONTINUATION_BASE = 1_000_000
const gearCandidateFields = new Set(['item', 'name', 'itemLevel', 'gain', 'owned', 'location', 'source', 'sourceKind',
  'current_unknown', 'needsLevel', 'quest', 'questState', 'origin', 'forever_verified',
  'stats', 'suffixID', 'suffixName', 'setID', 'setName'])
const hasNull = value => value === null || (Array.isArray(value) && value.some(hasNull))

// Compact projections already stamp their fact groups. Keep both MCP representations.
export function buildCompactResult(out, replacer) {
  const wrap = data => ({structuredContent: data, content: [{type: 'text', text: JSON.stringify(data, replacer)}]})
  const result = wrap(out)
  if (new TextEncoder().encode(JSON.stringify(result)).byteLength + 1024 <= MAX_RESPONSE) return result
  return wrap({status: 'truncated', value: null, src: out.src ?? null, as_of: out.as_of ?? null,
    why: 'Use the full view with pagination or specify an exact item ID.',
    ...(out.demo ? {demo: true, demo_note: out.demo_note} : {})})
}

export function buildToolResult(out, evidence, offset = 0, card = null, replacer, {craft, grounding} = {}) {
  let truncated = false
  let hasMore = false
  const encoder = new TextEncoder()
  const challenges = out.legacy?.challenges
  // Preserve transaction fields on short pages as well as on full pages.
  const saleRows = [...(out.crossHouse ?? []), ...(out.buyAndVendor?.items ?? []), ...(out.buyAtNeutralAndVendor?.items ?? []),
    ...(out.listings ?? [])].filter(row => row?.deposit || row?.sellHouse === 'vendor')
  const optional = out.sources?.optionalAddons ?? out.optionalAddons
  const addonRows = new Set([optional, out.addonHint, ...(out.additionalAddonHints ?? [])])
  const completeRows = new Set([...addonRows, ...Object.values(optional ?? {}),
    ...saleRows, ...saleRows.map(row => row.deposit).filter(Boolean),
    ...Object.values(out.deposits ?? {}), ...(out.factions ?? []).flatMap(row => row.vendors ?? [])])
  const achievementList = out.achievements?.open ?? out.achievements?.achievement?.criteria ?? out.exploration?.achievement?.criteria
  // Page candidates independently of the equipped items and enchant summary.
  const gearSlots = Array.isArray(out.slots) && (out.enchants || out.slots.some(slot => Array.isArray(slot.owned))) ? out.slots : []
  const upgradeLists = gearSlots.map(slot => slot.upgrades).filter(Array.isArray)
  const candidates = new Set(upgradeLists.flat())
  const gearLists = [...upgradeLists, out.sets, ...gearSlots.map(slot => slot.owned)].filter(Array.isArray)
  let gearPage
  const sets = Array.isArray(out.sets) ? out.sets : []
  const setLists = sets.flatMap(set => [set.pieces, set.bonuses]).filter(Array.isArray)
  const setRows = setLists.flat()
  const inventoryLists = [out.equipment, out.travel, out.live?.equip?.items, out.enchants?.enchanted, out.enchants?.unenchanted,
    ...gearSlots.map(slot => slot.current), ...setLists, ...setRows.map(row => row.locations)].filter(Array.isArray)
  const inventoryRows = [...inventoryLists.flat(), ...gearSlots.flatMap(slot => slot.owned ?? []), ...sets]
  const gearGroups = new Set(gearSlots)
  const options = (out.enchants?.unenchanted ?? []).flatMap(slot => slot.options ?? [])
  const optionReagents = options.map(row => row.reagents).filter(Array.isArray)
  const inventory = new Set([out.enchants, out.live?.equip, gearSlots, ...gearGroups, ...inventoryLists, ...inventoryRows,
    ...inventoryRows.map(row => row?.enchant), ...options, ...optionReagents, ...optionReagents.flat(),
    ...options.map(row => row.effect), ...options.flatMap(row => row.effect ?? [])])
  const limitString = t => {
    if (t.length <= 2048) return t
    truncated = true
    return t.slice(0, 2048)
  }
  const visit = (v, inherited, cap, depth = 0) => {
    if (v === null || v === undefined || (typeof v === 'number' && !Number.isFinite(v))) return null
    if (typeof v === 'number' && v === 0) return 0
    if (typeof v === 'string') return limitString(v)
    if (typeof v !== 'object') return v
    if (depth > 16) { truncated = true; return null }
    if (v === challenges) {
      // All challenge rows and counts describe the same addon capture. Stamp the group once.
      const {eventTime, ...data} = v
      const as_of = iso(eventTime)
      const why = data.reason ?? (!as_of ? 'No recorded source timestamp' : 'Null dates and criteria values are unavailable or do not apply.')
      return {...data, src: data.src ?? 'ForeverLink/legacyChallenges', as_of, why}
    }
    if (Array.isArray(v)) {
      // Open summaries and criteria inherit their group's source and timestamp.
      if (v === achievementList) {
        const start = offset ?? 0
        if (v.length > start + cap) hasMore = true
        if (start || hasMore) truncated = true
        return v.slice(start, start + cap)
      }
      if (gearPage?.has(v)) return gearPage.get(v).map(x => visit(x, inherited, cap, depth + 1))
      if (inventory.has(v) || v === out.additionalAddonHints) return v.map(x => visit(x, inherited, cap, depth + 1))
      const pageable = !craft && offset !== null && !gearLists.length && depth === 1
      const start = pageable ? offset : 0
      if (start || v.length - start > cap) truncated = true
      if (pageable && v.length > start + cap) hasMore = true
      return v.slice(start, start + cap).map(x => visit(x, inherited, cap, depth + 1))
    }
    const localSource = source(v)
    const observed = localSource && evidence.observations.filter(r => r.src === localSource || r.src.startsWith(localSource + '/'))
    const datedSource = observed?.length ? chronology(observed.map(r => r.as_of))[0] : null
    const declaredTime = Object.hasOwn(v, 'as_of') || Object.hasOwn(v, 'asOf') || Object.hasOwn(v, 'eventTime') || Object.hasOwn(v, 'savedAt')
    const at = timeOf(v) ?? (declaredTime ? null : localSource ? datedSource ?? null : inherited.as_of)
    // Keep the complete source list at the root of diagnostics. Repeating it on every
    // nested group would crowd the optional reader summary out of the sources budget.
    const inheritedSource = depth === 1 && out.sources?.optionalAddons ? 'ForeverLink' : inherited.src
    const src = addonRows.has(v) ? 'ForeverLink/optional addons'
      : localSource ?? (gearGroups.has(v) ? 'ForeverLink/gear comparison' : inheritedSource)
    const stamp = {src, as_of: at}
    const keys = Object.keys(v)
    let selected = keys
    if (cap === 1 && candidates.has(v)) selected = keys.filter(key => gearCandidateFields.has(key))
    else if (depth > 1 && keys.length > cap && !inventory.has(v) && !candidates.has(v) && !completeRows.has(v)) selected = keys.slice(0, cap)
    if (selected.length < keys.length) truncated = true
    const entries = selected.filter(k => k !== 'src' && k !== 'as_of' && k !== 'why').map(k => {
      // Item stat maps inherit the item's stamp. A follow-up call's arguments must remain valid input.
      if (completeRows.has(v) && Array.isArray(v[k]) &&
          ['hours', 'estimatedCopper', 'worstCaseIfExpiresCopper'].includes(k)) return [k, v[k]]
      if ((k === 'stats' && (v.item != null || v.id != null && v.slot != null) && object(v[k])) ||
          (k === 'args' && v === out.history)) return [k, v[k]]
      const localTime = iso(v[k.replace(/_copper$/, '') + '_as_of'])
      return [k, visit(v[k], localTime ? {...stamp, as_of: localTime} : stamp, cap, depth + 1)]
    })
    if (['unknown', 'unavailable', 'not_found'].includes(v.status) && !entries.some(([, x]) => hasNull(x)) &&
        !Object.hasOwn(v, 'value')) entries.push(['value', null])
    if (!at || entries.some(([k, x]) => k !== 'enchant' && hasNull(x))) {
      stamp.why = token(v.why) || token(v.reason) || (!at ? 'No recorded source timestamp' : NULL_REASON)
    }
    return Object.fromEntries([...entries, ...Object.entries(stamp)])
  }
  const withEvidence = (normalized, rows = evidence.observations) => ({...normalized,
    evidence: rows.slice(0, 24).map(r => r.as_of == null ? {...r, why: 'No recorded source timestamp'} : r)})
  // The RPC response carries structured and text representations, including text escaping.
  const finish = data => {
    const guidance = grounding?.(data)
    const result = guidance ? {...data, grounding: guidance} : data
    return {content: [{type: 'text', text: JSON.stringify(result, replacer)}],
      structuredContent: card ? {...result, card} : result}
  }
  const fits = result => {
    // Leave room for grounding on a full gear page. 832 bytes cover the RPC envelope,
    // including a 128-character request ID escaped at up to six bytes per character.
    const envelope = result.structuredContent.grounding ? 832 : 1024
    return encoder.encode(JSON.stringify(result)).byteLength + envelope <= MAX_RESPONSE
  }
  if (craft && Array.isArray(out.plans)) {
    const {plans, sellRecommendations, ...summary} = out
    const normalized = visit(summary, evidence, 64)
    if (sellRecommendations) normalized.sellRecommendations = compactSell(sellRecommendations)
    if (craft.publicMarket) normalized.publicMarket = craft.publicMarket
    const start = offset ?? 0
    const page = (end, why) => ({src: 'ForeverLink/response budget', as_of: evidence.as_of, truncated: true, offset: start,
      ...(end < plans.length ? {nextOffset: end} : {}), why})
    const buildPage = (count, list = plans) => {
      const end = start + count
      const selected = craftPageReferences(list.slice(start, end), referenceLookup(craft.referencePrices, craft.now))
      const reference = selected.regionReference
      const observations = reference ? [{src: REFERENCE_SOURCE, as_of: reference.as_of}, ...evidence.observations] : evidence.observations
      const stamp = {...evidence, observations}
      const data = withEvidence({...normalized, plans: selected.plans.map(row => visit(row, stamp, Infinity, 2)),
        ...(reference ? {regionReference: visit(reference, stamp, Infinity, 1)} : {})}, observations)
      if (start || end < plans.length) data.page = page(end, end < plans.length
        ? 'Pass nextOffset as offset for more recipes.' : 'Final page of recipes.')
      return finish(data)
    }
    let low = 1
    let high = Math.min(24, plans.length - start)
    // Keep the five comparisons ahead of unrelated section timestamps and
    // extra public detail. Both MCP representations share this byte budget.
    const sell = normalized.sellRecommendations
    const first = high > 0 ? 1 : 0
    if (sell && !fits(buildPage(first))) {
      const stamps = normalized.feed?.sectionObservations
      if (stamps) {
        const relevant = new Set([...liveReads.craft_plan, 'bags', 'bank', 'mail', 'src', 'as_of', 'why'])
        normalized.feed.sectionObservations = Object.fromEntries(Object.entries(stamps).filter(([key]) => relevant.has(key)))
      }
      // The combined source can list every profession, inventory location and
      // scan. Summary groups inherit identical stamps from the response root.
      for (const group of [normalized.counts, normalized.assumptions, normalized.feed, normalized.feed?.sectionObservations]) {
        if (group?.src === normalized.src) {
          delete group.src
          if (group.as_of === normalized.as_of) delete group.as_of
        }
      }
      if (craft.publicMarket && !fits(buildPage(first))) {
        normalized.publicMarket = {...craft.publicMarket, truncated: true,
          houses: craft.publicMarket.houses.map(h => ({...h, items: h.items.slice(0, 1)}))}
      }
    }
    const trimSell = () => {
      sell.items.pop()
      sell.truncated = true
      if (!sell.items.length) delete normalized.sellRecommendations
    }
    if (!first) {
      while (sell?.items.length && !fits(buildPage(0))) trimSell()
      return buildPage(0)
    }
    let best
    while (low <= high) {
      const count = Math.floor((low + high) / 2)
      const result = buildPage(count)
      if (fits(result)) {
        best = result
        low = count + 1
      } else high = count - 1
    }
    if (best) return best
    // One recipe with a deep tree can exceed the budget on its own. Keep the recommendation
    // (shoppingList, decisions, craftSteps) and drop the bulkiest detail before giving up.
    const slim = [
      plan => { const {rawMaterials, ...rest} = plan; return rest },
      plan => ({...plan, reagents: plan.reagents?.map(({auction, have, ...row}) => row)}),
      plan => { const {warnings, stalePrices, product: {auction, neutralAuction, sellThrough, ...product}, ...rest} = plan; return {...rest, product} },
    ]
    let reduced = plans[start]
    const trimmed = plans.slice()
    for (const step of slim) {
      reduced = step(reduced)
      trimmed[start] = {...reduced, trimmed: 'Detail fields were removed to fit the response budget. shoppingList and decisions are complete.'}
      const result = buildPage(1, trimmed)
      if (fits(result)) return result
    }
    // Only drop whole recommendations after trying the smallest complete plan.
    while (sell?.items.length) {
      trimSell()
      const result = buildPage(1, trimmed)
      if (fits(result)) return result
    }
    const {recipe, recipeId, product} = plans[start]
    return finish(withEvidence({...normalized, status: 'truncated', plans: [],
      oversizedRecipe: {recipe, recipeId, item: product.item, src: normalized.src, as_of: plans[start].as_of},
      page: page(start + 1, 'A single complete recipe exceeds the response budget.')}))
  }

  if (gearLists.length) {
    // Interleave equal ranks so the first page can compare multiple slots. Keep set records whole.
    const rows = []
    const ranks = Math.max(...gearLists.map(list => list.length))
    for (let rank = 0; rank < ranks; rank++) {
      for (const list of gearLists) if (rank < list.length) rows.push([list, list[rank]])
    }
    const requested = offset ?? 0
    // Existing offsets skip a rank in every slot. Issued continuations can resume within a rank.
    const start = requested >= GEAR_CONTINUATION_BASE ? Math.min(requested - GEAR_CONTINUATION_BASE, rows.length)
      : gearLists.reduce((count, list) => count + Math.min(requested, list.length), 0)
    const buildPage = (count, cap) => {
      const end = start + count
      gearPage = new Map(gearLists.map(list => [list, []]))
      for (const [list, row] of rows.slice(start, end)) gearPage.get(list).push(row)
      truncated = false
      const data = withEvidence(visit(out, evidence, cap))
      if (start || end < rows.length || truncated) data.page = {src: 'ForeverLink/response budget',
        as_of: evidence.as_of, truncated: true, offset: requested,
        ...(end < rows.length ? {nextOffset: GEAR_CONTINUATION_BASE + end} : {}),
        why: end < rows.length ? 'Response capped by size. Pass nextOffset as offset for more records.' : 'Final page of gear records.'}
      return finish(data)
    }
    let best
    const remaining = rows.length - start
    // Keep full ancillary details on small comparisons. On crowded pages, make room for
    // at least one rank across the gear lists by trimming recipe lists and secondary details.
    const target = Math.min(remaining, gearLists.filter(list => list.length).length)
    for (const cap of [64, 8, 2, 1]) {
      let low = (best?.count ?? (remaining ? 0 : -1)) + 1, high = Math.min(remaining, 256)
      while (low <= high) {
        const count = Math.floor((low + high) / 2)
        const result = buildPage(count, cap)
        if (fits(result)) {
          best = {count, result}
          low = count + 1
        } else high = count - 1
      }
      if (best && best.count >= target) break
    }
    if (best) return best.result
  }
  for (const cap of achievementList ? [128, 64, 24, 8, 2] : [64, 24, 8, 2]) {
    if (gearLists.length) break
    truncated = false
    hasMore = false
    const normalized = visit(object(out) ? out : {value: out}, evidence, cap)
    const data = withEvidence(normalized)
    if (truncated) data.page = {src: 'ForeverLink/response budget', as_of: evidence.as_of, truncated: true,
      ...(offset !== null ? {offset} : {}), ...(hasMore ? {nextOffset: offset + cap} : {}),
      why: hasMore ? 'Response capped by size. Pass nextOffset as offset for more records.' : 'Response capped by size. Select a narrower view or section.'}
    const result = finish(data)
    if (fits(result)) return result
    const progress = normalized?.legacy?.challenges
    if (progress?.items?.length) {
      // Preserve the talent and Legacy tree fields when the combined response runs out of room.
      const withChallenges = challenges => finish({...data, legacy: {...data.legacy, challenges}})
      const count = progress.items.filter(row => row.criteria).length
      let low = 0, high = count - 1, best
      while (low <= high) {
        const keep = Math.floor((low + high) / 2)
        const items = progress.items.map((item, index) => {
          if (index < keep || !item.criteria) return item
          const {criteria, ...row} = item
          return row
        })
        const reduced = withChallenges({...progress, items, criteriaOmitted: count - keep})
        if (fits(reduced)) {
          best = reduced
          low = keep + 1
        } else high = keep - 1
      }
      if (best) return best
      const {items: omitted, ...summary} = progress
      const summarized = withChallenges({...summary, itemsOmitted: omitted.length})
      if (fits(summarized)) return summarized
    }
  }
  const data = {src: 'ForeverLink/response budget', as_of: evidence.as_of, status: 'truncated',
    value: null, why: 'Select a narrower view or section to fit the response budget',
    ...(out.demo ? {demo: true, demo_note: out.demo_note} : {})}
  return {structuredContent: card ? {...data, card} : data, content: [{type: 'text', text: JSON.stringify(data, replacer)}]}
}
