# Rival-Gap Analysis — AegisHop v2 vs. Audited Public Submissions

| Rival Submission | What They Built | Weak Spot Caught | How **AegisHop v2** Differentiates |
| :--- | :--- | :--- | :--- |
| `sentinel-sap-autonomous-capital-agent` | CLI + `run_demo.sh` | No live browser verification deck, no live RPC mint inspection, static hardcoded caps. | Zero-key Guardrail Control Deck + live `getAccountInfo` mint authority check + interactive `BigInt` policy sliders + Kill Switch. |
| `oobe-autonomous-capital-agent` | CLI TypeScript policy engine | IEEE-754 float math, no visual MultiHopper 4-stage lifecycle, no 1-click tamper forensics. | Exact `BigInt` micro-USDC cross-multiplication (verified with `fast-check` + $100B tests) + authentic 4-stage MultiHopper model + 1-click SHA-256 Tamper Demo. |
| `oobe-aegis-capital-agent` | Plain `.mjs` + static GitHub Pages mockup | No strict TypeScript, static mocked badges. | Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`), real live RPC probes for 4 protocol program IDs, explicit `LIVE_ONCHAIN` / `HYBRID_RPC` / `LOCAL_SIMULATION` provenance tags. |
| `oobe-capital-agent` / `solana-capital-agent` | Partial track coverage, light tests | Misses x402 HTTP 402 parsing, misses real Stdio MCP integration tests. | Genuine HTTP `402 Payment Required` parser + 5-tool Stdio JSON-RPC 2.0 MCP server verified by a real subprocess integration test + 50/50 Vitest tests. |

> **Honest Reminder:** Code differentiation only scores *after* the hard mainnet usage-bounty gates in [`ELIGIBILITY-AND-72H-PLAN.md`](./ELIGIBILITY-AND-72H-PLAN.md) are passed (real Steve Capital deployment, `>= 20 USDC` funded wallet, real Arena XP, `>= 1` mainnet MultiHopper tx, `>= 5` paid Ace requests, public X post).
