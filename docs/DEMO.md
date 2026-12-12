# ForeverLink demo connector

The public demo uses a synthetic level 60 Hunter in WoW Forever. All eight MCP tools are read-only. The sample uses a fixed December 12, 2026 observation window for its quests, raid preparation, market and farming results.

## Bundle locally

```sh
npm ci
npm run deploy -- --demo --dry-run
```

The dry run builds the bundle and generates `.wrangler/demo/wrangler.json`. It requires no Cloudflare credentials. To regenerate the bundled sample after editing its generator, run `node tools/build_demo_character.mjs`.

## Deploy the public Worker

Sign in to Wrangler and enable a `workers.dev` subdomain for the intended Cloudflare account. Then run the following command.

```sh
npm run deploy -- --demo
```

For multiple accounts, supply `--account-id <id>` after `--demo`. The generated config targets `foreverlink-demo`, enables `DEMO_MODE = "1"`, and has no storage bindings, uploads, OAuth routes or scheduled jobs.

Add the printed URL, `https://foreverlink-demo.<subdomain>.workers.dev/mcp`, as a remote MCP connector in ChatGPT or Claude. Select no authentication where the client asks. Try `character_card` with `view: "overview"` or with `view: "raid", instance: "Onyxia"`. Clients that support MCP widgets can render the card. Every client receives a text result with the sample marker.

To also serve the demo on your own domain, set `FOREVERLINK_DEMO_DOMAIN` (for example `demo.example.com`, a zone in the same Cloudflare account) before `npm run deploy -- --demo`. Wrangler creates the DNS record and certificate. The public demo runs at `https://demo.wowforeverlink.com/mcp`.
