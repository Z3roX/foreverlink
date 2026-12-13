import assert from 'node:assert/strict'
import {test} from 'node:test'
import {ArmoryCache, fetchArmory, loadArmory} from '../server/armory.mjs'
import worker from '../server/worker.mjs'

// Synthetic character only. Never paste a downloaded Armory page or a real character into this file.
const link = {region: 'us', slug: 'testy-fixturewood'}
const next = {region: 'eu', slug: 'tippy-fixtureleaf'}
const asOf = '2026-12-07T09:15:00Z'
const windowMs = 30 * 60 * 1000
const notFound = 'The Armory shows a character from level 10 after it logs out.'
const profile = {
  slug: link.slug, surname: 'Fixturewood', level: 60, class: {id: 3, name: 'Hunter', slug: 'hunter'},
  race: {name: 'Night Elf'}, faction: {name: 'Alliance'}, gender: {name: 'Female'}, guild: {name: 'Fixture Guild'},
  lastUpdatedTimestamp: {epoch: Date.parse(asOf), iso8601: asOf}, isOutdated: false,
  media: [{url: 'https://fixture.invalid/avatar'}], pvp: {rating: 2222},
  gear: {
    ranged: {
      id: 123456, name: 'Fixture Bow of the Falcon', quality: {type: 'RARE', name: 'Rare'},
      enchantments: [{enchantment_id: 17, display_string: 'Fixture Scope', source_item: {id: 123, name: 'Scope Kit'}}],
      stats: [{type: {type: 'AGILITY', name: 'Agility'}, value: 8, display: {display_string: '+8 Agility'}},
        {type: {type: 'HIT_RATING', name: 'Hit'}, value: 10, display: {display_string: '+10 Hit'}, is_equip_bonus: true},
        ...Array.from({length: 11}, (_, i) => ({type: {type: 'STAMINA', name: 'Stamina'}, value: i,
          display: {display_string: '+' + i + ' Stamina'}}))],
      spells: [{description: 'Equip: Adds {speed} "quoted" and \\escaped.'}, {description: 'A'.repeat(301)},
        ...Array.from({length: 3}, () => ({description: 'Equip: Synthetic effect.'}))],
      set: {name: 'Fixture Set'}, durability: 47, inventory_type: 'RANGED',
    },
    hand: {
      id: 223344, name: 'Fixture Grips', quality: 'Uncommon', enchantments: [],
      stats: [{type: {type: 'SPELL_HIT_RATING', name: 'Spell Hit'}, value: 4, display: {display_string: '+4 Spell Hit'}}],
      spells: [{description: 'Equip: Improves your chance to hit by 1%.'},
        {description: 'Equip: Improves your chance to hit with spells by 2%.'}],
    },
    leftFinger: {
      id: 334455, name: 'Fixture Band', quality: 'Epic',
      spells: [{description: 'Equip: Improves your chance to hit with ranged weapons by 1.0%.'}],
    },
  },
  specs: [{active: true, name: 'Marksmanship', spentPoints: 31,
    talents: [{id: 1, name: 'Fixture Shot', rank: 5, description: 'Fixture talent.'}]},
  {active: false, name: 'Survival', spentPoints: 20, talents: []}],
  stats: {groups: [
    {name: 'Attributes', stats: [{enum: 'AGILITY', slug: 'agility', value: 200, details: 'omit this'}]},
    {name: 'Attack', stats: [{enum: 'RANGED_CRIT', value: '6%'}, {enum: 'RANGED_ATTACK_POWER', value: 700}]},
    {name: 'Spell', stats: [{enum: 'SPELL_CRIT', value: 2.5}, {enum: 'SPELL_POWER', value: 0}]},
  ]},
  professions: {primaries: [{id: 202, name: 'Engineering', tiers: [{id: 1, name: 'Engineering', skillPoints: 285, maxSkillPoints: 300}]}],
    secondaries: [{id: 185, name: 'Cooking', tiers: [{id: 2, name: 'Cooking', skillPoints: 150, maxSkillPoints: 225}]}]},
}
const html = (character = profile) => '<html><script>var characterProfileInitialState = ' +
  JSON.stringify({character, ignore: 'a string with }]; and \\"'}) + '; throw Error("must not run")</script></html>'
