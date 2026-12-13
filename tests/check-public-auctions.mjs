import assert from 'node:assert/strict'
import {test} from 'node:test'
import {
  AUCTION_HOUR, AUCTION_ROW_BYTES, auctionClient, auctionDemand, auctionSlot, auctionTargets, detectAuctionHouse, packAuctionRows,
  parseAuctionIndex, parseAuctionListings, summarizeAuctions, unpackAuctionSummary,
} from '../server/public-auctions.mjs'
import {withPublicMarket} from '../server/public-market-results.mjs'

const now = Date.parse('2026-12-13T14:00:00Z')
const id = 'test-id', secret = 'test-secret'
const credentials = {BLIZZARD_CLIENT_ID: id, BLIZZARD_CLIENT_SECRET: secret}
const listing = (id, item, quantity, pricing, time_left = 'LONG') =>
  ({id, item: {id: item, extra: 'discard'}, quantity, time_left, ...pricing, seller: 'do-not-store'})

test('OAuth uses client credentials, caches until expiry and starts no requests without both secrets', async () => {
  let time = now
  const calls = []
  const client = auctionClient(credentials, async (url, init) => {
    calls.push([String(url), init])
    return Response.json({access_token: 'test-token', expires_in: 3600})
  }, () => time)
  assert.equal(auctionClient({BLIZZARD_CLIENT_ID: id}), null)
  assert.equal(await client.token(), 'test-token')
  assert.deepEqual(calls[0], ['https://oauth.battle.net/token', {
    method: 'POST', redirect: 'manual', signal: calls[0][1].signal,
    headers: {Authorization: 'Basic ' + btoa(id + ':' + secret), 'Content-Type': 'application/x-www-form-urlencoded'},
    body: 'grant_type=client_credentials',
  }])
  time += AUCTION_HOUR / 2
  await client.token()
  assert.equal(calls.length, 1)
  time += AUCTION_HOUR / 2
  await client.token()
  assert.equal(calls.length, 2)
})

test('all supported regions validate reported IDs against the index names', () => {
  const auctions = [{id: 110, name: 'Alliance Auction House'}, {id: 111, name: {en_US: 'Alliance Auction House'}},
    {id: 117, name: 'Blackwater Auction House'}, {id: 114, name: 'Horde Auction House (Normal)'},
    {id: 116, name: 'Alliance Auction House'}, {id: 123, name: 'Alliance Auction House (Normal)'}]
  for (const region of ['eu', 'us', 'kr', 'tw']) {
    assert.deepEqual(parseAuctionIndex(region, {auctions}), {
      'normal/alliance': 111, 'normal/neutral': 117, 'normal/horde': 114, 'pvp/alliance': 110,
    })
    assert.equal(auctionSlot(region + '/normal/horde').mapping, region === 'eu' ? 'reported' : 'inferred')
  }
  assert.throws(() => parseAuctionIndex('eu', {houses: []}))
  assert.deepEqual(auctionDemand('EU', 'Horde'), ['eu/normal/horde', 'eu/normal/neutral'])
  assert.deepEqual(auctionDemand('KR', null), ['kr/normal/neutral'])
  assert.deepEqual(auctionDemand('CN', 'Horde'), [])
})

test('house detection needs a clear winner, fifteen overlaps, and contemporaneous snapshots', () => {
  const scan = {at: now, prices: Array.from({length: 20}, (_, i) => [i + 1, 100 + i])}
  const candidate = (key, matches, overlap = 20, observedAt = now) => ({key, observedAt,
    prices: scan.prices.slice(0, overlap).map(([item, price], i) => [item, i < matches ? price * 1.019 : price * 1.2])})
  const normal = candidate('eu/normal/alliance', 8)
  const pvp = candidate('eu/pvp/alliance', 19)
  assert.equal(detectAuctionHouse(scan, [normal, pvp]), pvp.key)
  assert.equal(detectAuctionHouse(scan, [candidate(normal.key, 19), pvp]), null)
  assert.equal(detectAuctionHouse(scan, [normal, candidate(pvp.key, 14, 14)]), null)
  assert.equal(detectAuctionHouse(scan, [normal, candidate(pvp.key, 20, 20, now - 4 * AUCTION_HOUR)]), null)
  assert.equal(detectAuctionHouse(scan, [candidate(normal.key, 17), pvp]), null)
})

test('both feeds merge prices while preserving commodity provenance and separate listing identities', async () => {
  const auctions = parseAuctionListings({id: 111, auctions: [listing(1, 42, 2, {buyout: 100})]}, 111)
  const commodities = parseAuctionListings({auctions: [listing(1, 42, 6, {unit_price: 10})]}, 111, true)
  const first = await summarizeAuctions([auctions, commodities], [], [], 'fixture-salt')
  assert.deepEqual(unpackAuctionSummary(first.items.get(42)), {
    minUnitPrice: 10, p25: 10, median: 10, totalQuantity: 8, listingCount: 2, removedQuantity: null, commodity: true,
  })
  const empty = parseAuctionListings({auctions: []}, 111, true)
  const next = await summarizeAuctions([auctions, empty], first.diffRows, [0, AUCTION_HOUR], 'fixture-salt')
  assert.equal(unpackAuctionSummary(next.items.get(42)).removedQuantity, 6)
  assert.equal(unpackAuctionSummary(next.items.get(42)).commodity, false)
})

