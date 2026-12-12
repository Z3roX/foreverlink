---
name: raid-readiness
description: Check whether the player's WoW Forever character is ready for a raid with ForeverLink data and list what to fix before raid night. Use when the player asks if they are ready for a raid such as Onyxia's Lair, Barrow Deeps, Hyjal Summit or another Forever raid, about attunement, resistances, repairs, ammo, pet happiness or what to prepare.
---

# Raid readiness

## Check the connection first

Call `character` with `view: "status"`. Read `feed.status`:

- `live`, `game_closed`, `addon_silent` or `capture_stale`: continue, and say how old the data is.
- `companion_offline`: the data is from the last upload. Tell the player to start the ForeverLink helper on the computer where they play. If they reinstalled ForeverLink or moved to another computer, tell them to reconnect ForeverLink in this AI app. Then check what was saved, labelled as old.
- `no_live_data`: the character may be linked from the Armory only, which has gear, talents, stats and professions but no bags, attunements, durability or ammo. Check what the Armory covers and name the rest as unknown.

## Read readiness

For a raid readiness assessment, call `character_card` with `view: "raid"`. For an individual check such as hit or attunement, or when the card tool is unavailable, call `readiness` with `view: "raid"`. Set `instance` to the raid the player named. Without a name, use the next entry in `upcoming`, or list `raids` and ask which one.

- `status: "unverified_for_forever"` means the raid has no verified Forever entry. Say so; do not borrow requirements from other versions of the game.
- Walk the `checklist`: `level`, `attunement`, `durability`, `ammo`, `pet`, `hit`. Report `ready` items in one line and spend the answer on the rest: `needs_level`, `missing_item`, `repair`, `empty`, `call_pet`, `feed_pet` and `unknown`.
- Use `gates` for reputation requirements, `resistances` for resistance fights, `durability.repairQuote` for repair cost and `lockout_observed` for an existing lockout.
- For an attunement that is not done, call `journal` with `view: "attunements"` for the next step and where it is.
- For Hunters, `readiness` with `view: "loadout"` audits gear, enchants, abilities, action bars, macros and ammo.
- For gear gaps, `equipment` with `view: "upgrades"`.

## Answer

- Lead with a one-line verdict: ready, almost ready or not ready, and the date of the raid if `upcoming` has it.
- List each fix with where or how to do it, most blocking first.
- Name every `unknown` check and the in-game action that would capture it, such as opening the bank, a `/reload` or summoning the pet.

## Rules

- Only the player's own character.
- WoW Forever has no realms or servers. Never ask for a realm, server or PvP type.
- Never suggest automation, bots, memory reading or auto-trading. Never call WoW Forever a private server.
- In Chinese, the game is 魔兽世界：无限.
