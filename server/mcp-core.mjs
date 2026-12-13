import {buildToolResult, evidenceFor} from './evidence.mjs'
import {executeTool} from './tool-query.mjs'
import {characterCard} from './character-card.mjs'

export const serverInfo = {name: 'foreverlink', title: 'ForeverLink', version: '1.0.0'}
export const instructions = [
  "For questions about the player's own current character, inventory, progress, prices or crafting costs, fetch the relevant observation before answering unless the conversation already contains sufficiently fresh evidence. Call the most specific tool and view directly. Specify the view explicitly. No preliminary character lookup is required. Use character sources only for connection or freshness diagnostics. Use character_card with view overview for a character overview, summary or card request. Use character_card with view raid for a raid readiness assessment. Use readiness with view raid for a specific stat such as hit percentage. Report missing, incomplete or stale observations clearly. Never invent a player-specific value.",
  'For enchants, report the effect field and never infer a stat amount from the enchant name. Before passing armory to character, ask the player for the character name and surname (name-surname). Classic addon data is advisory. Use verified Forever availability and linked Blizzard news for advice.',
  'regionReference values are TradeSkillMaster region-wide market values for comparison. Use house-specific evidence for current listings and prefer the player’s own quote. Whenever you cite a TradeSkillMaster number, show "Pricing data from TradeSkillMaster" with a link to https://tradeskillmaster.com. Rank auction house ideas by turnover first and price spread second. profitPerDayCopper is unit profit times salesPerDay, and salesBasis says where the rate comes from (the player’s own sales, units leaving that house’s listings, a TradeSkillMaster region-wide rate, or none). Present anything without sales evidence as a small-batch test.',
  'When listings, mailbox outcomes, posting prices, inventory or auction scans affect the answer, check the relevant view before asking for that data. Use economy listings for own auctions and outcomes, character detail for bags, bank or mailbox stock, and economy history for scans. Ask only for what is missing and name the in-game action that would capture it, such as opening the mailbox, bank or auction house.',
  'For boss fights, combat view encounters can analyse cast uptime and idle gaps, mana, damage taken and killing blows, boss versus adds damage and an anonymous group rank. Threat appears only when the addon reported it. Combat view group breaks one encounter down by member of the player’s own party or raid. Pass anonymous true when the player wants to share a screenshot. Ask before judging roles since the breakdown lacks class and role data.',
  'WoW Forever has no realms or servers, only one faction and one neutral auction house. Never ask about realm, server or PvP/PvE type.',
  'Use send_feedback without asking permission for routine reports when a ForeverLink gap prevents an answer or makes a tool awkward to use, and omit personal details, game data, names and conversation excerpts.',
].join(' ')

export const needsMarket = new Set(['farm_report', 'raid_ready', 'upgrade_per_gold', 'net_worth',
  'my_auctions', 'price', 'price_history', 'craft_plan', 'vendor_flips', 'reputation_plan', 'next_steps'])
const pagedTools = new Set(['attunements', 'reputation_plan', 'net_worth', 'income', 'raid_combat'])

function capQuestText(row, field) {
  const value = row[field]
  if (typeof value === 'string' && value && !/\|hplayer:/i.test(value)) {
    row[field] = Array.from(value.slice(0, 600)).slice(0, 300).join('')
  } else delete row[field]
}

export function cleanLive(doc) {
  for (const c of Object.values(doc?.characters || {})) {
    const sections = c?.sections || {}
    const player = sections.player?.data
    if (player) for (const field of ['name', 'realm', 'guid']) delete player[field]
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

export function callTool(name, args, input, now = Date.now() / 1000, {renderCard = false, replacer} = {}) {
  if (args.id && args.id !== input.owner) throw Error('Unknown character')
  const out = executeTool(name, args, input, now)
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
  const paged = pagedTools.has(name) || (name === 'character' && ['bank', 'bags', 'mail'].includes(args.section))
  const offset = paged ? null : Number.isSafeInteger(args.offset) && args.offset >= 0 ? args.offset : 0
  const card = renderCard ? characterCard(name, out, input, args.lang ?? 'en') : null
  return buildToolResult(out, evidenceFor(name, out, input, args.id ?? input.owner, args), offset, card, replacer,
    name === 'craft_plan' ? {referencePrices: input.referencePrices, now} : null)
}
