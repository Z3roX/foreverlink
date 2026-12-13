import {englishQuest, englishStanding, factionName, placeName} from './name-catalog.mjs'
import {blockedInstance, blockedQuest, classicOrigin, foreverRaids, gateBeforeOpen, instanceInfo, raidGateFor, raidSummary} from './forever-content.mjs'
import { characterCashObservation, characterCurrencies, feedStatus, englishItem, itemNames, pendingAuctionSales, priceBook, vendorFacts } from './live-tools.mjs'
import { gearUpgrades } from './gear-tools.mjs'
import { primeQuestIndex, questAllowedFor } from './quest-tools.mjs'

const DAY = 86400
const HOUR = 3600
const KEY_NAMES = {12344: 'Seal of Ascension', 12219: 'Unadorned Seal of Ascension',
  16309: 'Drakefire Amulet', 11000: 'Shadowforge Key', 13704: 'Skeleton Key', 7146: 'The Scarlet Key'}
const STANDINGS_ZH = ['仇恨', '敌对', '冷淡', '中立', '友善', '尊敬', '崇敬', '崇拜']
const WINDOW_LIMIT = 5
const iso = t => Number.isFinite(t) ? new Date(t * 1000).toISOString() : null
const copper = v => Number.isFinite(v) ? Math.round(v) : null
const sum = (rows, get) => rows.reduce((n, row) => n + (get(row) ?? 0), 0)
const pageSize = args => Math.min(25, Math.max(1, Math.floor(args.limit || 12)))
const offset = args => Math.max(0, Math.floor(args.offset || 0))
const limit = (rows, args) => rows.slice(offset(args), offset(args) + pageSize(args))
const latest = (...times) => times.filter(t => Number.isFinite(Date.parse(t))).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null
const term = v => String(v || '').trim().toLowerCase()
const language = {type: 'string', enum: ['zh', 'en'], description: 'Item and place name language. Defaults to English.'}

const tool = (name, title, description, extra = {}) => ({
  name, title, description,
  inputSchema: {type: 'object', additionalProperties: false, properties: {
    id: {type: 'string', description: 'Owner character ID from summary. Omit for the owner.'},
    lang: language,
    limit: {type: 'integer', minimum: 1, maximum: 25, description: 'Maximum rows per main list. Default 12.'},
    ...extra,
  }},
  annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
})

const page = {type: 'integer', minimum: 0, description: 'Skip this many rows in the main list.'}
export const contextTools = [
  tool('net_worth', 'Net worth', 'Estimate the owner’s cash, last seen own auction buyouts, and unbound inventory using observed auction prices and vendor values. Shows captured currency balances, the private gold goal and a seven-day ledger ETA.'),
  tool('income', 'Income and expenses', 'Read the owner’s 30-day gold ledger. Shows income and costs by kind, UTC day, and play session, with cash per hour for measured instance windows and the five-entry lockout window.'),
  tool('attunements', 'Attunements and keys', 'Read saved attunement completion, the next steps and their IDs and locations, and owned key items such as the Seal of Ascension. Use search or offset to browse.', {
    search: {type: 'string', description: 'Match an attunement name, group or ID.'}, offset: page,
  }),
  tool('reputation_plan', 'Reputation plan', 'Find observed faction standing and reputation to the next level. Shows applicable turn-ins, reputation gains or losses, owned requirements and observed auction quotes.', {
    faction: {type: 'string', description: 'Match a faction name or numeric ID.'}, offset: page,
    repeatable_only: {type: 'boolean', description: 'Show only quests Questie marks repeatable.'},
  }),
  tool('next_steps', 'Next steps by zone', 'Rank ready quest turn-ins, reputation quests, gear upgrades and attunement steps by the owner’s goals, grouped by zone or instance.'),
]
export const contextToolNames = new Set(contextTools.map(t => t.name))

function countOwned(ctx, id, state) {
  if (!ctx.bindings || id == null) return null
  return sum(Object.values(ctx.bindings[id] || {}), counts => state ? counts[state] : sum(Object.values(counts), n => n))
}

