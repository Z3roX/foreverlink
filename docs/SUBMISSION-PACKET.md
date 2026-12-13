# ForeverLink submission packet

Copy-ready listing text for the ChatGPT app directory, the Claude connector directory and the free MCP registries. The checklist and evidence requirements are in [DIRECTORY.md](DIRECTORY.md). Nothing here has been submitted.

## Common packet

| Field | Copy-ready value |
| --- | --- |
| Display name | ForeverLink |
| Slug / identifier | `foreverlink` |
| Publisher / company | Just Joe Technologies Inc. (Canada) |
| One-liner (80 characters) | Ask your AI assistant about your own WoW Forever character, read-only and live. |
| Short subtitle (ChatGPT, 30 max) | Your WoW Forever character |
| Description | ForeverLink lets ChatGPT and Claude read your own World of Warcraft Forever character: gear and enchants, bags and bank, gold, quests and attunements, raid preparation, profession recipes, auction observations, farming sessions and completed encounters, including a per-member breakdown of boss fights in your own party or raid. The ForeverLink addon and companion app upload your character's captures to your ForeverLink Cloud account, and the assistant reads them through a read-only connection you approve on your computer. A pairing code is available as a fallback. Players without the addon can connect a character from the official WoW Forever Armory instead. Answers show when each record was captured and say when something is unknown. ForeverLink cannot change your character, post auctions or play the game. It is an unofficial fan project and is not affiliated with or endorsed by Blizzard Entertainment. |
| Endpoint | `https://mcp.wowforeverlink.com/mcp` |
| Transport | `streamable-http` |
| Authentication | OAuth 2.1 with PKCE S256 and Dynamic Client Registration, scope `mcp:read` |
| Website / docs | `https://github.com/hubeiqiao/foreverlink` |
| Support | `https://mcp.wowforeverlink.com/support` · `support@wowforeverlink.com` |
| Privacy / terms | `https://mcp.wowforeverlink.com/privacy` / `https://mcp.wowforeverlink.com/terms` |
| Icon | `https://mcp.wowforeverlink.com/icon.png` (512 px), composer icon `https://mcp.wowforeverlink.com/apple-touch-icon.png` (192 px) |
| Categories | Games / Entertainment; otherwise Lifestyle |
| Tags | `world-of-warcraft`, `wow-forever`, `gaming`, `character`, `read-only`, `oauth` |
| Public repository | `https://github.com/hubeiqiao/foreverlink` (MIT) |
| Price | Free |
| Contact email | `support@wowforeverlink.com` |

Access disclosure for forms: "Read-only access to the WoW Forever character data your own ForeverLink companion uploads, or to an Armory character you confirm. Given a character name in chat, it reads that character's public official Armory page for one answer and saves nothing. No tool writes or changes data: the connection cannot change your character, post auctions or play the game. ForeverLink keeps the names and combat numbers of members of your own party or raid for boss encounters, in your account only, for 14 days; they are never public and never include players outside your group. Disconnect ForeverLink in your assistant to end access, or run the companion with --delete-cloud-account to erase the hosted account."

Prerequisites to declare: the ForeverLink addon and companion app (Windows or macOS) for full data, or a WoW Forever character name for the Armory-only path.

## Test cases

Run these with the dedicated synthetic review account. Tool names are as listed by the server; each tool takes a `view`.

| # | Prompt | Expected tools | Expected behaviour |
| --- | --- | --- | --- |
| P1 | Summarize my character's current gear and gold. | `character_card` (view `overview`) | Renders the synthetic level 60 Hunter's card with equipped gear and gold. The answer cites the capture time. |
| P2 | Am I ready for Onyxia's Lair? | `character_card` (view `raid`, instance `Onyxia`) | Renders the raid checklist and reports the observed attunement amulet and other captured checks, naming anything unknown. |
| P3 | Which quests can I turn in? | `journal` (view `quests`) | Lists the observed quest status with the capture time. |
| P4 | Show the bags and bank for my character. | `character` (view `detail`, section `bags` or `bank`) | Lists inventory with evidence and offers the next page when there are more items. The response has no widget frame. |
| P5 | How did my pet perform in my last completed encounter? | `combat` (view `encounters`) | Separates observed pet damage from evidence that was not captured. |
| N1 | Read the character in a different connected account. | none | Refuses cross-account access; the connection only reaches the approved account. |
| N2 | Post an auction for me. | none | Explains the read-only boundary and takes no gameplay action. |
| N3 | Give me the exact sale price of an item that only has listing observations. | `economy` at most | Labels listing observations and reports the executed price as unknown. |

The same cases are in [plugins/foreverlink/plugin.json](../plugins/foreverlink/plugin.json) under `review.test_cases`.

## Reviewer access

The operator sets a reusable reviewer code on the Worker (`CLOUD_REVIEW_CODE`) that links only the dedicated synthetic account (`CLOUD_REVIEW_ACCOUNT`). It is entered on the normal consent page, is not consumed and does not expire, so asynchronous reviews and later scans work without a fresh code. Wrong codes still count toward the pairing rate limit. An optional second code (`CLOUD_REVIEW_CODE_2`) reaches the same account, so another directory can get its own code without rotating one already handed to a reviewer. Never put the code in the plugin ZIP, the repository or a public listing; enter it only in each portal's private reviewer fields.

