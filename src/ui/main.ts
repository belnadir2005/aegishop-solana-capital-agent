import { AegisHopAgent } from '../engine/agentCore.js';
import {
  DEFAULT_ACE_X402_ENDPOINT,
  probeAceX402Endpoint,
  type MarketScenarioId
} from '../engine/aceConviction.js';
import { REQUIRED_X_TAGS, VERIFIED_PROOFS } from '../data/verifiedProofs.js';
import { fetchAndDecodeRouteConfig } from '../engine/onchain/routeConfigDecoder.js';
import { DEFAULT_POLICY, REGULATED_ISSUER_AUTHORITY_ALLOWLIST } from '../engine/policyEngine.js';
import {
  buildSolanaExplorerUrl,
  DEFAULT_DEVNET_RPC,
  DEFAULT_MAINNET_RPC,
  inspectMintAuthorities,
  probeSolanaRpc,
  verifyOnChainSignature,
  verifyProgramAccounts
} from '../engine/solanaAdapter.js';
import type { AuditLedgerEntry, DataProvenance, MintInspectionResult } from '../types.js';

let agent = new AegisHopAgent({ mode: 'SIMULATED' });
let blockedCount = 0;
let cumulativeRevShareUsd = 0;
let brokenLedgerIndex: number | null = null;
let isDemoRunning = false;
let autoLoopTimer: number | null = null;
let autoLoopIndex = 0;
let lastLiveMintInspection: MintInspectionResult | null = null;

const el = <T extends HTMLElement>(id: string): T => {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
};

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function getSelectedRpcUrl(): string {
  return el<HTMLSelectElement>('select-cluster').value;
}

function syncSliderCssVars(slider: HTMLInputElement): void {
  slider.style.setProperty('--attr-min', slider.min || '0');
  slider.style.setProperty('--attr-max', slider.max || '100');
  slider.style.setProperty('--control-value', slider.value);
}

function syncPolicyFromSliders(): void {
  const allocSlider = el<HTMLInputElement>('slider-allocation');
  const slipSlider = el<HTMLInputElement>('slider-slippage');
  const ddSlider = el<HTMLInputElement>('slider-drawdown');

  const maxAllocationBps = Number(allocSlider.value);
  const maxSlippageBps = Number(slipSlider.value);
  const maxDailyDrawdownBps = Number(ddSlider.value);

  agent.policy.maxAllocationBps = maxAllocationBps;
  agent.policy.maxSlippageBps = maxSlippageBps;
  agent.policy.maxDailyDrawdownBps = maxDailyDrawdownBps;

  const allocPct = (maxAllocationBps / 100).toFixed(1);
  const slipPct = (maxSlippageBps / 100).toFixed(2);
  const ddPct = (maxDailyDrawdownBps / 100).toFixed(1);

  el('out-allocation').textContent = `${allocPct}% (${maxAllocationBps} bps)`;
  el('out-slippage').textContent = `${maxSlippageBps} bps (${slipPct}%)`;
  el('out-drawdown').textContent = `${ddPct}% (${maxDailyDrawdownBps} bps)`;

  allocSlider.setAttribute('aria-valuetext', `${allocPct} percent (${maxAllocationBps} basis points)`);
  slipSlider.setAttribute('aria-valuetext', `${maxSlippageBps} basis points (${slipPct} percent)`);
  ddSlider.setAttribute('aria-valuetext', `${ddPct} percent (${maxDailyDrawdownBps} basis points)`);

  syncSliderCssVars(allocSlider);
  syncSliderCssVars(slipSlider);
  syncSliderCssVars(ddSlider);
}

function resetSlidersToDefault(): void {
  el<HTMLInputElement>('slider-allocation').value = String(DEFAULT_POLICY.maxAllocationBps);
  el<HTMLInputElement>('slider-slippage').value = String(DEFAULT_POLICY.maxSlippageBps);
  el<HTMLInputElement>('slider-drawdown').value = String(DEFAULT_POLICY.maxDailyDrawdownBps);
  syncPolicyFromSliders();
}

