# AegisHop v3.0.1 — Priority-Ordered Human Mainnet Eligibility Runbook (0/6 Passed Until Executed)

> **HARD 6-HOUR PIVOT RULE:** If Gates 1 & 2 (funding `>= 20 USDC` on Mainnet and deploying on Steve Capital OS) cannot be completed within the first 6 hours of your run, **STOP** trying to chase usage-bounty points and submit honestly as a guardrail/verification tool with real Devnet + Mainnet read-only proofs rather than rushing.
>
> **SINGLE-FILE PROOF WORKFLOW:** Paste every verified signature, agent ID, and link directly into **`src/data/verifiedProofs.ts`** — both the Browser UI Proof Registry and `npm run check-eligibility` read from that one file automatically. Never fabricate hashes.

---

### [ ] Gate 1 — Fund Mainnet Agent Wallet (`>= 20 USDC` + SOL for gas)
- **Prerequisite:** Dedicated non-custodial Solana wallet (Phantom/Solflare) for your Steve Capital agent.
- **Action / Click-Path:** Transfer `>= 25 USDC` + `0.05 SOL` (~$8–$9) to your new agent wallet on Solana Mainnet-Beta.
- **Warning (Real Funds):** Verify the destination Base58 address byte-for-byte before sending. Keep spending conservative.
- **Evidence to Capture:** `agentWalletAddress`, `fundingTxSignature` (`https://explorer.solana.com/tx/<SIG>`), `fundedUsdcAmount`.

### [ ] Gate 2 — Deploy Agent on Steve Capital OS
- **Prerequisite:** Gate 1 funded wallet.
- **Action / Click-Path:** Connect your funded agent wallet on Steve Capital OS, create/deploy **AegisHop**, and confirm it is live in your dashboard.
- **Evidence to Capture:** `steveCapitalAgentId`, deployment screenshot (`proof-02-steve-deploy.png`).

### [ ] Gate 3 — Accrue Verified Steve Arena XP & Real Volume
- **Prerequisite:** Gate 2 deployed agent.
- **Action / Click-Path:** Execute genuine, thesis-backed swaps/rebalances through Steve Capital (spaced across different hours/days — **no** ping-pong wash swaps) and verify XP/volume on **Steve Arena**.
- **Evidence to Capture:** `steveArenaProfileUrl`, current `arenaXp`, screenshot (`proof-03-arena-xp.png`).

### [ ] Gate 4 — Complete `>= 1` Real Mainnet MultiHopper Route (From Registered Agent Wallet)
- **Prerequisite:** Same exact wallet from Gate 1 & Gate 2.
- **Action / Click-Path:** Connect MultiHopper MCP / app using your **exact registered Steve Capital agent wallet** and complete at least 1 real Mainnet-Beta Token-2022 multi-hop route (e.g. 2–3 hops, `$10–$15` USDC or SOL). Verify the signature live in AegisHop's Proof Registry or via `npx tsx src/cli.ts verify-anchor <SIG> https://api.mainnet-beta.solana.com`.
- **Evidence to Capture:** `mainnetMultiHopperTxSignature` (`https://explorer.solana.com/tx/<SIG>`).

### [ ] Gate 5 — Complete `>= 5` Paid Ace Data Cloud MCP Calls (Purchased Credits Only)
- **Prerequisite:** Ace Data Cloud account topped up with purchased paid credits (`~$5` top-up; free tier / trial credits DO NOT qualify).
- **Action / Click-Path:** Connect `https://serp.mcp.acedata.cloud/mcp` with `ACEDATACLOUD_API_TOKEN` and execute `>= 5` real paid research calls (e.g. `serp_google_search` — **never** count free reference helpers `serp_list_search_types` or `serp_get_usage_guide`). Export your usage log from `GET https://platform.acedata.cloud/api/v1/usage/apis/`.
- **Evidence to Capture:** 5 real `requestId`s (`creditsCharged > 0`, `billingTier: "PAID_CREDITS"`) pasted into `eligibility.json` -> `paidAceCalls`, plus billing screenshot (`proof-05-ace-paid.png`).

### [ ] Gate 6 — Publish Public X Post Tagging All 4 Required Accounts
- **Prerequisite:** Gates 1–5 completed with real Explorer/Arena proof.
- **Action / Click-Path:** Publish a public X post/thread with a 45–60s screen capture of your live Steve Arena profile, real MultiHopper Explorer tx, and AegisHop Guardrail Deck, tagging ALL FOUR handles:
  - **`@Multihopper`**
  - **`@OOBEonSol`**
  - **`@SteveCapitalOS`**
  - **`@acedatacloud`**
- **Evidence to Capture:** `publicXPostUrl` (`https://x.com/...`), `xPostTagsVerified: ["@Multihopper", "@OOBEonSol", "@SteveCapitalOS", "@acedatacloud"]`.

---

## Local Verification Command
```powershell
Copy-Item eligibility.example.json eligibility.json
# Paste your real hashes & receipts into eligibility.json, then run:
npm run check-eligibility
```
