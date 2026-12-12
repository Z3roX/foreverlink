# ForeverLink addon guide

English | [简体中文](ADDON-GUIDE.zh-CN.md)

The ForeverLink addon records your own character's state while you play, so the ForeverLink companion can pass it to ChatGPT, Claude and other assistants. It reads with the normal addon API and never acts on your character, the auction house or other players. This guide covers addon version 0.4.10 for WoW Forever (interface 16001).

## Install

Get the helper from [wowforeverlink.com](https://wowforeverlink.com). On Windows, download and double-click [ForeverLinkSetup.exe](https://wowforeverlink.com/download/windows). On Mac, run `curl -fsSL https://wowforeverlink.com/mac | bash` in Terminal. Setup installs both the helper and addon. Follow the [picture guide](https://wowforeverlink.com/guide) to add ForeverLink in your AI app and approve the connection.

For an addon-only install, use one of these sites. Pick the **Forever** game version where the site asks.

- [CurseForge](https://www.curseforge.com/wow/addons/foreverlink)
- [Wago](https://addons.wago.io/addons/foreverlink)
- [WoWInterface](https://www.wowinterface.com/downloads/info27374-ForeverLink.html)

To install by hand, copy the `addon/ForeverLink` folder from this repository into `_forever_/Interface/AddOns` under your World of Warcraft folder, so that `_forever_/Interface/AddOns/ForeverLink/ForeverLink.toc` exists. The Windows setup wizard (`Setup-ForeverLink.cmd`) and `npm run setup` can copy it for you.

Restart the game if it was open, make sure **ForeverLink** is enabled in the AddOns list on the character screen, log in and run `/reload` once.

For source installs and self-hosting, see the [Quick start](../README.md#quick-start).

## What it records

Everything is about your own character. Records update when the game reports a change:

| Area | Updates when |
| --- | --- |
| Level, XP, zone and position | You level, change zone, or move a noticeable distance (checked every 10 seconds) |
| Equipped gear, enchants and durability | You change gear or durability changes |
| Stats, resistances and buffs | Gear or buffs change, and again when combat ends |
| Bags and gold | Your bags or money change |
| Bank | You open the bank |
| Mailbox items, money and COD | You open the mailbox |
| Quests | Your quest log changes; NPC dialogs also record which quests an NPC offers |
| Professions and recipes | Skills change or you open a profession window |
| Reputation, talents and legacy tree | They change |
| Action bars, macros and spellbook | They change (macros are reduced to the spells they cast) |
| Hunter pet: abilities with ranks, pet bar autocast and pet talents; the last pet seen is kept after you dismiss it | Your pet, its level, happiness, pet bar or abilities change |
| Currencies, honor, achievements, mounts, pets and toys | They change |
| Hearthstone and teleport item/spell destinations and cooldowns | Your bind, bags, equipment, learned spells, or cooldowns change. Travel details include whether a trinket is equipped and how many required runes are in your bags. |
| Raid lockouts | The game sends lockout info, and after each boss encounter |
| Loot and coin | You loot an item or money (your own loot only) |
| Deaths, played time and repair cost | You die, type `/played`, or open a merchant |
| Boss encounters | A boss pull starts and ends |
| Auction house | You open and close the auction house, your own auctions update, or auction mail arrives. Prices come from scans you ran with Auctionator or DungeonsForeverProf; ForeverLink never searches the auction house itself |

When you enter the world, the addon also sends a full copy of every area above, a status record, and a heartbeat every two minutes so the companion can tell "nothing changed" from "the addon stopped".

It does not record chat text, macro text, mail text or subjects, other players' names or mail senders. The mailbox read keeps each letter's items, money, COD, days left and kind (auction, your own character, another player or the game), plus the sender's name only when it is one of your own characters.

### What the addon changes in your client

- **Chat logging.** ForeverLink leaves WoW’s chat logging setting alone.
- **Combat logging.** In dungeons and raids the addon turns on the combat log (`Logs/WoWCombatLog*.txt`) so the companion can measure boss fights. When you leave, it turns logging off again, but only if it was the one that turned it on.
- **Log padding.** The game holds addon log lines in a buffer before writing them. After a batch of records the addon writes 25 short filler lines so the batch reaches disk at once. `/flk pad` changes the count.

## How the companion gets it

The addon writes each record as a line in `Logs/General.log` through the game's `C_Log` API. The companion follows that file and usually sees a change 1–3 seconds after it happens in game. Combat log lines can take from a moment to a few minutes, depending on when the game flushes them.

The addon also keeps the newest record of each kind in its saved variables (`WTF/Account/<account>/SavedVariables/ForeverLink.lua`, plus a per-character file for auctions, recipes and NPC quest offers). The game writes saved variables only at `/reload`, logout or exit. The companion checks them, and other addons' saved data, every 5 minutes. When the game is closed, assistants see these last saved records.

With ForeverLink Cloud, the companion keeps one connection open while you play and sends the latest live data when your assistant asks. If the live connection is unavailable, the service uses the last upload while the helper sends changed data at the interval the service sets. Saved snapshots upload when they change. With a self-hosted Worker, the helper uploads live state at most once every 2 seconds.

## When data refreshes

| You want the assistant to see | Do this |
| --- | --- |
| Gear, bags, gold, quests, position, buffs | Nothing: 1–3 seconds |
| Bank contents | Open the bank |
| Mailbox contents | Open the mailbox |
| Recipes | Open the profession window |
| Auction prices | Run a scan with Auctionator or DungeonsForeverProf, then close the auction house |
| Repair cost | Open a merchant |
| Played time | Type `/played` |
| Completed quests, gold ledger and other addons' saved data | `/reload` or log out, then wait up to 5 minutes |
| Everything again, right now | `/flk sync` |

Every answer from ForeverLink includes when each source was last observed. Ask *"Which data sources can you see for my character?"* to check.

## Commands

The addon has no options panel. Everything is a `/flk` command, and settings are saved for your account.

| Command | What it does |
| --- | --- |
| `/flk guide` | Reopens the in-game picture setup guide. |
| `/flk` | Shows the version, the command list, and whether chat and combat logging are on. Any unknown command shows the same. |
| `/flk sync` | Sends a full copy of every record now. Use it when an answer looks out of date. |
| `/flk probe` | Writes a test marker to each output channel. The companion log reports which log files received it and how late. |
| `/flk sinks` | Lists the output channels in use. The default is `clog` (`General.log`). |
| `/flk sink <name>` | Turns one output channel on or off: `clog`, `chat`, `hiddenchat`, `frame`, `console` or `whisper`. Only for troubleshooting a client whose logs stay empty. `whisper` sends records as whispers to yourself, which is server traffic, so it is off unless you turn it on. |
| `/flk pad <0-100>` | Sets how many filler lines follow a batch of records (default 25). `0` turns padding off, which can delay records by minutes. |

## Troubleshooting

**The assistant says the live feed is offline.** Check that the companion is running (setup starts it at sign-in) and that you are logged in. Run `/flk sync`, then ask again for the data sources.

**`/flk` does nothing.** The addon is not loaded. On the character screen, open AddOns, enable ForeverLink, and if it is listed as out of date, enable out-of-date addons. Check the folder: `_forever_/Interface/AddOns/ForeverLink/ForeverLink.toc`, not a nested `ForeverLink/ForeverLink/` folder.

**Answers lag by minutes.** Run `/flk pad 25` to restore the default padding. Run `/flk probe` and check the companion log for which channel arrived and how late.

**Bank, recipes or prices are missing.** These update only when you open the bank, the profession window or the auction house. See [When data refreshes](#when-data-refreshes).

**Completed quests or other addons' data are old.** Saved data reaches the companion only after `/reload` or logout. Wait up to 5 minutes afterwards.

**It shows the wrong character.** With ForeverLink Cloud, log in to the character you want on the same WoW account and type `/reload`. To switch WoW accounts, run the installed helper with `--choose-account` and approve the new account in ForeverLink Pairing. For local source installs, see [character discovery](../README.md#quick-start).

**Combat log shows `false` in `/flk`.** That is normal outside dungeons and raids.

**Boss damage is missing.** Damage comes from the combat log, which the addon turns on only inside dungeons and raids. If you turn it off by hand during a fight, that fight has no damage.

For anything else, [open an issue](https://github.com/hubeiqiao/foreverlink/issues) with your operating system, `/flk` output and the companion log. Keep pairing codes and your config file private.

ForeverLink is an unofficial fan project by Just Joe Technologies Inc., not affiliated with or endorsed by Blizzard Entertainment.