function provenanceBadgeHtml(p: DataProvenance): string {
  if (p === 'LIVE_ONCHAIN') return '<span class="tag-inline tag-live">LIVE_ONCHAIN</span>';
  if (p === 'HYBRID_RPC') return '<span class="tag-inline tag-hybrid">HYBRID_RPC</span>';
  return '<span class="tag-inline tag-sim">LOCAL_SIMULATION</span>';
}

function renderKpis(): void {
  el('kpi-total').textContent = `$${agent.portfolio.totalValueUsd.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  el('kpi-usdc').textContent = `$${agent.portfolio.usdcBalance.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  el('kpi-sol').textContent = `${agent.portfolio.solBalance.toFixed(4)} SOL`;
  el('kpi-blocked').textContent = String(blockedCount);
  el('kpi-revshare').textContent = `$${cumulativeRevShareUsd.toFixed(4)}`;
}

function renderEntry(entry: AuditLedgerEntry): void {
  const verdictBadge = el('verdict-badge');
  verdictBadge.textContent = entry.verdict.approved
    ? `APPROVED (8/8 · ${entry.verdict.authorityDataSource})`
    : `DENIED (${entry.verdict.failedGates.length} GATE FAIL)`;
  verdictBadge.className = `pill ${entry.verdict.approved ? 'pill-ok' : 'pill-bad'}`;

  const gatesList = el('gates-list');
  gatesList.innerHTML = entry.verdict.checks
    .map(
      (c) => `
      <div class="gate-row ${c.passed ? 'pass' : 'fail'}">
        <span class="gate-title">${c.passed ? '✓' : '✕'} ${escapeHtml(c.label)}</span>
        <span class="gate-detail">${escapeHtml(c.detail)}</span>
      </div>`
    )
    .join('');

  const routeView = el('route-view');
  const routeBadge = el('route-provenance-badge');
  if (entry.route) {
    routeBadge.textContent = `${entry.provenance} · 1:1 Vault · ${entry.route.prepaidHops} Prepaid Hops`;
    routeBadge.className = `pill ${entry.provenance === 'LIVE_ONCHAIN' ? 'pill-ok' : 'pill-warn'}`;

    const stagesHtml = entry.route.stages
      .map(
        (st) => `
        <div class="stage-card">
          <strong>${escapeHtml(st.stage)}</strong> · ${escapeHtml(st.programLabel)} (<code>${escapeHtml(st.programId.slice(0, 10))}…</code>)<br/>
          ${escapeHtml(st.description)}
          ${st.extensions ? `<br/><span style="color: var(--muted)">T22 Extensions: ${escapeHtml(st.extensions.join(', '))}</span>` : ''}
        </div>`
      )
      .join('');

    const hopsHtml = entry.route.hops
      .map(
        (h) => `
        <div class="hop-card">
          <strong>Hop ${h.hopIndex}</strong> (${escapeHtml(h.intermediateAccount)}) · executeAtUnix=${h.executeAtUnix} (+${h.delaySeconds}s) · keeper=${h.keeperShareBps}bps<br/>
          In: $${h.amountInUsd.toFixed(4)} → Keeper Fee: $${h.feeUsd.toFixed(4)} → Out: $${h.amountOutUsd.toFixed(4)}
        </div>`
      )
      .join('');

    routeView.innerHTML = `
      ${stagesHtml}
      ${hopsHtml}
      <div class="memo-box">
        <strong>BigInt Conservation Proof:</strong> net=${escapeHtml(entry.route.netOutputMicro)} + keeper=${escapeHtml(entry.route.protocolFeeMicro)} + integrator25bps=${escapeHtml(entry.route.integratorFeeMicro)} === input=${escapeHtml(entry.route.totalInputMicro)} µUSDC<br/>
        <strong>SAP v2 Memo Receipt (${escapeHtml(entry.provenance)}):</strong> ${escapeHtml(entry.receipt.memoLog)}<br/>
        <strong>Compact Memo Anchor Payload:</strong> ${escapeHtml(entry.memoAnchorPayload)}
      </div>`;
  } else {
    routeBadge.textContent = `Route Aborted (${entry.provenance} · Zero Funds Moved)`;
    routeBadge.className = 'pill pill-bad';
    routeView.innerHTML = `
      <div class="hop-card" style="border-left-color: var(--danger)">
        <strong>Execution Halted Before Signing</strong><br/>
        Failed Gates: ${escapeHtml(entry.verdict.failedGates.join(', '))}
      </div>
      <div class="memo-box" style="border-color: rgba(244,63,94,0.45); color: #fb7185;">
        <strong>OOBE SAP v2 Deny Proof (${escapeHtml(entry.provenance)}):</strong><br/>
        ${escapeHtml(entry.receipt.memoLog)}<br/>
        <strong>Compact Memo Anchor Payload:</strong> ${escapeHtml(entry.memoAnchorPayload)}
      </div>`;
  }

  renderLedger();
}

function renderLedger(): void {
  const entries = agent.ledger.getEntries().reverse();
  const list = el('ledger-list');
  if (entries.length === 0) {
    list.innerHTML = '<p class="empty">No decisions logged yet.</p>';
    return;
  }
  list.innerHTML = entries
    .map((e) => {
      const isTampered = brokenLedgerIndex !== null && e.index === brokenLedgerIndex;
      const rowClass = isTampered ? 'tampered' : e.status === 'EXECUTED' ? 'exec' : 'deny';
      const tamperBadge = isTampered ? '<span class="tag-inline tamper-tag">SHA-256 MISMATCH</span>' : '';
      return `
      <div class="ledger-row ${rowClass}">
        <div><strong>#${e.index} [${escapeHtml(e.status)}]</strong>${provenanceBadgeHtml(e.provenance)}${tamperBadge} ${escapeHtml(e.summary)}</div>
        <div style="color: var(--muted)">anchor=${escapeHtml(e.memoAnchorPayload)} | prev=${escapeHtml(e.prevHash.slice(0, 12))}… → hash=${escapeHtml(e.entryHash.slice(0, 20))}…</div>
      </div>`;
    })
    .join('');
}

async function handleLedgerUpdate(entry: AuditLedgerEntry): Promise<void> {
  if (entry.status === 'DENIED_BY_POLICY') {
    blockedCount += 1;
  } else if (entry.route) {
    cumulativeRevShareUsd = Number((cumulativeRevShareUsd + entry.route.protocolRevShareUsd).toFixed(4));
  }
  renderKpis();
  renderEntry(entry);
  await updateChainBadge();
}

async function runScenario(scenario: MarketScenarioId): Promise<void> {
  const intent = agent.buildScenarioIntent(scenario);
  const overridePortfolio =
    scenario === 'DRAWDOWN_BREACH'
      ? { ...agent.portfolio, totalValueUsd: Number((agent.portfolio.dailyStartValueUsd * 0.92).toFixed(2)) }
      : undefined;

  const entry = await agent.executeIntent(intent, { overridePortfolio });
  await handleLedgerUpdate(entry);
}

async function updateChainBadge(): Promise<void> {
  const res = await agent.ledger.verifyIntegrity();
  const badge = el('chain-status');
  const alertBox = el('tamper-alert');
  brokenLedgerIndex = res.valid ? null : res.brokenAtIndex;

  if (res.valid) {
    badge.textContent = `SHA-256 Chain: VERIFIED (${res.count})`;
    badge.className = 'pill pill-ok';
    alertBox.hidden = true;
    alertBox.innerHTML = '';
  } else {
    badge.textContent = `SHA-256 Chain: TAMPERED @ #${res.brokenAtIndex}`;
    badge.className = 'pill pill-bad';
    alertBox.hidden = false;
    alertBox.innerHTML = `
      <strong>🚨 CRYPTOGRAPHIC TAMPER DETECTED AT ENTRY #${res.brokenAtIndex}!</strong><br/>
      Stored Hash: &nbsp;&nbsp;${escapeHtml(res.storedHash ?? 'unknown')}<br/>
      Recomputed: &nbsp;&nbsp;&nbsp;${escapeHtml(res.expectedHash ?? 'unknown')}<br/>
      Any post-hoc modification to status, provenance, summary, memoLog, or txSignature breaks the SHA-256 chain immediately. Click <strong>↺ Reset</strong> to restore a clean ledger.
    `;
  }
  renderLedger();
}

async function runTamperAttackDemo(): Promise<void> {
  if (agent.ledger.getEntries().length === 0) {
    await runScenario('BULL_MOMENTUM');
  }
  agent.ledger.simulateTamperAttack(0);
  await updateChainBadge();
}

async function runJudgeDemoSequence(): Promise<void> {
  if (isDemoRunning) return;
  isDemoRunning = true;
  const btn = el<HTMLButtonElement>('btn-judge-demo');
  btn.disabled = true;
  btn.textContent = '⏳ Running 15s Judge Demo…';
  try {
    const seq: MarketScenarioId[] = [
      'BULL_MOMENTUM',
      'RUG_INJECTION',
      'SLIPPAGE_ATTACK',
      'DRAWDOWN_BREACH',
      'TREASURY_REBALANCE'
    ];
    for (const s of seq) {
      await runScenario(s);
      await new Promise((r) => setTimeout(r, 650));
    }
  } finally {
    isDemoRunning = false;
    btn.disabled = false;
    btn.textContent = '▶ Run 15s Judge Demo';
  }
}

function stopAutoLoop(): void {
  if (autoLoopTimer !== null) {
    window.clearInterval(autoLoopTimer);
    autoLoopTimer = null;
  }
  const btn = el<HTMLButtonElement>('btn-auto-loop');
  btn.setAttribute('aria-pressed', 'false');
  btn.textContent = '🔁 Start Auto-Loop';
}

function toggleAutoLoop(): void {
  if (autoLoopTimer !== null) {
    stopAutoLoop();
    return;
  }
  const btn = el<HTMLButtonElement>('btn-auto-loop');
  btn.setAttribute('aria-pressed', 'true');
  btn.textContent = '⏹ Stop Auto-Loop';

  const cycle: MarketScenarioId[] = ['BULL_MOMENTUM', 'HIGH_VOL_HOLD', 'SLIPPAGE_ATTACK', 'TREASURY_REBALANCE'];
  const tick = () => {
    const nextScenario = cycle[autoLoopIndex % cycle.length]!;
    autoLoopIndex += 1;
    void runScenario(nextScenario);
  };
  tick();
  autoLoopTimer = window.setInterval(tick, 2600);
}

function toggleKillSwitch(): void {
  const next = !agent.killSwitchEngaged;
  agent.setKillSwitch(next);
  if (next) {
    stopAutoLoop();
  }
  const btn = el<HTMLButtonElement>('btn-kill-switch');
  const pill = el('kill-status');
  btn.setAttribute('aria-pressed', String(next));
  btn.textContent = next ? '✅ Release Kill Switch' : '🛑 Engage Kill Switch';
  pill.textContent = next ? 'Kill Switch: HALTED' : 'Kill Switch: ARMED';
  pill.className = `pill ${next ? 'pill-bad' : 'pill-ok'}`;
}

async function inspectLiveMintUi(): Promise<void> {
  const mintInput = el<HTMLInputElement>('input-mint');
  const resultEl = el('mint-inspect-result');
  const badge = el('mint-inspect-badge');
  const btn = el<HTMLButtonElement>('btn-inspect-mint');

  btn.disabled = true;
  resultEl.textContent = 'Querying live Solana RPC getAccountInfo(jsonParsed)…';
  try {
    const res = await inspectMintAuthorities(mintInput.value, getSelectedRpcUrl());
    lastLiveMintInspection = res;
    if (res.provenance === 'LIVE_RPC' && res.found) {
      const pinned = REGULATED_ISSUER_AUTHORITY_ALLOWLIST[res.mint];
      const issuerMatch =
        pinned !== undefined &&
        (res.mintAuthority === null || res.mintAuthority === pinned.mintAuthority) &&
        (res.freezeAuthority === null || res.freezeAuthority === pinned.freezeAuthority);
      const safe = (res.mintAuthorityRevoked && res.freezeAuthorityRevoked) || issuerMatch;
      badge.textContent = issuerMatch
        ? `LIVE_RPC · REGULATED_ISSUER (${pinned.issuer})`
        : `LIVE_RPC · ${res.isToken2022 ? 'Token-2022' : 'SPL Token'}`;
      badge.className = `pill ${safe ? 'pill-ok' : 'pill-warn'}`;
      resultEl.innerHTML = `
        <strong>[LIVE_RPC ${res.latencyMs}ms]</strong> ${escapeHtml(res.note)} · decimals=${res.decimals ?? 'n/a'} · supply=${escapeHtml(res.supply ?? 'n/a')}
        <br/>mintAuthority=${escapeHtml(res.mintAuthority ?? 'null (REVOKED)')} | freezeAuthority=${escapeHtml(res.freezeAuthority ?? 'null (REVOKED)')}
        ${issuerMatch ? `<br/><span style="color: var(--good)">✓ Matches pinned ${escapeHtml(pinned.issuer)} issuer authorities (REGULATED_ISSUER_VERIFIED)</span>` : ''}
      `;
    } else {
      badge.textContent = `Mint Source: ${res.provenance}`;
      badge.className = 'pill pill-bad';
      resultEl.textContent = `[${res.provenance}] ${res.note}`;
    }
  } finally {
    btn.disabled = false;
  }
}

async function refreshProgramHealth(): Promise<void> {
  const grid = el('programs-grid');
  const rpcUrl = getSelectedRpcUrl();
  grid.innerHTML = '<p class="empty">Querying live Solana RPC getMultipleAccounts…</p>';

  const [slotStatus, programSummary] = await Promise.all([
    probeSolanaRpc(rpcUrl),
    verifyProgramAccounts(rpcUrl)
  ]);

  const rpcPill = el('rpc-status');
  rpcPill.textContent = slotStatus.connected
    ? `LIVE RPC Slot #${slotStatus.slot?.toLocaleString()}`
    : 'Offline / Local Mode';
  rpcPill.className = `pill ${slotStatus.connected ? 'pill-ok' : 'pill-warn'}`;

  grid.innerHTML = programSummary.programs
    .map(
      (p) => `
      <div class="program-card ${p.executable ? 'ok' : 'warn'}">
        <div><strong>${escapeHtml(p.label)}</strong> · ${p.executable ? '✓ EXECUTABLE' : p.exists ? 'EXISTS' : 'UNVERIFIED'}</div>
        <a href="${escapeHtml(p.explorerUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(p.programId)}</a>
        <div style="color: var(--muted)">${escapeHtml(programSummary.provenance)} · ${escapeHtml(programSummary.cluster)}</div>
      </div>`
    )
    .join('');
}

// Event listeners
document.querySelectorAll<HTMLButtonElement>('[data-scenario]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const scenario = btn.dataset.scenario as MarketScenarioId;
    void runScenario(scenario);
  });
});

