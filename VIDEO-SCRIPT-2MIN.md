# AegisHop v2 — 2-Minute Judge Demo Video Script

> **Strict Timing Split:** `15s` Problem + Activity Proof -> `45s` Live Guardrail UI + Live Mint Inspection + Adversarial Blocks -> `30s` Live Protocol Programs & Real Explorer Tx Verification -> `20s` 1-Click SHA-256 Tamper Demo -> `10s` Stdio MCP & 46+ Vitest Suite.

---

- **0:00 – 0:15 (The Problem & Real Mainnet Proof First)**
  - Show your **Steve Capital Arena profile** (real Agent ID, XP, wallet) and open the **AegisHop v2 Guardrail Control Deck**.
  - *Voiceover:* "Autonomous Solana capital agents get wrecked by three things: active rug mint/freeze authorities, MEV slippage spikes, and black-box execution. Here is our live Steve Capital agent on Arena—and here is **AegisHop**, the deterministic `BigInt` pre-flight guardrail protecting it."

- **0:15 – 1:00 (Live UI, Live Solana RPC Mint Inspection, Kill Switch & Adversarial Blocks)**
  - In the **Custom Pre-Flight Intent Builder**, click **`🔍 Inspect Live Mint`** on `SOL` (or `PYUSD` Token-2022) to show a real `LIVE_RPC` `getAccountInfo(jsonParsed)` call returning live `mintAuthority` and `freezeAuthority`.
  - Click **`⚡ Evaluate Custom Pre-Flight Intent`** → point to **8/8 BigInt Gates passing (`HYBRID_RPC`)** and the **4-stage MultiHopper Token-2022 lifecycle** (`VAULT_DEPOSIT` Core `3jLoS2wb…` -> `WRAPPER_MINT_T22` with `PermanentDelegate`, `MetadataPointer`, `TransferHook 2JEv3pD6…` -> `TIMELOCKED_HOPS` Orchestrator `4TPCmR2u…` -> `WRAPPER_BURN_REDEEM` 1:1 + exact 25 bps `BigInt` conservation).
  - Click **`☠️ Inject Rug Mint/Freeze`**, **`📉 Inject 240bps MEV Spike`**, and toggle **`🛑 Engage Kill Switch`** → prove zero funds move and zero transactions are signed on any failure.

- **1:00 – 1:30 (Live Program Health & Real Solana Explorer Tx Verification)**
  - Scroll to **Verified On-Chain Proof Registry**: show the **4 live protocol program IDs** (`OOBE SAP v2`, `MultiHopper Core`, `MultiHopper Orchestrator`, `Transfer Hook Guard`) verified via Solana RPC `getMultipleAccounts`.
  - Paste your **real mainnet MultiHopper route tx signature** (or Devnet Memo Anchor signature) into **`Verify On-Chain Tx`** → show live `getSignatureStatuses` confirmation and click **Open on Solana Explorer ↗**.

- **1:30 – 1:50 (1-Click SHA-256 Tamper Attack Demo)**
  - Click **`🧨 Tamper Attack Demo`** in the Audit Ledger.
  - Show the top pill flipping to crimson **`SHA-256 Chain: TAMPERED @ #0`**, the forensic banner showing `Stored Hash` vs `Recomputed Hash`, and explicit `LOCAL_SIMULATION` / `HYBRID_RPC` / `LIVE_ONCHAIN` provenance badges on every row.

- **1:50 – 2:00 (Stdio MCP Server & Test Suite)**
  - Flash terminal running `npm test` (**50/50 passing Vitest tests**, including `fast-check` property tests and a real Stdio MCP subprocess test calling all 5 tools: `evaluate_capital_intent`, `verify_audit_chain`, `get_agent_status`, `inspect_live_solana_mint`, `verify_tx_proof`).
