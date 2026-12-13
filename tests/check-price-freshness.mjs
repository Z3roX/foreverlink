// node tests/check-price-freshness.mjs: the newest observation wins, every price carries its time and age,
// and a price seen only before the newest full scan is labelled stale and never offered as current.
import assert from 'node:assert/strict'
import { liveQuery, priceBook } from '../server/live-tools.mjs'
import { assembleState, callTool } from '../server/mcp-core.mjs'
import { resolveTool, tools } from '../server/tool-query.mjs'

const DAY = 86400
const now = Date.UTC(2026, 11, 9, 20) / 1000
const owner = 'fixture-owner'
const BOOK = 18361, ORE = 2, DUST = 3
// Newest faction full scan, ten minutes old: ore listed; the class book is not in it.
const scan = {at: now - 600, market: 'faction', items: [[ORE, 100, 4, 4, 100, [[100, 4]]]], ref: []}
// Auctionator's last-seen book price comes from two days earlier, before the newest scan.
const twoDaysAgo = new Date((now - 2 * DAY) * 1000).toISOString().slice(0, 10)
const snap = {characters: [{id: owner, market: 'm', savedRecipes: {vendor: {[BOOK]: [30000, null, 0]}}}],
  markets: {m: {[BOOK]: {copper: 29400, scanDay: twoDaysAgo}}}}
const live = {currentCharacter: owner, characters: {[owner]: {sections: {ahScan: {data: scan}}}}}

const book = priceBook(live.characters[owner], snap, snap.characters[0], now, 'faction', [BOOK, ORE])
const old = book[BOOK]
assert.equal(old.current, false, 'a price missing from the newest scan is not current')
assert.equal(old.stale, true)
assert.equal(old.kind, 'last_seen')
assert.equal(old.seen.slice(0, 10), twoDaysAgo)
assert.ok(old.ageDays >= 2)
assert.equal(old.notInNewestScan, new Date(scan.at * 1000).toISOString())
assert.match(old.label, new RegExp(`stale.*${twoDaysAgo}`))
const fresh = book[ORE]
assert.deepEqual([fresh.current, fresh.stale, fresh.kind, fresh.ageSeconds], [true, false, 'lowest', 600])
assert.equal(fresh.seen, new Date(scan.at * 1000).toISOString())

// price_history states the newest scan and keeps the old price out of "current".
const h = liveQuery(snap, live, 'price_history', {item: String(BOOK), house: 'faction'}, now)
assert.deepEqual([h.series.faction.newestScan.at, h.series.faction.newestScan.listed], [new Date(scan.at * 1000).toISOString(), false])
assert.equal(h.series.faction.quote.current, false)
assert.ok(h.warnings.some(w => w.code === 'not_in_newest_scan'))
const args = {view: 'price', item: String(BOOK), lang: 'zh'}
const price = state => callTool(resolveTool('economy', args), args, assembleState(snap, state, null), now).structuredContent
assert.equal(price(live).history, undefined, 'a saved quote is not daily history')
const withHistory = {...live, priceHistory: {[owner]: {faction: {[BOOK]: [[Math.floor(now / DAY) - 2, 29400, null, 5]]}}}}
const {history: pointer} = price(withHistory)
assert.equal(pointer.tool, 'economy')
assert.deepEqual(pointer.args, {view: 'history', item: String(BOOK), id: owner, lang: 'zh'})
const follow = callTool(resolveTool(pointer.tool, pointer.args), pointer.args, assembleState(snap, withHistory, null), now).structuredContent
assert.equal(follow.series.faction.days[0].lowest, 29400)
assert.match(tools.find(tool => tool.name === 'economy').inputSchema.properties.view.description, /history.+trends/i)
// Flip finders never treat it as a buy.
assert.ok(!liveQuery(snap, live, 'vendor_flips', {}, now).buyAndVendor.items.some(x => x.item === BOOK))

// Newest wins: a same-house addon read from a minute ago beats a four-day-old full scan.
const oldScan = {at: now - 4 * DAY, market: 'faction', items: [[DUST, 500, 9, 9, 500, [[500, 9]]]], ref: []}
const read = {eventTime: now - 60, data: {market: 'faction', prices: [{id: DUST, min: 900, ageDays: 0}]}}
const live2 = {currentCharacter: owner, characters: {[owner]: {sections: {ahScan: {data: oldScan}, prices: read}}}}
const newer = priceBook(live2.characters[owner], {characters: [{id: owner}]}, {id: owner}, now, 'faction', [DUST])[DUST]
assert.equal(newer.copper, 900)
assert.equal(newer.current, true)
assert.ok(newer.seen && Number.isFinite(newer.ageDays), 'every price carries its time and age')
// Alone, the four-day-old scan is still the newest scan: kept, but stale by age.
const aged = priceBook({sections: {ahScan: {data: oldScan}}}, {characters: [{id: owner}]}, {id: owner}, now, 'faction', [DUST])[DUST]
assert.deepEqual([aged.copper, aged.stale, aged.ageDays], [500, true, 4])
console.log('price freshness ok')