function makeNames(snapshot, char, c, args, db, gear) {
  const names = itemNames(c, char, args)
  const list = snapshot.auctionItems
  return id => args.lang === 'en'
    ? englishItem(db, id, list?.itemNames?.[id], db?.items?.[id]?.n, names[id], gear?.items?.[id]?.[0], KEY_NAMES[id], list?.itemNamesZh?.[id]) || null
    : list?.itemNamesZh?.[id] || db?.items?.[id]?.zn || gear?.items?.[id]?.[0] || names[id] ||
      list?.itemNames?.[id] || db?.items?.[id]?.n || KEY_NAMES[id] || null
}

function quote(book, item) {
  const p = book[item]
  return p?.copper > 0 && !p.stale ? p : null
}

function netWorth({snapshot, ctx, char, c, now, args, name, book}) {
  const [cash, cashAt, cashSource] = characterCashObservation(snapshot, char, c)
  const houses = c?.sections?.auctions?.data?.houses || {}
  const active = Object.fromEntries(Object.entries(houses).filter(([, h]) => h.at <= now && h.at > now - 2 * DAY))
  const listings = Object.values(active).flatMap(h => h.items || [])
  const exactLot = r => Number.isSafeInteger(r.buyout) && r.buyout >= 0 ? r.buyout
    : r.quantity === 1 && Number.isSafeInteger(r.unitBuyout) && r.unitBuyout >= 0 ? r.unitBuyout : null
  const auctions = Object.keys(active).length && listings.every(r => exactLot(r) !== null) ? sum(listings, exactLot) : null
  const vendor = vendorFacts(c, char, snapshot)
  let unpriced = 0
  const items = []
  for (const item of Object.keys(ctx.bindings || {}).map(Number)) {
    const qty = countOwned(ctx, item, 'unbound')
    if (!qty || vendor[item]?.bop) continue
    const p = quote(book, item)
    const unit = p?.copper ?? vendor[item]?.sell
    if (!(unit > 0)) {
      unpriced++
      continue
    }
    items.push({item, name: name(item), qty, value_copper: copper(unit * qty),
      source: p?.source ?? 'vendor sell', ...(p ? {quote_kind: p.kind, quote_as_of: p.seen ?? p.day ?? null} : {})})
  }
  const inventory = ctx.bindings ? sum(items, x => x.value_copper) : null
  const values = [cash, auctions, inventory].filter(Number.isFinite)
  const total = values.length ? sum(values, n => n) : null
  const goal = snapshot.goals || {}
  const target = goal.gold_target_copper > 0 ? goal.gold_target_copper : null
  const remaining = target != null && total != null ? Math.max(0, target - total) : null
  const week = (ctx.ledger?.entries || []).filter(e => e.t > now - 7 * DAY && e.t <= now)
  const average = week.length ? sum(week, e => e.gold_copper) / 7 : null
  return {
    as_of: latest(cashAt, ctx.saved_at?.bindings, ctx.saved_at?.ledger,
      ...Object.values(active).map(h => iso(h.at))),
    cash_copper: copper(cash), cash_as_of: cashAt, cash_source: cashSource,
    auctions_copper: copper(auctions), auctions_as_of: Object.fromEntries(Object.entries(houses).map(([k, h]) => [k, iso(h.at)])),
    inventory_copper: inventory, inventory_as_of: ctx.saved_at?.bindings ?? null,
    inventory: limit(items.sort((a, b) => b.value_copper - a.value_copper), args),
    unpriced_item_types: unpriced, total_copper: total,
    goal: target == null ? null : {target_copper: target, remaining_copper: remaining,
      percent: total == null ? null : Math.round(1000 * total / target) / 10, deadline: goal.deadline ?? null,
      avg_daily_net_copper: copper(average), eta_days: remaining === 0 ? 0
        : remaining != null && average > 0 && !ctx.ledger.unreadable_archives ? Math.round(remaining / average * 100) / 100 : null,
      ledger_days_with_events: new Set(week.map(e => Math.floor(e.t / DAY))).size},
    notes: 'Estimated subtotal uses known components. Auction values are gross asking prices. Inventory includes only explicitly unbound stacks with a price. ETA divides observed seven-day net by seven.',
  }
}

