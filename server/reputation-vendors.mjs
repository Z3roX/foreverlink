import {placeName} from './name-catalog.mjs'

// Faction IDs: https://wago.tools/db2/Faction?build=1.60.1.71346
// Vendor identity and setting: https://www.foreverwiki.net/reputation/ and the linked NPC records.
// The Watchers: https://wowfwiki.com/wiki/The_Watchers and https://www.foreverwiki.net/w/Nelanna_Keeneye/
const vendorsByFaction = {
  2819: [{id: 266861, name: 'Nelanna Keeneye', setting: 'open_world'}],
  59: [{id: 12944, name: 'Lokhtos Darkbargainer', setting: 'instance', instance: 'Blackrock Depths'}],
  529: [{id: 11536, name: 'Quartermaster Miranda Breechlock', setting: 'open_world'}],
  576: [{id: 11557, name: 'Meilosh', setting: 'open_world'}],
  270: [{id: 14921, name: "Rin'wosho the Trader", setting: 'open_world'}],
  609: [{id: 15293, name: 'Aendel Windspear', setting: 'open_world'}],
}

const watcherNames = new Set(['the watchers', '守望者', '守望者组织'])
const validCoordinate = value => Number.isFinite(value) && value >= 0 && value <= 100

export function reputationVendors(faction, displayName, snapshot, db, chinese) {
  const id = watcherNames.has(faction.name?.toLowerCase()) || watcherNames.has(displayName?.toLowerCase()) ? 2819 : faction.id
  return (vendorsByFaction[id] ?? []).map(({id, name, setting, instance}) => {
    const npc = db?.npcs?.[id]
    const saved = snapshot?.rep_npcs?.[id]
    const [rawZone, x, y] = npc?.at?.[0] ? npc.at
      : [saved?.place?.split(' · ')[0] || instance, saved?.x, saved?.y]
    const zone = chinese ? db?.zonesZh?.[rawZone] ?? rawZone : placeName(db, rawZone)
    return {id, name: (chinese ? npc?.zn || saved?.name : npc?.n) || npc?.n || name,
      setting, ...(instance ? {instance} : {}), ...(zone ? {zone} : {}),
      ...(zone && validCoordinate(x) && validCoordinate(y) ? {x, y} : {}),
      locationSource: npc?.at?.[0] ? 'QuestieDB' : saved?.place ? 'DungeonsForeverFaction' : instance ? 'Forever Wiki' : null}
  })
}
