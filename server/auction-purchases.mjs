const DAY = 86_400
const MATCH_SECONDS = 120
const positive = value => Number.isSafeInteger(value) && value > 0

export function auctionPurchases(character, saved, now) {
  const recent = at => Number.isFinite(at) && at >= now - 30 * DAY && at <= now
  const mail = (character?.sections?.auctionResults?.data?.items ?? [])
    .filter(row => row.status === 'bought' && recent(row.at) && (positive(row.item) || row.name))
    .map(row => ({status: 'bought', item: row.item ?? null, name: row.name ?? null, quantity: row.quantity ?? null,
      pricePaid: positive(row.pricePaid) ? row.pricePaid : null, house: 'house-unknown', at: row.at,
      ...(recent(row.deliveredAt) ? {deliveredAt: row.deliveredAt} : {}), source: 'ForeverLink auction mail'}))
  const journal = (saved?.context?.ledger?.entries ?? []).filter(row =>
    row.kind === 'Invoices' && row.source === 'purchase' && recent(row.t) && (positive(row.item) || row.item_name))
    .map(row => ({status: 'bought', item: row.item ?? null, name: row.item_name ?? null, quantity: positive(row.qty) ? row.qty : null,
      pricePaid: positive(-row.gold_copper) ? -row.gold_copper : null, house: 'house-unknown', at: row.t,
      source: 'Journalator buyer invoice'}))
  const used = new Set()
  for (const row of mail) {
    // Journalator dates when it logs the mail. Match only overlapping evidence, one invoice per letter.
    let closest = MATCH_SECONDS + 1, match
    for (const invoice of journal) {
      const sameItem = row.item != null && invoice.item != null ? row.item === invoice.item : row.name && row.name === invoice.name
      if (used.has(invoice) || !sameItem ||
          (row.quantity && invoice.quantity && row.quantity !== invoice.quantity) ||
          (row.pricePaid && invoice.pricePaid && row.pricePaid !== invoice.pricePaid)) continue
      const distance = Math.min(Math.abs(invoice.at - row.at), Math.abs(invoice.at - (row.deliveredAt ?? row.at)))
      if (distance < closest) { closest = distance; match = invoice }
    }
    if (!match) continue
    used.add(match)
    row.item ??= match.item
    row.name ??= match.name
    row.quantity ??= match.quantity
    row.pricePaid ??= match.pricePaid
    row.source = 'ForeverLink auction mail + Journalator buyer invoice'
  }
  return mail.concat(journal.filter(row => !used.has(row)))
}
