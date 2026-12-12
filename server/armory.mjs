// Read-only fallback from the official WoW Forever Armory page for the one character the owner links.
// The page embeds `var characterProfileInitialState = {...}`; it is extracted with a bracket scanner and
// JSON.parse, never evaluated. Only a compact summary is kept: no media, render, avatar or PvP data.

import {enchantEffect} from './enchant-effects.mjs'

const HOST = 'https://worldofwarcraft.blizzard.com'
const LOCALES = {us: 'en-us', eu: 'en-gb'}
const MAX_BYTES = 2 * 1024 * 1024
const TIMEOUT_MS = 10_000
export const ARMORY_WINDOW_MS = 30 * 60 * 1000
const SLUG = /^[a-z\p{L}]{2,24}-[a-z\p{L}]{2,24}$/u
const MARKER = 'characterProfileInitialState'
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const NOT_FOUND = 'The Armory shows a character from level 10 after it logs out.'
const INVALID_LINK = 'Pass the character name and surname as name-surname (letters only) and region us or eu.'
export const ARMORY_LIMITS = 'The Armory updates only after the character logs out and has no bags, bank, quests, auctions, currencies or live state.'

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const list = value => Array.isArray(value) ? value : []
const text = (value, max = 120) => typeof value === 'string' && value.trim() ? Array.from(value.trim()).slice(0, max).join('') : null
const label = value => text(typeof value === 'string' ? value : value?.name)
const count = value => Number.isFinite(value) ? value : null
const scalar = value => Number.isFinite(value) ? value : text(value, 40)
const round = value => Math.round(value * 100) / 100
const unavailable = reason => ({status: 'unavailable', reason})

export function armoryLink(value) {
  if (!record(value) || typeof value.slug !== 'string') return null
  const region = value.region ?? 'us'
  if (!Object.hasOwn(LOCALES, region)) return null
  const slug = value.slug.normalize('NFC').toLowerCase()
  return SLUG.test(slug) ? {region, slug} : null
}

// "Name Surname" or "name-surname" as typed by a person, with an optional region. Returns a link or null.
export function parseArmoryName(value, region) {
  if (typeof value !== 'string' || value.length > 80) return null
  return armoryLink({slug: value.trim().replace(/^(\S+)\s+(\S+)$/u, '$1-$2'), ...(region != null ? {region} : {})})
}

export const armoryName = ({slug}) => slug.split('-').map(part => part[0].toUpperCase() + part.slice(1)).join(' ')

export const armoryUrl = ({region, slug}) =>
  `${HOST}/${LOCALES[region]}/forever/${region}/armory/character/${encodeURIComponent(slug)}`

async function readBounded(response) {
  if (Number(response.headers.get('Content-Length')) > MAX_BYTES) {
    await response.body?.cancel().catch(() => {})
    return null
  }
  const reader = response.body?.getReader()
  if (!reader) return ''
  const parts = []
  let size = 0
  while (true) {
    const {done, value} = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BYTES) {
      await reader.cancel().catch(() => {})
      return null
    }
    parts.push(value)
  }
  const bytes = new Uint8Array(size)
  let at = 0
  for (const part of parts) {
    bytes.set(part, at)
    at += part.byteLength
  }
  return new TextDecoder().decode(bytes)
}

// Returns the parsed object, undefined when the page has no state, or throws on a malformed state.
export function extractState(html) {
  const marker = html.indexOf(MARKER)
  if (marker < 0) return undefined
  let start = marker + MARKER.length
  while (/\s/.test(html[start] ?? '')) start++
  if (html[start] !== '=') throw Error('format')
  start++
  while (/\s/.test(html[start] ?? '')) start++
  if (html[start] !== '{') throw Error('format')
  let depth = 0, quoted = false, escaped = false
  for (let i = start; i < html.length; i++) {
    const ch = html[i]
    if (quoted) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') quoted = false
    } else if (ch === '"') quoted = true
    else if (ch === '{' || ch === '[') depth++
    else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) return JSON.parse(html.slice(start, i + 1))
    }
  }
  throw Error('format')
}

