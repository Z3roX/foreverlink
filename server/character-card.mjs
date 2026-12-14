import {cardHtml} from './character-card-html.mjs'
import {equipmentLoadout} from './gear-tools.mjs'
import {characterCashObservation, characterExperience, observedCharacterName} from './live-tools.mjs'

const standardUri = 'ui://foreverlink/character-card-v1.html'
const legacyUri = 'ui://foreverlink/character-card-skybridge-v1.html'
export const cardResources = [
  {uri: standardUri, name: 'ForeverLink character card', mimeType: 'text/html;profile=mcp-app', _meta: {ui: {}}},
  {uri: legacyUri, name: 'ForeverLink character card (Skybridge)', mimeType: 'text/html+skybridge'},
]

export function readCardResource(uri) {
  const resource = cardResources.find(row => row.uri === uri)
  if (!resource) return null
  return {contents: [{uri: resource.uri, mimeType: resource.mimeType, text: cardHtml, _meta: {
    ui: {prefersBorder: true, csp: {connectDomains: [], resourceDomains: []}},
    'openai/widgetDescription': 'Displays the ForeverLink character summary or raid preparation checklist.',
    'openai/widgetPrefersBorder': true,
    'openai/widgetCSP': {connect_domains: [], resource_domains: []},
  }}]}
}

const text = {type: ['string', 'null']}
const number = {type: ['number', 'null']}
export const cardTool = {
  name: 'character_card',
  _meta: {ui: {resourceUri: standardUri}, 'openai/outputTemplate': legacyUri},
  outputSchema: {type: 'object', properties: {
    card: {type: 'object', properties: {
      name: text, race: text, class: text, level: number, itemLevel: number, copper: number,
      resistances: {type: 'object', additionalProperties: {type: 'number'}},
      equipment: {type: 'array', items: {type: 'object', properties: {name: text, itemLevel: number, quality: number}}},
      raid: {type: 'object', properties: {
        name: text,
        checklist: {type: 'array', items: {type: 'object', properties: {check: text, status: text, detail: text}}},
      }},
    }},
  }},
}

// Cached ChatGPT clients can still mount the v1 widget on character.
export const returnsCharacterCard = name => name === 'character' || name === cardTool.name

const shortText = value => typeof value === 'string' && value.trim() ? value.slice(0, 100) : null
const observed = value => Number.isFinite(value) && value >= 0 ? value : null
const resistanceTypes = ['fire', 'frost', 'nature', 'shadow', 'arcane', 'holy']

function raidCard(out) {
  const details = {
    attunement: shortText(out.attunement?.item_name),
    ammo: out.ammo?.count > 0 ? `${out.ammo.count} ${shortText(out.ammo.name) ?? 'rounds'}` : null,
    durability: Number.isFinite(out.durability?.lowestPercent) ? `${out.durability.lowestPercent}% minimum` : null,
    pet: out.pet?.happiness === 3 ? 'Happy' : null,
    fire_resistance: Number.isFinite(out.resistances?.fire) ? String(out.resistances.fire) : null,
  }
  return {name: shortText(out.instance), checklist: (out.checklist ?? []).map(({check, status}) => ({
    check, status: check === 'ammo' && out.ammo?.count > 0 ? 'ready' : status, detail: details[check] ?? null,
  }))}
}

export function characterCard(view, out, input, lang) {
  const {snapshot, live, db, gear, owner} = input
  const char = snapshot?.characters?.find(row => row.id === owner)
  const current = live?.characters?.[owner]
  const player = current?.sections?.player?.data
  const [copper, cashAt, cashSource] = characterCashObservation(snapshot, char, current)
  const experience = characterExperience(current)
  const loadout = equipmentLoadout(gear, db, snapshot, char, current, lang)
  // Without addon equipment, the card shows the linked Armory character.
  const armory = !loadout && input.armory?.status === 'known' ? input.armory.data : null
  const equipment = armory ? armory.gear.filter(item => !['shirt', 'tabard'].includes(item.slot))
    .map(item => ({name: shortText(item.name) ?? `Item #${item.id}`, itemLevel: null, quality: null}))
    : (loadout?.items ?? []).filter(item => item.id > 0 && ![4, 19].includes(item.slot)).map(item => {
      const catalogItem = gear?.items?.[item.id]
      return {name: shortText(item.name) ?? `Item #${item.id}`,
        itemLevel: observed(item.itemLevel ?? catalogItem?.[2]), quality: observed(catalogItem?.[1])}
    })
  const rated = equipment.filter(item => item.itemLevel > 0)
  const average = rated.length ? rated.reduce((sum, item) => sum + item.itemLevel, 0) / rated.length : null
  const stats = current?.sections?.stats
  const resistances = view === 'raid_ready' ? out.resistances
    : stats?.eventTime >= (current?.unavailable?.stats?.eventTime ?? 0) ? stats.data?.resistances : null
  return {
    name: observedCharacterName(current, char) ?? null,
    race: shortText(char?.race ?? player?.race ?? armory?.race), class: shortText(player?.class ?? char?.job ?? armory?.class),
    level: observed(player?.level ?? char?.level ?? armory?.level),
    ...(experience ? {xp: experience.xp, xpMax: experience.xpMax, xpPercent: experience.percent} : {}),
    copper, ...(cashAt ? {cash_as_of: cashAt} : {}), ...(cashSource ? {cash_source: cashSource} : {}),
    itemLevel: average === null ? null : Math.round(average * 10) / 10,
    resistances: Object.fromEntries(resistanceTypes.filter(key => observed(resistances?.[key]) !== null)
      .map(key => [key, resistances[key]])),
    equipment: equipment.sort((a, b) => (b.itemLevel ?? -1) - (a.itemLevel ?? -1) ||
      (b.quality ?? -1) - (a.quality ?? -1)).slice(0, 6),
    ...(view === 'raid_ready' ? {raid: raidCard(out)} : {}),
  }
}
