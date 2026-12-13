import {blockedQuest, blockedInstance, classicOrigin, unavailableInstance} from './forever-content.mjs'
// quest_chain: where the character stands in a quest chain, using QuestieDB data decoded locally
// (questdb.py), the Questie completed-quest history (snapshot) and the live quest log (ForeverLink).

const RACE_BIT = {Human: 1, Orc: 2, Dwarf: 3, NightElf: 4, Scourge: 5, Undead: 5, Tauren: 6, Gnome: 7, Troll: 8}
const CLASS_BIT = {WARRIOR: 1, PALADIN: 2, HUNTER: 3, ROGUE: 4, PRIEST: 5, SHAMAN: 7, MAGE: 8, WARLOCK: 9, DRUID: 11}
const MAX_STEPS = 40

// Common names players use for attunement chains, mapped to the chain's last quest per faction.
const ALIASES = [
  {words: ['onyxia', 'ony', 'drakefire', '黑龙', '奥妮克希亚', '龙火护符'], Alliance: 6502, Horde: 6602},
  {words: ['ubrs', 'upper blackrock', 'seal of ascension', '黑上', '黑石塔上层', '晋升印章'], Alliance: 4742, Horde: 4742},
  {words: ['scholomance', 'scholo', '通灵学院', '通灵', '骷髅钥匙'], Alliance: 5505, Horde: 5511},
]

// Places where the map coordinates are right but the NPC is not reachable by walking there.
// Keyed by NPC id; add entries as they come up in play.
const ACCESS_NOTES = {
  10929: {zh: '在麦索瑞尔山顶，和山下洞穴坐标相同：进麦索瑞尔洞穴走到最深处，踩地上发光的符文传送上去。',
    en: 'On top of Mazthoril, above the cave at the same coordinates: walk to the back of the Mazthoril cave and step on the glowing rune to teleport up.'},
}
// Prerequisites QuestieDB leaves out, confirmed in game. "Return to Jereman" was not offered at
// level 59 before meeting Jereman, who is first reached in the Mount Hyjal story at "Heading Up the Mountain".
const PREREQ_FIXES = {99670: {p1: [96931], zh: '前置是手动补的：Questie 数据里没有登记，游戏里没见过杰雷曼时接不到。', en: 'Prerequisite added by hand: QuestieDB lists none, but the quest is not offered before meeting Jereman.'}}
// Weeklies where the giver offers only one quest of the set each week. Which one is known only from
// a dialog (or the quest log) seen since the last weekly reset; the others are not offered that week.
// Sources: warcraft.wiki.gg/wiki/In_Demand_-_Plague_Records (quest 96087, removed from the log at weekly
// reset) and wowhandbook.com/news/wow-forever-weekly-in-demand-quest (Pix offers one of the four).
const IN_DEMAND = {name: 'Pix Xizzix In Demand', npc: 227853, quests: [
  {id: 96075, n: 'In Demand - Blackrock Legal Records', zn: '紧俏货——黑石山法律卷宗'},
  {id: 96076, n: 'In Demand - Ancient Elven Curiosities', zn: '紧俏货——远古精灵奇珍'},
  {id: 96087, n: 'In Demand - Plague Records', o: "Acquire Headmaster's Records from Darkmaster Gandling, Grain Shipment Orders from Baron Rivendare, and Dathrohan's Correspondence from Grand Crusader Saidan Dathrohan, and bring them to Pix Xizzix in Booty Bay."},
  {id: 96088, n: 'In Demand - Titan Relics', zn: '紧俏货——泰坦圣物'},
]}
export const ROTATING_WEEKLIES = [IN_DEMAND]
const rotationOf = q => ROTATING_WEEKLIES.find(set => set.quests.some(x => x.id === Number(q)))

