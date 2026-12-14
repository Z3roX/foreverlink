import assert from 'node:assert/strict'
import {mailboxCapture} from '../server/live-tools.mjs'

const expired = mailboxCapture({sections: {mail: {eventTime: 1, data: {
  mails: [{kind: 'own_character', days: 1, money: 200, items: [[101, 20]]}],
}}}}, 3 * 86400)
assert.equal(expired.counts.get(101), undefined)
assert.equal(expired.money, 0)
assert.equal(expired.meta.as_of, new Date(1000).toISOString())
import {test} from 'node:test'
import {assembleState, callTool} from '../server/mcp-core.mjs'
import {resolveTool} from '../server/tool-query.mjs'

const id = 'fixture-owner', now = 1796450000
const at = t => new Date(t * 1000).toISOString()
const capture = (data, eventTime = now - 86400) => ({source: 'general.log', eventTime, data})
const read = (name, args, snapshot, live) =>
  callTool(resolveTool(name, args), args, assembleState(snapshot, live), now).structuredContent
// Mail as the companion stores it: one day old, 50 of 60 letters visible.
const mailbox = () => capture({shown: 50, total: 60, mails: [
  {kind: 'auction_expired', days: 3.5, items: [[21277, 1], [21277, 1]]},
  {kind: 'own_character', from: 'Altx', days: 29.4, items: [[2589, 20]]},
  {kind: 'player', days: 12.5, money: 500, items: [[2589, 5]]},
  {kind: 'player', days: 3, cod: 5000, returned: true, items: [[2589, 7]]},
  {kind: 'auction_sold', days: 29, money: 960},
]})
const fixture = (withMail = true) => ({
  snapshot: {auctionItems: {itemNames: {2589: 'Linen Cloth', 21277: 'Fixture Yeti'}}, characters: [{id, level: 59, job: 'HUNTER'}]},
  live: {currentCharacter: id, characters: {[id]: {sections: {
    bags: capture({items: [[2589, 3]]}, now - 30), bank: capture({items: [[2589, 10]]}, now - 30),
    ...(withMail ? {mail: mailbox()} : {}),
  }, recipes: {'First Aid': {source: 'general.log', eventTime: now - 15, data: {
    recipes: [{name: 'Linen Bandage', item: 1251, min: 1, max: 1, mats: [[2589, 2]]}],
  }}}}}},
})

test('mailbox detail lists items with soonest days left, kind, expiresSoon and capture time', () => {
  const {snapshot, live} = fixture()
  const {mail} = read('character', {view: 'detail', section: 'mail'}, snapshot, live)
  assert.deepEqual(mail.items.map(({src, as_of, ...item}) => item), [
    {id: 2589, name: 'Linen Cloth', count: 32, daysLeft: 2, expiresSoon: true, kind: ['own_character', 'player'], cod: 7},
    {id: 21277, name: 'Fixture Yeti', count: 2, daysLeft: 2.5, expiresSoon: true, kind: 'auction_expired'},
  ])
  assert.deepEqual([mail.count, mail.money, mail.lettersBeyondInboxLimit, mail.src, mail.as_of],
    [2, 1460, 10, 'general.log/mail', at(now - 86400)])
  const full = read('character', {view: 'detail'}, snapshot, live)
  assert.equal(full.mail.items[1].kind, 'auction_expired')
  assert.equal(full.bank.items[0].count, 10)
  live.characters[id].sections.mail.data.mails[0].days = 40
  const later = read('character', {view: 'detail', section: 'mail'}, snapshot, live).mail.items[1]
  assert.deepEqual([later.daysLeft, later.expiresSoon], [39, undefined])
})

test('a mailbox never read says so, so the player is told to open it once', () => {
  const {snapshot, live} = fixture(false)
  const {mail} = read('character', {view: 'detail', section: 'mail'}, snapshot, live)
  assert.deepEqual([mail.status, mail.count, mail.as_of, mail.items], ['unknown', null, null, []])
  assert.match(mail.why, /Open the mailbox once/)
  const plan = read('economy', {view: 'craft', recipe: 'bandage'}, snapshot, live)
  assert.deepEqual(plan.plans[0].reagents[0].have.total, 13)
  assert.equal(plan.plans[0].reagents[0].have.mail, undefined)
  assert.equal(plan.mail, undefined)
})