function runWindow(runs, now) {
  if (!runs) return null
  const times = runs.entries.filter(r => r.counts_toward_window !== false && r.enter > now - HOUR && r.enter <= now)
    .map(r => r.enter).sort((a, b) => a - b)
  const complete = runs.unattributed_until ? runs.unattributed_until <= now : runs.window?.complete !== false
  return {entries: times.length, complete, minutes_until_next_slot: !complete ? null
    : times.length < WINDOW_LIMIT ? 0 : Math.ceil((times.at(-WINDOW_LIMIT) + HOUR - now) / 60)}
}

function income({ctx, now, args, db, zh}) {
  const entries = (ctx.ledger?.entries || []).filter(e => e.t >= now - 30 * DAY && e.t <= now).sort((a, b) => a.t - b.t)
  const ledgerKnown = !!ctx.ledger && (entries.length > 0 || !!ctx.ledger.observed_from) && !ctx.ledger.unreadable_archives
  const byKind = {}
  const byDay = new Map()
  const sessions = []
  for (const e of entries) {
    byKind[e.kind] = (byKind[e.kind] ?? 0) + e.gold_copper
    const day = iso(e.t).slice(0, 10)
    if (!byDay.has(day)) byDay.set(day, {day, net_copper: 0, by_kind: {}})
    const daily = byDay.get(day)
    daily.net_copper += e.gold_copper
    daily.by_kind[e.kind] = (daily.by_kind[e.kind] ?? 0) + e.gold_copper
    if (!sessions.length || e.t - sessions.at(-1).end > 30 * 60) sessions.push({start: e.t, end: e.t, net_copper: 0, entries: 0})
    const session = sessions.at(-1)
    session.end = e.t
    session.net_copper += e.gold_copper
    session.entries++
  }

  const runs = (ctx.runs?.entries || []).filter(r => r.enter >= now - 30 * DAY && r.enter <= now)
    .sort((a, b) => b.enter - a.enter)
  const measured = runs.filter(r => r.leave > r.enter && r.leave <= now)
  const runTotals = new Map()
  for (const e of entries) {
    const r = measured.find(r => e.t >= r.enter && e.t < r.leave)
    if (r) runTotals.set(r, (runTotals.get(r) ?? 0) + e.gold_copper)
  }
  return {
    as_of: latest(ctx.saved_at?.ledger, ctx.saved_at?.runs, ctx.saved_at?.nit, iso(ctx.runs?.owner_observation_at)),
    ledger_as_of: ctx.saved_at?.ledger ?? null, runs_as_of: latest(ctx.saved_at?.runs, ctx.saved_at?.nit, iso(ctx.runs?.owner_observation_at)),
    status: ledgerKnown ? 'known' : 'unknown', net_copper: ledgerKnown ? sum(entries, e => e.gold_copper) : null,
    by_kind: byKind, by_day: limit([...byDay.values()].reverse(), args),
    repair_cost_copper: ledgerKnown ? -(byKind.Repairing ?? 0) - (byKind.VendorRepairs ?? 0) : null,
    taxi_cost_copper: ledgerKnown ? -(byKind.Taxis ?? 0) : null,
    sessions: limit(sessions.reverse(), args).map(s => ({...s, start: iso(s.start), end: iso(s.end)})),
    runs: limit(runs, args).map(r => {
      const duration = r.leave <= now && r.leave > r.enter ? r.leave - r.enter : null
      const covered = ledgerKnown && Number.isFinite(ctx.ledger.observed_from) && ctx.ledger.observed_from <= r.enter
      const net = covered && duration ? (runTotals.get(r) ?? 0) : null
      return {instance: zh ? r.instance : placeName(db, r.instance, r.instanceID, 'instances'), enter: iso(r.enter), leave: iso(r.leave), net_copper: net,
        copper_per_hour: net != null ? copper(net * HOUR / duration) : null}
    }),
    window: runWindow(ctx.runs, now), unreadable_archives: ctx.ledger?.unreadable_archives ?? null,
    notes: 'Sessions use a 30-minute gap between ledger events. Instance rates use observed cash flows during recorded enter and leave times.',
  }
}

