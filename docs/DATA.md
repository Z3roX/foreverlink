# How ForeverLink data syncs

<p align="center">
  <img src="assets/data-layer.png" alt="Ten kinds of data and 48 fields, by how each updates: 24 live in 1 to 3 seconds, 10 when you open the bank, auction house or mailbox, 1 after a boss pull, 8 within 5 minutes of /reload and 5 from installed addon catalogs. Data flows from WoW Forever to your PC, your own storage, then ChatGPT or Claude through 9 read-only tools. Game memory and chat text are never collected, and other players’ names only for members of your own group in boss encounters. Examples: looting an Arcane Crystal updates gold per hour, closing the auction house feeds price history and craft costs, a boss kill gives your DPS from pull to kill, and a /reload after quest turn-ins marks quest chain steps done." width="100%">
</p>

Every field reaches the companion by one of five paths:

- **As you play.** The ForeverLink addon reacts to game events, writes a record to `Logs/General.log` with `C_Log`, and the companion picks it up in about 1–3 seconds.
- **When you open something.** The same path, but the event fires only when you open the bank, auction house, mailbox, a merchant, a profession window or an NPC dialog, or type `/played`.
- **After a boss pull.** The game writes the native combat log. ForeverLink turns logging on in dungeons and raids. Lines reach disk anywhere from almost at once to a few minutes later.
- **On `/reload`.** Addons save their SavedVariables only at `/reload`, logout or exit. The companion checks for changes every 5 minutes.
- **From installed addon data.** Catalogs such as QuestieDB and the DungeonsForever suite change only when you update those addons.

Live fields fall back to the last capture in ForeverLink's own SavedVariables when the game is closed. With a self-hosted Cloudflare Worker, the helper uploads live state at most once every 2 seconds. ForeverLink Cloud requests fresh live data on demand when your assistant asks. If the live connection is unavailable, it serves the latest upload while the helper sends changes at the service’s fallback interval. Saved snapshots upload when they change.

## Without the addon

A player without the addon can link one character by name and surname on `character` → `armory`. ForeverLink then reads the official WoW Forever Armory page for that character and keeps a compact copy with the account. Addon data always wins for any section the addon has sent.

| Source | Fields | Trigger | Typical delay | Needs |
|---|---|---|---|---|
| Official Armory page (`worldofwarcraft.blizzard.com`, region `us` or `eu`) | Level, class, race, faction, guild, equipped gear with enchants, item stats and equip effects, set names, talents per tree, character stats, hit from gear, professions | You ask with the character's name and surname; later questions reuse the saved link | Blizzard updates the page after logout. ForeverLink reads it at most once every 30 minutes per account | Nothing installed. The character must be level 10 or higher |

The Armory has no bags, bank, quests, auctions, currencies or live state. Media, render and avatar URLs and PvP ratings are dropped.

## Region reference prices

