---
name: personal-fight-review
description: Review the player's own performance in a completed WoW Forever boss fight with ForeverLink data and compare it with sourced best practice for their class and spec. Use when the player asks how their fight, pull, kill or wipe went, why their DPS was low, why they died, whether they ran out of mana or pulled aggro, how their pet did, or how to play their class and spec better in a fight.
---

# Personal fight review

## Check the connection first

Call `character` with `view: "status"`. Read `feed.status`:

- `live`, `game_closed`, `addon_silent` or `capture_stale`: continue, and say how old the data is.
- `companion_offline`: the data is from the last upload. Tell the player to start the ForeverLink helper on the computer where they play. If they reinstalled ForeverLink or moved to another computer, tell them to reconnect ForeverLink in this AI app. Then review what was saved, labelled as old.
- `no_live_data`: combat data needs the ForeverLink addon and helper. Say so and stop.

## Read the fight

Call `combat` with `view: "encounters"`. Pass `instance` when the player names a raid or dungeon; `limit` 1 for "my last fight", up to 5 to compare pulls. Follow the returned `fieldGuide`. Use only fields that are present; when a value is null or a note explains it, say what is missing and why. Never invent a number.

1. **Uptime.** `casts.activePct`, `casts.perMinute`, `casts.idleSeconds`, and the longest idle gap `casts.longestGapSeconds` at `casts.longestGapAt`. Name the gap and when it happened. Channels and movement can read as idle.
2. **Damage.** `dps` is pull to kill without overkill; `abilities` and `casts.abilities` show where it came from and when each ability was first used.
3. **Boss versus adds.** `split`: the share of the player's and pet's damage on the boss and on adds.
4. **Mana.** `mana.pct` by `bucketSeconds`, `mana.below10At` and `mana.gains`. A `manaNote` means Advanced Combat Logging was off: tell them to turn it on in System > Network.
5. **Damage taken and deaths.** `taken.abilities` and `taken.killedBy`, with times.
6. **Own rank.** `rank` and `sharePct`: the player's anonymous place and share among the players in the log. Context only.
7. **Threat.** `threat.maxPct` (100 means they pulled aggro) and `threat.aggroCount`. A `threatNote` means it was not reported.
8. **Pet.** `petDps` and pet abilities, or `petDamageNote` when no pet damage was recorded.

If `metricsNote` says an older companion recorded the fight, say that casts, mana, damage taken, split and rank are missing and the next fight will have them.

## Compare with best practice for the class and spec

Find the class from `character` with `view: "overview"` and the spec from `character` with `view: "talents"` (points per tree). For Hunters, `readiness` with `view: "loadout"` also audits abilities, ranks, bars, macros and ammo.

WoW Forever is not Classic Era. Its classes, talents, legacy tree, raids and tuning differ. Use only sources that apply to WoW Forever: ForeverLink's own tool output (such as `readiness`, `journal` with `view: "news"` for official Blizzard WoW Forever posts and hotfixes) and official Blizzard WoW Forever pages. When advice relies on Classic Era or other-version guidance, such as a rotation, priority or cast-time rule, label it "unverified for Forever" and say which source it came from. Never invent target numbers such as an expected DPS, uptime or cast count; compare against the player's own earlier pulls instead when they exist.

## Answer

- Lead with the fight, the result, the time it ended and DPS.
- Give two to four improvements, most impact first. Tie each to a number from the data, the best-practice point it follows with its source or the "unverified for Forever" label, and one thing to do next pull.

## Rules

- Review only the player's own character. This review never identifies other players; never guess who they are. For the whole party or raid, use the team-review skill.
- WoW Forever has no realms or servers. Never ask for a realm, server or PvP type.
- Never suggest automation, bots, macros that play for the player, memory reading or third-party tools that break the game's rules. Never call WoW Forever a private server.
- In Chinese, the game is 魔兽世界：无限.