// Weekly reset in UTC: US Tuesday 15:00, EU Wednesday 04:00. The game's own next-reset time
// (C_DateAndTime.GetSecondsUntilWeeklyReset, sent with NPC offers) wins when present.
const WEEK = 7 * 86400
const WEEKLY_RESET = {US: {day: 2, hour: 15}, EU: {day: 3, hour: 4}}
export function lastWeeklyReset(now, region = 'US', nextReset = null) {
  if (Number.isFinite(nextReset) && nextReset > 0) {
    let t = nextReset
    while (t > now) t -= WEEK
    while (t + WEEK <= now) t += WEEK
    return t
  }
  const rule = WEEKLY_RESET[String(region).toUpperCase() === 'EU' ? 'EU' : 'US']
  const d = new Date(now * 1000)
  const midnight = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) / 1000
  let t = midnight - ((d.getUTCDay() - rule.day + 7) % 7) * 86400 + rule.hour * 3600
  if (t > now) t -= WEEK
  return t
}

const withFixes = quests => {
  const out = {...quests}
  for (const [q, fix] of Object.entries(PREREQ_FIXES)) if (out[q]) out[q] = {...out[q], p1: fix.p1}
  // Rotation members QuestieDB does not list yet (96087).
  for (const set of ROTATING_WEEKLIES) for (const x of set.quests) out[x.id] ??= {n: x.n, ...(x.zn ? {zn: x.zn} : {}),
    ...(x.o ? {o: x.o} : {}), l: 60, rl: 60, z: 'Stranglethorn Vale', s: {npc: [set.npc]}, f: {npc: [set.npc]}}
  return out
}
const questIndexes = new WeakMap()
export function primeQuestIndex(db, cache = true) {
  if (!db?.quests) return null
  if (questIndexes.has(db)) return questIndexes.get(db)
  const quests = withFixes(db.quests), followers = new Map(), exactNames = new Map(), repIds = []
  for (const [id, q] of Object.entries(quests)) {
    if (q.rp?.length) repIds.push(Number(id))
    for (const parent of [...(q.p1 || []), ...(q.pg || [])]) {
      if (!followers.has(parent)) followers.set(parent, new Set())
      followers.get(parent).add(Number(id))
    }
    for (const name of new Set([q.n, q.zn].filter(Boolean).map(n => n.toLowerCase()))) {
      if (!exactNames.has(name)) exactNames.set(name, [])
      exactNames.get(name).push(Number(id))
    }
  }
  const index = {quests, followers, exactNames, repIds}
  if (cache) questIndexes.set(db, index)
  return index
}

const DIRS = {zh: ['东', '东南', '南', '西南', '西', '西北', '北', '东北'], en: ['east', 'southeast', 'south', 'southwest', 'west', 'northwest', 'north', 'northeast']}

// Straight-line distance in map units (percent of the zone map) and compass direction from the player.
function bearing(pos, zone, x, y, L) {
  if (!pos || pos.x == null || x == null || x < 0) return {}
  const here = [pos.map, pos.zone].filter(Boolean)
  if (!zone || !(here.includes(zone) || here.includes(L.zone(zone)))) return {}
  const dx = x - pos.x, dy = y - pos.y
  const d = Math.round(Math.hypot(dx, dy) * 10) / 10
  if (d < 0.5) return {distance: d, direction: L.zh ? '就在你所在位置' : 'where you are'}
  const i = (Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + 8) % 8 // map y grows southward
  return {distance: d, direction: DIRS[L.zh ? 'zh' : 'en'][i]}
}

export const questTools = [{
  name: 'quest_chain',
  title: 'Quest chain progress',
  description: 'Find the giver and turn-in for a quest, or show progress through a quest chain or attunement. Pass a quest name (English or Chinese) from any step, a quest ID, or ubrs. Returns steps for this character\'s race and class with their status and observed locations. For rotating weeklies (Pix Xizzix In Demand), weeklyRotation says which one is offered this week; suggest only offered_this_week.',
  inputSchema: {type: 'object', properties: {
    id: {type: 'string', description: 'Character id from summary. Omit for the character currently or last played.'},
    quest: {type: 'string', description: 'Quest name in English or Chinese (part is fine), quest ID, or ubrs.'},
    lang: {type: 'string', enum: ['zh', 'en'], description: 'Name language. Defaults to English. zh gives Chinese names where available.'},
  }, required: ['quest'], additionalProperties: false},
  annotations: {readOnlyHint: true, destructiveHint: false, openWorldHint: false},
}]
export const questToolNames = new Set(questTools.map(t => t.name))