function attuneStep(step, ctx, name, zh) {
  const {nameZh, locationZh, ...row} = step
  const item = String(row.type).toLowerCase() === 'item' && row.wowhead
  return {...row, name: (zh && nameZh) || (item && name(item)) || row.name,
    location: (zh && locationZh) || row.location,
    ...(item ? {owned: countOwned(ctx, item)} : {})}
}

function attunementEvidence(a, db, snapshot) {
  const entry = instanceInfo(a.name) ?? instanceInfo(a.nameZh)
  const identifiers = (a.next || []).map(s => s.wowhead)
  const catalog = db?.source === 'QuestieDB (Forever) TOC data'
  const verified = entry?.kind === 'dungeon' && entry.status === 'confirmed' && catalog &&
    (identifiers.some(id => db.quests?.[id] || db.items?.[id]) ||
     a.key_items?.some(id => db.items?.[id] || snapshot.quest_rewards &&
       Object.values(snapshot.quest_rewards).some(row => row.items?.includes(id))))
  return verified ? {...classicOrigin, forever_verified: true, source: entry.source}
    : {...classicOrigin, status: 'unverified_for_forever', why: 'Classic addon progress does not establish Forever requirements or availability.'}
}

function supportedAttune(a) {
  if ([a.name, a.nameZh].some(blockedInstance)) return false
  const raid = instanceInfo(a.name) ?? instanceInfo(a.nameZh)
  return raid?.attunement?.status !== 'not_required'
}

function attunements({ctx, args, name, zh, db, snapshot, now}) {
  const search = term(args.search)
  const list = (ctx.attune || []).filter(a => supportedAttune(a) &&
    [a.name, a.nameZh, a.group, a.id].some(s => term(s).includes(search)))
    .sort((a, b) => (b.group === 'KEYS' || b.group === 'RAIDS') - (a.group === 'KEYS' || a.group === 'RAIDS') ||
      (b.percent > 0 && b.percent < 100) - (a.percent > 0 && a.percent < 100) ||
      (a.percent === 100) - (b.percent === 100) || b.percent - a.percent)
  const raidAccess = foreverRaids.filter(r => !search || [r.name, ...r.aliases].some(n => term(n).includes(search)))
    .map(r => raidSummary(r, now, item => countOwned(ctx, item)))
  return {as_of: latest(ctx.saved_at?.attune, ctx.saved_at?.bindings),
    attune_as_of: ctx.saved_at?.attune ?? null, inventory_as_of: ctx.saved_at?.bindings ?? null,
    status: raidAccess.length || list.length ? 'known' : 'unknown', count: list.length, raid_access: raidAccess,
    attunements: limit(list, args).map(a => {
      const evidence = attunementEvidence(a, db, snapshot)
      return {id: a.id, name: (zh && a.nameZh) || a.name, group: a.group, ...evidence,
        ...(a.group === 'RAIDS' && !evidence.forever_verified ? {addon_percent: a.percent} : {percent: a.percent}),
        next: (a.group === 'RAIDS' ? [] : a.next || []).filter(s => !blockedQuest(s.wowhead, s.name) && !blockedInstance(s.location))
          .slice(0, 4).map(s => ({...attuneStep(s, ctx, name, zh), ...classicOrigin})),
        ...(a.key_items ? {key_items: a.key_items} : {}), ...(a.hidden_in_addon ? {hidden_in_addon: true} : {})}
    }),
    key_items: Object.keys(KEY_NAMES).map(Number).map(item => ({item, name: name(item), owned: countOwned(ctx, item), ...classicOrigin})),
  }
}

function locateZone(db, zone, zh) {
  if (!zone) return null
  if (zh) return db?.zonesZh?.[zone] || zone
  return placeName(db, zone)
}

function npcInfo(snapshot, db, id, zh) {
  const n = db?.npcs?.[id]
  const saved = snapshot.rep_npcs?.[id]
  const place = n?.at?.[0] || saved?.place?.split(' · ')[0] || (saved?.map ? `Map ${saved.map}` : null)
  return {id, name: (zh && (n?.zn || saved?.name)) || n?.n || saved?.name || null,
    zone: locateZone(db, place, zh), x: n?.at?.[1] ?? saved?.x ?? null, y: n?.at?.[2] ?? saved?.y ?? null}
}

