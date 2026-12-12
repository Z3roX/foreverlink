---
name: foreverlink
description: Answer questions about the user's own WoW Forever (魔兽世界：无限) character with the ForeverLink MCP tools, and set ForeverLink up when it is missing. Use when the user asks about their WoW Forever character's gear, enchants, hit, talents, bags, bank, gold, auctions, crafting, quests, attunements, reputation, raid readiness or farming, or asks to install or connect ForeverLink.
---

# ForeverLink

ForeverLink gives an assistant read-only access to one WoW Forever character: a game addon records it, a companion serves it as MCP tools, and the official Armory fills in when the addon has not. Project: https://github.com/hubeiqiao/foreverlink

## 1. Find the tools

Look for ForeverLink's MCP tools (`character`, `journal`, `equipment`, `economy`, `activity`, `readiness`, `combat`, `professions`, `character_card`). The server is usually named `forever` or `foreverlink`.

Fetch the most specific view before answering questions about the player's own character, inventory, progress, prices or crafting costs unless the conversation already contains sufficiently fresh evidence. Specify the view explicitly. Report missing, incomplete or stale evidence and never invent player-specific values.

If there are no ForeverLink tools, go to section 4.

## 2. Pick the view

| Question | Tool and view |
| --- | --- |
| Diagnose the connection or freshness | `character` → `sources` |
| Character overview, summary or card | `character_card` → `overview` |
| Crit or other character stats | `character` → `detail` (`section: "stats"`) |
| Inventory or equipped gear | `character` → `detail` (`section: "bags"`, `"bank"`, `"mail"` or `"equipment"`) |
| Talents, PvP | `character` → `talents`, `pvp` |
| Official Armory copy of the character | `character` → `armory` |
| Quests ready to turn in, chains, attunements, next steps, news | `journal` → `quests`, `chain`, `attunements`, `next`, `news` |
| Current faction standing or points to next rank | `journal` → `standing` |
| How to farm reputation | `journal` → `reputation` |
| Gear upgrades by slot (`slot: "trinket", perSlot: 1` for the best trinket) or upgrades per gold | `equipment` → `upgrades`, `value` |
| Gold and currencies, income, own listings and mailbox outcomes, flips | `economy` → `wealth`, `income`, `listings`, `flips` |
| Current auction quote or last observed price | `economy` → `history` (use `days: 1` for a current quote), `price` (last observation) |
| Crafting cost, including what I still need to buy | `economy` → `craft` |
| Farming and dungeon runs | `activity` → `farm`, `dungeon` |
| Raid readiness assessment | `character_card` → `raid` |
| Hit percentage, action bars or macros | `readiness` → `raid`, `loadout` |
| Completed encounters; one boss fight by group member | `combat` → `encounters`, `group` (`anonymous: true` for sharing) |
| Profession ranks and recipes | `professions` → `recipes` |

Pass `lang: "zh"` for Chinese item and place names where a view supports it.

When inventory, listings, mailbox outcomes or scans affect the answer, fetch the relevant view before asking the player for that data.

## 3. Read the answers correctly

- Every value carries a source and an `as_of` time. Say how old the data is when it matters, and prefer the newest source.
- `source: "armory"` comes from the official Armory. It updates only after the character logs out and has no bags, bank, quests, auctions, currencies or live state. Addon data wins where both exist.
- WoW Forever is not Classic Era. Content, drops and attunements can differ. Trust views marked for Forever over general Classic knowledge, and say so when an answer relies on Classic data.
- Forever has no realms. Never mention one.
- Hit: `readiness` → `raid` gives `totalPercent` (talents + hit rating + gear "+X% hit" effects). Against raid bosses, also apply the weapon-skill penalty.
- The tools are read-only. ForeverLink never plays, posts auctions or trades, and it filters out other players. Do not offer to automate the game.

## 4. Set ForeverLink up

Ask which assistant the user wants to use, then follow https://github.com/hubeiqiao/foreverlink/blob/main/docs/SETUP_PROMPT.md:

- **Claude Code, Codex, Gemini CLI, Cursor or Claude Desktop:** local stdio. Clone the repo into a permanent folder, install the addon into `_forever_/Interface/AddOns`, run the companion once, then register `server/local-mcp.mjs` with the client (for Claude Code: `claude mcp add --transport stdio --scope user forever -- <node> <repo>/server/local-mcp.mjs`).
- **ChatGPT or Claude on the web:** ForeverLink Cloud at `https://mcp.wowforeverlink.com/mcp` as a custom OAuth connector. Without the addon, the user can choose "No addon? Use your Armory character" on its sign-in page and enter the character's name and surname.

The user enters pairing codes, tokens and passwords themselves. Never type them, ask for them in chat or print them.