function hitFromGear(gear) {
  const rating = {physical: 0, spell: 0}
  const percent = {melee: 0, ranged: 0, spell: 0}
  for (const item of gear) {
    for (const stat of list(item.stats)) {
      const type = stat?.type?.type
      const value = Number(stat?.value)
      if (!Number.isFinite(value)) continue
      if (type === 'HIT_RATING') rating.physical += value
      else if (type === 'SPELL_HIT_RATING') rating.spell += value
    }
    for (const spell of list(item.spells)) {
      const description = typeof spell?.description === 'string' ? spell.description : ''
      for (const [, target, value] of description.matchAll(/Improves your chance to hit(?: with (spells|ranged weapons|melee weapons))? by (\d+(?:\.\d+)?)%/gi)) {
        const amount = Number(value)
        const kind = target?.toLowerCase()
        if (kind === 'spells') percent.spell += amount
        else if (kind === 'ranged weapons') percent.ranged += amount
        else if (kind === 'melee weapons') percent.melee += amount
        else {
          percent.melee += amount
          percent.ranged += amount
        }
      }
    }
  }
  return {
    rating: {physical: round(rating.physical), spell: round(rating.spell)},
    percent: {melee: round(percent.melee), ranged: round(percent.ranged), spell: round(percent.spell)},
    note: 'rating sums item "+N Hit" (melee and ranged) and "+N Spell Hit" stats; the game converts rating to percent by level. percent sums "Improves your chance to hit" equip effects. Talents and the weapon-skill penalty are not included.',
  }
}

function gearRow(slot, item) {
  const enchant = list(item.enchantments).find(record)
  const source = record(enchant?.source_item) ? {id: count(enchant.source_item.id), name: text(enchant.source_item.name)} : null
  return {
    slot, id: item.id, name: label(item.name), quality: label(item.quality) ?? text(item.quality?.type),
    enchant: enchant ? {id: count(enchant.enchantment_id), text: text(enchant.display_string, 160),
      ...(count(enchant.enchantment_id) ? enchantEffect(null, count(enchant.enchantment_id)) : {}), sourceItem: source} : null,
    stats: list(item.stats).map(stat => text(stat?.display?.display_string, 80) ??
      (Number.isFinite(stat?.value) && label(stat?.type) ? `+${stat.value} ${label(stat.type)}` : null)).filter(Boolean).slice(0, 12),
    equipEffects: list(item.spells).map(spell => text(spell?.description, 300)).filter(Boolean).slice(0, 4),
    setName: label(item.set) ?? label(item.set?.item_set),
  }
}

function isoTime(stamp) {
  if (typeof stamp?.iso8601 === 'string' && Number.isFinite(Date.parse(stamp.iso8601))) return stamp.iso8601
  return Number.isFinite(stamp?.epoch) && stamp.epoch > 0 ? new Date(stamp.epoch).toISOString() : null
}

export function normalizeCharacter(character) {
  const gear = Object.entries(record(character.gear) ? character.gear : {})
    .filter(([, item]) => record(item) && Number.isSafeInteger(item.id)).slice(0, 24)
  const professions = record(character.professions) ? [...list(character.professions.primaries),
    ...list(character.professions.secondaries)] : []
  return {
    level: character.level, class: label(character.class), race: label(character.race), faction: label(character.faction),
    guild: label(character.guild), lastUpdated: isoTime(character.lastUpdatedTimestamp),
    isOutdated: typeof character.isOutdated === 'boolean' ? character.isOutdated : null,
    gear: gear.map(([slot, item]) => gearRow(slot, item)),
    hitFromGear: hitFromGear(gear.map(([, item]) => item)),
    talents: list(character.specs).filter(record).slice(0, 4).map(spec => ({
      name: text(spec.name), points: count(spec.spentPoints), active: spec.active === true,
      talents: list(spec.talents).filter(record).slice(0, 64).map(talent => ({name: text(talent.name), rank: count(talent.rank)})),
    })),
    stats: list(character.stats?.groups).filter(record).slice(0, 8).map(group => ({
      name: text(group.name), stats: list(group.stats).filter(record).slice(0, 32)
        .map(stat => ({enum: text(stat.enum ?? stat.slug, 60), value: scalar(stat.value)})),
    })),
    // The real page nests ranks in tiers[] ({skillPoints, maxSkillPoints}); use the highest tier.
    professions: professions.filter(record).slice(0, 8).map(row => {
      const tier = list(row.tiers).filter(record).at(-1) ?? row
      return {name: label(row) ?? label(row.profession),
        skill: count(tier.skillPoints ?? tier.skill_points ?? tier.skill),
        max: count(tier.maxSkillPoints ?? tier.max_skill_points ?? tier.max)}
    }),
  }
}

