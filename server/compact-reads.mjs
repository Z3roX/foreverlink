import {compareInstants, englishItem, feedStatus, inventoryCapture, inventoryStamp, itemNames, latestItemQuote, mailboxCapture, sectionFreshness} from './live-tools.mjs'
import {REFERENCE_NOTE} from './reference-prices.mjs'

const iso = t => Number.isFinite(t) && t > 0 && t < 1e11 ? new Date(t * 1000).toISOString() : null
const normalized = value => typeof value === 'string' ? value.trim().toLowerCase() : ''
const safeName = value => typeof value === 'string' ? Array.from(value.slice(0, 160)).slice(0, 80).join('') : null

export function statCaptures(current, saved, confirmedAt) {
  const live = current?.sections?.stats
  const unavailable = current?.unavailable?.stats
  const stored = saved?.readiness?.stats
  return [
    live && !(unavailable?.eventTime >= live.eventTime) && {data: live.data, src: (live.source || 'ForeverLink') + '/stats',
      as_of: iso(live.eventTime), freshness: sectionFreshness(current, 'stats', confirmedAt)},
    stored && {data: stored.data, src: 'Owner snapshot/ForeverLink/stats', as_of: iso(stored.eventTime)},
  ].filter(Boolean).sort((a, b) => compareInstants(b.as_of, a.as_of))
}

const scalar = value => typeof value === 'number' && Number.isFinite(value)
const readPath = (object, path) => path.split('.').reduce((value, key) =>
  value && typeof value === 'object' && Object.hasOwn(value, key) ? value[key] : undefined, object)
const armoryKeys = {rangedAP: 'RANGED_ATTACK_POWER', meleeAP: 'ATTACK_POWER', healthMax: 'HEALTH', manaMax: 'MANA'}
const armoryStat = (stat, groups) => {
  if (stat.includes('.') && !stat.startsWith('attributes.') && !stat.startsWith('resistances.')) return null
  const key = Object.hasOwn(armoryKeys, stat) ? armoryKeys[stat] : stat.startsWith('resistances.')
    ? stat.split('.')[1].toUpperCase() + '_RESISTANCE' : stat.split('.').at(-1).replace(/[A-Z]/g, letter => '_' + letter).toUpperCase()
  const rows = (groups ?? []).flatMap(group => group.stats).filter(row => row.enum?.toUpperCase() === key)
  if (rows.length !== 1) return null
  const {value} = rows[0]
  return scalar(value) ? value : typeof value === 'string' && /^-?\d+(?:\.\d+)?%$/.test(value) ? Number.parseFloat(value) : null
}

export function selectedStat(stat, current, saved, snapshot, armory, confirmedAt) {
  const selection = {stat, ...(/^(?:rangedCrit|meleeCrit|hitModifier|rangedHitModifier|itemHitPercent|ratingBonus\.(?:melee|ranged|spell)(?:Hit|Crit|Haste))$/.test(stat)
    ? {unit: 'percent'} : {})}
  const captures = statCaptures(current, saved, confirmedAt)
  if (saved?.stats) captures.push({data: saved.stats, src: saved.stats.src || saved.stats.source || 'Owner snapshot/stats',
    as_of: saved.stats.as_of ?? snapshot?.savedUTC?.[saved.id.split('-')[0] + '-BagBrother'] ?? null})
  for (const {data, src, as_of, freshness} of captures) {
    const value = readPath(data, stat)
    if (scalar(value)) return {status: 'known', ...selection, value, src, as_of, ...freshness}
  }
  if (armory?.status === 'known') {
    const value = armoryStat(stat, armory.data.stats)
    if (value !== null) return {status: 'known', ...selection, value, src: 'armory', as_of: armory.as_of ?? null,
      note: 'Armory values update after logout.'}
  }
  return {status: 'unknown', ...selection, value: null, src: captures[0]?.src ?? null, as_of: captures[0]?.as_of ?? null,
    why: 'No observation of this stat.'}
}

