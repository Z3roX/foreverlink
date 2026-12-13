import catalog from '../data/achievement-titles.json' with {type: 'json'}

const key = name => (name ?? '').normalize('NFKC').trim().toLowerCase().replaceAll('’', "'")
const names = row => [row.name, ...(catalog.titles[row.id] ?? [])].filter(Boolean).map(key)

export const isAchievementSection = section =>
  typeof section === 'string' && (section === 'achievements' || section.startsWith('achievements.'))

function capture(character) {
  const section = character?.sections?.achievements
  return character?.unavailable?.achievements?.eventTime >= section?.eventTime ? undefined : section
}

function stamp(section) {
  const at = section?.eventTime
  return {src: (section?.source || 'ForeverLink') + '/achievements',
    as_of: Number.isFinite(at) && at > 0 && at < 1e11 ? new Date(at * 1000).toISOString() : null}
}

function summary(row) {
  const {id, name, category, done, total, criteriaTruncated} = row
  return {id, ...(name != null ? {name} : {}), ...(category != null ? {category} : {}),
    ...(done != null ? {done} : {}), ...(total != null ? {total} : {}),
    ...(criteriaTruncated ? {criteriaTruncated: true} : {})}
}

function detail(row, section) {
  const {criteria} = row
  return {...summary(row), ...(Array.isArray(criteria) ? {criteria} : {criteriaStatus: row.criteriaTruncated ? 'omitted' : 'unknown'}), ...stamp(section)}
}

function bigrams(text) {
  const pairs = new Set()
  for (let i = 1; i < text.length; i++) pairs.add(text.slice(i - 1, i + 1))
  return pairs
}

function closeMatches(rows, query) {
  const pairs = bigrams(query)
  if (!pairs.size || /^\d+$/.test(query)) return []
  const score = title => {
    const candidate = bigrams(title)
    let shared = 0
    for (const pair of pairs) if (candidate.has(pair)) shared++
    return 2 * shared / (pairs.size + candidate.size)
  }
  return rows.map(row => ({row, score: Math.max(0, ...names(row).map(score))}))
    .filter(match => match.score >= 0.3)
    .sort((a, b) => b.score - a.score || a.row.id - b.row.id)
    .slice(0, 5).map(match => match.row)
}

export function achievementDetail(character, requested) {
  const section = capture(character)
  const {open, openTruncated, ...totals} = section?.data ?? {}
  const meta = stamp(section)
  const incomplete = openTruncated ? {openTruncated: true} : {}
  if (requested === 'achievements') {
    return section ? {status: 'known', ...totals, ...meta, ...incomplete,
      ...(Array.isArray(open) ? {openCount: open.length, open: open.map(summary)} : {openStatus: 'unknown'})}
      : {status: 'unknown', ...meta, why: 'No achievement capture yet. Use /reload or /flk sync.'}
  }
  if (!Array.isArray(open)) return {status: 'unknown', ...meta,
    why: 'No unfinished achievement capture yet. Use /reload or /flk sync.'}
  const query = key(requested.slice('achievements.'.length, 'achievements.'.length + 512))
  const byID = /^\d+$/.test(query) && open.find(row => row.id === Number(query))
  const exact = byID ? [byID] : open.filter(row => names(row).includes(query))
  const matches = exact.length ? exact : query ? open.filter(row => names(row).some(title => title.includes(query))) : []
  if (matches.length === 1) return {status: 'known', achievement: detail(matches[0], section), ...meta}
  return {status: matches.length ? 'ambiguous' : 'not_found', ...meta, ...incomplete,
    matches: (matches.length ? matches.slice(0, 5) : closeMatches(open, query)).map(summary),
    reason: matches.length ? 'Multiple open achievements match. Use the achievement ID.'
      : 'No open achievement matches. Use section achievements to browse the capture.'}
}

export function zoneAchievement(character, map) {
  const section = capture(character)
  const open = section?.data?.open
  if (!Array.isArray(open)) return undefined
  const aliases = [key('Explore ' + map.name), key('探索' + map.nameZh)]
  const matches = open.filter(row => names(row).some(title => aliases.includes(title)))
  if (matches.length === 1) return detail(matches[0], section)
}