export async function fetchArmory(link, fetchImpl = (...args) => fetch(...args)) {
  const target = armoryLink(link)
  if (!target) return unavailable(INVALID_LINK)
  const url = armoryUrl(target)
  try {
    const response = await fetchImpl(url, {method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {'User-Agent': USER_AGENT, Accept: 'text/html'}})
    const body = await readBounded(response)
    if (body === null) return unavailable('The Armory page was larger than expected.')
    const state = extractState(body)
    if ((response.status === 404 || response.status === 500) && state === undefined) return {status: 'not_found', reason: NOT_FOUND}
    if (response.status !== 200) return unavailable(`The Armory answered HTTP ${response.status}. Try again later.`)
    const character = record(state) ? state.character : null
    if (!record(character)) return unavailable('The Armory page had no character profile. Its format may have changed.')
    if (typeof character.slug !== 'string' || character.slug.normalize('NFC').toLowerCase() !== target.slug ||
        !Number.isSafeInteger(character.level)) {
      return unavailable('The Armory returned a different or incomplete character.')
    }
    const data = normalizeCharacter(character)
    return {status: 'known', source: 'armory', as_of: data.lastUpdated, url, data}
  } catch {
    return unavailable('The Armory could not be read. Its page may be down or its format may have changed.')
  }
}

const sameLink = (a, b) => a?.region === b?.region && a?.slug === b?.slug
const linkKey = link => link.region + '/' + link.slug

export function migrateArmoryRecord(value) {
  if (!record(value) || !Object.hasOwn(value, 'lookup')) return value
  const {lookup, ...current} = value
  if (Number.isFinite(lookup?.attemptAt)) {
    const prior = Number.isFinite(current.lookupAttemptAt) ? current.lookupAttemptAt : 0
    current.lookupAttemptAt = Math.max(lookup.attemptAt, prior)
  }
  return current
}

// The linked character has a stored result. A separate timestamp limits public lookups of other characters.
export class ArmoryCache {
  #store
  #fetch
  #now
  #queue = Promise.resolve()
  #pending = null
  #lookupPending = null

  constructor(store, {fetchImpl, now = () => Date.now()} = {}) {
    this.#store = store
    this.#fetch = fetchImpl
    this.#now = now
  }

