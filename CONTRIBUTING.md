# Contributing to ForeverLink

Use synthetic game logs and SavedVariables in tests. Scrub issue reports and example configurations of credentials, account and character information. Keep changes to shared queries independent of transport. Use installable Forever-compatible addons for parser changes and include a short fixture showing the exact field layout.

Use Node.js 22.12+, Python 3.10+, and LuaJIT. Install the pinned Node packages with `npm ci`. To also run the CBOR tests that use `cbor2` as a reference, install the Python dependencies with `python3 -m pip install -r companion/requirements.txt`.

GitHub Actions runs the offline Node checks, Python unittest discovery and the LuaJIT addon harness. The commands below also cover the synthetic live fixture and tool evaluation.

```sh
luajit tests/addon_harness.lua addon/ForeverLink/ForeverLink.lua
python3 -m unittest discover
python3 tests/make_live_fixture.py /tmp/forever-synthetic-live.json
node tests/check.mjs
for check in tests/check-*.mjs; do
  case "$check" in
    */check-live.mjs) node "$check" /tmp/forever-synthetic-live.json ;;
    */check-oauth.mjs) continue ;;
    *) node "$check" ;;
  esac
done
node tests/property/mcp.mjs
node tests/eval/run.mjs
npm run deploy -- --dry-run
node tests/check-oauth.mjs .wrangler/dry-run/oauth.js
```

Check that new results ground estimates and identify missing observations. Before changing add-on coverage, update the source table. Keep new Wrangler or autostart tests local and use disposable state.

Addon releases are tag-driven. See [CURSEFORGE.md](docs/CURSEFORGE.md).

## Client compatibility

Cached ChatGPT clients keep the tool names, argument meanings, template `_meta`, and widget URIs they received. `tools/call` must keep accepting every shipped tool name and argument. `tools/list` may change. Make additive changes to the call contract and preserve the result fields that cached templates read. Give changed widget HTML a new URI and keep the previous URI readable. Only `character_card` advertises a template today, while `character` still supplies the v1 card for cached clients.