document.querySelectorAll<HTMLButtonElement>('[data-mint]').forEach((chip) => {
  chip.addEventListener('click', () => {
    el<HTMLInputElement>('input-mint').value = chip.dataset.mint ?? '';
    lastLiveMintInspection = null;
    el('mint-inspect-badge').textContent = 'Mint Source: Not Inspected';
    el('mint-inspect-badge').className = 'pill pill-neutral';
  });
});

['slider-allocation', 'slider-slippage', 'slider-drawdown'].forEach((id) => {
  el<HTMLInputElement>(id).addEventListener('input', syncPolicyFromSliders);
});

el('btn-reset-policy').addEventListener('click', resetSlidersToDefault);
el('btn-judge-demo').addEventListener('click', () => void runJudgeDemoSequence());
el('btn-auto-loop').addEventListener('click', toggleAutoLoop);
el('btn-kill-switch').addEventListener('click', toggleKillSwitch);
el('btn-tamper-demo').addEventListener('click', () => void runTamperAttackDemo());
el('btn-verify-chain').addEventListener('click', () => void updateChainBadge());
el('btn-inspect-mint').addEventListener('click', () => void inspectLiveMintUi());
el('btn-verify-programs').addEventListener('click', () => void refreshProgramHealth());
el('select-cluster').addEventListener('change', () => void refreshProgramHealth());