test('craft totals add paid-for mailbox items as a separate mail count', () => {
  const {snapshot, live} = fixture()
  const result = read('economy', {view: 'craft', recipe: 'bandage', quantity: 30}, snapshot, live)
  const {bags, bank, mail, total} = result.plans[0].reagents[0].have
  // COD units are not the player's until paid: 20 from the alt and 5 from a player count, 7 COD do not.
  assert.deepEqual([bags, bank, mail, total, result.plans[0].reagents[0].toBuy], [3, 10, 25, 38, 22])
  assert.equal(result.mail.as_of, at(now - 86400))
  assert.match(result.assumptions.mail, /Collect them from a mailbox/)
  assert.ok(result.evidence.some(e => e.src === 'general.log/mail'))
})

test('unresolved attachments make stock partial even when every letter is visible', () => {
  const {snapshot, live} = fixture()
  const mail = live.characters[id].sections.mail.data
  mail.total = mail.shown
  const inventory = () => read('economy', {view: 'inventory', item: '2589'}, snapshot, live)
  assert.equal(inventory().status, 'known')
  mail.unresolved = 1
  const counts = inventory()
  assert.equal(counts.status, 'partial')
  assert.equal(counts.observedTotal, 38)
  assert.equal(counts.mail.codExcluded, 7)
  assert.equal(counts.mail.unresolvedAttachments, 1)
  const detail = read('character', {view: 'detail', section: 'mail'}, snapshot, live).mail
  assert.equal(detail.unresolvedAttachments, 1)
  assert.match(detail.note, /mailbox again/)
  const plan = read('economy', {view: 'craft', recipe: 'bandage'}, snapshot, live)
  assert.equal(plan.plans[0].shoppingList.stockIncomplete, true)
  assert.equal(plan.mail.unresolvedAttachments, 1)
  const cost = read('economy', {view: 'craft', focus: 'cost', item: '1251'}, snapshot, live)
  assert.ok(cost.warnings.includes('stock_incomplete'))
  assert.equal(cost.stock.mail.unresolvedAttachments, 1)
  mail.unresolved = 0
  assert.equal(inventory().status, 'known')
  assert.equal(inventory().mail.unresolvedAttachments, undefined)
})

test('other players never reach output: no sender or subject is kept or shown', () => {
  const {snapshot, live} = fixture()
  // Even if an older or tampered record carried them, the views read only items, money, COD, days and kind.
  Object.assign(live.characters[id].sections.mail.data.mails[2], {from: 'PrivatePlayerSender', subject: 'PrivateSubjectLine',
    body: 'PrivateBodyText'})
  for (const args of [{view: 'detail', section: 'mail'}, {view: 'detail'}]) {
    const text = JSON.stringify(read('character', args, snapshot, live))
    for (const secret of ['PrivatePlayerSender', 'PrivateSubjectLine', 'PrivateBodyText']) assert.ok(!text.includes(secret), secret)
  }
  const craft = JSON.stringify(read('economy', {view: 'craft', recipe: 'bandage'}, snapshot, live))
  assert.ok(!craft.includes('PrivatePlayerSender'))
})

test('cloud ingest keeps the mail field set and drops subjects, bodies and other players', async () => {
  const {projectLive} = await import('../server/live-schema.mjs')
  const section = mailbox()
  Object.assign(section.data, {subject: 'PrivateSubjectLine', body: 'PrivateBody'})
  Object.assign(section.data.mails[2], {from: 'PrivatePlayerSender', sender: 'PrivatePlayerSender', subject: 'PrivateSubjectLine'})
  section.data.mails.push({kind: 'unknown', items: [[1, 1]]}, {kind: 'system', items: [[-1, 2], [5, 0], [6, 1.5], [7, 2]], money: -3})
  const out = projectLive({characters: {[id]: {sections: {mail: section}}}}).characters[id].sections.mail
  assert.deepEqual(out.data, {shown: 50, total: 60, mails: [
    {kind: 'auction_expired', days: 3.5, items: [[21277, 1], [21277, 1]]},
    {kind: 'own_character', from: 'Altx', days: 29.4, items: [[2589, 20]]},
    {kind: 'player', days: 12.5, money: 500, items: [[2589, 5]]},
    {kind: 'player', days: 3, cod: 5000, returned: true, items: [[2589, 7]]},
    {kind: 'auction_sold', days: 29, money: 960},
    {kind: 'system', items: [[7, 2]]},
  ]})
  assert.deepEqual([out.source, out.eventTime], ['general.log', now - 86400])
  assert.ok(!JSON.stringify(out).includes('Private'))
})