const respond = (body, status = 200) => async () => new Response(body, {status})
const good = respond(html())

test('fetches the official locale and extracts only normalized JSON', async () => {
  const result = await fetchArmory({...link, slug: 'Testy-Fixturewood'}, async (url, options) => {
    assert.equal(String(url), 'https://worldofwarcraft.blizzard.com/en-us/forever/us/armory/character/testy-fixturewood')
    assert.match(new Headers(options.headers).get('User-Agent'), /Mozilla/)
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'manual')
    assert.ok(options.signal instanceof AbortSignal)
    return good()
  })
  assert.equal(result.status, 'known')
  assert.equal(result.source, 'armory')
  assert.equal(result.as_of, asOf)
  assert.equal(result.url, 'https://worldofwarcraft.blizzard.com/en-us/forever/us/armory/character/testy-fixturewood')
  const {data} = result
  assert.deepEqual([data.level, data.class, data.race, data.faction, data.guild, data.lastUpdated, data.isOutdated],
    [60, 'Hunter', 'Night Elf', 'Alliance', 'Fixture Guild', asOf, false])
  const [bow, grips, band] = data.gear
  assert.deepEqual([bow.slot, bow.id, bow.name, bow.quality, bow.setName],
    ['ranged', 123456, 'Fixture Bow of the Falcon', 'Rare', 'Fixture Set'])
  assert.deepEqual(bow.enchant, {id: 17, text: 'Fixture Scope', effectText: 'effect unknown — check in game', sourceItem: {id: 123, name: 'Scope Kit'}})
  assert.deepEqual(bow.stats.slice(0, 2), ['+8 Agility', '+10 Hit'])
  assert.equal(bow.stats.length, 12)
  assert.equal(bow.equipEffects.length, 4)
  assert.equal(bow.equipEffects[0], profile.gear.ranged.spells[0].description)
  assert.equal(bow.equipEffects[1].length, 300)
  assert.equal(grips.enchant, null)
  assert.equal(grips.quality, 'Uncommon')
  assert.equal(band.slot, 'leftFinger')
  assert.deepEqual(data.talents, [
    {name: 'Marksmanship', points: 31, active: true, talents: [{name: 'Fixture Shot', rank: 5}]},
    {name: 'Survival', points: 20, active: false, talents: []},
  ])
  assert.deepEqual(data.stats[0], {name: 'Attributes', stats: [{enum: 'AGILITY', value: 200}]})
  assert.equal(data.stats[2].stats[1].value, 0)
  assert.deepEqual(data.hitFromGear, {
    rating: {physical: 10, spell: 4},
    percent: {melee: 1, ranged: 2, spell: 2},
    note: data.hitFromGear.note,
  })
  assert.match(data.hitFromGear.note, /rating/i)
  assert.deepEqual(data.professions, [{name: 'Engineering', skill: 285, max: 300}, {name: 'Cooking', skill: 150, max: 225}])
  assert.doesNotMatch(JSON.stringify(result), /avatar|2222|details|durability|inventory_type|surname|Fixturewood|Female/)
  const eu = await fetchArmory({region: 'eu', slug: 'Éthë-林木'}, async url => {
    assert.match(String(url), /\/en-gb\/forever\/eu\/armory\/character\/%C3%A9th%C3%AB-%E6%9E%97%E6%9C%A8$/)
    return new Response(html({...profile, slug: 'éthë-林木'}))
  })
  assert.equal(eu.status, 'known')
})