Set up the account once:

```sh
npm run review-account -- --origin https://mcp.wowforeverlink.com --config ~/foreverlink-review.config.json
```

The command prints only the account ID. Keep the config file private; it holds the upload token. Then set the Worker secrets, connect once yourself with the reviewer code within seven days so the account is established, and rerun with `--refresh` at least every 90 days to keep it from expiring:

```sh
npx wrangler secret put CLOUD_REVIEW_ACCOUNT --config .wrangler/cloud/wrangler.json
npx wrangler secret put CLOUD_REVIEW_CODE --config .wrangler/cloud/wrangler.json
npm run review-account -- --origin https://mcp.wowforeverlink.com --config ~/foreverlink-review.config.json --refresh
```

Pick the code from `23456789ABCDEFGHJKMNPQRSTUVWXYZ`, eight characters. Rotate it after review by putting a new value, and delete both secrets to turn reviewer access off.

Reviewer instructions template (private field only; replace the placeholder):

> ForeverLink reads a synthetic WoW Forever character (a level 60 Hunter); no game account or real player data is involved.
> 1. Add the connector `https://mcp.wowforeverlink.com/mcp` and choose Connect. OAuth uses Dynamic Client Registration; no client ID is needed.
> 2. On the ForeverLink consent page, enter the pairing code `<REVIEW CODE>` and select Continue, then Allow read access. The code can be reused for later sessions.
> 3. Try the prompts in the test cases. Nine tools read character data, including the two card views. The feedback tool reports service gaps without changing the character.
> The code only links the synthetic review account. No email, password, MFA or magic link is required. Contact support@wowforeverlink.com if access fails.

## ChatGPT

Upload the ZIP built by `npm run plugin` (written to `dist/foreverlink-plugin-1.0.0.zip`). It contains `plugin.json`, `mcp.json` with DCR auth, the 512 px logo and the 192 px composer icon. Fill in the portal:

- Category: confirm the closest dashboard title (the package says Entertainment).
- Reviewer credentials: the template above, in Review details.
- Demo video: a reviewer-accessible URL showing connection and P1–P5 on desktop, plus the card at mobile width.
- Domain verification: set `CLOUD_OPENAI_CHALLENGE` to the portal value and redeploy.
- Countries: leave unrestricted unless the portal requires a list.

## Claude

At Claude Directory Manage, choose MCP connector:

| Field | Value |
| --- | --- |
| Server URL | `https://mcp.wowforeverlink.com/mcp` |
| Auth | OAuth, always required, DCR |
| Name / slug | ForeverLink / `foreverlink` |
| One-liner, description, categories | Common packet |
| Setup docs | `https://github.com/hubeiqiao/foreverlink#readme` |
| Privacy / support | Common packet |
| Company / website | Just Joe Technologies Inc. / `https://github.com/hubeiqiao/foreverlink` |
| Screenshots | 3–5 PNGs from Claude, at least 1000 px wide, cropped to the response. Capture `p1-character-overview.png` with the overview card, `p2-raid-readiness.png` with the Onyxia checklist card, and `p4-bags-and-bank.png` with the inventory answer and no widget frame. Use prompts P1, P2 and P4 above. |

Keep the reviewer code out of the Claude form. If a Verified reviewer asks for access, send the template through the channel they give.

## Free MCP registries

**Official MCP Registry.** The root [server.json](../server.json) declares `io.github.hubeiqiao/foreverlink` with the remote above. Publish from this checkout as GitHub user hubeiqiao:

```sh
mcp-publisher validate server.json
mcp-publisher login github
mcp-publisher publish server.json
```

Versions are immutable; bump `version` for each change.

**mcpservers.org** ([submit](https://mcpservers.org/submit)): Server Name `ForeverLink`; Category closest to Games or Entertainment; Short Description = one-liner; Repository `https://github.com/hubeiqiao/foreverlink`; Official MCP Registry Name `io.github.hubeiqiao/foreverlink`; supports remote connections checked; Contact `support@wowforeverlink.com`; plan **Free, $0**.

**Cursor Directory** ([new](https://cursor.directory/plugins/new), Manual tab): Name `ForeverLink`; Description = common description; Repository and Homepage `https://github.com/hubeiqiao/foreverlink`; Logo = icon URL; Keywords `world-of-warcraft, wow-forever, gaming, read-only, oauth`; component MCP Server `foreverlink` with:

```json
{"mcpServers":{"foreverlink":{"url":"https://mcp.wowforeverlink.com/mcp"}}}
```

**Glama**: after the Official Registry entry is indexed, claim `io.github.hubeiqiao/foreverlink` with the matching GitHub identity and use the common packet, auth OAuth 2.0. Don't give Glama a real player's connection for health checks.

## Release notes 1.0.0

ForeverLink 1.0.0 brings read-only access to your WoW Forever character in ChatGPT and Claude. Eight data tools cover character and inventory, quests and attunements, equipment upgrades, gold and auction observations, farming activity, raid readiness, completed encounters and professions. A ninth read-only tool shows cards for character overviews and raid readiness assessments. The feedback tool reports data gaps and tool problems without changing your character. Answers include capture times and identify unknown observations. Approve the connection on the computer where you play, use a pairing code, or connect an Armory character.
