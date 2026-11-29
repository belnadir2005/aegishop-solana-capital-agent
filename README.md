# AegisHop v3.0.1 — Protocol-Accurate Solana Capital Risk Guardrail & MultiHopper Pre-Flight Engine

> Deterministic `BigInt` pre-flight safety guardrail, live Solana Mainnet-Beta binary `RouteConfig` decoder, Circle USDC pinned regulated-issuer shield, 1..64 hop MultiHopper Token-2022 planner, Ace Serp/Research MCP synthesizer, SHA-256 tamper-evident audit ledger, and 7-tool Stdio JSON-RPC 2.0 MCP server.

---

## 10-Second Judge Verification Table

| Artifact / Claim | Provenance | Live Link / Status |
| :--- | :--- | :--- |
| **Live Browser Guardrail & Proof Deck** | **Zero-Key Static App** | [`https://belnadir2005.github.io/aegishop-solana-capital-agent/`](https://belnadir2005.github.io/aegishop-solana-capital-agent/) *(relative `./assets/` build verified via `vite preview` HTTP 200)* |
| **Live Mainnet-Beta `RouteConfig` Binary Decoder** | **LIVE MAINNET RPC** | [`7PjbPZ6A3SNFRc1J8EA9B58K7CM66WDabTNcJ5EfH7D`](https://explorer.solana.com/address/7PjbPZ6A3SNFRc1J8EA9B58K7CM66WDabTNcJ5EfH7D) — Anchor discriminator `c703e687c62b39a0`, 3 prepaid SOL hops, `invariantsOk=true` |
| **3 Real Mainnet Routes Guardrail Proof** | **LIVE MAINNET RPC** | Saved read-only output in [`evidence/preflight-real-routes.txt`](./evidence/preflight-real-routes.txt) (`npm run preflight:real-route`) |
| **4/4 Mainnet-Beta Protocol Program IDs** | **LIVE MAINNET RPC** | `SAPpUhsW…`, `3jLoS2wb…`, `4TPCmR2u…`, `2JEv3pD6…` — all 4 verified `exists=true, executable=true` |
| **Devnet Testnet Audit Anchor** *(NOT Mainnet Usage Proof)* | **DEVNET TESTNET ONLY** | `PENDING` in [`src/data/verifiedProofs.ts`](./src/data/verifiedProofs.ts) — fund ephemeral pubkey via `https://faucet.solana.com` & run `npm run demo:devnet` |
| **One-Line Judge Verification** | **LOCAL + LIVE RPC** | `npm test` · `LIVE_RPC=1 npm test` · `npm run demo` · `npm run mcp` · `npm run check-eligibility` |

---

## 6-Gate Mainnet Usage-Bounty Proof Table (Single Source of Truth: `src/data/verifiedProofs.ts`)

| Gate | Requirement | Status |
| :--- | :--- | :--- |
| **1. Funded Agent Wallet** | Mainnet wallet funded with `>= 20 USDC` + SOL gas | `PENDING` *(update `src/data/verifiedProofs.ts`)* |
| **2. Steve Capital Deployment** | Live agent deployed on Steve Capital OS | `PENDING` *(update `src/data/verifiedProofs.ts`)* |
| **3. Steve Arena Activity** | Verified Arena XP & real trading/launch volume | `PENDING` *(update `src/data/verifiedProofs.ts`)* |
| **4. Mainnet MultiHopper Route** | `>= 1` real Mainnet route tx from registered agent wallet | `PENDING (0/1)` *(update `src/data/verifiedProofs.ts`)* |
| **5. Paid Ace Serp MCP Calls** | `>= 5` paid credit calls (`serp_google_search`, excl. free ref tools) | `PENDING (0/5)` *(update `src/data/verifiedProofs.ts`)* |
| **6. Public X Verification Post** | Tags `@OOBEonSol`, `@SteveCapitalOS`, `@Multihopper`, `@acedatacloud` | `PENDING` *(update `src/data/verifiedProofs.ts`)* |

---

## LIVE vs. SIMULATED Transparency Table (Zero Bluffing)

| Capability | Provenance | Exact Implementation |
| :--- | :--- | :--- |
| **Solana RPC Slot / Program / Mint / Tx Checks** | **LIVE RPC** | Real JSON-RPC `fetch` (`src/engine/solanaAdapter.ts`) |
| **Circle USDC Regulated-Issuer Shield (`G5`)** | **LIVE RPC** | Pinned Circle authorities (`BJE5MMbq…` / `7dGbd2QZ…`, 6 dec); fails closed on mutation; unregulated mints require `null` |
| **Binary MultiHopper `RouteConfig` Decoder** | **LIVE RPC** | Pure zero-dep Borsh decoder (`src/engine/onchain/routeConfigDecoder.ts`) verified against live Mainnet-Beta accounts |
| **Ace Serp/Research MCP & HTTP 402 Client** | **LIVE / REPLAY** | `isQualifyingPaidAceCall()`, `parseAceUsageRecords()`, spend-capped HTTP 402 parser; explicitly `REPLAY_FIXTURE` offline |
| **Devnet SPL Memo Anchor (`npm run demo:devnet`)** | **OPTIONAL DEVNET** | Isolated `optionalDependencies.@solana/web3.js` (`src/engine/onchain/devnetMemoAnchor.ts`); zero browser bundle leakage |
| **Preset Guardrail Scenarios & Portfolio Settlement** | **LOCAL SIMULATION** | Zero-key browser & CLI replay explicitly labeled `LOCAL_SIMULATION` (or `HYBRID_RPC` with live mint check) |

---

## One-Command Quickstart

```powershell
npm install
npm test                  # 57 passed | 1 skipped (offline CI default)
$env:LIVE_RPC='1'; npm test # 58/58 passed (includes live Mainnet-Beta RouteConfig binary decode)
npm run build             # Strict tsc --noEmit + Vite relative-asset build (zero @solana/web3.js in dist/)
npm run demo              # Live Devnet slot + 4/4 Mainnet programs + Circle USDC G5 + live RouteConfig decode
npm run preflight:real-route # Runs all 8 BigInt gates against 3 live Mainnet-Beta RouteConfig accounts
npm run preflight:example # Runnable external-agent preflight example (1..64 hops)
npm run check-eligibility # Checks single-source-of-truth src/data/verifiedProofs.ts against all 6 gates
npm run mcp               # Start 7-tool JSON-RPC 2.0 Stdio MCP Server
```

---

## Documentation
- [`src/data/verifiedProofs.ts`](./src/data/verifiedProofs.ts) — Single-file proof config read by both Browser UI and `npm run check-eligibility`
- [`ELIGIBILITY-RUNBOOK.md`](./ELIGIBILITY-RUNBOOK.md) — Priority-ordered 6-gate human mainnet execution runbook
- [`ELIGIBILITY-AND-72H-PLAN.md`](./ELIGIBILITY-AND-72H-PLAN.md) — 72-hour costed execution plan & anti-sybil checklist
- [`CHANGELOG-v3.md`](./CHANGELOG-v3.md) — Audit flaw-to-fix verification matrix
- [`SUBMISSION-FORM-FIELDS.md`](./SUBMISSION-FORM-FIELDS.md) · [`VIDEO-SCRIPT-2MIN.md`](./VIDEO-SCRIPT-2MIN.md) · [`LICENSE`](./LICENSE)
