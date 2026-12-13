// Keys are resolved tool names, shared by grouped views and legacy calls.
// Mixed views pull when current observations are central to the answer.
const livePull = new Map(Object.entries({
  whoami: true,
  summary: true,
  character: new Set(['bank', 'mail', 'questieCompleted', 'savedRecipes', 'context',
    'readiness', 'market', 'auctionMarket', 'postingAccount', 'id', 'name', 'job', 'level', 'copper', 'race', 'faction']),
  live_status: true,
  talents: true,
  pvp_status: true,
  armory: false,
  quests: true,
  quest_chain: true,
  attunements: false,
  reputation: true,
  reputation_plan: true,
  next_steps: true,
  official_news: false,
  gear_upgrades: true,
  upgrade_per_gold: true,
  net_worth: true,
  income: false,
  price: false,
  price_history: false,
  my_auctions: false,
  vendor_flips: false,
  craft_plan: true,
  farm_report: false,
  dungeon_log: false,
  raid_ready: true,
  loadout_audit: true,
  my_combat: args => !args.instance,
  raid_combat: false,
  professions: true,
  send_feedback: false,
}))

export function needsLivePull(name, args) {
  const rule = livePull.get(name)
  // Character detail accepts individual properties of the saved character alongside live detail.
  if (typeof rule === 'function') return rule(args)
  return rule instanceof Set ? !rule.has(args.section) : rule ?? true
}