const bit = n => (n ? 2 ** (n - 1) : 0)
const has = (mask, b) => !mask || (!!b && Math.floor(mask / b) % 2 === 1)

// Predicate: can this character take quest q at all (race and class masks)?
export function questAllowedFor(db, snapChar, liveChar) {
  const me = who(snapChar, liveChar)
  return q => {
    const d = db?.quests?.[q]
    return !!d && !blockedQuest(q, d.n) && !blockedInstance(d.zn) && !blockedInstance(d.z) &&
      has(d.r, me.raceBit) && has(d.c, me.classBit)
  }
}

function who(snapChar, liveChar) {
  const p = liveChar?.sections?.player?.data
  return {
    level: p?.level ?? snapChar?.level ?? null,
    raceBit: bit(RACE_BIT[String(p?.race ?? snapChar?.race ?? '').replace(/\s/g, '')]),
    classBit: bit(CLASS_BIT[p?.class ?? snapChar?.job]),
    faction: p?.faction ?? snapChar?.faction ?? null,
  }
}

function place(db, ref, L) {
  if (!ref) return null
  const out = []
  for (const n of ref.npc || []) {
    const e = db.npcs?.[n]
    const note = ACCESS_NOTES[n]?.[L.zh ? 'zh' : 'en']
    if (e) out.push({npc: L.name(e), ...(e.t && !L.zh ? {title: e.t} : {}), zone: L.zone(e.at?.[0]), x: e.at?.[1] ?? null, y: e.at?.[2] ?? null,
      ...bearing(L.pos, e.at?.[0], e.at?.[1], e.at?.[2], L), ...(note ? {access: note} : {})})
  }
  for (const o of ref.obj || []) {
    const e = db.objects?.[o]
    if (e) out.push({object: L.name(e), zone: L.zone(e.at?.[0]), x: e.at?.[1] ?? null, y: e.at?.[2] ?? null})
  }
  for (const i of ref.item || []) {
    const e = db.items?.[i]
    if (e) out.push({item: L.name(e), droppedBy: (e.d || []).map(n => db.npcs?.[n]).filter(Boolean).map(x => ({npc: L.name(x), zone: L.zone(x.at?.[0])}))})
  }
  return out.slice(0, 4)
}

const questDbHelp = 'Update to the latest ForeverLink helper (0.4.27 or later) and restart it. With Questie for Forever installed, the helper uploads QuestieDB on its next sync.'
const logState = q => q.failed ? 'failed' : q.complete || q.readyForTurnIn ? 'ready_to_turn_in' : 'in_log'
const logProgress = q => ({...(q.objectiveSummary ? {objectiveSummary: q.objectiveSummary} : {}),
  progress: (q.objectives || []).map(o => ({text: o.objectiveText, done: o.done, have: o.have, need: o.need}))})

