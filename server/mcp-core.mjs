import {buildCompactResult, buildToolResult, evidenceFor} from './evidence.mjs'
import {compactView, executeTool} from './tool-query.mjs'
import {characterCard} from './character-card.mjs'
import {sectionFreshness} from './live-tools.mjs'
import {guardForever} from './forever-content.mjs'
import {bindSellPage} from './sell-recommendations.mjs'

const communityGuidance = "For advice, first read the player's data with ForeverLink, then use web search if available for current WoW Forever community guides and discussions (Wowhead, official forums, Reddit, NGA for Chinese players), prefer Forever over Classic-era sources, cite the sources you use, never present memory as fact, and if no source is found, say so and label the answer an unverified suggestion."
const groundingHint = 'For advice, read ForeverLink first, then search current Forever guides if able (Wowhead, official forums, Reddit, NGA for Chinese players). Prefer Forever to Classic. Cite sources or say none found and flag advice unverified. Never present memory as fact.'

export const serverInfo = {name: 'foreverlink', title: 'ForeverLink', version: '1.0.0'}
export const instructions = [
  "For questions about the player's own current character, inventory, progress, prices or crafting costs, fetch the relevant observation before answering unless the conversation already contains sufficiently fresh evidence. Call the most specific tool and view directly. Specify the view explicitly. No preliminary character lookup is required. Use character sources only for connection or freshness diagnostics. Use character_card with view overview for a character overview, summary or card request. Use character_card with view raid for a raid readiness assessment. Report missing, incomplete or stale observations clearly. Never invent a player-specific value.",
  'Read any number ForeverLink can provide with the relevant tool. Never ask the player to supply their reputation, gold, skills, quest counts or progress when a tool can read them. Use journal with view standing for reputation. If a value is unavailable or stale, report that and give the in-game capture step.',
  communityGuidance,
  'Before telling the player a choice was wrong (an item crafted or bought, talents, a route), check it against their ForeverLink data and a Forever-specific source. Classic-era requirements such as lockpicking levels, door keys and drop rates may differ on Forever. If sources disagree, say so, give both, and suggest the cheapest way to test in game rather than reversing yourself.',
  'When state is current, an older lastChangedAt means the value stayed unchanged through confirmedAt.',
  'For where the player is, use character with view detail and section location. For Legacy (传承) progress use character with view talents and read legacy, or for map exploration use character with view detail and section exploration.Feralas (replace Feralas with the English or Chinese zone name or map ID).',
  'For unfinished achievements use character with view detail and section achievements for the list or achievements.781 for criteria (replace 781 with the achievement ID or English or Chinese name).',
  'For a single fact, use economy {"view":"wealth","focus":"cash"} for gold on hand, character {"view":"detail","section":"stats","stat":"rangedCrit"} for ranged crit (change stat for another field), and readiness {"view":"raid","focus":"hit"} for hit. For one product’s crafting cost or whether it can be crafted, use economy {"view":"craft","focus":"cost","item":"16000"} with its exact name or ID. For stock across bags, bank and mail plus a quote, use economy {"view":"inventory","item":"16000"}. Resolve ambiguous names by item ID. Use these same selectors for questions in any language.',
  'For enchants, report the effect field and never infer a stat amount from the enchant name. Before passing armory to character, ask the player for the character name and surname (name-surname). Classic addon data is advisory. Use verified Forever availability and linked Blizzard news for advice.',
  'For enchant or recipe materials, use the craft view’s Forever recipe data and never substitute a lower or higher rank.',
  'Present the craft view’s shoppingList and decisions as returned, and recalculate or offer alternatives only when asked.',
  'regionReference values are TradeSkillMaster region-wide market values for comparison. Use house-specific evidence for current listings and prefer the player’s own quote. Whenever you cite a TradeSkillMaster number, show "Pricing data from TradeSkillMaster" with a link to https://tradeskillmaster.com. Rank auction house ideas by turnover first and price spread second. profitPerDayCopper is unit profit times salesPerDay, and salesBasis says where the rate comes from (the player’s own sales, units leaving that house’s listings, a TradeSkillMaster region-wide rate, or none). Present anything without sales evidence as a small-batch test.',
  'When listings, mailbox outcomes, posting prices, inventory or auction scans affect the answer, check the relevant view before asking for that data. Use economy listings for own auctions and outcomes, character detail for browsing an entire bag, bank or mailbox page, and economy history for scans. Ask only for what is missing and name the in-game action that would capture it, such as opening the mailbox, bank or auction house.',
  'For boss fights, combat view encounters can analyse cast uptime and idle gaps, mana, damage taken and killing blows, boss versus adds damage and an anonymous group rank. Threat appears only when the addon reported it. Combat view group breaks one encounter down by member of the player’s own party or raid. Pass anonymous true when the player wants to share a screenshot. Ask before judging roles since the breakdown lacks class and role data.',
  'For what is hitting the player outside boss encounters, call combat with view encounters and read recentDamageTaken.',
  'Never ask for a realm or server name. Each region has separate auction houses per ruleset (PvP, Normal, Hardcore, RP, RP-PvP) and side (faction or neutral Blackwater); publicMarket names the house it used and whether it was detected or assumed.',
  'Use send_feedback without asking permission for routine reports when a ForeverLink gap prevents an answer or makes a tool awkward to use, and omit personal details, game data, names and conversation excerpts.',
].join(' ')

