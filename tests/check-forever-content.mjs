import assert from 'node:assert/strict'
import registry from '../data/forever_content.json' with {type: 'json'}
import {instanceInfo} from '../server/forever-content.mjs'
import {extractChanges, parseTopic, refreshNews, relevantNews} from '../server/forever-news.mjs'
import {executeTool, resolveTool, tools} from '../server/tool-query.mjs'

const now = Date.parse('2026-12-10T01:00:00Z')
const profile = {id: 'synthetic', job: 'HUNTER', level: 60, context: {saved_at: {}, attune: [
  {id: '1', name: 'Molten Core', group: 'RAIDS', percent: 25, next: []},
  {id: '2', name: 'Naxxramas', group: 'RAIDS', percent: 12, next: []},
  {id: '3', name: 'Zul’Gurub', group: 'RAIDS', percent: 12, next: []},
  {id: '4', name: 'Seal of Ascension', group: 'KEYS', percent: 35, key_items: [12344],
    next: [{name: 'Collect the key', type: 'Item', wowhead: 12344}]},
]}}
const snapshot = {characters: [profile], goals: {raid_dates: [{date: '2026-12-11', instance: 'BWL'}]}}
const live = {currentCharacter: profile.id, characters: {[profile.id]: {sections: {rep: {
  eventTime: now / 1000 - 10, data: {factions: [{name: 'The Watchers', standing: 5, label: 'Friendly', value: 4500}]},
}}}}}
const db = {source: 'QuestieDB (Forever) TOC data', items: {12344: {n: 'Seal of Ascension'}}, quests: {}, npcs: {}}
const call = (name, args = {}) => executeTool(name, args, {snapshot, live, db}, now / 1000)
assert.equal(tools.length, 10)
assert.equal(resolveTool('journal', {view: 'news'}), 'official_news')
for (const [category, entries] of Object.entries(registry)) {
  assert.ok(Array.isArray(entries) && entries.length)
  for (const row of entries) {
    assert.ok(row.name && Array.isArray(row.aliases))
    assert.match(row.verified_at, /^\d{4}-\d{2}-\d{2}$/)
    assert.ok(row.source.length && row.source.every(src => new URL(src).protocol === 'https:'))
    assert.ok(['confirmed', 'unconfirmed', 'removed'].includes(row.status))
    if (category === 'not_in_forever') assert.equal(row.status, 'removed')
  }
}
assert.equal(instanceInfo('AQ40').status, 'unconfirmed')
const requirements = call('attunements')
assert.doesNotMatch(JSON.stringify(requirements), /Molten Core|Naxxramas/)
assert.equal(requirements.attunements.find(a => a.id === '3').status, 'unverified_for_forever')
assert.equal(requirements.attunements.find(a => a.id === '3').percent, undefined)
assert.equal(requirements.attunements.find(a => a.id === '4').forever_verified, true)
const onyxia = requirements.raid_access.find(r => r.name === "Onyxia's Lair").attunement
assert.equal(onyxia.status, 'required')
assert.equal(onyxia.item, 16309)
assert.ok(onyxia.owned === null || Number.isInteger(onyxia.owned))
const raid = call('raid_ready', {instance: 'Barrow Deeps'})
assert.equal(raid.raids.length, 3)
assert.equal(raid.attunement.status, 'not_required')
assert.equal(raid.raid.gates[0].standing, 'Friendly')
assert.equal(raid.raid.gates[0].after_bosses, 5)
assert.equal(raid.upcoming.length, 0)
// Before Barrow Deeps opens there is no Watchers standing to observe or earn.
const early = Date.parse('2026-12-07T12:00:00Z') / 1000
const noRep = {currentCharacter: profile.id, characters: {[profile.id]: {sections: {}}}}
const earlyCall = (name, args = {}) => executeTool(name, args, {snapshot, live: noRep, db}, early)
const earlyGate = earlyCall('raid_ready', {instance: 'Barrow Deeps'}).raid.gates[0]
assert.equal(earlyGate.gate_status, 'not_yet_available')
assert.equal(earlyGate.available_from, '2026-12-09T23:00:00Z')
assert.equal(earlyGate.standing, null)
assert.match(earlyGate.why, /^Barrow Deeps opens .*before then\.$/)
const earlyRep = earlyCall('reputation_plan', {faction: 'The Watchers'})
assert.equal(earlyRep.status, 'not_yet_available')
assert.equal(earlyRep.available_from, '2026-12-09T23:00:00Z')
assert.match(earlyRep.reason, /^Barrow Deeps opens /)
const lateGate = executeTool('raid_ready', {instance: 'Barrow Deeps'}, {snapshot, live: noRep, db}, now / 1000).raid.gates[0]
assert.equal(lateGate.gate_status, 'unconfirmed')
assert.equal(executeTool('reputation_plan', {faction: 'The Watchers'}, {snapshot, live: noRep, db}, now / 1000).status, 'unknown')
// A Chinese game client must not hide English item names from lookups or English answers.
const zhClient = {currentCharacter: profile.id, characters: {[profile.id]: {sections: {prices: {eventTime: now / 1000 - 10,
  data: {prices: [{id: 12359, name: '瑟银锭'}, {id: 6948, name: '炉石'}]}}}}}}
