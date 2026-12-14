import {fullScan} from './live-tools.mjs'

// Keys match the saved file or indexed directory. Bundled readers share a download.
const project = slug => 'https://www.curseforge.com/wow/addons/' + slug
const suite = unlocks => ({unlocks, nameZh: '无限副本手册', url: project('dungeonsforever')})
const atlas = unlocks => ({unlocks, package: 'AtlasLootClassic Continued', url: project('atlasloot-continued')})
const addons = {
  Auctionator: {unlocks: 'AH prices, history and posts', url: project('auctionator')},
  BagBrother: {unlocks: 'Saved alt bags, bank and gear', package: 'Bagnon', url: project('bagnon')},
  Questie: {unlocks: 'Completed quest history', url: project('questie')},
  QuestieDB: {unlocks: 'Quest chains and NPCs', package: 'Questie', url: project('questie')},
  Journalator: {unlocks: 'Gold ledger and invoices', url: project('journalator')},
  Syndicator: {unlocks: 'Bound and unbound stock', url: project('syndicator')},
  Attune: {unlocks: 'Attunement progress', url: project('attune')},
  NovaInstanceTracker: {unlocks: 'Instance visits', url: project('nova-instance-tracker')},
  Tamed: {unlocks: 'Pet family abilities', url: project('tamed')},
  EnglishLinks: {unlocks: 'English names', url: project('english-links')},
  Leatrix_Maps: {unlocks: 'English place names', url: project('leatrix-maps')},
  AtlasLootClassic_Factions: atlas('Faction names'),
  AtlasLootClassic_DungeonsAndRaids: atlas('Raid loot and bosses'),
  DungeonsForever: suite('Run times and labels'),
  DungeonsForeverClass: suite('Talents and rotations'),
  DungeonsForeverSpell: suite('Hunter spell ranks'),
  DungeonsForeverProf: suite('Recipes and vendor prices'),
  DungeonsForeverFaction: suite('Reputation quests'),
  DungeonsForeverQuest: suite('Quest rewards'),
  DungeonsForeverPvP: suite('Rank thresholds'),
  DungeonsForeverGear: suite('Gear source labels'),
}

// Avoid copying entire price books and quest catalogs just to test for a row.
function populated(rows) {
  for (const key in rows) if (Object.hasOwn(rows, key)) return true
  return false
}

const priceSections = ['prices', 'pricesSaved', 'pricesNeutral']
function detectedAddons(snapshot, char, current, db) {
  const context = char?.context
  const sections = current?.sections
  const saved = snapshot?.savedUTC
  const prefix = char?.id.split('-')[0] + '-'
  const seen = new Set([...Object.keys(snapshot?.knowledge?.sources ?? {}), ...Object.keys(db?.names?.sources ?? {}),
    ...Object.keys(snapshot?.staticSources ?? {}).map(path => path.split(/[\\/]/)[0])])
  for (const key of Object.keys(addons)) {
    if (saved?.[prefix + key] || saved?.[key]) seen.add(key)
  }
  for (const [section, addon] of Object.entries({ledger: 'Journalator', bindings: 'Syndicator', attune: 'Attune',
    reputation: 'Attune', runs: 'DungeonsForever', nit: 'NovaInstanceTracker'})) {
    if (context?.saved_at?.[section]) seen.add(addon)
  }
  if (context?.bindings) seen.add('Syndicator')
  if (context?.ledger) seen.add('Journalator')
  if (context?.attune) seen.add('Attune')
  if (populated(char?.bags) || populated(char?.bank) || char?.equipment?.length ||
      char?.cashSource === 'SavedVariables:BagBrother') seen.add('BagBrother')
  if (Array.isArray(char?.questieCompleted)) seen.add('Questie')
  if (db?.source === 'QuestieDB (Forever) TOC data' || populated(db?.quests)) seen.add('QuestieDB')
  if (priceSections.some(key => sections?.[key]?.data) || snapshot?.markets?.[char?.market] ||
      populated(snapshot?.auctionHistory?.[char?.market]) || populated(snapshot?.auctionPostings?.[char?.postingAccount])) seen.add('Auctionator')
  if (char?.savedRecipes || populated(snapshot?.auctionItems?.vendor)) seen.add('DungeonsForeverProf')
  if (snapshot?.rep_quests?.length || populated(snapshot?.factions)) seen.add('DungeonsForeverFaction')
  if (populated(snapshot?.quest_rewards)) seen.add('DungeonsForeverQuest')
  if (populated(snapshot?.talentTrees) || populated(snapshot?.knowledge?.rotations)) seen.add('DungeonsForeverClass')
  if (populated(snapshot?.knowledge?.ranks)) seen.add('DungeonsForeverPvP')
  if (populated(snapshot?.knowledge?.petAbilities)) seen.add('Tamed')
  if (populated(snapshot?.knowledge?.raids) || populated(snapshot?.knowledge?.encountersZh)) seen.add('AtlasLootClassic_DungeonsAndRaids')
  return seen
}

