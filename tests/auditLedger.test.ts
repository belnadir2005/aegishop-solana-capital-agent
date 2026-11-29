import { describe, expect, it } from 'vitest';
import { AegisHopAgent } from '../src/engine/agentCore.js';
import { buildSolanaMemoAnchorPayload, GENESIS_HASH } from '../src/engine/auditLedger.js';
import type { AuditLedgerEntry } from '../src/types.js';

describe('Tamper-Evident SHA-256 SAP Audit Ledger (v2 Provenance + Memo Anchor)', () => {
  it('verifies a multi-entry hash chain cleanly, sets provenance, and formats Memo Anchor payloads', async () => {
    const agent = new AegisHopAgent();
    const e0 = await agent.executeIntent(agent.buildScenarioIntent('BULL_MOMENTUM'));
    const e1 = await agent.executeIntent(agent.buildScenarioIntent('RUG_INJECTION'));
    await agent.executeIntent(agent.buildScenarioIntent('TREASURY_REBALANCE'));

    expect(e0.provenance).toBe('LOCAL_SIMULATION');
    expect(e0.memoAnchorPayload).toBe(
      buildSolanaMemoAnchorPayload({ index: 0, entryHash: e0.entryHash, routeId: e0.route!.routeId })
    );
    expect(e0.memoAnchorPayload).toMatch(/^AEGISHOP:v2:0:[0-9a-f]{16}:mh-/);
    expect(e1.memoAnchorPayload).toMatch(/^AEGISHOP:v2:1:[0-9a-f]{16}:DENIED$/);

    const check = await agent.ledger.verifyIntegrity();
    expect(check.valid).toBe(true);
    expect(check.count).toBe(3);
    expect(check.brokenAtIndex).toBeNull();

    const bundle = JSON.parse(agent.ledger.exportBundleJson()) as {
      schema: string;
      entriesCount: number;
      headHash: string;
      entries: Array<{ prevHash: string; entryHash: string }>;
    };
    expect(bundle.schema).toBe('aegishop-sap-audit-bundle/v2');
    expect(bundle.entriesCount).toBe(3);
    expect(bundle.entries[0]!.prevHash).toBe(GENESIS_HASH);
    expect(bundle.headHash).toBe(bundle.entries[2]!.entryHash);
  });

  it('detects tampering via simulateTamperAttack() and reports mismatched SHA-256 hashes', async () => {
    const agent = new AegisHopAgent();
    await agent.executeIntent(agent.buildScenarioIntent('BULL_MOMENTUM'));
    await agent.executeIntent(agent.buildScenarioIntent('SLIPPAGE_ATTACK'));

    const tamperResult = agent.ledger.simulateTamperAttack(0);
    expect(tamperResult).not.toBeNull();
    expect(tamperResult?.tamperedIndex).toBe(0);
    expect(tamperResult?.originalStatus).toBe('EXECUTED');
    expect(tamperResult?.forgedStatus).toBe('DENIED_BY_POLICY');

    const check = await agent.ledger.verifyIntegrity();
    expect(check.valid).toBe(false);
    expect(check.brokenAtIndex).toBe(0);
    expect(check.expectedHash).toBeDefined();
    expect(check.storedHash).toBeDefined();
    expect(check.expectedHash).not.toBe(check.storedHash);
  });

  it.each([
    'timestampIso',
    'intentId',
    'status',
    'provenance',
    'summary',
    'memoLog',
    'onChainTxSignature',
    'failedGates',
    'routeId'
  ] as const)('detects post-hoc tampering of field "%s"', async (field) => {
    const agent = new AegisHopAgent();
    await agent.executeIntent(agent.buildScenarioIntent('BULL_MOMENTUM'));
    const raw = (agent.ledger as unknown as { entries: AuditLedgerEntry[] }).entries[0]!;

    switch (field) {
      case 'timestampIso':
        raw.timestampIso = '2099-01-01T00:00:00.000Z';
        break;
      case 'intentId':
        raw.intentId = 'forged-intent-id';
        break;
      case 'status':
        raw.status = 'DENIED_BY_POLICY';
        break;
      case 'provenance':
        raw.provenance = 'LIVE_ONCHAIN';
        break;
      case 'summary':
        raw.summary = 'FORGED SUMMARY';
        break;
      case 'memoLog':
        raw.receipt.memoLog = 'FORGED MEMO';
        break;
      case 'onChainTxSignature':
        raw.onChainTxSignature = 'ForgedSig11111111111111111111111111111111111111111111111111111111';
        break;
      case 'failedGates':
        raw.verdict.failedGates = ['FORGED_GATE'];
        break;
      case 'routeId':
        raw.route!.routeId = 'forged-route';
        break;
    }

    const check = await agent.ledger.verifyIntegrity();
    expect(check.valid).toBe(false);
    expect(check.brokenAtIndex).toBe(0);
  });

  it('returns null from simulateTamperAttack when ledger is empty', () => {
    const agent = new AegisHopAgent();
    expect(agent.ledger.simulateTamperAttack(0)).toBeNull();
  });
});
