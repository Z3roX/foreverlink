# CurseForge release

CurseForge ships only the in-game addon (`addon/ForeverLink`). The companion and the Cloudflare Worker are installed from this repository.

## One-time setup (maintainer)

1. On CurseForge, create a World of Warcraft addon project named **ForeverLink** and set its game version to WoW Forever. Paste the description below.
2. Copy the numeric project ID into `addon/ForeverLink/ForeverLink.toc` as `## X-Curse-Project-ID: <id>`.
3. Create an API token at <https://authors.curseforge.com/account/api-tokens> and save it as the GitHub Actions secret `CF_API_KEY`.

## Releasing

1. Update `## Version:` in `ForeverLink.toc`.
2. Push a tag such as `v0.4.2`. The `Release addon` workflow checks the addon, packages it with [BigWigs packager](https://github.com/BigWigsMods/packager), attaches the zip to a GitHub release and uploads it to CurseForge when `CF_API_KEY` and the project ID are set.

`.pkgmeta` moves `addon/ForeverLink` to the package root and excludes the companion, Worker sources and development files. The `## Interface: 16001` line tags the file for WoW Forever.

## Project description

> **Ask ChatGPT or Claude about your WoW Forever character.**
>
> "Am I ready for Onyxia's Lair, Hyjal Summit and Barrow Deeps?" "Which quests can I turn in?" "What should I craft this week?" ForeverLink lets ChatGPT, Claude and other AI assistants answer from your real gear, bags, bank, quests, professions and your own auction scans. Asked about Onyxia, it found 0 → 41 fire resistance on the author's Hunter, 26 of it from items already in the bags and bank.
>
> **This addon alone does nothing visible.** It is the in-game half: it records your own character to the game's log and SavedVariables. The free ForeverLink client on your computer reads those files and gives your assistant nine read-only tools and a feedback tool, through ForeverLink Cloud (`https://mcp.wowforeverlink.com/mcp`), locally, or through a Cloudflare Worker in your own account. On Windows, a setup wizard installs both. Website and setup: https://wowforeverlink.com
>
> To see the answers before installing, add `https://demo.wowforeverlink.com/mcp` as a custom connector. It serves a synthetic sample Hunter.
>
> Type `/flk` in game to check that it's recording.
>
> Never reads memory, never automates play, never searches the auction house on its own, keeps other players only for your own group's boss fights. Free and open source, built with AI coding tools. Unofficial fan project, not affiliated with Blizzard Entertainment.
