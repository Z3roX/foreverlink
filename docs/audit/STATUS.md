# December audit progress

Local branch `codex/fl-deslop` at baseline `0242561`. The shared manual, contribution rules, ForeverLink skill and audit brief were reviewed. Node 22.22.0 and pinned dependencies are ready. No remote changes.

- Investigating upload retry behavior and stale data across transports. Next, measure the rendered setup flow and inspect storage and privacy boundaries.
- D01 investigated. Reads enforce the 14-day window but database cleanup depends on later combat writes. Next, test hosted and self-hosted alarms independently.
- D02 reproduced. A 15-day-old synthetic group breakdown survived in the helper queue. Next, test expiry across cached retries and process exits.
- D03 reproduced. One unresolved attachment returned known inventory. Next, cover detail, counts and crafting.
- D04 reproduced. Four simulated urgent sends in 1.5 seconds on unhinted HTTP 429. Next, cover shared cooldown and recovery.
- D05 reproduced. Denying both copy mechanisms left zero characters selected in English and Chinese. Next, test manual copy recovery.
- D06 reproduced. The 320 px guide rendered an 89 px label in a 77 px tile. Next, document visual proof and test both guides.
- D07 verified existing bank/mail pull policy. Next, record the latency tradeoff for owner review. Both dry-run bundles built locally.
- Audit written against the original commit. Baseline Cloud checks passed 104/104 with headless Chrome outside the sandbox after the restricted run blocked three browser tests. Next, D01 red tests.
- D01 fixed locally. Red on the 90-day hosted wake and null self-hosted alarm. Green on the self-host dry run, bundled OAuth checks and three focused Cloud cases, including physical deletion, daily totals and re-arming. Next, D02 queue expiry.
- D02 fixed locally. Cached retries failed the new expiry test before the fix. Now the stored and outgoing group data expire on schedule while running and when the queue reopens. All 100 operations, raid, combat and live tests passed. Next, D03 mailbox evidence.
- D03 fixed locally. The new inventory assertion failed with known instead of partial. Mail, compact, bank, craft shopping, chain, pagination and pinned legacy checks now pass. Next, D04 unhinted throttles.
- D04 fixed locally. Both new tests reached the throttled endpoint too early before the change. The quota, Windows, operations and live suites ran 93 tests with one skip and no failures. Next, D05 clipboard recovery in the rendered guide.
- D05 fixed locally. The denied-copy test initially selected an empty string. Headless Chrome passed both guide languages, keyboard focus, recovery and the full site check. Saved matching 320 px captures. Next, D06 tile fit.
- D06 fixed locally. The new test failed on the 320 px WoWInterface label. Headless Chrome now passes link bounds and heights at 320, 360, 375 and 1440 px in both guides, plus the rest of the site suite. D07 remains a product decision. Next, full final verification.
- D07 replayed with synthetic state. Direct bank detail showed two units, item-specific inventory fetched seven and the next detail read showed seven. The policy is unchanged pending Joe's decision.

## Local verification

- Node 22.22.0 ran all 42 offline check scripts with zero failures, including 104 Cloud tests and the unchanged legacy wire check. Chrome exercised consent, account deletion and both setup languages. Eight before and after images are linked in the [audit](2026-12-deslop.md).
- The main check and all 13 MCP property tests passed. Both dry-run builds succeeded. The self-hosted OAuth bundle passed with a Miniflare warning about an undisposed RPC stub. The original test script produced the same warning on this bundle.
- Python ran 292 tests. 291 passed and the native Windows process check was skipped on macOS (tests/test_windows.py:102–106). All three LuaJIT modes passed.
- The branch is local. Packaged apps, real game sessions and deployed account timers remain unverified. Next, Main reviews the commits and visual evidence. Joe owns the D07 policy and dormant-account rollout decisions.