el('btn-probe-x402').addEventListener('click', () => {
  const out = el('x402-probe-result');
  out.textContent = `Probing ${DEFAULT_ACE_X402_ENDPOINT} for HTTP 402 Payment Required wire challenge…`;
  void probeAceX402Endpoint(DEFAULT_ACE_X402_ENDPOINT).then((res) => {
    out.textContent = `[${res.provenance} · ${res.latencyMs}ms] ${res.note}`;
  });
});

el<HTMLFormElement>('custom-intent-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const outputMint = el<HTMLInputElement>('input-mint').value.trim();
  const amountUsd = Number(el<HTMLInputElement>('input-amount').value);
  const hopsRequested = Number(el<HTMLInputElement>('input-hops').value);
  const hopDelaySeconds = Number(el<HTMLInputElement>('input-delay').value);
  const quotedSlippageBps = Number(el<HTMLInputElement>('input-slippage').value);
  const convictionScore = Number(el<HTMLInputElement>('input-conviction').value);

  const liveMatch =
    lastLiveMintInspection && lastLiveMintInspection.mint === outputMint ? lastLiveMintInspection : null;

  const intent = agent.buildCustomIntent({
    outputMint,
    amountUsd,
    hopsRequested,
    hopDelaySeconds,
    quotedSlippageBps,
    convictionScore,
    liveInspection: liveMatch
  });

  void agent.executeIntent(intent, { liveOutputMintInspection: liveMatch }).then((entry) => {
    void handleLedgerUpdate(entry);
  });
});