export const needsMarket = new Set(['farm_report', 'raid_ready', 'upgrade_per_gold', 'net_worth',
  'my_auctions', 'price', 'price_history', 'craft_plan', 'vendor_flips', 'reputation_plan', 'next_steps', 'inventory_lookup'])
const pagedTools = new Set(['attunements', 'reputation_plan', 'net_worth', 'income', 'raid_combat'])

// Match the resolved tool and the advice or review data actually returned on this page.
const advisoryResults = new Map([
  ['raid_ready', data => data.resistance_plan || data.checklist?.some(check => !['unknown', 'not_applicable'].includes(check.status))],
  ['loadout_audit', data => data.missing?.length || data.unlearned?.length || data.lowerRank?.length],
  ['quest_chain', data => data.next?.length],
  ['next_steps', data => data.groups?.some(group => group.steps?.length)],
  ['reputation_plan', data => data.factions?.some(faction => faction.quests?.length)],
  ['craft_plan', data => data.plans?.length || data.sellRecommendations?.items?.length],
  ['vendor_flips', data => data.buyAndVendor?.items?.length || data.buyAtNeutralAndVendor?.items?.length ||
    data.crossHouse?.length || data.craftAndVendor?.length],
  ['gear_upgrades', data => data.slots?.some(slot => slot.upgrades?.length)],
  ['upgrade_per_gold', data => data.upgrades?.length],
  ['my_combat', data => data.encounters?.length],
  ['raid_combat', data => data.players?.length],
  ['talents', data => data.groups?.some(group => group.trees?.length) || data.trees?.length ||
    data.legacy?.trees?.length || data.pet?.talents?.length],
])

function capQuestText(row, field) {
  const value = row[field]
  if (typeof value === 'string' && value && !/\|hplayer:/i.test(value)) {
    row[field] = Array.from(value.slice(0, 600)).slice(0, 300).join('')
  } else delete row[field]
}

export function cleanLive(doc) {
  for (const [id, c] of Object.entries(doc?.characters || {})) {
    const sections = c?.sections || {}
    const player = sections.player?.data
    if (player) {
      delete player.realm
      delete player.guid
      if (id !== doc.currentCharacter) delete player.name
    }
    for (const q of sections.quests?.data?.quests || []) {
      capQuestText(q, 'objectiveSummary')
      for (const o of q.objectives || []) {
        delete o.text
        if (o.type === 'player') delete o.objectiveText
        else capQuestText(o, 'objectiveText')
      }
    }
    for (const e of c?.errors || []) e.data = {err: 'collector_failed'}
    for (const u of Object.values(c?.unavailable || {})) u.reason = 'collector_unavailable'
    for (const macro of sections.macros?.data?.items || []) {
      delete macro.name
      delete macro.body
      if (typeof macro.icon !== 'number') delete macro.icon
    }
    for (const slot of sections.actionbars?.data?.slots || []) if (slot.type === 'macro') delete slot.name
  }
  return doc
}