const named = {...snapshot, auctionItems: {itemNames: {12359: 'Thorium Bar'}, itemNamesZh: {12359: '瑟银锭'}}}
const priceCall = (name, args) => executeTool(name, args, {snapshot: named, live: zhClient, db}, now / 1000)
assert.equal(priceCall('price_history', {item: 'Thorium Bar'}).name, 'Thorium Bar')
assert.equal(priceCall('price_history', {item: '瑟银锭', lang: 'zh'}).item, 12359)
assert.equal(priceCall('price', {item: 'Thorium Bar'}).item, 12359)
assert.equal(priceCall('price', {item: 'No Such Item'}).status, 'unknown')
assert.equal(priceCall('price_history', {item: 6948}).name, '炉石')
for (const name of ['MC', 'BWL', 'Naxxramas', '7848']) {
  assert.equal(call('quest_chain', {quest: name}).status, 'not_in_forever')
}
for (const name of ['MC', 'BWL', 'Naxxramas']) {
  assert.equal(call('raid_ready', {instance: name}).status, 'not_in_forever')
  assert.equal(call('gear_upgrades', {where: name}).status, 'not_in_forever')
}
for (const name of ['gear_upgrades', 'raid_ready', 'loadout_audit', 'whoami']) {
  assert.ok(call(name).recent_changes.some(post => post.url.endsWith('/2403040/19')))
}
assert.match(call('official_news').changes[0].changes[0].text, /Hunter’s Mark/)
assert.equal(call('official_news', {since: '2026-12-09'}).changes.length, 0)

const cooked = '<h2>Classes</h2><ul><li>Hunter<ul><li>Arcane Shot deals less damage.</li><li>Hunter’s Mark changed.</li></ul></li><li>Mage<ul><li>Arcane Blast changed.</li></ul></li></ul>'
assert.equal(extractChanges(cooked, '').find(row => row.text.includes('Shot')).tags.includes('hunter'), true)
assert.equal(extractChanges(cooked, '').find(row => row.text.includes('Blast')).tags.includes('mage'), true)
const config = {base: 'https://us.forums.blizzard.com', categoryIds: [347], seededTopics: []}
const topic = {id: 2403040, category_id: 347, title: 'WoW: Forever Hotfixes', post_stream: {stream: [1001, 1002, 1003], posts: [
  {id: 1001, post_number: 19, staff: true, created_at: new Date(now - 1000).toISOString(), cooked},
  {id: 1002, post_number: 20, staff: false, created_at: new Date(now).toISOString(), cooked: '<li>Fake blue post.</li>'},
]}}
assert.equal(parseTopic(topic, config).length, 1)
assert.equal(parseTopic({...topic, category_id: 1, title: 'Classic Era Hotfixes'}, config).length, 0)
const longChanges = extractChanges('<ul>' + '<li>Hunter changed. '.repeat(1000) + '</ul>', 'Forever Hotfixes')
assert.ok(longChanges.reduce((total, row) => total + row.heading.length + row.text.length, 0) <= 400)

let cache = {}, requests = []
const fetcher = async (url, {headers}) => {
  requests.push({url, headers})
  if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /en/wow/search.json')
  if (url.endsWith('/t/2403040.json')) return Response.json(topic, {
    headers: {ETag: '"fixture-v1"', 'Last-Modified': new Date(now).toUTCString()},
  })
  if (url.includes('/t/2403040/posts.json?')) {
    assert.deepEqual(new URL(url).searchParams.getAll('post_ids[]'), ['1003'])
    return Response.json({post_stream: {posts: [
      {id: 1003, post_number: 21, admin: true, created_at: new Date(now).toISOString(),
        cooked: '<h2>Alchemy</h2><ul><li>Potions now last longer.</li></ul>'},
    ]}})
  }
  return Response.json({})
}
const refresh = (at, fetch = fetcher) => refreshNews({region: 'US', state: cache, now: at, fetcher: fetch, save: updated => {cache = updated}})
await refresh(now)
assert.equal(cache.posts.length, 2)
assert.equal(cache.checkedAt, now)
const player = live.characters[profile.id]
player.recipes = {Alchemy: {}}
const filtered = relevantNews(cache, snapshot, live, profile.id, now / 1000)
assert.equal(filtered.changes[0].changes[0].tags.includes('alchemy'), true)
assert.ok(filtered.changes.flatMap(post => post.changes).every(c => !c.tags.includes('mage')))
delete player.recipes
assert.ok(requests.every(row => row.url.startsWith(config.base) && row.headers['User-Agent'].startsWith('ForeverLink')))
assert.ok(!requests.some(row => row.url.includes('/search.json')))
const firstCount = requests.length
await refresh(now + 1000)
assert.equal(requests.length, firstCount)
await refresh(now + 30 * 60_000, async (url, options) => {
  if (url.endsWith('/t/2403040.json')) {
    assert.equal(options.headers['If-None-Match'], '"fixture-v1"')
    assert.equal(options.headers['If-Modified-Since'], new Date(now).toUTCString())
    return new Response(null, {status: 429, headers: {'Retry-After': '3600'}})
  }
  return fetcher(url, options)
})
assert.ok(cache.blockedUntil >= now + 90 * 60_000)
assert.equal(cache.posts.length, 2)
console.log('Forever content, raid access, provenance, official news cache and rate controls passed.')
