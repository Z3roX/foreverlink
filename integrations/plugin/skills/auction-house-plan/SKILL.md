---
name: auction-house-plan
description: Plan what the player should craft, buy, list or relist on the WoW Forever auction house with ForeverLink data, ranked by how fast it sells. Use when the player asks how to make gold, what to craft or sell, which flips are worth it, how their auctions are doing, or what price to post at.
---

# Auction house plan

## Check the connection first

Call `character` with `view: "status"`. Read `feed.status`:

- `live`, `game_closed`, `addon_silent` or `capture_stale`: continue, and say how old the prices are.
- `companion_offline`: prices and bags are from the last upload. Tell the player to start the ForeverLink helper on the computer where they play. If they reinstalled ForeverLink or moved to another computer, tell them to reconnect ForeverLink in this AI app. Then plan from what was saved, labelled as old.
- `no_live_data`: auction data needs the ForeverLink addon and helper. Say so and stop.

## Gather before asking

Do not ask the player what they own. Read it:

- Call `economy` with `view: "craft"` without filters first. For what to sell, prefer `sellRecommendations.items`. Compare promising new products with previous sales. The regular plans include stock in bags, bank and mail.
- `economy` with `view: "flips"` for buy-and-vendor and cross-house trades. Respect `warnings` and `recommendBuy`.
- `economy` with `view: "listings"` for the player's own listings, sell-through and `recentPostings` (their own recent posts with unit prices in copper).
- `character` with `view: "detail"` and `section` `bags`, `bank` or `mail` only when you need a specific item count. Mail items with `expiresSoon` should be collected first.

Ask only for what no tool returns, such as a gold budget.

## Rank by turnover

Use `bestHouse`, `profitPerDayCopper` and `liquidity.salesBasis` from the shortlist. Explain how fees, turnover and the product and reagent trends affect the pick. Treat Master Chef output as an average. For owned stock, the gain is relative to vendoring. Show the scan age, flag suspected bait and respect `action`. Verify stale or incomplete inputs before recommending a post.

For regular plans and flips, rank by `profitPerDayCopper` first, then unit profit. Read `salesBasis` on every row.

- `own_sales`: the player's own sales at that house. Strongest evidence.
- `market_drops`: units that left that house's listings. Good evidence, but not proof each one sold.
- `region_reference`: TradeSkillMaster region-wide rate only. Treat as weak; it is never a current listing.
- `vendor_sale`: a vendor buys at once; profit is realised the same day.
- `none`: no sales evidence. Do not promise a sale. Suggest a small test batch, for example 2 to 5, and checking `listings` after the auction ends before scaling up.

Plans with `verdict` `verify_prices`, or any `warnings`, need a fresh auction house scan before buying. A quote with `current: false` or `kind: "last_seen"` is stale.

## Answer

- Give a short list: what to do, how many, expected profit per day and per unit in gold, and the evidence (`salesBasis`, sales per day).
- For listings, compare `recentPostings` and `vsLowestCopper` with the lowest observed price and say whether to hold, relist or stop posting.
- Convert copper to gold, silver and copper. Say when each price was observed.

## Rules

- Only the player's own character and account. Never identify buyers, sellers or other players.
- WoW Forever has no realms or servers. Never ask for a realm, server or PvP type.
- Never suggest automation, bots, auction scanners that post for the player, auto-trading or memory reading. Every action is done by the player in game. Never call WoW Forever a private server.
- In Chinese, the game is 魔兽世界：无限.