test('separates absent profiles from format, HTTP and transport failures', async () => {
  for (const status of [404, 500]) {
    assert.deepEqual(await fetchArmory(link, respond('<h1>Missing</h1>', status)), {status: 'not_found', reason: notFound})
  }
  for (const mock of [respond('<script>no state</script>'), respond(html(), 500), respond('', 403),
    respond('', 302), respond('<script>var characterProfileInitialState = {"character":[}</script>'),
    respond('<script>var characterProfileInitialState = {"character":,}</script>'),
    respond('<script>var characterProfileInitialState = {"character":{"slug":"testy-fixturewood"'),
    respond('<script>var characterProfileInitialState = "x";</script>'),
    respond(html({...profile, slug: next.slug})), respond('<script>var characterProfileInitialState = {"character":{}};</script>'),
    async () => { throw Error('sensitive exception details') }]) {
    const result = await fetchArmory(link, mock)
    assert.equal(result.status, 'unavailable')
    assert.ok(result.reason)
    assert.doesNotMatch(result.reason, /sensitive exception/)
  }
})

test('rejects oversized streams and invalid paths before they can be used', async () => {
  let cancelled = false
  const mock = async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)) },
    cancel() { cancelled = true },
  }))
  assert.equal((await fetchArmory(link, mock)).status, 'unavailable')
  assert.ok(cancelled)
  const declared = async () => new Response('x', {headers: {'Content-Length': String(3 * 1024 * 1024)}})
  assert.equal((await fetchArmory(link, declared)).status, 'unavailable')
  let requests = 0
  for (const attempt of [null, {region: 'kr', slug: link.slug}, {...link, slug: 'a-b'},
    {...link, slug: 'testy-fixturewood\n'}, {...link, slug: 'testy/fixturewood'}, {...link, slug: 'testy-%2Fwood'},
    {...link, slug: 'testy-fixture-wood'}, {...link, slug: 'testy-' + 'w'.repeat(25)}, {...link, slug: 123},
    {...link, slug: '../testy-x'}]) {
    assert.equal((await fetchArmory(attempt, async () => { requests++ })).status, 'unavailable')
  }
  assert.equal(requests, 0)
})

test('persists one link and throttles per account across replacement, failures and new cache instances', async () => {
  let record, requests = 0
  let now = Date.parse(asOf)
  const store = {read: () => record, write: value => { record = structuredClone(value) }}
  const fetchImpl = async url => {
    requests++
    const slug = String(url).split('/').at(-1)
    return requests === 3 ? new Response('upstream trouble', {status: 503}) : new Response(html({...profile, slug}))
  }
  const cache = () => new ArmoryCache(store, {fetchImpl, now: () => now})
  assert.equal(await cache().get(), null)
  assert.equal((await cache().get(link)).status, 'known')
  assert.equal((await cache().get()).as_of, asOf)
  assert.equal((await cache().get({slug: 'broken'})).status, 'unavailable')
  assert.equal((await cache().get()).status, 'known')
  assert.equal((await cache().get({...link})).status, 'known')
  assert.equal(requests, 1)
  const throttled = await cache().get(next)
  assert.equal(throttled.status, 'unavailable')
  assert.ok(Date.parse(throttled.retry_after) > now)
  assert.equal((await cache().get()).status, 'unavailable')
  assert.deepEqual(record.link, next)
  assert.equal(requests, 1)
  now += windowMs
  const replaced = await cache().get()
  assert.equal(replaced.status, 'known')
  assert.match(replaced.url, /\/en-gb\/forever\/eu\/armory\/character\/tippy-fixtureleaf$/)
  assert.equal(requests, 2)
  now += windowMs
  const stale = await cache().get()
  assert.equal(stale.status, 'known')
  assert.equal(stale.as_of, asOf)
  assert.ok(stale.refresh_error)
  assert.equal((await cache().get()).status, 'known')
  assert.equal(requests, 3)
  assert.equal((await cache().peek()).status, 'known')
  assert.equal(requests, 3)

  const other = new ArmoryCache({read: () => null, write: () => {}}, {fetchImpl, now: () => now})
  assert.equal(await other.get(), null)
  assert.equal(await other.peek(), null)
})