const factionSide = value => ({a: 'alliance', ally: 'alliance', h: 'horde'}[term(value)] ?? term(value))

function eligibleReputationQuests({snapshot, char, c, db}) {
  const completed = new Set(char.questieCompleted || [])
  const player = c?.sections?.player?.data
  const level = player?.level ?? char.level
  const faction = factionSide(player?.faction ?? char.faction)
  const inLog = new Set((c?.sections?.quests?.data?.quests || []).map(q => q.id ?? q.questID))
  const questAllowed = questAllowedFor(db, char, c)
  const hints = new Map()
  for (const row of snapshot.rep_quests || []) {
    const side = factionSide(row.side)
    if ((side && side !== 'both' && side !== faction) || (row.level > 0 && !(level >= row.level))) continue
    for (const id of row.ids) {
      const earlier = hints.get(id)
      hints.set(id, earlier ? {...earlier, rep: {...earlier.rep, ...row.rep},
        requirements: earlier.requirements?.length ? earlier.requirements : row.requirements} : row)
    }
  }
  const ids = new Set(hints.keys())
  for (const id of primeQuestIndex(db, false)?.repIds || []) ids.add(id)
  const eligible = new Map()
  for (const id of ids) {
    const info = db?.quests?.[id]
    if (completed.has(id) && !info?.repeatable) continue
    if (info && (!questAllowed(id) || (info.rl > 0 && !(level >= info.rl)) ||
        (info.maxl > 0 && !(level <= info.maxl)))) continue
    const hint = hints.get(id)
    const rep = {...Object.fromEntries(info?.rp || []), ...hint?.rep}
    eligible.set(id, {info, rep, hint, inLog: inLog.has(id)})
  }
  return eligible
}

function reputationPlan(view, eligible = eligibleReputationQuests(view)) {
  const {snapshot, ctx, c, args, db, name, book, zh} = view
  const savedAt = ctx.saved_at?.reputation
  const live = c?.sections?.rep
  const liveAt = iso(live?.eventTime)
  const saved = (ctx.reputation || []).map(f => [f, savedAt])
  const factions = new Map(saved.map(pair => [pair[0].id ?? pair[0].name, pair]))
  for (const f of live?.data?.factions || []) {
    const id = f.id || Number(Object.keys(snapshot.factions || {}).find(k => snapshot.factions[k] === f.name ||
      snapshot.factions_en?.[k] === f.name)) || null
    if (!factions.has(id ?? f.name) || (liveAt || '') >= (savedAt || '')) factions.set(id ?? f.name, [{...f, id}, liveAt])
  }
  const rows = []
  for (const [f, at] of factions.values()) {
    const displayFaction = zh ? snapshot.factions?.[f.id] || f.name : factionName(snapshot, db, f.id, f.name)
    if (args.faction && ![displayFaction, f.name, snapshot.factions?.[f.id], snapshot.factions_en?.[f.id], f.id]
      .some(v => term(v).includes(term(args.faction)))) continue
    const toNext = f.standing === 8 || !Number.isFinite(f.max) || f.max <= f.min ? null
      : Math.max(0, f.max - f.value)
    const matches = [...eligible].filter(([, q]) => {
      const reward = q.rep[f.id]
      if (args.repeatable_only && !q.info?.repeatable) return false
      return reward == null ? q.hint?.faction === f.id : reward > 0
    })
    matches.sort(([, a], [, b]) => Number(b.inLog) - Number(a.inLog) ||
      (b.rep[f.id] ?? 0) - (a.rep[f.id] ?? 0))
    const quests = matches.slice(0, 5).map(([quest, {info, rep, hint, inLog}]) => {
      const turnIn = (info?.f?.npc || hint?.finish || []).slice(0, 3).map(id => npcInfo(snapshot, db, id, zh))
      const requirements = (hint?.requirements || []).map(r => ({
        item: r.item, name: name(r.item) || r.nameZh, qty: r.qty, owned: countOwned(ctx, r.item),
        ah_unit_copper: quote(book, r.item)?.copper ?? null,
      }))
      const ready = requirements.length > 0 && requirements.every(r => r.owned != null && r.owned >= r.qty)
      return {quest, name: (zh && info?.zn) || info?.n || null, rep_per_turn_in: rep[f.id] ?? null, rep,
        zone: turnIn.find(n => n.zone)?.zone || locateZone(db, info?.z, zh), turn_in: turnIn,
        start_npc_ids: (info?.s?.npc || hint?.start || []).slice(0, 3), requirements: requirements.slice(0, 5),
        ...(requirements.length > 5 ? {requirementsTotal: requirements.length} : {}),
        ...(inLog ? {in_log: true} : {}), ...(info?.repeatable ? {repeatable: true} : {}),
        ...(ready ? {materials_owned: true} : {})}
    })
    const standing = (zh ? STANDINGS_ZH[f.standing - 1] : englishStanding(f.standing)) ?? f.label ?? f.standing
    rows.push({id: f.id, faction: displayFaction, standing, to_next: toNext, as_of: at ?? null, quests})
  }
  rows.sort((a, b) => b.quests.length - a.quests.length || a.faction.localeCompare(b.faction))
  const gate = !rows.length && args.faction && raidGateFor(args.faction)
  const pending = gate && gateBeforeOpen(gate.raid, gate.gate, view.now)
  if (pending) return {as_of: latest(savedAt, liveAt, ctx.saved_at?.bindings), status: 'not_yet_available',
    faction: gate.gate.faction, raid: gate.raid.name, available_from: pending.available_from,
    reason: pending.why, count: 0, factions: []}
  return {as_of: latest(savedAt, liveAt, ctx.saved_at?.bindings), status: rows.length ? 'known' : 'unknown',
    count: rows.length, factions: limit(rows, args), collapsed_groups: live?.data?.collapsed?.slice(0, 12) || []}
}

