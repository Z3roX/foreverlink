import assert from 'node:assert/strict'
import {test} from 'node:test'
import {AUCTION_HOUR, detectAuctionHouse} from '../server/public-auctions.mjs'
import {CN_AUCTION_SOURCE, WuxianAuctionCache, readWuxianAuction} from '../server/wuxian-auctions.mjs'
import {withPublicMarket} from '../server/public-market-results.mjs'

const start = Date.parse('2026-12-13T12:00:00Z')
const key = 'cn/pvp/horde'
const stamp = (house = 'pvp-horde', day = '2026-12-13', reliable = true, time = '19:00') => ({
  outcome: 'ok', house: {key: house, label: house, day}, snapshot_day: day, reliable,
  snapshot: {day, collected_at: '北京时间 ' + day + ' ' + time, listings: 930, items_on_sale: 15},
})
const quote = (item = 2589, min = 90) => ({item_id: item, min, q1: min + 5, guidance: min + 10,
  q3: min + 15, quantity: 80, listings: 21})
const itemDoc = (item, house, day, reliable) => ({...stamp(house, day, reliable), view: 'item',
  item_id: item, today: quote(item), sell: {days_of_supply: 1.5}})
const fixture = (options = {}) => {
  const map = new Map()
  const kv = {get: key => map.get(key), put: (key, value) => map.set(key, value), delete: key => map.delete(key),
    list: ({prefix}) => new Map([...map].filter(([key]) => key.startsWith(prefix)))}
  let now = start
  const calls = []
  const cache = new WuxianAuctionCache(kv, async args => {
    calls.push(args)
    return options.reply ? options.reply(args) : args.view === 'prices'
      ? {...stamp(args.house), view: 'prices', results: [quote()]}
      : itemDoc(args.item_id, args.house)
  }, () => now)
  return {cache, calls, map, time: at => { now = at }}
}

test('the MCP client reads JSON and SSE and sends only a numeric item ID and a public house', async () => {
  const doc = itemDoc(2589, 'pvp-horde')
  const reply = {jsonrpc: '2.0', id: 1, result: {content: [{type: 'text', text: JSON.stringify(doc)}]}}
  for (const sse of [false, true]) {
    const result = await readWuxianAuction({house: 'pvp-horde', view: 'item', item_id: 2589}, async (url, req) => {
      assert.equal(url, 'https://wuxianwow.com/mcp')
      assert.equal(req.headers['User-Agent'], 'ForeverLink (+https://github.com/hubeiqiao/foreverlink)')
      assert.deepEqual(JSON.parse(req.body).params.arguments, {house: 'pvp-horde', view: 'item', item_id: 2589})
      return sse ? new Response('event: message\r\ndata: ' + JSON.stringify(reply) + '\r\n\r\n',
        {headers: {'Content-Type': 'text/event-stream'}}) : Response.json(reply)
    })
    assert.deepEqual(result, doc)
  }
})

test('CN caches a reliable quote, caps upstream requests, and retains the last good day on an unreliable refresh', async () => {
  let day = '2026-12-13', reliable = true
  const f = fixture({reply: args => args.view === 'prices'
    ? {...stamp(args.house, day, reliable), view: 'prices', results: [quote()]}
    : itemDoc(args.item_id, args.house, day, reliable)})
  const items = [2589, ...Array.from({length: 15}, (_, i) => 5000 + i)]
  const first = await f.cache.market(key, items)
  assert.equal(f.calls.length, 10)
  assert.equal(first.market.current[2589].median, 100)
  assert.equal(first.market.pendingItems.length, 6)
  assert.match(first.market.snapshot.collected_at, /^北京时间/)
  await f.cache.market(key, [2589])
  assert.equal(f.calls.length, 10)
  f.time(start + 24 * AUCTION_HOUR)
  day = '2026-12-14'
  reliable = false
  assert.equal((await f.cache.market(key, [2589])).market.snapshot.day, '2026-12-13')
  assert.equal(f.calls.length, 11)
  await f.cache.market(key, [2589])
  assert.equal(f.calls.length, 11, 'an unreliable current day does not trigger item retries')
  assert.equal(f.cache.cachedMarket(key, [2589], start + 8 * 24 * AUCTION_HOUR).observedAt, undefined)
})