el<HTMLFormElement>('decode-route-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const acct = el<HTMLInputElement>('input-route-account').value.trim();
  const out = el('route-decode-result');
  out.textContent = 'Fetching & decoding binary MultiHopper RouteConfig from Solana RPC…';
  void fetchAndDecodeRouteConfig(acct, getSelectedRpcUrl()).then((res) => {
    if (res.ok && res.decoded) {
      const d = res.decoded;
      out.innerHTML = `<strong>[${escapeHtml(d.provenance)} · ${res.latencyMs}ms]</strong> disc=<code>${escapeHtml(d.discriminatorHex)}</code> | hops=${d.hops.length} (prepaid=${d.prepaidHops}) | originalMint=<code>${escapeHtml(d.originalMint)}</code> | hopAmountRaw=${escapeHtml(d.hopAmountRaw)} | created=${escapeHtml(d.createdAtIso)} | invariantsOk=${d.invariantsOk}`;
    } else {
      out.textContent = `[RPC_ERROR · ${res.latencyMs}ms] ${res.note}`;
    }
  });
});

el<HTMLFormElement>('verify-tx-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const sig = el<HTMLInputElement>('input-tx-sig').value.trim();
  const out = el('tx-verify-result');
  out.textContent = 'Querying Solana RPC getSignatureStatuses(searchTransactionHistory: true)…';
  void verifyOnChainSignature(sig, getSelectedRpcUrl()).then((res) => {
    if (res.found) {
      out.innerHTML = `<strong>[${escapeHtml(res.provenance)} · ${res.latencyMs}ms]</strong> ${escapeHtml(res.note)} — <a href="${escapeHtml(res.explorerUrl)}" target="_blank" rel="noopener noreferrer">Open on Solana Explorer ↗</a>`;
    } else {
      out.textContent = `[${res.provenance} · ${res.latencyMs}ms] ${res.note}`;
    }
  });
});

