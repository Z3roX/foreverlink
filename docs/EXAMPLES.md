# Example conversations

English | [简体中文](EXAMPLES.zh-CN.md)

Real questions asked in ChatGPT with the ForeverLink plugin, about a level 60 Night Elf Hunter on WoW Forever. Each answer is an excerpt of what ChatGPT returned on December 7, 2026, shortened for length; figures, item names and recommendations are as ChatGPT wrote them. The gold and action bar answers were asked again on December 8, after fixes to both views. The character name is left out. The raid night and crafting images are real ChatGPT captures; the others recreate the ChatGPT window for legibility. The quoted text below each one is the source.

The questions were asked in ChatGPT on the web with extended thinking. Each took 20–110 seconds. To set up the same thing, see [Set up ForeverLink in ChatGPT](CHATGPT.md). Local clients such as Claude Desktop, Claude Code and Codex use the same tools.

| Question | Tools |
| --- | --- |
| [Which quests can I turn in, and what next?](#quests-what-can-i-turn-in-and-what-next) | `journal` |
| [Am I ready for all three raids?](#raid-night-am-i-ready-for-all-three-raids) | `readiness`, `equipment` |
| [How do I make money with every recipe I know?](#crafting-how-do-i-make-money-with-every-recipe-i-know) | `economy`, `professions` |
| [Where did I earn the most gold per hour?](#gold-where-did-i-earn-the-most-per-hour) | `activity`, `economy` |
| [Which spells are missing from my action bars?](#action-bars-and-rotation) | `readiness`, `combat` |
| [What are my best gear upgrades?](#gear-best-upgrades-and-where-to-get-them) | `equipment` |
| [Should I relist or undercut my auctions?](#auctions-should-i-relist-or-undercut) | `economy` |
| [Where am I on attunements and reputation?](#attunements-and-reputation) | `journal`, `readiness` |

ChatGPT checks dates on every source. When the game is closed it answers from the last saved snapshot and says so, and it flags thin or stale auction prices instead of treating them as fact.

## Quests: what can I turn in, and what next?

<img src="assets/examples/quests.png" alt="Quests: what can I turn in, and what next?" width="100%">

> **You:** @ForeverLink Which quests can I turn in right now, and what should I do next?

**Tools used:** `character` → `sources`, `journal` → `quests`, `next`, `attunements`, `reputation`, `readiness` → `raid`

**ChatGPT (excerpt):**

> I checked your level 60 Hunter, using your latest saved quest log from December 7, 7:25 PM. You last logged out in Scholomance. You have 36 active quests, four ready to turn in, and 1,129 quests marked completed by Questie.
>
> **Ready to turn in**
>
> | Quest | Turn in to | Where |
> | --- | --- | --- |
> | Good Luck Charm | Janice Felstone | Western Plaguelands 38.4, 54.0 |
> | A Plague Upon Thee | Termite Barrel | Western Plaguelands 48.3, 32.0 |
> | Find Ranshalla | Ranshalla | Winterspring 63.1, 59.5 |
> | The Morrow Stone | Troyas Moonbreeze | Feralas 31.8, 45.5 |
>
> *Find Ranshalla* is listed under Rut'theran Village in your quest log, but the turn-in is in Winterspring. Don't travel to the wrong continent for a conversation.
>
> **Priority 1: Scholomance.** You're already there. *Barov Family Fortune* is 3/4 and *Plagued Hatchlings* is 9/20.
>
> **Priority 2: Stratholme.** Four active quests: *The Great Ezra Grimm* 0/1, *The Archivist* 0/2, *Houses of the Holy* 0/5, *The Flesh Does Not Lie* 0/20. Gear candidates from your addon's gear database: Cape of the Black Baron, Star of Mystaria, Plaguehound Leggings.
>
> **Priority 3: Lower Blackrock Spire.** Six open quests, and you own the Unadorned Seal of Ascension but not the completed Seal.
>
> At level 60, prioritize gear, gold and useful reputation rather than clearing every quest simply because it exists. Your quest log is not a contractual obligation.

## Raid night: am I ready for all three raids?

<img src="assets/examples/raid.png" alt="Real ChatGPT capture: the readiness card ChatGPT drew for a level 60 Night Elf Hunter" width="100%">

> **You:** @ForeverLink Three raids open tomorrow: Onyxia's Lair, Barrow Deeps and Hyjal Summit. Am I ready for each one? Show me a readiness card per raid and what I should fix tonight.

**ChatGPT (excerpt, asked December 8):**

> **You meet the known entry requirements for all three raids.** You already own the Drakefire Amulet for Onyxia, and neither Barrow Deeps nor Hyjal Summit requires an entrance attunement.
>
> | Raid | Size | Status | Watch out for |
> | --- | --- | --- | --- |
> | Onyxia's Lair | 40 players, 1 boss | Ready to enter | Fire resistance 0 |
> | Barrow Deeps | 10 players, 8 bosses | Ready to enter | Bosses 6–8 sit behind the Broach of the Wardens door, which needs boss fragments and The Watchers reputation |
> | Hyjal Summit | 20 players, 13 bosses | Ready to enter | Full-clear preparation needs work |
>
> **Tonight:** buy 5–10 Greater Fire Protection Potions, retrieve the 3 Juju Ember already in your bank, stock mana and healing potions, and level Opus to 60 (level 59, 25 unspent training points). Your boots, cloak and chest have no enchant.
>
> Your 329g is better spent on reliable preparation than launch-eve auction house inflation.
>
> **Bottom line:** You're ready to enter 3/3 raids. Tonight should be about consumables, leveling Opus and polishing your loadout. You don't need another frantic dungeon marathon.

ChatGPT drew a character card and one card per raid from the same data, including an eight-boss progression strip for Barrow Deeps.

A day earlier, asked about Onyxia alone, it traced fire resistance from items the character already owned:

> **You:** @ForeverLink Am I ready for Onyxia's Lair? Check everything I should fix before the raid.

**ChatGPT (excerpt):**

> **Eligible to enter. Combat preparation still needs work.** You completed the attunement and the Drakefire Amulet is in your bags.
>
> | Requirement | Current state | Status |
> | --- | --- | --- |
> | Drakefire Amulet | In your bags | Ready |
> | Ranged weapon | Bloodseeker | Ready |
> | Scope | Sniper Scope | Ready |
> | Ammunition | 2,022 Jagged Arrow | Upgrade |
> | Fire resistance | 0 | Fix |
> | Fire Protection Potions | 0 | Buy |
> | Second trinket | Argent Dawn Commission | Replace |
>
> **Free upgrades from your own bank.** Ward of the Elements (+7 all resistances) instead of Argent Dawn Commission, Emberscale Cape (+4 fire resistance) as a swap, and 3 Juju Ember.
>
> | Fire resistance source | Gain |
> | --- | --- |
> | Drakefire Amulet | +15 |
> | Ward of the Elements | +7 |
> | Emberscale Cape | +4 |
> | Greater Fire Resistance cloak enchant | +15 |
> | **Potential unbuffed total** | **41** (from 0) |
>
> **Missing enchants:** cloak (Greater Fire Resistance), boots (Minor Speed or Greater Agility), chest (Stats), necklace (Agility; Forever allows necklace enchants), head (Lesser Arcanum of Voracity).

## Crafting: how do I make money with every recipe I know?

<img src="assets/examples/crafting.png" alt="Crafting: a weekly money plan from every learned recipe and both auction houses" width="100%">

> **You:** @ForeverLink Using every recipe I've learned across all my professions, plus my latest faction and neutral auction house scans, how should I make money this week? Give me a concrete plan: what to craft, where to buy the reagents (vendor, faction or neutral AH), which house to sell on after fees, how many to make given market depth and my sell-through, and what reagents I already have in bags and bank. Flag anything risky.

**ChatGPT (excerpt, asked December 8, worked for 4 minutes):**

> 206 recipe opportunities screened: Engineering 118, Cooking 56, First Aid 20, Mining 12.
>
> *[Your top-selling crafted item, with its prices on each house, sell-through and stock, is left out of this excerpt.]*
>
> **Sometimes crafting is the wrong answer.**
>
> | Opportunity | Buy or source | Sell |
> | --- | --- | --- |
> | Raw Winter Squid | Alliance 3s 55c | Neutral 22s 49c |
> | Dark Iron Ore | 69 already banked | Neutral 36s 70c |
> | Mithril Ore | Alliance 8s 60c | Neutral 14s 99c |
>
> Ten Raw Winter Squid return 1.56g sold raw against 1.20g cooked. Do not take a trip to the Black Forge just to destroy some of your profit. Azeroth has enough pointless errands already.
>
> **Avoid:** Sniper Scope (1 sold, 9 expired), Snake Burst Firework (0 sold, 21 expired), Tranquil Mechanical Yeti (27.93g to make, one listing expired).
>
> I would impose a 25g working-capital limit. My target would be approximately 20–40g in new trading profit this week, alongside liquidating existing inventory. That's a planning target, not a forecast.

ChatGPT also drew an interactive profit calculator and a weekly checklist from the same data, and noted that every price needs a fresh scan before buying.

## Gold: where did I earn the most per hour?

<img src="assets/examples/gold.png" alt="Gold: where did I earn the most per hour?" width="100%">

> **You:** @ForeverLink Where did I earn the most gold per hour this week, and how long until I reach my gold goal?

**Tools used:** `activity` → `farm`, `economy` → `income`

**ChatGPT (excerpt):**

> Eastern Plaguelands was your most profitable farming location, averaging 26.57g/hour at estimated Auction House values. You are currently 36.6% of the way toward your 900g target: 329.72g, with 570.28g remaining.
>
> | Location | AH value/h | Vendor gold/h |
> | --- | --- | --- |
> | Eastern Plaguelands | 26.57g | 6.72g |
> | Scholomance | 16.21g | 11.19g |
> | Western Plaguelands | 13.09g | 11.52g |
> | Sunken Temple | 12.80g | 12.65g |
> | Blackrock Spire | 2.03g | 1.98g |
>
> Your best session was also in Eastern Plaguelands: 84.57g/hour over 29.4 minutes, with no deaths.
>
> | Item | Looted | Estimated AH value |
> | --- | --- | --- |
> | Arcane Crystal | 4 | 45.52g |
> | Thorium Ore | 26 | 2.94g |
> | Evil Bat Eye | 4 | 1.67g |
> | Larval Acid | 4 | 1.60g |
> | Dense Stone | 19 | 1.44g |
>
> Arcane Crystals are carrying your farming profitability. Without them, Eastern Plaguelands looks considerably less impressive. RNG remains your unofficial business partner.
>
> **Estimated farming time to 900g:** 21.5–31.7 hours. The answer included a calculator: at 3 hours a day in Eastern Plaguelands, that is 7.2 days.

## Action bars and rotation

<img src="assets/examples/action-bars.png" alt="Action bars and rotation" width="100%">

> **You:** @ForeverLink Which spells are missing from my action bars, and is my hunter rotation set up well?

**Tools used:** `readiness` → `loadout`, `raid`, `combat` → `encounters`

**ChatGPT (excerpt):**

> Beast Mastery (39/12/0). 62 learned abilities, 57 occupied action slots, no missing core abilities, 2 macros to inspect.
>
> | Issue | Status | Recommendation |
> | --- | --- | --- |
> | Auto Shot | Not directly bound | Add a dedicated keybind for manual control |
> | Macro #121 | 2 unresolved spells | Inspect macro contents |
> | Macro #122 | 1 unresolved spell | Inspect macro contents |
> | Lower-rank spells | None detected | No rank upgrades indicated |
>
> Auto Shot is triggered by another bound shot, so you can already auto-attack. A dedicated binding simply gives you better control over when to start shooting. The unresolved macro references are not necessarily broken spells. They could also be limitations in the addon's spell-name recognition.
>
> **Your last 10 Scholomance boss encounters:** 390 overall DPS, 482 peak, no deaths. Of 153,045 recorded damage: Auto Shot 35.4%, Serpent Sting 19.3%, Aimed Shot 16.1%, Arcane Shot 15.6%, Sniper Shot 11.5%, pet and hawk 0.0%.
>
> The biggest concern is that no attributable pet or Summon Hawk damage was recorded across these encounters. However, these fights occurred before your latest talent snapshot. You may have been playing Marksmanship at the time, or the combat logger may not have attributed pet damage correctly. I cannot confirm that your current BM rotation has this problem.
>
> Following the December 4 Hunter nerfs, prioritize Summon Hawk over Arcane Shot when fewer than two hawks are active. They share a cooldown.

## Gear: best upgrades and where to get them

<img src="assets/examples/gear.png" alt="Gear: best upgrades and where to get them" width="100%">

> **You:** @ForeverLink What are my best gear upgrades right now, and where do I get them?

Asked in the same message as the action bar question above; this excerpt covers the gear part.

**ChatGPT (excerpt):**

> **Free upgrades you already own:** Devilsaur Eye is in your bank; it replaces Argent Dawn Commission outside reputation farming. Tombstone Breastplate is in your bags; compare it with Royal Decorated Armor.
>
> | Upgrade | Replaces | Source |
> | --- | --- | --- |
> | Cutthroat's Signet | Masons Fraternity Ring | Pix Xizzix, Booty Bay 28.5, 75.8 (75 Tarnished Undermine Reals) |
> | Heart of Wyrmthalak | Argent Dawn Commission | Overlord Wyrmthalak, Lower Blackrock Spire |
> | Cape of the Black Baron | Master's Cloak | Baron Rivendare, Stratholme |
> | Marksman's Girdle | Sash of the Grand Hunt | Urok Doomhowl, Lower Blackrock Spire |
> | Beastmaster's Treads | Shadowcraft Boots | Dungeon Set 2 upgrade chain |
>
> **Keep:** Bloodseeker, Devilsaur Gauntlets, Devilsaur Leggings and Blackhand's Breadth are already pre-raid best in slot. Item level is not DPS.
>
> **Run next:** Lower Blackrock Spire first, for the trinket and the belt in one run. I wouldn't farm Don Julio's Band yet: your Stormpike Guard reputation is Neutral and the ring needs Exalted.

## Auctions: should I relist or undercut?

<img src="assets/examples/auctions.png" alt="Auctions: should I relist or undercut?" width="100%">

> **You:** @ForeverLink How are my auctions doing? Should I relist or undercut anything?

**Tools used:** `character` → `sources`, `economy` → `listings`, `price`

**ChatGPT (excerpt):**

> *[Your top seller]* is your clear winner. Sniper Scope is underperforming badly.
>
> **30-day sell-through**, from your own mailbox results:
>
> | Item | Sell-through | Sold | Expired |
> | --- | --- | --- | --- |
> | *[your top seller]* | *[left out]* | | |
> | SAF-T Clever Dynamite | 80.0% | 20 | 5 |
> | Mechanical Repair Kit | 50.0% | 4 | 4 |
> | Sniper Scope | 10.0% | 1 | 9 |
>
> *[The per-house comparison for your top seller is left out of this excerpt.]*
>
> Sniper Scope: nine of ten resolved units expired. That's not a business model. That's inventory with abandonment issues. Test one or two on the neutral house rather than dumping them at a discount.
>
> Don't undercut anything until you refresh your scans. Your faction scan is from 2:29 PM and your neutral scan is a day old.

## Attunements and reputation

<img src="assets/examples/attunements.png" alt="Attunements and reputation" width="100%">

> **You:** @ForeverLink Where am I on my raid attunements, and which reputations are closest to the next level?

**Tools used:** `character` → `sources`, `journal` → `attunements`, `standing`, `readiness` → `raid`

**ChatGPT (excerpt):**

> You have completed the entrance requirements for all three raids launching on December 9.
>
> | Raid | Size | Status |
> | --- | --- | --- |
> | Onyxia's Lair | 40 players, 1 boss | Drakefire Amulet owned. Complete |
> | Hyjal Summit | 20 players, 13 bosses | No attunement required. Eligible |
> | Barrow Deeps | 10 players, 8 bosses | No attunement required; reputation gate after boss 5. Eligible |
>
> **Closest reputations, by points remaining**
>
> | Faction | Next standing | Points left |
> | --- | --- | --- |
> | Argent Dawn | Friendly | 213 |
> | Gadgetzan | Honored | 281 |
> | Timbermaw Hold | Neutral | 689 |
> | Darnassus | Revered | 1,030 |
> | Stormpike Guard | Friendly | 1,588 |
>
> Finish Argent Dawn tonight: your Argent Dawn Commission was already equipped when you logged out. There is no reason to grind unrelated attunements just to fill progress bars.