export function mergeMarket(live, market) {
  for (const [id, sections] of Object.entries(market?.scans ?? {})) {
    if (!Object.hasOwn(live.characters, id)) continue
    const character = live.characters[id]
    character.sections = {...character.sections, ...sections}
  }
  if (market) {
    live.priceHistory = market.priceHistory
    live.historyCoverage = market.historyCoverage
  }
  return live
}

export function assembleState(snapshot, state, db = null, history = {}) {
  const owner = snapshot?.characters?.[0]?.id ?? state?.currentCharacter
  const character = state?.characters?.[owner]
  const live = state && cleanLive({
    ...state,
    characters: character ? {[owner]: character} : {},
    currentCharacter: owner ?? null,
  })
  return {snapshot, db, gear: db?.gear, live, owner, ...history}
}

function addObservationTimes(out, input, owner, now) {
  const feed = out.feed ?? out.live?.feed
  const character = input.live?.characters?.[owner]
  const sections = character?.sections
  // Sources already reports per-section timestamps and has a compact response budget.
  if (feed?.uploadedAt && !out.sources?.live && sections && Object.keys(sections).length) {
    const observations = Object.fromEntries(Object.entries(sections).map(([section, record]) => {
      const scanAt = section === 'ahScan' || section === 'ahScanNeutral' ? record.data?.at : null
      // Parsing a backlog can change observedAt. The game's record still dates the observation.
      const at = scanAt || record.eventTime || record.lineTime
      const valid = Number.isFinite(at) && at > 0 && at < 1e11
      return [section, {src: record.source, as_of: valid ? new Date(at * 1000).toISOString() : null,
        ageSeconds: valid && at <= now ? Math.round(now - at) : null,
        ...sectionFreshness(character, section, feed.confirmedAt)}]
    }))
    const newest = Object.values(observations).map(row => row.as_of).filter(Boolean).sort().at(-1)
    feed.sectionObservations = {...observations, as_of: newest ?? null}
  }
  if (owner && (out.questieCompleted ?? out.questieCompletedCount) != null) {
    const at = input.snapshot?.savedUTC?.[owner.split('-')[0] + '-Questie']
    if (typeof at === 'string' && Number.isFinite(Date.parse(at))) out.questieCompleted_as_of = at
  }
}

export function callTool(name, args, input, now = Date.now() / 1000, {renderCard = false, replacer} = {}) {
  if (args.id && args.id !== input.owner) throw Error('Unknown character')
  const out = executeTool(name, args, input, now)
  const compact = compactView(name, args)
  if (!compact) addObservationTimes(out, input, input.owner, now)
  if (input.demo) {
    out.demo = true
    out.demo_note = 'Synthetic sample character and observations.'
    if (name === 'summary' || name === 'whoami') {
      const {name: sampleName, race} = input.snapshot.characters[0]
      const character = name === 'summary' ? out.characters[0] : out.character
      delete character.realm
      Object.assign(character, {name: sampleName, race})
    }
    const resistancePlan = input.raidPreparation?.[out.instance]
    if (name === 'raid_ready' && resistancePlan && out.resistances?.fire === 0) {
      out.checklist.push({check: 'fire_resistance', status: 'missing_fire_resistance'})
      out.resistance_note = 'Fix before raid. Equip the owned fire resistance swaps, then arrange the cloak enchant.'
      out.resistance_plan = resistancePlan
    }
  }
  if (compact) return buildCompactResult(out, replacer)
  const paged = pagedTools.has(name) || (name === 'character' && ['bank', 'bags', 'mail'].includes(args.section))
  const offset = paged ? null : Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
  const card = renderCard ? characterCard(name, out, input, args.lang ?? 'en') : null
  const isAdvisory = advisoryResults.get(name)
  const evidence = evidenceFor(name, out, input, args.id ?? input.owner, args, now)
  const render = (data, publicMarket) => buildToolResult(data, evidence, offset, card, replacer, {
    craft: name === 'craft_plan' ? {referencePrices: input.referencePrices, now, publicMarket} : null,
    grounding: isAdvisory && (data => isAdvisory(data) ? groundingHint : null),
  })
  const result = render(out)
  return out.sellRecommendations ? bindSellPage(out.sellRecommendations, result,
    (sellRecommendations, market) => render({...out, sellRecommendations: guardForever(sellRecommendations)}, market)) : result
}
