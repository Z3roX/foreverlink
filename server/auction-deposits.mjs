// Forever listing measurements (both houses and the current floor):
// https://wowfah.com/reports/wow-forever-auction-house-fees-measured
// Classic duration schedule and handling of refunded deposits:
// https://www.wowhead.com/classic/guide/classic-auction-house-economy
// https://warcraft.wiki.gg/wiki/Neutral_Auction_House
// Whole-stack rounding and the Forever minimum:
// https://maxdps.com/forever/auction-house#the-deposit-5-of-the-vendor-price-per-2-hours
export const saleCutPercent = {faction: 5, neutral: 15}
const depositPercent = {faction: 5, neutral: 25}
const hours = [2, 8, 24]
export const depositNote = 'The deposit is returned when the auction sells and lost if it expires. Deposit estimates are in copper for 2, 8 and 24 hours, in that order.'

export function auctionDeposit(vendorSellEach, house, quantity = 1, buyPrice = null) {
  const vendorKnown = Number.isSafeInteger(vendorSellEach) && vendorSellEach >= 0
  const rate = depositPercent[house]
  const vendorTotal = vendorSellEach * quantity
  const reason = !vendorKnown ? 'Vendor sell price is unknown.'
    : !rate ? 'Auction house is unknown.'
      : !Number.isSafeInteger(quantity) || quantity < 1 || !Number.isSafeInteger(vendorTotal * 3)
        ? 'Auction lot size is unknown or unsupported.' : null
  if (reason) return {estimatedCopper: null, worstCaseIfExpiresCopper: null, reason}
  const estimatedCopper = hours.map(duration => Math.max(1, Math.floor(vendorTotal * rate * duration / 200)))
  return {hours, estimatedCopper,
    worstCaseIfExpiresCopper: estimatedCopper.map(deposit => buyPrice === null ? -deposit : vendorTotal - buyPrice - deposit),
    expiryBasis: buyPrice === null ? 'Deposit lost; item returned.' : 'One failed listing followed by an immediate vendor sale.'}
}