test('the shared CN budget stops at 300 calls in a Beijing day', async () => {
  const f = fixture()
  for (let i = 0; i < 40; i++) await f.cache.market(key, Array.from({length: 10}, (_, n) => 3000 + i * 10 + n))
  assert.equal(f.calls.length, 300)
  f.time(start + 4 * AUCTION_HOUR)
  await f.cache.market(key, [9876])
  assert.equal(f.calls.length, 301)
})

test('scan matching uses contemporaneous reliable CN house prices without sending own prices', async () => {
  const houses = ['pvp-horde', 'normal-horde', 'rp-horde']
  const f = fixture({reply: args => {
    if (args.view === 'prices') return {...stamp(args.house), view: 'prices', results: []}
    assert.equal(args.house, 'all')
    return {outcome: 'ok', view: 'item', item_id: args.item_id,
      freshness: houses.map(house => ({key: house, collected_at: stamp(house).snapshot.collected_at})),
      houses: houses.map(house => ({house: stamp(house).house, day: '2026-12-13', on_sale: true,
        ...quote(args.item_id, house === 'normal-horde' ? 90 : 290)}))}
  }})
  const sample = Array.from({length: 16}, (_, i) => 5000 + i)
  await f.cache.market(key, [], {ids: sample, at: start})
  await f.cache.runCron()
  let observed
  for (let i = 0; i < 4; i++) observed = await f.cache.market(key, [], {ids: sample, at: start})
  assert.equal(detectAuctionHouse({at: start, prices: sample.map(id => [id, 90])}, observed.candidates), 'cn/normal/horde')
  assert.equal(f.calls.filter(call => call.house === 'all').length, sample.length)
})

test('CN publicMarket credits and links the source, keeps own scan precedence, and marks neutral unavailable', async () => {
  const f = fixture()
  const data = {item: 2589}
  const result = {structuredContent: data, content: [{type: 'text', text: JSON.stringify(data)}]}
  const input = {snapshot: {region: 'CN', characters: [{id: 'owner', faction: 'Horde', auctionMarket: 'market'}],
    auctionScans: {market: {faction: {at: start / 1000 - 60, prices: {2589: [93, 1, 4, 93]}}}}}, owner: 'owner'}
  const load = async ({keys, items}) => [{...(await f.cache.market(keys[0], items)).market, selection: 'assumed'}]
  const out = await withPublicMarket(result, 'price_history', {item: '2589'}, input, null, load, start)
  const market = out.structuredContent.publicMarket
  assert.equal(market.source, CN_AUCTION_SOURCE)
  assert.match(market.credit, /无限图鉴 wuxianwow\.com/)
  assert.equal(market.link, 'https://wuxianwow.com/ah?h=pvp-horde')
  assert.equal(market.houses[0].items[0].preferred, 'ownScan')
  assert.equal(market.houses[1].status, 'unavailable')
  assert.equal('removedQuantity' in market.houses[0].items[0], false)
  const aged = await withPublicMarket(result, 'price_history', {item: '2589'}, input, null, load, start + 36 * AUCTION_HOUR)
  assert.equal(aged.structuredContent.publicMarket.houses[0].items[0].stale, true)
  const expired = await withPublicMarket(result, 'price_history', {item: '2589'}, input, null, load, start + 7 * 24 * AUCTION_HOUR)
  assert.equal(expired.structuredContent.publicMarket.houses[0].items.length, 0)
  assert.equal(expired.structuredContent.publicMarket.houses[0].snapshot, undefined)
  const neutral = await withPublicMarket(result, 'price_history', {item: '2589', house: 'neutral'}, input, null,
    () => assert.fail('CN neutral must not contact a provider'), start)
  assert.equal(neutral.structuredContent.publicMarket.houses[0].reason, 'Not available from public source')
})
