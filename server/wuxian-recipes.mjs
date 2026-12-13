import {AUCTION_DAY, AUCTION_HOUR, validAuctionItem} from './public-auctions.mjs'
import {WUXIAN_ORIGIN, WUXIAN_SOURCE, readWuxian, readWuxianTool, reserveWuxianRequest, wuxianDay} from './wuxian-client.mjs'

export const RECIPE_TTL = 30 * AUCTION_DAY
const prefix = 'recipe-cache:'
const retryDelay = 15 * 60_000
const profession = '附魔'
const enchantSkill = 333
const ranks = /^(?:劣质|初级|次级|强效|超强|极效|特效|卓越)/
const spaces = value => String(value ?? '').normalize('NFKC').trim().toLowerCase().replace(/[‐‑–—]/g, '-')
const key = value => spaces(value).replace(/[\s-]/g, '')
const canonical = value => key(value).replace(/^附魔胸甲状态$/, '附魔胸甲属性')
const slots = {cloak: '披风', chest: '胸甲', bracer: '护腕', bracers: '护腕', gloves: '手套',
  boots: '靴子', shield: '盾牌', weapon: '武器', '2h weapon': '双手武器', 'two-handed weapon': '双手武器', ring: '戒指'}
const chineseSlots = [...new Set(Object.values(slots))].sort((a, b) => b.length - a.length)
const stats = {agility: '敏捷', stats: '属性', 'all stats': '属性', 'all attributes': '属性',
  strength: '力量', stamina: '耐力', intellect: '智力', spirit: '精神', health: '生命',
  mana: '法力', defense: '防御', protection: '防护', resistance: '抗性', 'fire resistance': '火焰抗性',
  'shadow resistance': '暗影抗性', 'frost resistance': '冰霜抗性', speed: '速度'}
const rankNames = {minor: '初级', lesser: '次级', greater: '强效', superior: '超强', major: '极效'}
const slotPattern = Object.keys(slots).sort((a, b) => b.length - a.length).join('|')
const englishEnchant = new RegExp('^(?:enchant )?(' + slotPattern + ')(?:\\s*-\\s*|\\s+)(.+)$')
const knownRecipes = new Map([[13419, 'Enchant Cloak - Minor Agility'], [13882, 'Enchant Cloak - Lesser Agility'],
  [13941, 'Enchant Chest - Stats'], [1219587, 'Enchant Cloak - Agility']])
const disputed = 7376 // See enchant 247 in data/enchant_effects.json for the conflicting in-game observation.

const remoteId = (value, kind) => {
  const match = new RegExp('^' + kind + ':(\\d{1,9})$').exec(value)
  return match && validAuctionItem(Number(match[1])) ? Number(match[1]) : null
}
const itemLink = /\[([^\]\r\n]+)\]\(https:\/\/wuxianwow\.com\/item\/(\d{1,9})\)/
const cleanText = (value, max = 300) =>
  typeof value === 'string' && value.trim() && value.length <= max && !/[<>\r\n]/.test(value) ? value.trim() : null