test('caches a missing character for the throttle window', async () => {
  let record, requests = 0, now = 0
  const cache = new ArmoryCache({read: async () => record, write: async value => { record = value }},
    {fetchImpl: async () => { requests++; return new Response('', {status: 500}) }, now: () => now})
  assert.deepEqual(await cache.get(link), {status: 'not_found', reason: notFound})
  assert.equal((await cache.get()).status, 'not_found')
  assert.equal(requests, 1)
  now += windowMs
  assert.equal((await cache.get()).status, 'not_found')
  assert.equal(requests, 2)
})

test('coalesces concurrent cache reads and discards an old response after replacement', async () => {
  let record, requests = 0, resolveFetch
  const waiting = new Promise(resolve => { resolveFetch = resolve })
  const cache = new ArmoryCache({read: () => record, write: value => { record = value }}, {
    fetchImpl: () => { requests++; return waiting },
  })
  const first = cache.get(link)
  const same = cache.get()
  assert.equal((await cache.get(next)).status, 'unavailable')
  resolveFetch(new Response(html()))
  assert.equal((await first).status, 'unavailable')
  assert.equal((await same).status, 'unavailable')
  assert.equal((await cache.get()).status, 'unavailable')
  assert.equal(requests, 1)
})

test('one-call Armory lookups persist only a timestamp and remove the legacy lookup field', async () => {
  const now = Date.parse(asOf)
  const result = {status: 'known', data: {name: 'Fixture Alpha'}}
  let saved = {link: next, attemptAt: now, result, lookup: {link, attemptAt: now - 100, result}}
  let requests = 0
  const store = {read: () => saved, write: value => { saved = value }}
  const options = {now: () => now, fetchImpl: async () => { requests++; return good() }}
  const cache = new ArmoryCache(store, options)
  assert.deepEqual(await cache.peek(), result)
  assert.deepEqual(saved, {link: next, attemptAt: now, result, lookupAttemptAt: now - 100})
  assert.equal((await cache.lookup(link)).status, 'unavailable')
  assert.equal(requests, 0)

  saved = null
  const [first, concurrent] = await Promise.all([cache.lookup(link), cache.lookup(link)])
  assert.equal(first.status, 'known')
  assert.equal(concurrent.status, 'known')
  assert.deepEqual(saved, {lookupAttemptAt: now})
  assert.equal((await new ArmoryCache(store, options).lookup(link)).status, 'unavailable')
  assert.equal(requests, 1)
})

test('loadArmory reads the link only from the character group and fetches only when needed', async () => {
  let record, requests = 0
  const store = {read: () => record, write: value => { record = value }}
  const options = hasAddon => ({hasAddon, fetchImpl: async () => { requests++; return good() }, now: () => Date.parse(asOf)})
  assert.equal(await loadArmory('price', {armory: link.slug}, store, options(false)), undefined)
  assert.equal(await loadArmory('raid_ready', {armory: link.slug}, store, options(false)), null)
  assert.equal(record, undefined)
  // A name in a tool call is a one-call lookup: it never becomes the linked character.
  assert.equal((await loadArmory('whoami', {armory: 'Testy Fixturewood'}, store, options(true))).status, 'known')
  assert.deepEqual(record, {lookupAttemptAt: Date.parse(asOf)})
  assert.equal(await loadArmory('gear_upgrades', {}, store, options(false)), null)
  assert.equal((await loadArmory('whoami', {armory: 'testy-fixturewood'}, store, options(true))).status, 'unavailable')
  assert.equal(requests, 1)
  const other = await loadArmory('whoami', {armory: next.slug, region: 'eu'}, store, options(true))
  assert.equal(other.status, 'unavailable')
  assert.ok(other.retry_after)
  assert.equal(requests, 1)
  // Only the sign-in page links a character; tool calls then reuse it.
  record = {...record, link, attemptAt: 0, result: null}
  assert.equal((await loadArmory('whoami', {armory: 'Testy Fixturewood'}, store, options(true))).status, 'known')
  assert.equal(requests, 2)
  assert.equal(record.lookupAttemptAt, Date.parse(asOf))
  record.attemptAt = 0
  assert.equal((await loadArmory('gear_upgrades', {}, store, options(true))).status, 'known')
  assert.equal(requests, 2)
  assert.equal((await loadArmory('talents', {}, store, options(false))).status, 'known')
  assert.equal(requests, 3)
  record.attemptAt = 0
  assert.equal((await loadArmory('armory', {}, store, options(true))).status, 'known')
  assert.equal(requests, 4)
  assert.equal((await loadArmory('armory', {armory: 'bad slug!'}, store, options(true))).status, 'unavailable')
  assert.deepEqual(record.link, link)
})