export function inventoryNames(snapshot, char, current, db, lang) {
  const catalog = snapshot?.auctionItems
  const en = itemNames(current, char, {lang: 'en'}, null, catalog?.itemNames)
  const zh = itemNames(current, char, {lang: 'zh'}, null, catalog?.itemNamesZh)
  const seen = {...current?.sections?.bags?.data?.itemNames}
  for (const row of [...(current?.sections?.bags?.data?.gear ?? []), ...(current?.sections?.bank?.data?.gear ?? []),
    ...(current?.sections?.equip?.data?.items ?? []).map(([, id, detail]) => [id, 1, detail]),
    ...(char?.readiness?.equip?.data?.items ?? []).map(([, id, detail]) => [id, 1, detail])]) {
    const [id, , detail] = row
    seen[id] ||= detail?.name || detail?.displayName
  }
  const gear = db?.gear?.items
  const name = id => lang === 'zh'
    ? db?.items?.[id]?.zn || zh[id] || seen[id] || gear?.[id]?.[0] || en[id] || englishItem(db, id)
    : englishItem(db, id, en[id], seen[id], zh[id], gear?.[id]?.[0], db?.items?.[id]?.n, db?.names?.items?.[id])
  const names = [en, zh, seen, catalog?.itemNames, catalog?.itemNamesZh, db?.names?.items,
    char?.savedRecipes?.itemNames, char?.savedRecipes?.itemNamesZh]
  return {name, names, gear}
}

export function inventoryLookup(snapshot, live, args, now, db, reference) {
  const char = snapshot?.characters?.find(row => row.id === args.id)
  const current = live?.characters?.[args.id]
  const term = normalized(String(args.item))
  const catalog = inventoryNames(snapshot, char, current, db, args.lang)
  const name = id => safeName(catalog.name(id))
  let item = /^\d+$/.test(term) ? Number(term) : null
  if (item === null) {
    const matches = new Set()
    const add = (id, ...names) => {
      const itemId = Number(id)
      if (Number.isSafeInteger(itemId) && itemId > 0 && names.some(value => normalized(value) === term)) matches.add(itemId)
    }
    for (const names of catalog.names) {
      for (const [id, value] of Object.entries(names ?? {})) add(id, value)
    }
    for (const [id, row] of Object.entries(db?.items ?? {})) add(id, row?.n, row?.zn)
    for (const [id, row] of Object.entries(catalog.gear ?? {})) add(id, row?.[0])
    if (matches.size !== 1) return matches.size
      ? {status: 'ambiguous', candidates: [...matches].sort((a, b) => a - b).map(item => ({item, name: name(item)})),
        why: 'Pass one of the item IDs.'}
      : {status: 'unknown', item: null, why: 'No item matched that exact name. Try its item ID.'}
    item = [...matches][0]
  }

  const {confirmedAt} = feedStatus(live, current, now)
  const captureBags = inventoryCapture(snapshot, char, current, 'bags', now, confirmedAt)
  const captureBank = inventoryCapture(snapshot, char, current, 'bank', now)
  const captureMail = mailboxCapture(current, now)
  const location = capture => ({count: capture ? capture.counts.get(item) ?? 0 : null, ...inventoryStamp(capture)})
  const bags = location(captureBags), bank = location(captureBank), mail = location(captureMail)
  if (captureMail?.notRead) mail.unreadLetters = captureMail.notRead
  if (captureMail?.uncertain) mail.note = 'Reopen mailbox to verify stock.'
  const cod = captureMail?.items.get(item)?.cod
  if (cod) mail.codExcluded = cod
  const owned = [bags.count, bank.count, mail.count].filter(count => count !== null)
  const observedTotal = owned.length ? owned.reduce((total, count) => total + count, 0) : null
  const own = latestItemQuote(current, char, snapshot, live?.priceHistory?.[args.id], item, now)
  const ref = own?.as_of ? null : reference?.full(item)
  const quote = ref?.marketValue > 0 ? {copper: ref.marketValue, kind: 'reference', region: ref.region,
    src: ref.source, as_of: ref.as_of, stale: ref.stale ?? false, note: REFERENCE_NOTE, credit: ref.credit, link: ref.link}
    : own ?? {copper: null, src: null, as_of: null}
  const status = !owned.length ? 'unknown' : owned.length < 3 || captureMail?.uncertain ? 'partial' : 'known'
  return {status, item, name: name(item) ?? (!/^\d+$/.test(term) ? safeName(args.item) : null),
    observedTotal, bags, bank, mail, quote}
}