el('btn-export-json').addEventListener('click', () => {
  const blob = new Blob([agent.ledger.exportBundleJson()], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `aegishop-sap-audit-v2-${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

el('btn-reset').addEventListener('click', () => {
  stopAutoLoop();
  agent = new AegisHopAgent({ mode: 'SIMULATED' });
  blockedCount = 0;
  cumulativeRevShareUsd = 0;
  brokenLedgerIndex = null;
  syncPolicyFromSliders();
  el('kill-status').textContent = 'Kill Switch: ARMED';
  el('kill-status').className = 'pill pill-ok';
  const killBtn = el<HTMLButtonElement>('btn-kill-switch');
  killBtn.setAttribute('aria-pressed', 'false');
  killBtn.textContent = '🛑 Engage Kill Switch';
  renderKpis();
  el('verdict-badge').textContent = 'Awaiting Intent';
  el('verdict-badge').className = 'pill pill-neutral';
  el('gates-list').innerHTML =
    '<p class="empty">Trigger any scenario, run the Auto-Loop, or evaluate a Custom Intent to inspect live BigInt gate checks.</p>';
  el('route-provenance-badge').textContent = 'Collateral: 1:1 Vault';
  el('route-provenance-badge').className = 'pill pill-neutral';
  el('route-view').innerHTML =
    '<p class="empty">Approved intents render the 4-stage MultiHopper Core / Token-2022 Wrapper / Orchestrator Timelock / Redeem plan and SAP v2 Memo Anchor payload here.</p>';
  void updateChainBadge();
});

function renderVerifiedProofsRegistry(): void {
  const container = el('usage-registry-grid');
  const { devnetMemoAnchor, mainnetUsageProofs } = VERIFIED_PROOFS;

  const devnetSig = devnetMemoAnchor.signature;
  const devnetCard = devnetSig
    ? `<div class="usage-card" style="border-color: rgba(20,241,149,0.5)">
        <span class="usage-label">Devnet Testnet Audit Anchor (NOT Mainnet Usage)</span>
        <strong class="usage-val text-good"><a href="${escapeHtml(devnetMemoAnchor.explorerUrl ?? buildSolanaExplorerUrl('tx', devnetSig, DEFAULT_DEVNET_RPC))}" target="_blank" rel="noopener noreferrer">${escapeHtml(devnetSig.slice(0, 14))}… ↗</a></strong>
        <button type="button" class="btn btn-ghost btn-sm" style="margin-top:6px" data-verify-sig="${escapeHtml(devnetSig)}" data-verify-rpc="${DEFAULT_DEVNET_RPC}">Verify Now</button>
      </div>`
    : `<div class="usage-card">
        <span class="usage-label">Devnet Testnet Audit Anchor (NOT Mainnet Usage)</span>
        <strong class="usage-val pending">PENDING (Run gen-devnet-keypair + faucet.solana.com)</strong>
      </div>`;

  const agentCard =
    mainnetUsageProofs.steveCapitalAgentId && mainnetUsageProofs.agentWalletAddress && mainnetUsageProofs.walletFundedUsdcVerified
      ? `<div class="usage-card" style="border-color: rgba(20,241,149,0.5)">
          <span class="usage-label">Steve Capital Agent &amp; Wallet (&gt;=20 USDC)</span>
          <strong class="usage-val text-good">${escapeHtml(mainnetUsageProofs.steveCapitalAgentId)} · ${escapeHtml(mainnetUsageProofs.agentWalletAddress.slice(0, 8))}…</strong>
        </div>`
      : `<div class="usage-card">
          <span class="usage-label">Steve Capital Agent &amp; Wallet (&gt;=20 USDC)</span>
          <strong class="usage-val pending">PENDING (Human Mainnet Run Required)</strong>
        </div>`;

  const mhSigs = mainnetUsageProofs.mainnetMultiHopperTxSignatures;
  const mhCard =
    mhSigs.length >= 1
      ? `<div class="usage-card" style="border-color: rgba(20,241,149,0.5)">
          <span class="usage-label">Mainnet MultiHopper Route Tx (${mhSigs.length}/1)</span>
          <strong class="usage-val text-good"><a href="${escapeHtml(buildSolanaExplorerUrl('tx', mhSigs[0]!, DEFAULT_MAINNET_RPC))}" target="_blank" rel="noopener noreferrer">${escapeHtml(mhSigs[0]!.slice(0, 14))}… ↗</a></strong>
          <button type="button" class="btn btn-ghost btn-sm" style="margin-top:6px" data-verify-sig="${escapeHtml(mhSigs[0]!)}" data-verify-rpc="${DEFAULT_MAINNET_RPC}">Verify Now</button>
        </div>`
      : `<div class="usage-card">
          <span class="usage-label">Mainnet MultiHopper Route Tx (0/1)</span>
          <strong class="usage-val pending">PENDING (Human Mainnet Run Required)</strong>
        </div>`;

  const aceCount = mainnetUsageProofs.paidAceSerpRequestIds.length;
  const xUrl = mainnetUsageProofs.publicXPostUrl;
  const aceAndXCard =
    aceCount >= 5 && xUrl
      ? `<div class="usage-card" style="border-color: rgba(20,241,149,0.5)">
          <span class="usage-label">Paid Ace MCP (${aceCount}/5) &amp; X Post</span>
          <strong class="usage-val text-good"><a href="${escapeHtml(xUrl)}" target="_blank" rel="noopener noreferrer">View X Post ↗</a></strong>
        </div>`
      : `<div class="usage-card">
          <span class="usage-label">Paid Ace MCP (${aceCount}/5) &amp; X (${REQUIRED_X_TAGS.join(' ')})</span>
          <strong class="usage-val pending">PENDING (Human Mainnet Run Required)</strong>
        </div>`;

  container.innerHTML = `${devnetCard}${agentCard}${mhCard}${aceAndXCard}`;

  container.querySelectorAll<HTMLButtonElement>('[data-verify-sig]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const sig = btn.dataset.verifySig ?? '';
      const rpc = btn.dataset.verifyRpc ?? getSelectedRpcUrl();
      el<HTMLInputElement>('input-tx-sig').value = sig;
      const out = el('tx-verify-result');
      out.textContent = 'Querying Solana RPC getSignatureStatuses(searchTransactionHistory: true)…';
      void verifyOnChainSignature(sig, rpc).then((res) => {
        out.innerHTML = res.found
          ? `<strong>[${escapeHtml(res.provenance)} · ${res.latencyMs}ms]</strong> ${escapeHtml(res.note)} — <a href="${escapeHtml(res.explorerUrl)}" target="_blank" rel="noopener noreferrer">Open on Solana Explorer ↗</a>`
          : `[${res.provenance} · ${res.latencyMs}ms] ${escapeHtml(res.note)}`;
      });
    });
  });
}

// Init
syncPolicyFromSliders();
renderKpis();
renderVerifiedProofsRegistry();
void refreshProgramHealth();
// Also keep Devnet default reference intact for quick checks
void probeSolanaRpc(DEFAULT_DEVNET_RPC);
