import type {
  AuditLedgerEntry,
  DataProvenance,
  MultiHopRoutePlan,
  PolicyVerdict,
  SapExecutionReceipt
} from '../types.js';

export const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

/**
 * Cross-platform SHA-256 hex digest using WebCrypto (works in Node 20+ and all modern browsers).
 */
export async function sha256Hex(payload: string): Promise<string> {
  const bytes = new TextEncoder().encode(payload);
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function buildSolanaMemoAnchorPayload(params: {
  index: number;
  entryHash: string;
  routeId: string | null;
}): string {
  const hashPrefix = params.entryHash.slice(0, 16);
  const routeTag = params.routeId ?? 'DENIED';
  return `AEGISHOP:v2:${params.index}:${hashPrefix}:${routeTag}`;
}

export function canonicalEntryPayload(
  index: number,
  timestampIso: string,
  intentId: string,
  status: 'EXECUTED' | 'DENIED_BY_POLICY',
  provenance: DataProvenance,
  prevHash: string,
  failedGates: string[],
  routeId: string | null,
  summary: string,
  memoLog: string,
  onChainTxSignature: string | null
): string {
  return JSON.stringify({
    index,
    timestampIso,
    intentId,
    status,
    provenance,
    prevHash,
    failedGates,
    routeId,
    summary,
    memoLog,
    onChainTxSignature
  });
}

export class TamperEvidentAuditLedger {
  private entries: AuditLedgerEntry[] = [];

  public getEntries(): AuditLedgerEntry[] {
    return [...this.entries];
  }

  public async append(params: {
    timestampIso: string;
    intentId: string;
    status: 'EXECUTED' | 'DENIED_BY_POLICY';
    provenance: DataProvenance;
    summary: string;
    verdict: PolicyVerdict;
    route: MultiHopRoutePlan | null;
    receipt: SapExecutionReceipt;
    onChainTxSignature?: string | null;
    explorerUrl?: string | null;
  }): Promise<AuditLedgerEntry> {
    const index = this.entries.length;
    const prevHash = index === 0 ? GENESIS_HASH : this.entries[index - 1]!.entryHash;
    const txSig = params.onChainTxSignature ?? params.receipt.onChainTxSignature ?? null;
    const expUrl = params.explorerUrl ?? params.receipt.explorerUrl ?? null;

    const payload = canonicalEntryPayload(
      index,
      params.timestampIso,
      params.intentId,
      params.status,
      params.provenance,
      prevHash,
      params.verdict.failedGates,
      params.route?.routeId ?? null,
      params.summary,
      params.receipt.memoLog,
      txSig
    );
    const entryHash = await sha256Hex(payload);
    const memoAnchorPayload = buildSolanaMemoAnchorPayload({
      index,
      entryHash,
      routeId: params.route?.routeId ?? null
    });

    const enrichedReceipt: SapExecutionReceipt = {
      ...params.receipt,
      provenance: params.provenance,
      memoAnchorPayload,
      onChainTxSignature: txSig,
      explorerUrl: expUrl
    };

    const entry: AuditLedgerEntry = {
      index,
      timestampIso: params.timestampIso,
      intentId: params.intentId,
      status: params.status,
      provenance: params.provenance,
      summary: params.summary,
      prevHash,
      entryHash,
      memoAnchorPayload,
      onChainTxSignature: txSig,
      explorerUrl: expUrl,
      verdict: params.verdict,
      route: params.route,
      receipt: enrichedReceipt
    };

    this.entries.push(entry);
    return entry;
  }

  /**
   * Deliberately mutates a historical ledger entry without recalculating its SHA-256 hash.
   * Used by the Judge Control Deck "Tamper Attack Demo" and unit tests to prove tamper detection.
   */
  public simulateTamperAttack(targetIndex: number = 0): {
    tamperedIndex: number;
    originalStatus: 'EXECUTED' | 'DENIED_BY_POLICY';
    forgedStatus: 'EXECUTED' | 'DENIED_BY_POLICY';
  } | null {
    const target = this.entries[targetIndex];
    if (!target) return null;
    const originalStatus = target.status;
    const forgedStatus: 'EXECUTED' | 'DENIED_BY_POLICY' =
      originalStatus === 'EXECUTED' ? 'DENIED_BY_POLICY' : 'EXECUTED';
    target.status = forgedStatus;
    target.summary = `[FORGED] ${target.summary}`;
    return { tamperedIndex: targetIndex, originalStatus, forgedStatus };
  }

  public async verifyIntegrity(): Promise<{
    valid: boolean;
    brokenAtIndex: number | null;
    count: number;
    expectedHash?: string;
    storedHash?: string;
  }> {
    let expectedPrev = GENESIS_HASH;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i]!;
      if (e.index !== i || e.prevHash !== expectedPrev) {
        return {
          valid: false,
          brokenAtIndex: i,
          count: this.entries.length,
          expectedHash: expectedPrev,
          storedHash: e.prevHash
        };
      }
      const recomputed = await sha256Hex(
        canonicalEntryPayload(
          e.index,
          e.timestampIso,
          e.intentId,
          e.status,
          e.provenance,
          e.prevHash,
          e.verdict.failedGates,
          e.route?.routeId ?? null,
          e.summary,
          e.receipt.memoLog,
          e.onChainTxSignature
        )
      );
      if (recomputed !== e.entryHash) {
        return {
          valid: false,
          brokenAtIndex: i,
          count: this.entries.length,
          expectedHash: recomputed,
          storedHash: e.entryHash
        };
      }
      expectedPrev = e.entryHash;
    }
    return { valid: true, brokenAtIndex: null, count: this.entries.length };
  }

  public exportBundleJson(): string {
    return JSON.stringify(
      {
        schema: 'aegishop-sap-audit-bundle/v2',
        exportedAtIso: new Date().toISOString(),
        entriesCount: this.entries.length,
        headHash: this.entries.length > 0 ? this.entries[this.entries.length - 1]!.entryHash : GENESIS_HASH,
        entries: this.entries
      },
      null,
      2
    );
  }
}