function summary(seen, observed) {
  const absent = observed ? 'missing' : 'unknown'
  const groups = {detected: {}, [absent]: {}}
  for (const [addon, {unlocks}] of Object.entries(addons)) groups[seen.has(addon) ? 'detected' : absent][addon] = unlocks
  return groups
}

const scanStep = 'Run a full scan in the auction house, then close the auction house window.'
const questStep = 'Log in on this character with Questie enabled and /reload.'
const altStep = 'Log in on the alt once, /reload and select that character in the helper.'
const visitBank = 'Open the bank on this character.'

// Decorate the shared query result before MCP pagination. Never attach one hint per item.
export function addAddonHints(out, name, args, {snapshot, live, db}, id) {
  const char = snapshot?.characters?.find(row => row.id === id)
  const current = live?.characters?.[id]
  const sections = current?.sections
  if (name === 'whoami' || name === 'live_status') {
    const target = name === 'whoami' ? out.sources : out
    target.optionalAddons = summary(detectedAddons(snapshot, char, current, db), !!char)
    return
  }
  if (!char || ['ambiguous', 'not_found', 'not_in_forever', 'not_yet_available', 'unverified_for_forever'].includes(out.status)) return

  // Most successful reads need no addon checks, especially compact single-fact queries.
  let seen
  const detected = key => (seen ??= detectedAddons(snapshot, char, current, db)).has(key)
  const hints = []
  function capture(addon, step, unlocks = addons[addon].unlocks) {
    hints.push({addon, action: 'capture', step, unlocks})
  }
  function need(addon, step) {
    if (!detected(addon)) hints.push({addon, action: 'install', ...addons[addon]})
    else if (step) capture(addon, step)
  }
  function needQuestDatabase() {
    if (detected('Questie') || detected('QuestieDB'))
      capture('QuestieDB', 'Enable QuestieDB from Questie for Forever and restart the helper to refresh the catalog.')
    else need('QuestieDB')
  }
  function recipes() {
    capture('ForeverLink', 'Open the profession window on this character to capture learned recipes.', 'Learned recipes')
  }

  const context = char.context
  const hasHistory = Array.isArray(char.questieCompleted)
  const scan = house => fullScan(current, snapshot, char, house)?.at > 0
  const prices = (house = 'faction') => {
    // A scan without a listing isn't evidence of a missing addon.
    if (scan(house) || populated(snapshot.markets?.[char.market]) ||
        priceSections.some(key => sections?.[key]?.data?.prices?.some(p => p.min > 0))) return
    need('Auctionator', scanStep)
  }
  // ForeverLink 0.4.32 records an Auctionator full scan directly; DungeonsForeverProf is only an alternative.
  const depth = () => { if (!scan('faction')) need('Auctionator', scanStep) }
  const ledger = () => {
    const data = context?.ledger
    if (!data?.entries?.length && !data?.observed_from && !data?.unreadable_archives)
      need('Journalator', 'Record a transaction on this character and /reload.')
  }
  const bindings = () => { if (!context?.bindings) need('Syndicator', 'Log in, open the bank and mailbox, then /reload.') }

  switch (name) {
    case 'price':
      if (out.status === 'unknown' && out.item && !scan('neutral')) prices()
      break
    case 'price_history':
      if (out.series && !Object.values(out.series).some(row => row.latest || row.quote || row.days.length || row.newestScan))
        prices(args.house === 'neutral' ? 'neutral' : 'faction')
      break
    case 'inventory_lookup':
      if (out.item && out.quote?.copper == null && !scan('neutral')) prices()
      break
    case 'vendor_flips':
      if (out.buyAndVendor?.status === 'unknown') prices()
      if (!populated(snapshot.auctionItems?.vendor)) need('DungeonsForeverProf')
      break
    case 'gear_upgrades':
      if (out.slots?.some(slot => slot.upgrades?.some(row => row.quest))) {
        if (!hasHistory) need('Questie', questStep)
        else if (!populated(db?.quests)) needQuestDatabase()
      }
      break
    case 'upgrade_per_gold':
      if (out.status === 'unknown') depth()
      break
    case 'my_auctions':
      if (out.listings?.some(row => !row.lowest)) prices()
      if (out.recentResults?.some(row => row.status === 'bought' && row.pricePaid == null)) ledger()
      if (!hints.length && out.listings?.length && !out.recentPostings?.length) need('Auctionator')
      break
    case 'professions':
      if (out.recipes?.status === 'unknown') recipes()
      else if (Object.values(out.recipes ?? {}).some(p => p.recipes?.some(r =>
        r.reagents.some(m => m.quantity != null && m.unitCopper == null)))) prices()
      break
    case 'craft_plan': {
      const plans = out.plans ?? (out.product ? [out] : [])
      if (out.status === 'unknown' && !populated(current?.recipes) && !populated(char.savedRecipes?.professions)) recipes()
      if (plans.some(p => (p.reagentsComplete && p.reagentCostCopper == null) ||
          p.product.item && p.product.bindOnPickup === false && !p.product.auction && !p.product.neutralAuction)) prices()
      if (!hints.length && plans.some(p => p.missingDepth || p.warnings.some(w => w.code === 'unknown_depth'))) depth()
      break
    }
    case 'quests':
    case 'summary':
    case 'quest_chain':
      if (name === 'quest_chain' && !populated(db?.quests) && (hasHistory || detected('Questie'))) needQuestDatabase()
      else if (!hasHistory) need('Questie', questStep)
      break
    case 'character':
      if ((!args.section || args.section === 'questieCompleted') && !hasHistory) need('Questie', questStep)
      if (args.section === 'savedRecipes' && !char.savedRecipes)
        need('DungeonsForeverProf', 'Open a profession window and /reload to save recipes.')
      if ((!args.section || args.section === 'bags') && !Array.isArray(sections?.bags?.data?.items) && !populated(char.bags))
        need('BagBrother', altStep)
      if (args.section === 'bank' && out.bank?.status === 'unknown')
        capture('ForeverLink', visitBank, 'Personal bank')
      break
    case 'attunements':
      if (!context?.attune) need('Attune', 'Open Attune on this character and /reload.')
      if (out.key_items?.some(row => row.owned == null)) bindings()
      break
    case 'reputation_plan':
      if (out.factions?.length && !snapshot.rep_quests?.length && out.factions.some(row => !row.quests.length))
        need('DungeonsForeverFaction')
      if (out.factions?.some(row => row.quests.length)) {
        if (!hasHistory) need('Questie', questStep)
        if (out.factions.some(row => row.quests.some(q => q.requirements.some(r => r.owned == null)))) bindings()
      }
      break
    case 'next_steps':
      if (out.groups?.some(group => group.steps.some(step => step.kind === 'turn_in'))) {
        if (!populated(snapshot.quest_rewards)) need('DungeonsForeverQuest')
        if (!populated(db?.quests)) needQuestDatabase()
      }
      if (!out.count && !context?.attune) need('Attune')
      break
    case 'income':
      if (out.status === 'unknown') ledger()
      if (context && !context.runs) {
        const tracker = detected('DungeonsForever') ? 'DungeonsForever' : 'NovaInstanceTracker'
        need(tracker, 'Enter and leave a dungeon on this character, then /reload.')
      }
      break
    case 'net_worth':
      if (args.focus !== 'cash') {
        if (out.inventory_copper == null) bindings()
        if (out.unpriced_item_types) prices()
        if (out.goal && out.goal.avg_daily_net_copper == null) ledger()
      }
      break
    case 'farm_report':
      if (out.sample?.sessions) ledger()
      if ([...out.sessions, ...out.shortSessions].some(s => s.unpricedItemTypes)) prices()
      break
    case 'raid_ready':
      if (out.pet?.family && !out.pet.possibleAbilities) need('Tamed')
      if (out.attunement?.item && out.attunement.owned == null) bindings()
      break
    case 'loadout_audit':
      if (out.status === 'known' && (sections?.player?.data?.class ?? char.job) === 'HUNTER') {
        if (!populated(snapshot.knowledge?.rotations)) need('DungeonsForeverClass')
        if (!snapshot.knowledge?.spells?.length) need('DungeonsForeverSpell')
      }
      break
    case 'talents':
      if (out.groups?.some(g => g.trees.length === 1 && g.trees[0].talents.length)) need('DungeonsForeverClass')
      break
    case 'pvp_status':
      if (Number.isFinite(out.rank) && !out.nextRank) need('DungeonsForeverPvP')
      break
  }
  // A missing name index only affects an English read if a client label survived untranslated.
  if (args.lang !== 'zh' && !hints.length) {
    const untranslated = label => /[\u3400-\u9fff]/.test(label)
    if (name === 'character') {
      if (untranslated(out.location?.location?.zone)) need('Leatrix_Maps')
      if (['bags', 'bank', 'mail'].includes(args.section) && out[args.section]?.items?.some(row => untranslated(row.name)))
        need('EnglishLinks')
    }
    if (name === 'gear_upgrades' && out.slots?.some(slot => slot.upgrades?.some(row => untranslated(row.source))))
      need('DungeonsForeverGear')
    if (name === 'reputation' && out.factions?.some(row => untranslated(row.faction))) need('AtlasLootClassic_Factions')
    if ((name === 'dungeon_log' && out.events.some(e => ['bosskill', 'encounter'].includes(e.kind) && untranslated(e.name))) ||
        (name === 'my_combat' && out.encounters?.some(e => untranslated(e.encounter))) ||
        (name === 'raid_combat' && untranslated(out.encounter?.name))) need('AtlasLootClassic_DungeonsAndRaids')
  }
  if (hints.length) out.addonHint = hints[0]
  if (hints.length > 1) out.additionalAddonHints = hints.slice(1)
}