  #locked(work) {
    const run = this.#queue.then(work)
    this.#queue = run.catch(() => {})
    return run
  }

  async #raw() {
    const value = await this.#store.read()
    if (!record(value)) return null
    const current = migrateArmoryRecord(value)
    if (current !== value) await this.#store.write(current)
    return current
  }

  migrate() {
    return this.#locked(async () => { await this.#raw() })
  }

  #view(saved) {
    if (!saved) return null
    if (saved.result) return saved.error ? {...saved.result, refresh_error: saved.error} : saved.result
    return {status: 'unavailable', retry_after: new Date((saved.attemptAt ?? 0) + ARMORY_WINDOW_MS).toISOString(),
      reason: 'The Armory is read at most once every 30 minutes per account. Ask again after retry_after.'}
  }

  peek() {
    return this.#locked(async () => {
      const saved = await this.#raw()
      return this.#view(armoryLink(saved?.link) ? saved : null)
    })
  }

  async get(link) {
    const step = await this.#locked(async () => {
      const raw = await this.#raw()
      let saved = armoryLink(raw?.link) ? raw : null
      if (link !== undefined) {
        const keep = record(link) && link.region == null && saved &&
          armoryLink({region: saved.link.region, slug: link.slug})?.slug === saved.link.slug
        const target = armoryLink(keep ? {...link, region: saved.link.region} : link)
        if (!target) return {done: unavailable(INVALID_LINK)}
        if (!sameLink(saved?.link, target)) {
          saved = {link: target, attemptAt: saved?.attemptAt ?? null, result: null}
          if (Number.isFinite(raw?.lookupAttemptAt)) saved.lookupAttemptAt = raw.lookupAttemptAt
          this.#pending = null
          await this.#store.write(saved)
        }
      }
      if (!saved) return {done: null}
      const key = linkKey(saved.link)
      if (this.#pending?.key === key) return {wait: this.#pending.promise}
      const now = this.#now()
      if (Number.isFinite(saved.attemptAt) && now - saved.attemptAt < ARMORY_WINDOW_MS) return {done: this.#view(saved)}
      await this.#store.write({...saved, attemptAt: now})
      const pending = {key}
      pending.promise = this.#refresh(pending, saved.link)
      this.#pending = pending
      return {wait: pending.promise}
    })
    return step.wait ?? step.done
  }

  async #refresh(pending, link) {
    const fresh = await fetchArmory(link, this.#fetch)
    return this.#locked(async () => {
      if (this.#pending === pending) this.#pending = null
      const saved = await this.#raw()
      if (!sameLink(saved?.link, link)) return unavailable('The linked Armory character changed while its page was loading. Ask again.')
      if (fresh.status === 'unavailable' && saved.result?.status === 'known') {
        const kept = {...saved, error: fresh.reason}
        await this.#store.write(kept)
        return this.#view(kept)
      }
      const {error, ...rest} = saved
      await this.#store.write({...rest, result: fresh})
      return fresh
    })
  }

  // Overlapping requests for the same public character share an in-flight result.
  async lookup(request) {
    const step = await this.#locked(async () => {
      const raw = await this.#raw()
      const saved = raw && armoryLink(raw.link) ? raw : null
      const keep = record(request) && request.region == null && saved &&
        armoryLink({region: saved.link.region, slug: request.slug})?.slug === saved.link.slug
      const target = armoryLink(keep ? {...request, region: saved.link.region} : request)
      if (!target) return {done: unavailable(INVALID_LINK)}
      if (sameLink(saved?.link, target)) return {linked: true}
      const key = linkKey(target)
      if (this.#lookupPending?.key === key) return {wait: this.#lookupPending.promise}
      const prior = raw?.lookupAttemptAt
      const now = this.#now()
      if (Number.isFinite(prior) && now - prior < ARMORY_WINDOW_MS) {
        return {done: {status: 'unavailable', retry_after: new Date(prior + ARMORY_WINDOW_MS).toISOString(),
          reason: 'A one-call Armory lookup was made recently. Ask again after retry_after.'}}
      }
      await this.#store.write({...(raw ?? {}), lookupAttemptAt: now})
      const pending = {key}
      pending.promise = fetchArmory(target, this.#fetch).finally(() => {
        if (this.#lookupPending === pending) this.#lookupPending = null
      })
      this.#lookupPending = pending
      return {wait: pending.promise}
    })
    return step.linked ? this.get() : step.wait ?? step.done
  }
}

// Views that may read the cached Armory result. Only character views accept the armory argument.
const characterViews = new Set(['armory', 'whoami', 'summary', 'character', 'live_status', 'talents', 'pvp_status'])
const consumers = new Set(['armory', 'whoami', 'character', 'talents', 'loadout_audit', 'raid_ready', 'gear_upgrades', 'upgrade_per_gold'])

function requestedLink(args) {
  if (typeof args.armory !== 'string') return {slug: null}
  const slug = args.armory.trim().replace(/^(\S+)\s+(\S+)$/u, '$1-$2')
  return {slug, ...(args.region != null ? {region: args.region} : {})}
}

// Never throws. Undefined means the tool does not use the Armory; null means no character is linked.
// A given name is a one-call lookup. Without the addon, or for the armory view, the linked character may refresh.
// Nothing here changes which character is linked: only the sign-in page does that.
export async function loadArmory(name, args, source, options = {}) {
  const given = characterViews.has(name) && args?.armory != null
  if (!given && !options.renderCard && !consumers.has(name)) return undefined
  try {
    const cache = source instanceof ArmoryCache ? source : new ArmoryCache(source, options)
    if (given) return await cache.lookup(requestedLink(args))
    return name === 'armory' || !options.hasAddon ? await cache.get() : await cache.peek()
  } catch {
    return name === 'armory' ? unavailable('The saved Armory link could not be read.') : undefined
  }
}

// --- Tool output fallbacks. Addon observations always win; every Armory value carries source and as_of. ---

