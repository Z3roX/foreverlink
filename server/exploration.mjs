import catalog from '../data/exploration.json' with {type: 'json'}
import {zoneAchievement} from './achievements.mjs'

const maps = Object.entries(catalog.maps)
const key = value => value.trim().toLowerCase().replaceAll('’', "'")

export const isExplorationSection = section =>
  typeof section === 'string' && (section === 'exploration' || section.startsWith('exploration.'))

export function explorationDetail(character, section, lang) {
  const query = key(section.slice('exploration'.length + 1))
  const byZone = section !== 'exploration'
  const selected = byZone && maps.find(([id, map]) =>
    [id, key(map.name), key(map.nameZh)].includes(query))
  const list = selected ? [selected] : byZone ? [] : maps
  const capture = character?.sections?.exploration
  const as_of = Number.isFinite(capture?.eventTime) && capture.eventTime > 0 && capture.eventTime < 1e11
    ? new Date(capture.eventTime * 1000).toISOString() : null
  const src = (capture?.source || 'ForeverLink') + '/exploration'
  const nameIndex = lang === 'zh' ? 1 : 0
  const rows = capture?.data?.zones
  const summary = new Map((Array.isArray(rows) ? rows : []).filter(row => row?.mapID).map(row => [row.mapID, row]))
  const zones = list.map(([id, map]) => {
    const mapID = Number(id)
    const zone = lang === 'zh' ? map.nameZh : map.name
    const row = summary.get(mapID)
    const base = {mapID, zone}
    if (row?.artID !== map.artID || !Array.isArray(row.explored) ||
        row.explored.some(overlay => !Object.hasOwn(map.areas, overlay))) {
      return {...base, status: 'unknown', as_of: null, why: capture ? 'No matching exploration capture for this zone.'
        : 'No exploration capture yet. Use /reload with a ForeverLink addon that captures exploration.'}
    }
    const explored = new Set(row.explored)
    const missing = Object.entries(map.areas).filter(([overlay]) => !explored.has(Number(overlay)))
    const totals = {...base, status: 'known', explored: explored.size,
      total: Object.keys(map.areas).length, remaining: missing.length}
    if (!byZone) return totals
    return {...totals, missing: missing.map(([, area]) => ({area: area[nameIndex],
      ...(area.length === 4 ? {x: area[2], y: area[3]} : {})}))}
  })
  if (byZone && !selected) return {status: 'unknown', src, as_of: null,
    why: 'No map overlay catalog for that zone. Use section exploration for supported zone names and IDs.'}
  if (byZone) {
    const achievement = zoneAchievement(character, selected[1])
    return {...zones[0], src, as_of: zones[0].status === 'known' ? as_of : null,
      atlas: catalog.atlas + '/' + selected[0], ...(achievement ? {achievement} : {})}
  }
  return {status: zones.some(zone => zone.status === 'known') ? 'known' : 'unknown',
    zones, src, as_of, atlas: catalog.atlas}
}