const categoryOrder = ['gold', 'gear', 'rep', 'attunement']

function questRewardItems(snapshot, quest, name) {
  const reward = snapshot.quest_rewards?.[quest]
  return (reward?.items || []).slice(0, 6).map((item, i) => ({
    item, name: name(item), choice: i < reward.choice_count,
  }))
}

function nextSteps(view) {
  const {snapshot, ctx, char, live, c, now, args, db, gear, name, zh} = view
  const candidates = []
  const current = c?.sections?.quests
  const done = new Set(char.questieCompleted || [])
  const eligible = eligibleReputationQuests(view)
  const plan = reputationPlan({...view, args: {lang: args.lang, limit: 25}}, eligible)
  const repByQuest = new Map(plan.factions.flatMap(f => f.quests.map(q => [q.quest, q])))
  const readyQuests = (current?.data?.quests || []).filter(q => {
    const id = q.id ?? q.questID
    return !blockedQuest(id, q.title) && !blockedInstance(q.zone) &&
      (q.complete || q.readyForTurnIn) && !q.failed && (!done.has(id) || db?.quests?.[id]?.repeatable)
  })
  const readyIds = new Set(readyQuests.map(q => q.id ?? q.questID))
  const rewardQuests = new Map()
  for (const quest of readyIds) {
    const followUp = db?.quests?.[quest]?.nx
    for (const item of snapshot.quest_rewards?.[followUp]?.items || []) {
      if (!rewardQuests.has(item)) rewardQuests.set(item, [])
      rewardQuests.get(item).push(followUp)
    }
  }
  const upgrades = gearUpgrades(gear, db, snapshot, live,
    {id: char.id, lang: args.lang, maxRequiredLevel: c?.sections?.player?.data?.level ?? char.level, perSlot: 2},
    now, char.id, rewardQuests)
  const gearOptions = (upgrades.slots || []).flatMap(slot => slot.upgrades || [])
  const gearByItem = new Map(gearOptions.map(u => [u.item, u]))
  for (const q of readyQuests) {
    const id = q.id ?? q.questID
    const info = db?.quests?.[id]
    const items = questRewardItems(snapshot, id, name)
    const rep = repByQuest.get(id)
    const rewards = {...Object.fromEntries(info?.rp || []), ...eligible.get(id)?.rep}
    const gold = copper(q.rewardMoney ?? q.gold_copper)
    const followUp = db?.quests?.[info?.nx]
    const followUpItems = questRewardItems(snapshot, info?.nx, name).map(item => {
      const upgrade = gearByItem.get(item.item)
      if (!upgrade) return item
      return {...item, item_level_gain: upgrade.gain, bis: upgrade.bis,
        ...(upgrade.current_unknown ? {current_unknown: true} : {})}
    })
    const values = [...(gold > 0 ? ['gold'] : []), ...(items.length || followUpItems.length ? ['gear'] : []),
      ...(Object.values(rewards).some(n => n > 0) ? ['rep'] : [])]
    candidates.push({kind: 'turn_in', quest: id, name: zh ? info?.zn || info?.n || q.title : englishQuest(db, id, q.title),
      where: rep?.zone || locateZone(db, db?.npcs?.[info?.f?.npc?.[0]]?.at?.[0] || info?.z || q.zone, zh),
      categories: values.length ? values : ['unknown'], rankValue: gold ?? 0,
      unlockGain: Math.max(...followUpItems.map(item => item.item_level_gain ?? -Infinity)),
      unlockBis: Math.min(...followUpItems.flatMap(item => Object.values(item.bis || {}))),
      value: {gold_copper: gold, items, rep: Object.keys(rewards).length ? rewards : null},
      ...(info?.nx ? {unlocks: {quest: info.nx, name: (zh && followUp?.zn) || followUp?.n || null,
        objective: ((zh && followUp?.zo) || followUp?.o || '').slice(0, 160) || null,
        rewards: followUpItems}} : {})})
  }
  for (const q of repByQuest.values()) {
    if (readyIds.has(q.quest)) continue
    candidates.push({kind: 'reputation', quest: q.quest, name: q.name, where: q.zone, categories: ['rep'],
      rankValue: q.rep_per_turn_in ?? 0, ready: q.materials_owned,
      value: {rep: q.rep, requirements: q.requirements}})
  }
  for (const a of (ctx.attune || []).filter(a => supportedAttune(a) && attunementEvidence(a, db, snapshot).forever_verified))
    for (const raw of a.next.slice(0, 2)) {
    const s = attuneStep(raw, ctx, name, zh)
    if (blockedQuest(s.wowhead, s.name) || blockedInstance(s.location) ||
        (['Quest', 'Turn In'].includes(s.type) && readyIds.has(s.wowhead))) continue
    candidates.push({kind: 'attunement', name: s.name, where: s.location, categories: ['attunement'],
      rankValue: a.percent, value: {attunement: (zh && a.nameZh) || a.name, percent: a.percent,
        type: s.type, wowhead: s.wowhead, ...(s.cost_copper != null ? {cost_copper: s.cost_copper} : {}),
        ...(a.hidden_in_addon ? {hidden_in_addon: true} : {}), ...(s.owned != null ? {item: {item: s.wowhead, name: s.name, owned: s.owned}} : {})}})
  }

  for (const u of gearOptions) {
    if (readyIds.has(u.quest)) continue
    const q = u.chain?.next
    const source = zh ? u.source?.split(/[·：:]/, 1)[0]
      : u.source?.includes('|') ? u.source.split('|').at(-1).trim() : u.source?.split(/[·：:]/, 1)[0]
    const zone = q?.pickUpFrom?.[0]?.zone || q?.turnInTo?.[0]?.zone || db?.quests?.[u.quest]?.z ||
      (u.sourceKind === 'drop' ? source : null)
    candidates.push({kind: 'gear', name: name(u.item) || u.name, where: locateZone(db, zone, zh), categories: ['gear'],
      rankValue: u.gain ?? -Infinity, value: {item: {item: u.item, name: name(u.item) || u.name, item_level_gain: u.gain,
        ...(u.current_unknown ? {current_unknown: true} : {})}, source: u.source, ...(u.src ? {src: u.src} : {})}})
  }

  const goals = snapshot.goals || {}
  const priorities = [...new Set([...(Array.isArray(goals.priorities) ? goals.priorities : []).filter(p => categoryOrder.includes(p)), ...categoryOrder, 'unknown'])]
  const priority = x => Math.min(...x.categories.map(category => priorities.indexOf(category)))
  const compareUnlocks = (a, b) => {
    if (a.kind !== 'turn_in' || b.kind !== 'turn_in' || priorities[priority(a)] !== 'gear') return 0
    return Number.isFinite(b.unlockGain) - Number.isFinite(a.unlockGain) ||
      a.unlockBis - b.unlockBis || b.unlockGain - a.unlockGain
  }
  candidates.sort((a, b) => priority(a) - priority(b) || (b.kind === 'turn_in') - (a.kind === 'turn_in') ||
    Boolean(b.ready) - Boolean(a.ready) || compareUnlocks(a, b) || b.rankValue - a.rankValue)
  const count = pageSize(args)
  const firstOfEachKind = new Map()
  for (const entry of candidates) if (!firstOfEachKind.has(entry.kind)) firstOfEachKind.set(entry.kind, entry)
  const selected = new Set([...firstOfEachKind.values()].slice(0, count))
  for (const entry of candidates) {
    if (selected.size >= count) break
    selected.add(entry)
  }
  const groups = new Map()
  const ranked = candidates.filter(entry => selected.has(entry))
  for (const [i, {where, categories, rankValue, ready, unlockGain, unlockBis, ...item}] of ranked.entries()) {
    const zone = where || null
    if (!groups.has(zone)) groups.set(zone, {where: zone, steps: []})
    groups.get(zone).steps.push({rank: i + 1, ...item, priority: priorities[priority({categories})]})
  }
  return {as_of: latest(iso(current?.eventTime), plan.as_of, ctx.saved_at?.attune, upgrades.sources?.equipment?.at),
    priorities, count: candidates.length, groups: [...groups.values()],
    ranking: 'Goal order, then ready quest turn-ins, owned requirements, and recorded value. Gear turn-ins consider unlocked upgrades. Includes the highest-ranked step of each available kind when the limit allows.'}
}