test('MCP links and serves the Armory, with addon observations taking precedence', async t => {
  const rows = new Map()
  const environment = {READ_TOKEN: 'fixture-read'.padEnd(32, 'r'), WRITE_TOKEN: 'fixture-write'.padEnd(32, 'w'),
    DATA: {get: key => rows.has(key) ? JSON.parse(rows.get(key)) : null, put: (key, value) => rows.set(key, value)}}
  let requests = 0
  t.mock.timers.enable({apis: ['Date'], now: Date.parse(asOf) + 60_000})
  t.mock.method(globalThis, 'fetch', async url => {
    requests++
    assert.match(String(url), /^https:\/\/worldofwarcraft\.blizzard\.com\/en-us\/forever\/us\/armory\/character\/testy-fixturewood$/)
    return good()
  })
  async function rpc(method, params) {
    const response = await worker.fetch(new Request('https://fixture.invalid/mcp', {method: 'POST',
      headers: {Authorization: 'Bearer ' + environment.READ_TOKEN},
      body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params})}), environment)
    const message = await response.json()
    assert.equal(response.status, 200)
    assert.equal(message.error, undefined)
    return message.result
  }
  const call = async (name, view, args) => (await rpc('tools/call', {name, arguments: {view, ...args}})).structuredContent
  const {tools} = await rpc('tools/list')
  assert.equal(tools.length, 10)
  const character = tools.find(tool => tool.name === 'character')
  assert.ok(character.inputSchema.properties.view.enum.includes('armory'))
  assert.equal(character.inputSchema.properties.armory.type, 'string')
  assert.deepEqual(character.inputSchema.properties.region.enum, ['us', 'eu'])
  assert.match(character.description, /surname/)
  assert.ok(!tools.find(tool => tool.name === 'readiness').inputSchema.properties.armory)
  // Only character reaches public pages beyond the player’s own data.
  for (const tool of tools) {
    assert.deepEqual(tool.annotations, {title: tool.title, readOnlyHint: tool.name !== 'send_feedback', destructiveHint: false, openWorldHint: tool.name === 'character'})
    assert.doesNotMatch(JSON.stringify(tool), /saved for|replaces it|it is saved/i)
    // Directory rule: descriptions state what the tool reads and avoid instructing the model.
    const texts = [tool.description, ...Object.values(tool.inputSchema.properties).map(p => p.description ?? '')]
    for (const text of tool.annotations.readOnlyHint ? texts : []) assert.doesNotMatch(text, /\b(never|always|ask|start with|you should|must)\b|character \/ sources/i, tool.name + ': ' + text)
    assert.ok(tool.title && tool.annotations.title === tool.title)
    assert.match(tool.annotations.title, /^[A-Z][A-Za-z &]+$/)
  }
  assert.deepEqual(tools.map(t => t.annotations.title), ['Character', 'Quests & journal', 'Equipment & upgrades', 'Gold & economy',
    'Play activity', 'Raid readiness', 'Combat log', 'Professions', 'Character card', 'Send feedback'])

  assert.equal((await call('character', 'sources')).sources.armory.status, 'not_linked')
  assert.equal((await call('character', 'armory')).status, 'not_linked')
  assert.equal((await call('readiness', 'raid', {armory: link.slug})).stats, undefined)
  assert.equal(requests, 0)
  const armory = await call('character', 'armory', {armory: 'Testy-Fixturewood'})
  assert.equal(armory.status, 'known')
  assert.equal(armory.source, 'armory')
  assert.equal(armory.as_of, asOf)
  assert.equal(armory.data.hitFromGear.percent.ranged, 2)
  assert.ok(armory.evidence.some(row => row.src === 'armory'))
  // The lookup links nothing: later calls without a name still see no linked character.
  assert.equal(JSON.parse(rows.get('armory')).link, undefined)
  assert.equal((await call('character', 'sources')).sources.armory.status, 'not_linked')
  assert.equal((await call('character', 'armory')).status, 'not_linked')
  assert.equal(requests, 1)
  // The sign-in page links a character by writing the same record; tool calls then reuse it.
  rows.set('armory', JSON.stringify({link, attemptAt: Date.now(), result: armory}))
  const sources = (await call('character', 'sources')).sources.armory
  assert.deepEqual([sources.status, sources.as_of, sources.source], ['known', asOf, 'armory'])
  const equipment = (await call('character', 'detail', {section: 'equipment'})).equipment
  assert.deepEqual([equipment[0].source, equipment[0].as_of, equipment[0].name], ['armory', asOf, 'Fixture Bow of the Falcon'])
  const stats = (await call('character', 'detail', {section: 'stats'})).stats
  assert.deepEqual([stats.source, stats.as_of, stats.hitFromGear.rating.physical], ['armory', asOf, 10])
  assert.equal((await call('character', 'detail')).equipment[0].source, 'armory')
  const talents = await call('character', 'talents')
  assert.deepEqual([talents.status, talents.source, talents.trees[0].as_of, talents.trees[0].name], ['known', 'armory', asOf, 'Marksmanship'])
  assert.equal((await call('readiness', 'loadout')).equipment[0].source, 'armory')
  const raid = await call('readiness', 'raid')
  assert.deepEqual([raid.stats.source, raid.stats.as_of, raid.level, raid.hit], ['armory', asOf, 60, null])
  assert.equal((await call('equipment', 'upgrades')).equipment[0].source, 'armory')
  assert.equal((await call('equipment', 'value')).equipment[0].source, 'armory')
  assert.equal((await call('character', 'detail', {section: 'bags'})).bags.status, 'unknown')
  assert.equal(requests, 1)

  rows.set('latest', JSON.stringify({savedUTC: {}, markets: {}, characters: [{id: 'fixture', job: 'HUNTER', level: 49,
    equipment: [{slot: 16, id: 555, name: 'Fixture Addon Blade'}],
    readiness: {stats: {eventTime: 1796403000, data: {hitModifier: 4, resistances: {fire: 12}}}},
  }]}))
  t.mock.timers.tick(windowMs)
  assert.equal((await call('character', 'detail', {section: 'equipment'})).equipment[0].id, 555)
  assert.equal((await call('readiness', 'loadout')).equipment[0].id, 555)
  const addonRaid = await call('readiness', 'raid')
  assert.equal(addonRaid.hit.hitModifier, 4)
  assert.equal(addonRaid.resistances.fire, 12)
  assert.equal(addonRaid.stats, undefined)
  assert.equal(addonRaid.level, 49)
  assert.equal((await call('character', 'detail', {section: 'stats'})).stats.hitModifier, 4)
  assert.equal((await call('character', 'talents')).source, 'armory')
  assert.equal(requests, 1)
  assert.equal((await call('character', 'armory')).data.gear[0].id, 123456)
  assert.equal(requests, 2)
})