export function questChain(db, snapshot, live, args, now = Date.now() / 1000, defaultId = null) {
  const excluded = blockedQuest(args.quest, args.quest)
  if (excluded) return unavailableInstance(excluded)
  const id = args.id || defaultId
  const snapChar = snapshot?.characters?.find(x => x.id === id) || null
  const liveChar = live?.characters?.[id] || null
  const logSec = liveChar?.sections?.quests
  const inLog = new Map((logSec?.data?.quests || []).map(q => [q.id, q]))
  const term = String(args.quest || '').trim().toLowerCase()
  const numeric = /^\d+$/.test(term) ? Number(term) : null
  const hasQuestDb = Object.keys(db?.quests ?? {}).length > 0
  const active = [...inLog.values()].filter(q => !blockedQuest(q.id, q.title) && !blockedInstance(q.zone))
  const exact = numeric ? inLog.get(numeric) : active.find(q => q.title?.toLowerCase() === term)
  const partial = !hasQuestDb && !numeric && term && !exact ? active.filter(q => q.title?.toLowerCase().includes(term)) : []
  const logged = exact ?? (partial.length === 1 ? partial[0] : null)
  if (!logged && !hasQuestDb) {
    const reason = 'QuestieDB chain data is unavailable. ' + (partial.length > 1
      ? 'Several quests in the live log match. Pick an exact title or quest ID. '
      : 'Use an exact title or quest ID from the live log. For the full log, call journal with view quests. ')
    return {character: id, status: 'unknown', reason: reason + questDbHelp,
      ...(logSec ? {sources: {questLog: {from: 'ForeverLink live quest log', eventTime: logSec.eventTime
        ? new Date(logSec.eventTime * 1000).toISOString() : null}}, activeQuests: (partial.length ? partial : active).slice(0, 5)
        .map(q => ({quest: q.id, name: q.title, state: logState(q), ...logProgress(q)}))} : {})}
  }
  const index = hasQuestDb ? primeQuestIndex(db, false) : null
  const {quests, followers: next, exactNames} = index ?? {quests: {}, followers: new Map(), exactNames: new Map()}
  const logOnly = logged && !quests[logged.id]
  const Q = logOnly ? {...quests, [logged.id]: {n: logged.title, l: logged.level, z: logged.zone}} : quests
  const me = who(snapChar, liveChar)
  const allowed = (q, observed = false) => q && ![q.n, q.zn, q.z].some(blockedInstance) &&
    (observed || (has(q.r, me.raceBit) && has(q.c, me.classBit)))
  const useZh = args.lang !== 'en'
  const posSec = liveChar?.sections?.pos
  const L = {zh: useZh, pos: posSec?.data || null, name: e => (useZh && e?.zn) || e?.n || null, zone: z => (z ? (useZh && db?.zonesZh?.[z]) || z : null),
    objective: q => (useZh && q.zo) || q.o}

  // Find the target quest.
  let target = numeric ?? logged?.id
  if (!target) {
    const alias = ALIASES.find(a => a.words.some(w => term.includes(w)))
    if (alias && me.faction && Q[alias[me.faction]]) target = alias[me.faction]
  }
  let candidates = []
  if (!target) {
    const hit = q => q.n?.toLowerCase().includes(term) || (q.zn && q.zn.includes(term))
    const exact = q => q.n?.toLowerCase() === term || q.zn === term
    candidates = (exactNames.get(term) || []).filter(q => allowed(Q[q]))
    if (!candidates.length) for (const [qid, q] of Object.entries(Q)) if (allowed(q) && hit(q)) candidates.push(Number(qid))
    candidates.sort((a, b) => exact(Q[b]) - exact(Q[a]) || (Q[a].l || 0) - (Q[b].l || 0))
    target = candidates[0] ?? null
  }
  const targetExcluded = blockedQuest(target, Q[target]?.n) ?? blockedInstance(Q[target]?.zn) ?? blockedInstance(Q[target]?.z)
  if (targetExcluded) return unavailableInstance(targetExcluded)
  if (!target || !Q[target]) return {character: id, status: 'not_found', reason: 'No quest for this character matched. Use the English quest name.'}

  const doneIds = new Set(snapChar?.questieCompleted || [])
  const completionObserved = Array.isArray(snapChar?.questieCompleted)
  const isDone = q => doneIds.has(q)

  const chain = new Set()
  const back = [target]
  while (back.length && chain.size < MAX_STEPS) {
    const q = back.pop()
    if (chain.has(q) || !allowed(Q[q], inLog.has(q))) continue
    chain.add(q)
    // p1 lists alternatives (any one unlocks the quest): follow the one already done, else the first.
    const alts = (Q[q].p1 || []).filter(p => allowed(Q[p]))
    back.push(...(Q[q].pg || []), ...(alts.filter(isDone).slice(0, 1).length ? alts.filter(isDone).slice(0, 1) : alts.slice(0, 1)))
  }
  const fwd = [target]
  while (fwd.length && chain.size < MAX_STEPS) {
    const q = fwd.shift()
    for (const n of [...(next.get(q) || []), ...(Q[q]?.nx ? [Q[q].nx] : [])]) {
      if (chain.size >= MAX_STEPS) break
      if (!chain.has(n) && allowed(Q[n])) { chain.add(n); fwd.push(n) }
    }
  }

  // Order prerequisites first, then by level.
  const order = []
  const seen = new Set()
  const visit = q => {
    if (seen.has(q)) return
    seen.add(q)
    for (const p of [...(Q[q].pg || []), ...(Q[q].p1 || [])]) if (chain.has(p)) visit(p)
    order.push(q)
  }
  ;[...chain].sort((a, b) => (Q[a].l || 0) - (Q[b].l || 0) || a - b).forEach(visit)

  // Character state.
  // A quest in the log proves its prerequisites were turned in, even before Questie's saved history catches up.
  const inferred = new Set()
  const prove = q => {
    const d = Q[q]
    if (!d) return
    const alts = (d.p1 || []).filter(p => allowed(Q[p]))
    for (const p of [...(d.pg || []), ...(alts.length === 1 ? alts : [])]) {
      if (!doneIds.has(p)) { doneIds.add(p); inferred.add(p); prove(p) }
    }
  }
  for (const q of inLog.keys()) prove(q)
  const prereqOk = q => (!Q[q].p1?.length || Q[q].p1.some(isDone)) && (Q[q].pg || []).every(isDone)
  // What quest givers actually offered when the player opened their dialog (ForeverLink "offers").
  const offerSec = liveChar?.sections?.offers
  const offers = new Map((offerSec?.data?.npcs || []).map(o => [o.npc, o]))
  const when = t => (t ? new Date(t * 1000).toISOString() : null)
  const offerCheck = (q, d) => {
    const givers = d.s?.npc || []
    const seen = givers.map(n => offers.get(n)).filter(Boolean)
    const hit = seen.find(o => (o.q || []).includes(q))
    if (hit) return {offered: true, at: when(hit.t), npc: hit.npc}
    // Not offered only counts when every giver showed its full list at the current level, and the
    // quest is not low enough to be hidden as trivial.
    const full = givers.length && givers.every(n => offers.get(n)?.full)
    if (!full || (me.level !== null && d.l && d.l < me.level - 5)) return null
    const o = offers.get(givers[0])
    const current = me.level !== null && seen.every(g => g.lvl === me.level && g.t > 0 && g.t <= now && now - g.t <= 7 * 86400)
    return {offered: false, current, level: o.lvl, at: when(o.t), npc: givers[0]}
  }
  const offerNote = (seen, d) => {
    const who = L.name(db?.npcs?.[seen.npc]) || seen.npc
    if (seen.offered) return L.zh ? `${who}在对话里提供了这个任务（${seen.at}），以游戏为准。` : `${who} offered this quest in game (${seen.at}); the game wins over quest data.`
    if (seen.current) return L.zh ? `你 ${seen.level} 级时和${who}对话，没有提供这个任务（${seen.at}）。可能缺前置任务，或等级要求比数据写的高。` : `${who} did not offer this quest when you talked at level ${seen.level} (${seen.at}). A prerequisite or level gate is probably missing from the quest data.`
    return L.zh ? `你 ${seen.level} 级时${who}没有提供这个任务，现在等级更高了，可以再去试试。` : `${who} did not offer it at level ${seen.level}; you have levelled since, so try again.`
  }
  // Rotating weeklies: only a dialog or quest log seen since the last weekly reset says which one is offered.
  const nextReset = offerSec?.data?.nextWeeklyReset
  const resetAt = lastWeeklyReset(now, snapshot?.region ?? 'US', nextReset)
  const logThisWeek = (logSec?.eventTime ?? 0) >= resetAt
  const weekly = set => {
    const rec = offers.get(set.npc)
    // since: when the record's merged list began (a detail window adds to an earlier list).
    const fresh = Boolean(rec && (rec.since ?? rec.t) >= resetAt && rec.t <= now)
    const ids = set.quests.map(x => x.id)
    const offered = [...new Set([...(fresh ? ids.filter(q => (rec.q || []).includes(q)) : []),
      ...(logThisWeek ? ids.filter(q => inLog.has(q)) : [])])]
    return {offered, known: offered.length > 0, dialogAt: rec?.t ?? null, fresh}
  }
  const weeklyNote = (set, w, q) => {
    const who = L.name(db?.npcs?.[set.npc]) || 'Pix Xizzix'
    const names = w.offered.map(x => L.name(Q[x]) || x).join(L.zh ? '、' : ', ')
    if (w.offered.includes(q)) return L.zh ? `${who}本周提供的是这个任务（本周重置 ${when(resetAt)} 之后的记录）。` : `${who} offers this one this week (seen since the weekly reset at ${when(resetAt)}).`
    if (w.known) return L.zh ? `${who}每周只提供四个紧俏货任务中的一个，本周是${names}。这个本周没有提供。` : `${who} offers one of the four In Demand quests each week; this week it is ${names}. This one is not offered this week.`
    return L.zh ? `${who}每周只提供四个紧俏货任务中的一个。本周重置（${when(resetAt)}）后还没有和${who}的对话记录，不知道本周是哪个；去和${who}对话确认。`
      : `${who} offers one of the four In Demand quests each week. No dialog with ${who} has been recorded since the weekly reset (${when(resetAt)}), so this week's quest is unknown; talk to ${who} to check.`
  }
  const steps = order.map(q => {
    const d = Q[q]
    let state
    if (logOnly && q === target) state = logState(logged)
    else if (isDone(q)) state = 'done'
    else if ((d.ex || []).some(isDone)) state = 'skipped_other_branch'
    else if (inLog.has(q)) state = inLog.get(q).complete || inLog.get(q).readyForTurnIn ? 'ready_to_turn_in' : 'in_log'
    else if (!completionObserved) state = 'unknown'
    else if (!prereqOk(q)) state = 'locked'
    else if (me.level !== null && d.rl && me.level < d.rl) state = 'needs_level'
    else state = 'available'
    let note = PREREQ_FIXES[q]?.[L.zh ? 'zh' : 'en'] || null
    if (['available', 'locked', 'needs_level', 'unknown'].includes(state)) {
      const seen = offerCheck(q, d)
      if (seen?.offered) { state = 'available'; note = offerNote(seen, d) }
      else if (seen && state === 'available') { if (seen.current) state = 'not_offered'; note = offerNote(seen, d) }
    }
    const set = rotationOf(q)
    if (set && !['in_log', 'ready_to_turn_in', 'locked', 'needs_level', 'skipped_other_branch'].includes(state)) {
      const w = weekly(set)
      state = w.offered.includes(q) ? 'available' : w.known ? 'not_offered_this_week' : 'offer_unknown'
      note = weeklyNote(set, w, q)
    }
    const locations = order.length === 1 || (q === target && inLog.has(q))
      ? {pickUpFrom: place(db, d.s, L), turnInTo: place(db, d.f, L)} : {}
    const zone = L.zone(d.z) ?? locations.turnInTo?.[0]?.zone ?? locations.pickUpFrom?.[0]?.zone ?? null
    return {...(logOnly && q === target ? {origin: 'live-game', ...logProgress(logged)} : classicOrigin), quest: q, name: L.name(d), level: d.l, minLevel: d.rl, zone, state, ...locations,
      ...(inferred.has(q) ? {inferredFrom: 'later step in quest log'} : {}),
      ...(note ? {note} : {})}
  })
  const focus = steps.filter(s => ['ready_to_turn_in', 'in_log', 'available', 'needs_level'].includes(s.state)).slice(0, 3).map(s => {
    const d = Q[s.quest]
    const log = inLog.get(s.quest)
    return {...s, objective: L.objective(d),
      ...(s.state === 'available' || s.state === 'needs_level' ? {pickUpFrom: place(db, d.s, L)} : {}),
      turnInTo: s.turnInTo ?? place(db, d.f, L),
      ...(log ? logProgress(log) : {})}
  })
  const questieSaved = snapshot?.savedUTC?.[String(id).split('-')[0] + '-Questie'] ?? null
  const rotating = rotationOf(target)
  const weeklyRotation = rotating && (w => ({
    name: rotating.name, giver: L.name(db?.npcs?.[rotating.npc]) || 'Pix Xizzix', weekStart: when(resetAt),
    resetFrom: Number.isFinite(nextReset) ? 'game' : `${String(snapshot?.region ?? 'US').toUpperCase() === 'EU' ? 'EU' : 'US'} weekly reset`,
    dialogSinceReset: w.fresh ? when(w.dialogAt) : null, lastDialog: when(w.dialogAt),
    quests: rotating.quests.map(x => ({quest: x.id, name: L.name(Q[x.id]) || x.n,
      status: w.offered.includes(x.id) ? 'offered_this_week' : w.known ? 'not_offered_this_week' : 'unknown'})),
    rule: 'Only quests marked offered_this_week can be picked up this week. Never suggest the others.',
  }))(weekly(rotating))
  return {
    character: id, level: me.level, target: {quest: target, name: L.name(Q[target])},
    ...(candidates.length > 1 ? {otherMatches: candidates.slice(1, 6).map(q => ({quest: q, name: L.name(Q[q]), level: Q[q].l}))} : {}),
    doneCount: steps.filter(s => s.state === 'done').length, stepCount: steps.length,
    ...(weeklyRotation ? {weeklyRotation} : {}),
    next: focus, steps,
    sources: {
      completed: {from: 'Questie completed-quest history', savedAt: questieSaved, note: 'Updates at /reload, logout or exit; quests turned in since then show as not done.'},
      questLog: logSec ? {from: 'ForeverLink live quest log', eventTime: logSec.eventTime ? new Date(logSec.eventTime * 1000).toISOString() : null}
        : {status: 'unknown', note: 'No live quest log yet, so in-log quests show as available or locked.'},
      chain: logOnly ? {from: 'ForeverLink live quest log', note: hasQuestDb
        ? 'QuestieDB has no entry for this quest. Prerequisites, follow-ups and coordinates are unavailable.'
        : 'QuestieDB chain data is unavailable. This is progress for the active quest. ' + questDbHelp}
        : {from: db.source, build: db.build, note: 'Coordinates are map percentages (x, y); null inside dungeons. distance is in the same map units, straight line, ignoring height and terrain; check access for NPCs above or below the spot.'},
      offers: offerSec ? {from: 'ForeverLink: quests NPCs offered when you opened their dialog', npcs: offers.size, eventTime: when(offerSec.eventTime),
        note: 'not_offered means the quest giver did not list it at your current level; quest data may miss a prerequisite. For rotating weeklies, not_offered_this_week and offer_unknown mean the quest cannot be suggested this week.'}
        : {status: 'unknown', note: 'No NPC dialogs recorded yet (needs the ForeverLink version that records offered quests).'},
      position: posSec ? {...posSec.data, eventTime: posSec.eventTime ? new Date(posSec.eventTime * 1000).toISOString() : null}
        : {status: 'unknown', note: 'No live position yet (needs the ForeverLink version with position reporting).'},
    },
  }
}