export function contextQuery(snapshot, live, toolName, args = {}, now = Date.now() / 1000, db = null, gear = null) {
  const char = snapshot?.characters?.find(c => c.context && (!args.id || args.id === c.id))
  const id = char?.id ?? args.id ?? (['income', 'net_worth'].includes(toolName) ? live?.currentCharacter : undefined)
  const c = live?.characters?.[id]
  const currencies = toolName === 'net_worth' ? characterCurrencies(c) : undefined
  const balances = currencies ? {currencies} : {}
  const pending = toolName === 'income' ? {pendingSales: pendingAuctionSales(c, snapshot,
    char ?? snapshot?.characters?.find(saved => saved.id === id), args, now, db)} : {}
  const feed = feedStatus(live, c, now)
  if (!char && toolName === 'attunements') {
    return {character: args.id ?? null, feed, ...attunements({ctx: {}, args, name: () => null, db, snapshot: snapshot ?? {}, now})}
  }
  if (!char && toolName === 'net_worth' && id === (snapshot?.characters?.[0]?.id ?? live?.currentCharacter)) {
    const saved = snapshot?.characters?.find(row => row.id === id)
    const [cash, at, source] = characterCashObservation(snapshot, saved, c)
    if (cash !== null) return {character: id, status: 'known', feed, as_of: at, cash_copper: cash,
      cash_as_of: at, cash_source: source, ...balances,
      reason: 'Inventory and auction wealth need an owner character context snapshot.'}
  }
  if (!char) return {character: id ?? null, status: 'unknown', feed, as_of: null, ...balances, ...pending,
    reason: 'This tool needs an owner character context snapshot.'}
  const view = {snapshot, ctx: char.context, char, live, c, args, now, db, gear, zh: args.lang !== 'en',
    name: makeNames(snapshot, char, c, args, db, gear), book: {}}
  if (['net_worth', 'reputation_plan', 'next_steps'].includes(toolName)) {
    const wanted = toolName === 'net_worth' ? Object.keys(char.context.bindings || {})
      : (snapshot.rep_quests || []).flatMap(r => (r.requirements || []).map(p => p.item))
    view.book = priceBook(c, snapshot, char, now, 'faction', wanted)
  }
  const run = {net_worth: netWorth, income, attunements, reputation_plan: reputationPlan, next_steps: nextSteps}[toolName]
  if (!run) throw Error('Unknown context tool')
  return {character: char.id, feed, ...run(view), ...balances, ...pending}
}