const stamp = armory => ({source: 'armory', as_of: armory.as_of ?? null})
const gearRows = armory => armory.data.gear.map(row => ({...row, ...stamp(armory)}))
const statsBlock = armory => ({...stamp(armory), groups: armory.data.stats, hitFromGear: armory.data.hitFromGear})

export const notLinked = {status: 'not_linked',
  reason: 'No Armory character is linked to this account. Ask for the character name and surname, then call character with view armory and armory "name-surname" (region us or eu) to read the public profile for this call. ForeverLink saves only a rate-limit timestamp for that lookup. ' + ARMORY_LIMITS}

export const addonMissing = {status: 'not_connected',
  reason: 'The ForeverLink addon is not connected, so bags, bank, quests, auctions, currencies and live state are unknown. To add them later, install the addon and companion (https://github.com/hubeiqiao/foreverlink#quick-start). On ForeverLink Cloud, run setup with ForeverLink Cloud and connect again; the companion uses its own account.'}

export function armorySummary(armory) {
  if (!armory) return {...notLinked}
  return {status: armory.status, source: 'armory', as_of: armory.as_of ?? null,
    ...(armory.url ? {url: armory.url} : {}), ...(armory.retry_after ? {retry_after: armory.retry_after} : {}),
    ...(armory.reason ? {reason: armory.reason} : {}), ...(armory.refresh_error ? {refresh_error: armory.refresh_error} : {})}
}

export function armoryView(armory) {
  if (!armory) return {...notLinked}
  return armory.status === 'known' ? {...armory, limits: ARMORY_LIMITS} : armory
}

// Returns true when Armory data was added to out.
export function applyArmory(name, out, armory, args = {}) {
  if (name === 'whoami' && record(out?.sources)) {
    out.sources.armory = armorySummary(armory)
    if (out.addon == null) out.sources.addon = {...addonMissing}
    return armory?.status === 'known'
  }
  if (armory?.status !== 'known' || !record(out)) return false
  const {data} = armory
  if (name === 'character') {
    if (out.status === 'unknown' && args.section === 'equipment') return Object.assign(out, {status: undefined, value: undefined,
      why: undefined, origin: 'blizzard-armory', equipment: gearRows(armory)}) && clean(out)
    if (out.status === 'unknown' && args.section === 'stats') return Object.assign(out, {status: undefined, value: undefined,
      why: undefined, origin: 'blizzard-armory', stats: statsBlock(armory)}) && clean(out)
    if (args.section) return false
    if (out.status === 'unknown') {
      for (const key of Object.keys(out)) if (key !== 'id') delete out[key]
      Object.assign(out, {status: 'known', origin: 'blizzard-armory', ...stamp(armory), level: data.level, class: data.class, race: data.race,
        faction: data.faction, guild: data.guild, equipment: gearRows(armory), stats: statsBlock(armory),
        note: ARMORY_LIMITS})
      return true
    }
    if (out.equipment) return false
    out.equipment = gearRows(armory)
    return true
  }
  if (name === 'talents') {
    if (out.status !== 'unknown') return false
    const {legacy, character} = out
    for (const key of Object.keys(out)) delete out[key]
    Object.assign(out, {character, status: 'known', ...stamp(armory),
      trees: data.talents.map(tree => ({...tree, ...stamp(armory)})), ...(legacy ? {legacy} : {})})
    return true
  }
  if (name === 'loadout_audit' || name === 'upgrade_per_gold' ||
      (name === 'gear_upgrades' && !list(out.slots).some(slot => list(slot.current).length))) {
    if (out.equipment) return false
    out.equipment = gearRows(armory)
    return true
  }
  if (name === 'raid_ready') {
    if (out.hit != null || out.status !== 'known') return false
    out.stats = statsBlock(armory)
    if (out.level == null && Number.isSafeInteger(data.level)) {
      out.level = data.level
      out.level_source = stamp(armory)
      if (out.raid) {
        out.meets_level = data.level >= out.raid.level
        const check = list(out.checklist).find(row => row.check === 'level')
        if (check) check.status = out.meets_level ? 'ready' : 'needs_level'
      }
    }
    return true
  }
  return false
}

function clean(out) {
  for (const key of Object.keys(out)) if (out[key] === undefined) delete out[key]
  return true
}