const tableField = (doc, field) => doc.match(new RegExp('^\\| ' + field + ' \\| ([^|\\r\\n]+) \\|\\r?$', 'm'))?.[1]
const heading = (doc, name) => {
  const header = new RegExp('^## ' + name + '[ \t]*\\r?\\n', 'm').exec(doc)
  return header && doc.slice(header.index + header[0].length).split(/^## |^---/m, 1)[0]
}

// The item page links both the recipe and the scroll tooltip. The recipe is authoritative for materials.
function parseItemPage(doc, id) {
  if (Number(tableField(doc, '物品 ID')) !== id) throw Error('Unrecognized Wuxian item page')
  const recipe = Number(heading(doc, '教授配方[^\\n]*')?.match(/\]\(https:\/\/wuxianwow\.com\/recipe\/(\d{1,9})\)/)?.[1])
  return {recipe: validAuctionItem(recipe) ? recipe : null, name: cleanText(doc.match(/^# (.+)/)?.[1], 120)}
}

function parseRecipePage(doc, id) {
  const name = cleanText(doc.match(/^# (.+)/)?.[1], 120)
  const spell = Number(tableField(doc, '法术 ID'))
  const skill = tableField(doc, '专业')?.match(/^\[([^\]]+)\]\(https:\/\/wuxianwow\.com\/profession\/(\d+)\)$/)
  const build = doc.match(/国服客户端 (\d+\.\d+\.\d+\.\d+)/)?.[1]
  if (Number(tableField(doc, '配方 ID')) !== id || !validAuctionItem(spell) || !name || !skill || !build) {
    throw Error('Unrecognized Wuxian recipe page')
  }
  const lines = heading(doc, '材料')?.split(/\r?\n/).filter(line => line.trim()) ?? []
  const reagents = lines.map(line => {
    const match = line.match(new RegExp('^- ' + itemLink.source + ' · ×(\\d{1,6})$'))
    if (!match || !cleanText(match[1], 120) || !validAuctionItem(Number(match[2])) || Number(match[3]) < 1) {
      throw Error('Unreadable Wuxian reagent')
    }
    return {item: Number(match[2]), name: match[1], qty: Number(match[3])}
  })
  if (!reagents.length || reagents.length > 12) return null
  const product = heading(doc, '产出')?.match(itemLink)
  const scrolls = [...(heading(doc, '教授此配方的物品') ?? '').matchAll(new RegExp(itemLink.source, 'g'))]
  const scroll = Number(skill[2]) === enchantSkill ? scrolls.find(row => row[1].startsWith('附魔') && canonical(row[1]) === canonical(name)) : null
  const skillRange = tableField(doc, '技能区间') ?? ''
  const skillAt = color => Number(skillRange.match(new RegExp('(\\d+) 变' + color))?.[1]) || null
  const effectText = cleanText(tableField(doc, '效果'))
  return {recipeId: id, spell, name, ...(knownRecipes.has(spell) ? {nameEn: knownRecipes.get(spell)} : {}),
    profession: skill[1], skillLine: Number(skill[2]), effectText, reagents,
    skillLevels: {learn: Number(tableField(doc, '学习需求（橙）')) || null, yellow: skillAt('黄'), green: skillAt('绿'), grey: skillAt('灰')},
    product: product ? {item: Number(product[2]), name: product[1]}
      : scroll ? {item: Number(scroll[2]), name: scroll[1], kind: 'enchant_scroll'} : null,
    source: {name: WUXIAN_SOURCE, url: WUXIAN_ORIGIN + '/recipe/' + id, clientBuild: build},
    forever_verified: true}
}

function observedEffect(row) {
  if (row.recipeId !== disputed) return row
  return {...row, effectText: '敏捷+1（游戏内记录，当前效果需核对）', effectVerified: false,
    ...(row.effectText ? {providerEffectText: row.effectText} : {}),
    effectNote: 'An in-game record showed +1 Agility for this rank. Check the current in-game tooltip before buying.'}
}

function enchantIntent(value) {
  const text = spaces(value)
  const english = englishEnchant.exec(text)
  if (english) {
    const rank = /^(minor|lesser|greater|superior|major) (.+)$/.exec(english[2])
    const stat = stats[rank?.[2] ?? english[2]]
    if (stat) return {query: '附魔' + slots[english[1]] + (rankNames[rank?.[1]] ?? '') + stat}
  }
  const query = text.replace(/全属性|所有属性/g, '属性')
  // For effect requests, require a specific slot, stat and explicit number.
  const slot = chineseSlots.find(slot => query.includes(slot))
  const stat = Object.values(stats).sort((a, b) => b.length - a.length).find(stat => query.includes(stat))
  const amount = query.match(/\+\s*(\d{1,3})/)
  if (slot && stat && amount) return {query: '附魔' + slot + stat, amount: Number(amount[1])}
  if (text.startsWith('附魔')) return {query: text}
  if (slot && stat && key(text).startsWith(slot)) return {query: '附魔' + text}
  return null
}

export const isEnchantQuery = value => Boolean(enchantIntent(value) || /^(?:enchant\s|item:273\d|附魔)/.test(spaces(value)))

// Compare one slot and one stat family, with the rank kept separately for exact name selection.
function family(value) {
  const name = canonical(value)
  const slot = chineseSlots.find(slot => name.startsWith('附魔' + slot))
  return slot ? slot + ':' + name.slice(2 + slot.length).replace(ranks, '') : null
}
const candidate = row => ({recipeId: row.recipeId, name: row.name,
  ...(row.nameEn ? {nameEn: row.nameEn} : {}), effectText: row.effectText ?? null,
  ...(row.effectVerified === false ? {effectVerified: false, providerEffectText: row.providerEffectText, effectNote: row.effectNote} : {}),
  source: row.source})

function indexRow(row) {
  const recipeId = remoteId(row?.id, 'recipe')
  const name = cleanText(row?.title, 120)
  return recipeId && name ? {recipeId, name, effectText: cleanText(row.effect),
    ...(cleanText(row.profession, 60) ? {profession: row.profession} : {})} : null
}
const queryIsPublicName = query => /^[\p{L}\p{N} +.'’:\-()]{2,120}$/u.test(query)
const professionMatches = (text, row) => !text ||
  spaces(row.profession).includes(spaces(text)) ||
  (row.profession === profession && 'enchanting'.includes(spaces(text)))
const matchesEffect = (row, amount) => row.recipeId !== disputed &&
  new RegExp('\\+\\s*' + amount + '(?!\\d)').test(row.effectText ?? '')

export class WuxianRecipeCache {
  #pending = new Map()

  constructor(kv, fetchImpl, clock = Date.now) {
    const memory = new Map()
    this.kv = kv ?? {get: name => memory.get(name), put: (name, value) => memory.set(name, value),
      delete: name => memory.delete(name), list: () => memory}
    this.fetch = fetchImpl
    this.clock = clock
  }

  async #cached(name, permit, read) {
    const now = this.clock(), storage = prefix + name
    const cached = this.kv.get(storage)
    if (cached?.expires > now) return cached.value
    if (this.#pending.has(storage)) return this.#pending.get(storage)
    if (!reserveWuxianRequest(this.kv, now, permit)) throw Error('Wuxian request budget unavailable')
    const request = (async () => {
      try {
        const value = await read()
        this.kv.put(storage, {expires: now + (value === null ? 6 * AUCTION_HOUR : RECIPE_TTL), value})
        return value
      } catch (error) {
        if (error?.status === 404) {
          this.kv.put(storage, {expires: now + 6 * AUCTION_HOUR, value: null})
          return null
        }
        const retryAt = this.clock() + retryDelay
        if (error?.status === 429) this.kv.put('retryAt', retryAt)
        this.kv.put(storage, {expires: retryAt, value: null})
        throw error
      }
    })()
    this.#pending.set(storage, request)
    try { return await request } finally { this.#pending.delete(storage) }
  }

  #prune() {
    const now = this.clock(), day = wuxianDay(now)
    if (this.kv.get(prefix + 'pruned') === day) return
    for (const [name, row] of this.kv.list({prefix})) if (name.startsWith(prefix) && row?.expires <= now) this.kv.delete(name)
    this.kv.put(prefix + 'pruned', day)
  }

  #page(kind, id, permit, parse) {
    return this.#cached(kind + ':' + id, permit, async () => {
      const page = await readWuxian('/' + kind + '/' + id + '.md', {headers: {Accept: 'text/markdown'}}, this.fetch)
      return parse(page.text, id)
    })
  }

  async #index(permit) {
    const rows = new Map()
    for (let offset = 0; offset < 500; offset += 100) {
      const page = await this.#cached('enchanting:' + offset, permit, async () => {
        const data = await readWuxianTool('recipes', {profession, limit: 100, offset}, this.fetch)
        if (data?.outcome !== 'ok' || !Array.isArray(data.results) || typeof data.has_more !== 'boolean') {
          throw Error('Unrecognized Wuxian enchanting catalog')
        }
        return {rows: data.results.map(indexRow).filter(Boolean), more: data.has_more}
      })
      if (!page) throw Error('Wuxian enchanting catalog is temporarily unavailable')
      for (const row of page.rows) rows.set(row.recipeId, row)
      if (!page.more) return [...rows.values()]
    }
    throw Error('Wuxian enchanting catalog is incomplete')
  }

  #search(query, permit) {
    return this.#cached('search:' + query, permit, async () => {
      const data = await readWuxianTool('search', {query, kind: 'recipe', limit: 20}, this.fetch)
      if (!['ok', 'empty'].includes(data?.outcome) || !Array.isArray(data.results)) throw Error('Unrecognized Wuxian search')
      const rows = data.results.map(indexRow).filter(Boolean)
      return rows.length ? rows : null
    })
  }

  async resolve({query, itemId, recipeId, profession: requestedProfession}) {
    const term = spaces(query)
    const intent = enchantIntent(term)
    if (!itemId && !recipeId && !queryIsPublicName(intent?.query ?? term)) return null
    const permit = {remaining: 10}
    this.#prune()
    try {
      if (validAuctionItem(itemId) && !recipeId) {
        const item = await this.#page('item', itemId, permit, parseItemPage)
        recipeId = item?.recipe
        if (!recipeId && !term) query = item?.name
      }
      const target = intent?.query ?? spaces(query)
      if (!recipeId && !queryIsPublicName(target)) return null
      const all = intent ? await this.#index(permit) : recipeId ? [] : await this.#search(target, permit) ?? []
      const exact = all.filter(row => canonical(row.name) === canonical(target))
      const familyKey = intent ? family(target) : null
      const related = group => group ? all.filter(row => family(row.name) === group && professionMatches(requestedProfession, row)) : []
      const siblings = related(familyKey)
      // The supplied name rank wins. An effect-only request never silently switches to a disputed or different rank.
      const matching = intent?.amount !== undefined
        ? siblings.filter(row => matchesEffect(row, intent.amount))
        : exact.length ? exact : all.filter(row => key(row.name).includes(key(target)))
      const filtered = matching.filter(row => professionMatches(requestedProfession, row))
      const detail = id => this.#page('recipe', id, permit, parseRecipePage)
      const describe = async row => {
        if (!row.effectText || row.recipeId === disputed) {
          const page = await detail(row.recipeId).catch(() => null)
          if (page) return candidate(observedEffect(page))
        }
        return candidate(observedEffect({...row, source: {name: WUXIAN_SOURCE, url: WUXIAN_ORIGIN + '/recipe/' + row.recipeId}}))
      }
      if (!recipeId && filtered.length !== 1) {
        const options = siblings.length ? siblings : filtered
        if (!options.length) return null
        return {candidates: await Promise.all(options.slice(0, 8).map(describe))}
      }
      const record = await detail(recipeId ?? filtered[0].recipeId)
      if (!record || !professionMatches(requestedProfession, record)) return null
      if (itemId && record.product?.item !== itemId) return null
      if (intent?.amount !== undefined && !matchesEffect(record, intent.amount)) return null
      return {recipe: observedEffect(record), siblings: await Promise.all(related(family(record.name)).filter(row => row.recipeId !== record.recipeId)
        .slice(0, 8).map(describe))}
    } catch {
      return null
    }
  }
}