A Worker or ForeverLink Cloud downloads TradeSkillMaster's public US and EU region files (`public-data.tradeskillmaster.com/forever/{us,eu}/region/items.csv`) at most once a day and sends no player data. Answers look up single items: `regionReference` sits beside the player's own quote in `price` and `price_history`, and beside each reagent in `professions` and `craft_plan`. It is a region-wide market value, never a current listing, and never enters costs or profit. If the files are missing, failed or more than 14 days old, answers simply omit it. Pricing data from [TradeSkillMaster](https://tradeskillmaster.com); ForeverLink is not affiliated with or endorsed by TradeSkillMaster.

## Feedback and tool usage

`send_feedback` accepts up to ten reports per account per UTC day. The assistant supplies a category and an issue description of up to 500 characters, with an optional tool and view. The report should describe the ForeverLink problem without names, game data, conversation excerpts, IP addresses or credentials. A report stores the supplied fields, timestamp, server version and a salted account hash. Reports are best-effort after validation and quota admission.

- ForeverLink Cloud keeps feedback in a separate Durable Object. Its active feedback and call metrics expire after 30 days. Cloudflare's SQLite recovery window can retain deleted rows for up to 30 additional days.
- Local mode writes `feedback.jsonl` under the state directory. In self-host mode, the updated companion moves reports from the owner's Worker to the same JSONL file during its regular snapshot cycle. The pending queue requires the self-host `LiveState` binding and expires undelivered reports after 30 days. Demo accepts valid feedback and discards it.
- Call metrics store the UTC day, tool, resolved view, outcome, elapsed time, result size and coarse client family (ChatGPT, Claude or other). The account hash is scoped to the UTC day and kept separately from Cloud call counts. Tool arguments, result content and original client identifiers are excluded. Cloud uses aggregate counts and latency buckets to enforce the 30-day window. Local usage rows are written to daily JSONL files in the state directory and pruned when the server records usage. A self-hosted Worker keeps call aggregates in its own account. Demo keeps no metrics.

To view the hosted service, set the deployer's `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` with Workers Editor access, then run `npm run usage -- --days 7`. The report prints daily distinct accounts, tool and view counts, error rates, latency buckets, common errors and the latest feedback in the selected period. The window includes the current UTC day and defaults to seven days. The command reads the deployed Durable Object through the Cloudflare API.

## Families

The count is every distinct synced field in the [capability reference](CAPABILITIES.md). Values computed when you ask, such as net worth, sell-through or flips, are tool output and are not counted.

| Family | Fields | Trigger | Typical delay | Needs |
|---|---|---|---|---|
| Character & stats | Stats and resistances, buffs, talents and dual spec, legacy tree, honor and rank, bind, riding and currency, achievement and collection counts, played time | World entry, gear and aura changes, combat end, talent and PvP events; `/played` | 1–3 s; stats and buffs wait for combat to end | ForeverLink |
| Gear & durability | Equipped items and enchants, durability, ammo and quiver stock, repair quote, item levels and BiS ranks | `PLAYER_EQUIPMENT_CHANGED`, durability updates; merchant open | 1–3 s | ForeverLink for equipped data. The DungeonsForeverGear gear and BiS importer is disabled. |
| Action bars, spells & pet | Action slots, macro spell references, spellbook and ranks, Hunter pet, Hunter rotations | Slot, macro, spell and pet changes | 1–3 s | DungeonsForeverClass and DungeonsForeverSpell for rotations |
| Quests & chains | Quest log and objectives, quests NPCs offer, completed quests, chains, givers and rewards | Quest log events; NPC dialog; `/reload` | 1–3 s; completed quests up to 5 min after `/reload` | Questie with its Forever QuestieDB (`cbor2`) |
| Reputation & attunements | Standing, Attune progress, faction rewards and NPCs | `UPDATE_FACTION`; `/reload` | 1–3 s; Attune after `/reload` | Attune, DungeonsForeverFaction |
| Professions & recipes | Ranks, known recipes and reagents, saved recipes, vendor price and binding | Skill-ups; profession window open; `/reload` | 1–3 s after the window opens | DungeonsForeverProf for saved recipes and vendor facts |
| Bags, bank & money | Bags and money, personal bank, mailbox stock, saved inventory, bank, mail and cash | `BAG_UPDATE_DELAYED`, `PLAYER_MONEY`; bank open; mailbox open; `/reload` | 1–3 s | BagBrother, Syndicator |
| Auction house & prices | Faction or neutral house, own listings, full-scan depth, lowest scanned prices, sales awaiting mail, invoice outcomes and deposits, Auctionator history | Own sale notice, owned-list update while the AH is open, AH close, mailbox, `/reload` | Pending signals and mailbox reads usually reach the companion in 1–3 s. Full scans sync on AH close. | ForeverLink for own auctions. Auctionator for prices and posting history. DungeonsForeverProf for full-scan depth. |
| Farming, loot & income | Own item loot, coin loot, zone visits, deaths, gold ledger, instance runs | `CHAT_MSG_LOOT`, `CHAT_MSG_MONEY`, a position check every 10 s; `/reload` | 1–3 s; ledger after `/reload` | Journalator; DungeonsForever or Nova Instance Tracker |
| Combat & encounters | Boss pulls and kills, raid lockouts, personal and pet damage, casts and idle time, mana, damage taken, boss versus adds, anonymous group rank, threat, per-member group breakdown | `ENCOUNTER_START` / `ENCOUNTER_END`; combat log | 1–3 s; damage when the combat log flushes | ForeverLink |

## Worked examples

**You loot an Arcane Crystal.** `CHAT_MSG_LOOT` matches your own-loot template, and ForeverLink writes a `loot` record with the item ID, count, vendor price and binding. It reaches `General.log` in about 1–3 s and the companion's farm history. `activity` → `farm` values it at vendor price or a recent lowest faction quote less the 5% cut, and adds it to gold per hour for the zone.

**You close the auction house.** `AUCTION_HOUSE_CLOSED` ends the visit, which ForeverLink has labelled faction or neutral. If DungeonsForeverProf completed a full scan during the visit, ForeverLink sends its prices with up to five depth levels. Half a second later it reads Auctionator's lowest prices for your bag and recipe items. `economy` → `history` keeps the last quote per UTC day, and `economy` → `craft` costs reagents from it. ForeverLink never searches the auction house itself; the prices come from a scan you ran.

**Your auction sells.** The `auctionPending` event carries the item name, an item ID when the player's recently observed listings identify it unambiguously, and the sale time from the localized `ERR_AUCTION_SOLD_S` notice. While the auction house is open, the same event also carries sold rows from the owned list with item, quantity, gross in copper when available and the first time the row was seen. It includes relevant sightings of the player's own listings for pricing. ForeverLink keeps up to 500 observations of each kind for up to 30 days. `economy` → `listings` and `income` show these sales and estimated proceeds separately from delivered invoices and the cash ledger. The estimate uses the owned-list amount or an unambiguous own listing price, less a 5% cut, plus the returned deposit if a matching temporary invoice exposes it. Mail is expected about one hour after the sale, or within about an hour of the first owned-list sighting if the sale time is unknown. When ForeverLink captures matching delivered seller mail, the sale leaves `pendingSales`. If the expected window has passed and the mail has yet to be observed, the view flags delivery as unverified.

**You equip a fire resistance cloak.** `PLAYER_EQUIPMENT_CHANGED` triggers an `equip` record, and a `stats` read follows a second later. Out of combat, `readiness` → `raid` shows the new resistances, fire included, within seconds.

**You `/reload` after turning in quests.** Questie writes your completed quests to its SavedVariables. Within 5 minutes the companion's snapshot picks them up, and `journal` → `chain` marks those steps done.

**You kill a boss.** ForeverLink logs the pull and the kill at `ENCOUNTER_START` and `ENCOUNTER_END`. The combat log carries the damage lines, which the companion matches to your character and pet and de-duplicates with the addon's records. When the log flushes, `combat` → `encounters` shows DPS from pull to kill, without overkill, with your pet's damage shown separately. It also shows your casts per minute and idle gaps, your mana curve when Advanced Combat Logging is on, what hit you and what killed you, how much of your and your pet's damage went to the boss rather than adds, your anonymous rank and share among the players in the log, and the addon's threat reading (highest threat percent and times you pulled aggro) when the client supports it. In a party or raid, `combat` → `group` breaks the same encounter down by member of your group: damage and pet damage, healing and overheal, absorbs, deaths with the killing ability, damage taken, interrupts, dispels, activity, hits from creature abilities that struck several members, and group damage per 30 seconds. `anonymous: true` shows the members as Player 1 to N by damage, for screenshots.

**You open the bank.** `BANKFRAME_OPENED` sends a `bank` record with every character bank tab, and moving items while the bank is open sends a new one. The capture survives `/reload`, relogs and companion restarts, so `character` → `detail` lists bank items and crafting counts bank reagents until the next time you open the bank.

**You open the mailbox.** About a second after the inbox loads, ForeverLink sends one `mail` record for the letters the game shows (at most 50). For each letter that carries items, money or COD it keeps the item IDs and counts, attached money, COD amount, days left, whether it was returned, and a kind: `auction_expired`, `auction_cancelled`, `auction_sold`, `auction_outbid`, `auction_won`, `own_character`, `player` or `system`. Auction kinds come from the game's auction subjects and invoices, and only for letters nobody can reply to. For `own_character` it keeps the sending character's name, when that character has logged in with ForeverLink on this account. It also records how many letters the inbox shows and how many exist, so answers say when letters beyond the 50 shown were not read. ForeverLink never takes, sends, returns or deletes mail. `character` → `detail` with section `mail` lists mailbox items with days left and an `expiresSoon` flag under 3 days, and crafting adds paid-for mailbox items to reagent totals as a separate `mail` count. COD items are listed but not counted. Like the bank, the capture survives `/reload`, relogs and companion restarts until you open the mailbox again.

## What is never collected or uploaded

- **Game memory, code injection, input.** The companion reads only files the game writes. It never sends keystrokes, moves your character, trades or posts auctions.
- **Chat text.** The chat log is checked only for ForeverLink's own probe markers. For auction sales the addon matches only the game's localized own-sale system notice and keeps the extracted item name, any unambiguous item ID and the time. It discards the original system message and ignores player chat channels. The addon's `whisper` sink, which would send server traffic, is off unless you enable it.
- **Other players' names.** Loot is matched only against your own-loot templates. Uploads strip player identity fields, objective text that names other players, auction buyers and sellers, mail senders and trade partners. The one exception is your own group in boss encounters: ForeverLink keeps the names and combat numbers of members of your own party or raid for boss encounters, in your account only, for 14 days. They are never public and never include players outside your group. Membership comes from the combat log's party and raid flags, the realm suffix is removed, and the tools never combine one person's numbers across encounters.
- **Mail text.** Letter bodies are never read. Subjects are used only to recognise auction mail and are not stored. A letter from another player keeps only its items, money, COD, days left and kind, never the sender's name.
- **GUIDs.** The companion holds your own and your pet's GUIDs in memory to match combat log lines. Uploads carry encounter summaries without GUIDs or target names. Rank and share are computed from all players in memory; no outsider's name, GUID or numbers leave the machine. Group members are tracked under per-encounter salted hashes, so no GUID is uploaded or checkpointed.
- **Raw files and macro text.** Raw logs, raw SavedVariables and macro bodies stay on your PC. Macros upload only slot, icon and resolved spell IDs.
- **Coordinates in history.** Farm history records zones, not positions.

Sources, latency and gaps for each field are in the [capability reference](CAPABILITIES.md). The diagram is rendered from `tools/readme-art/data-layer.html` by `tools/readme-art/render.cjs`.
