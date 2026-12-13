import catalog from '../data/legacy-challenges.json' with {type: 'json'}

const quantity = value => Number.isFinite(value) ? value : null

function completionDate(value) {
  if (!Number.isSafeInteger(value) || value < 20000101 || value > 99991231) return null
  const digits = String(value)
  const date = `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`
  const ms = Date.parse(date)
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== date ? null : date
}

function readCriteria(challenge, row, lang) {
  const observations = Array.isArray(row.criteria) ? row.criteria.filter(entry => typeof entry?.done === 'boolean') : []
  const byId = new Map(observations.filter(entry => entry.id > 0).map(entry => [entry.id, entry]))
  const byIndex = row.criteriaCount === challenge.criteria.length
    ? new Map(observations.filter(entry => !entry.id).map(entry => [entry.i, entry])) : new Map()
  return challenge.criteria.map((criterion, index) => {
    const data = criterion.ids[row.id].map(id => byId.get(id)).find(Boolean) ?? byIndex.get(index + 1)
    return {name: criterion.name[lang], done: data?.done ?? null, have: quantity(data?.have), need: quantity(data?.need)}
  })
}

function measure(criteria, required) {
  const fractions = criteria.map(({done, have, need}) => {
    if (done) return 1
    return have > 0 && need > 0 ? Math.min(1, have / need) : 0
  }).sort((a, b) => b - a).slice(0, required)
  const progress = required ? fractions.reduce((sum, part) => sum + part, 0) / required : 0
  return {progress: Number(progress.toFixed(6)),
    remaining: fractions.filter(part => part < 1).length, observed: criteria.filter(row => row.done !== null).length}
}

const closest = (a, b) => b.progress - a.progress || a.remaining - b.remaining || b.observed - a.observed || a.item.id - b.item.id

function challengeStatus(challenge, row, lang) {
  const completed = row.accountWide === false && typeof row.wasEarnedByMe === 'boolean' ? row.wasEarnedByMe : row.completed
  const item = {id: challenge.id, title: challenge.title[lang], category: challenge.category, completed,
    date: completed ? completionDate(row.date) : null,
    ...(typeof row.accountWide === 'boolean' ? {accountWide: row.accountWide} : {}),
    ...(typeof row.wasEarnedByMe === 'boolean' ? {wasEarnedByMe: row.wasEarnedByMe} : {})}
  if (completed) return {item}
  item.criteria = readCriteria(challenge, row, lang)
  return {item, ...measure(item.criteria, challenge.criteriaRequired)}
}

function preferredVariant(challenge, observations, lang) {
  // Pick one captured ID as a unit. Older and newer variants can target different boss IDs.
  const variants = [challenge.id, ...challenge.duplicateIds].map(id => observations.get(id))
    .filter(row => typeof row?.completed === 'boolean').map(row => challengeStatus(challenge, row, lang))
  const complete = variants.filter(({item}) => item.completed)
  if (complete.length) return complete.find(({item}) => item.wasEarnedByMe && item.date)
    ?? complete.find(({item}) => item.wasEarnedByMe) ?? complete.find(({item}) => item.date) ?? complete[0]
  return variants.sort(closest)[0]
}

export function legacyChallengeProgress(character, lang = 'zh') {
  const capture = character?.sections?.legacyChallenges
  const unavailable = character?.unavailable?.legacyChallenges
  const entry = capture ?? unavailable
  const catalogInfo = {catalogSource: catalog.source.name, catalogUrl: catalog.source.url, clientBuild: catalog.clientBuild}
  const source = entry ? {src: (entry.source || 'ForeverLink') + '/legacyChallenges', eventTime: entry.eventTime} : {}
  const byCategory = {}
  const earned = [], incomplete = []
  const observations = new Map((Array.isArray(capture?.data?.items) ? capture.data.items : [])
    .filter(row => Number.isSafeInteger(row?.id)).map(row => [row.id, row]))
  for (const challenge of catalog.challenges) {
    const counts = byCategory[challenge.category] ??= {earned: 0, observed: 0, total: 0}
    counts.total++
    const status = preferredVariant(challenge, observations, lang)
    if (!status) continue
    counts.observed++
    if (status.item.completed) {
      counts.earned++
      earned.push(status.item)
    } else incomplete.push(status)
  }
  const observed = earned.length + incomplete.length
  if (!observed) return {status: 'unknown', earned: null, observed, total: catalog.challenges.length,
    reason: 'No Legacy challenge capture. Update the ForeverLink addon and /reload in game.', ...source, ...catalogInfo}
  incomplete.sort(closest)
  return {status: observed === catalog.challenges.length ? 'known' : 'partial', earned: earned.length, observed,
    total: catalog.challenges.length, byCategory, items: [...incomplete.map(({item}) => item), ...earned],
    nextEasiest: incomplete.filter(({progress}) => progress > 0 && progress < 1).slice(0, 3).map(({item, progress}) =>
      ({id: item.id, title: item.title, progress: Number(progress.toFixed(3))})), ...source, ...catalogInfo}
}