test('quantiles use units, bid-only rows count as supply, and removals exclude possibly expired listings', async () => {
  const previous = parseAuctionListings({id: 111, auctions: [
    listing(1, 42, 2, {unit_price: 50, buyout: 800}),
    listing(2, 42, 6, {buyout: 60}),
    listing(3, 42, 1, {bid: 1}, 'SHORT'),
    listing(4, 43, 8, {buyout: 80}, 'MEDIUM'),
    listing(5, 44, 4, {buyout: 35}, 'VERY_LONG'),
  ]}, 111)
  const first = await summarizeAuctions([previous], [], [], 'fixture-salt')
  assert.deepEqual(unpackAuctionSummary(first.items.get(42)), {
    minUnitPrice: 10, p25: 10, median: 10, totalQuantity: 9, listingCount: 3, removedQuantity: null, commodity: false,
  })
  assert.equal(unpackAuctionSummary(first.items.get(44)).minUnitPrice, 8.75)
  assert.ok(!JSON.stringify(first.diffRows).match(/seller|do-not-store|extra|LONG/))
  assert.equal(typeof first.diffRows[0][0], 'string')
  const current = parseAuctionListings({id: 111, auctions: [listing(1, 42, 2, {unit_price: 50})]}, 111)
  const next = await summarizeAuctions([current], first.diffRows, [AUCTION_HOUR], 'fixture-salt')
  assert.equal(unpackAuctionSummary(next.items.get(42)).removedQuantity, 6)
  assert.equal(next.items.has(43), false)
  assert.deepEqual(unpackAuctionSummary(next.items.get(44)), {
    minUnitPrice: null, p25: null, median: null, totalQuantity: 0, listingCount: 0, removedQuantity: 4, commodity: false,
  })
  assert.throws(() => parseAuctionListings({id: 111}, 111))
  assert.throws(() => parseAuctionListings({id: 111, auctions: [{quantity: 5}]}, 111))
  assert.throws(() => parseAuctionListings({id: 112, auctions: []}, 111))
})

test('cron prioritizes oldest attempts, caps house attempts and excludes elapsed demand or backoff', () => {
  const eligible = Array.from({length: 10}, (_, i) => ({key: String(i), demandAt: now - i, triedAt: now - (i + 1) * AUCTION_HOUR}))
  const entries = [...eligible, {key: 'old', demandAt: now - 49 * AUCTION_HOUR},
    {key: 'retry', demandAt: now, retryAt: now + 1}, {key: 'same-hour', demandAt: now, triedAt: now - 1}]
  assert.deepEqual(auctionTargets(entries, now).map(row => row.key), ['9', '8', '7', '6', '5', '4', '3', '2'])
})

test('large snapshots split without skipping records or exceeding a DO row', () => {
  const rows = Array.from({length: 68_000}, (_, i) => [i + 1, [1234567, 1234567, 1234567, 100, 10, 1000]])
  const shards = packAuctionRows(rows, 256)
  assert.ok(shards.length > 1)
  assert.ok(shards.every(shard => Buffer.byteLength(shard.json) <= AUCTION_ROW_BYTES))
  assert.deepEqual(shards.flatMap(shard => JSON.parse(shard.json)), rows)
  assert.deepEqual([shards[0].first, shards.at(-1).last], [1, 68_000])
})

test('tool enrichment marks age and preserves a response that has no room for a quote', async () => {
  const input = {snapshot: {region: 'EU', characters: [{id: 'fixture-owner', faction: 'Horde'}]}, owner: 'fixture-owner'}
  const load = async () => [{house: 'faction', label: 'Horde · Normal', region: 'eu', mapping: 'reported', selection: 'assumed',
    observedAt: now - 4 * AUCTION_HOUR, fetchedAt: now - 4 * AUCTION_HOUR + 3000,
    current: {42: [50, 60, 70, 200, 4, 15]}, history: {}}]
  const result = data => ({structuredContent: data, content: [{type: 'text', text: JSON.stringify(data)}]})
  const price = result({item: 42})
  const resolve = base => withPublicMarket(base, 'price', {item: '42'}, input, null, load, now)
  const {publicMarket} = (await resolve(price)).structuredContent
  assert.equal(publicMarket.houses[0].label, 'Horde · Normal (assumed)')
  assert.equal(publicMarket.houses[0].ageHours, 4)
  assert.equal(publicMarket.houses[0].stale, true)
  assert.equal(publicMarket.houses[0].items[0].preferred, 'publicMarket')
  const crowded = result({item: 42, value: 'x'.repeat(23_800)})
  assert.equal(await resolve(crowded), crowded)
})
