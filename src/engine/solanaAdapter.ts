import type {
  MintInspectionResult,
  ProgramAccountStatus,
  ProgramVerificationSummary,
  SignatureVerificationResult
} from '../types.js';

export const OOBE_SAP_V2_PROGRAM_ID = 'SAPpUhsWLJG1FfkGRcXagEDMrMsWGjbky7AyhGpFETZ';
export const MULTIHOPPER_CORE_PROGRAM_ID = '3jLoS2wbNgtKzieUUxwg6Xhdv6gbZkHDtPWA9ZAgspFh';
export const MULTIHOPPER_ORCHESTRATOR_PROGRAM_ID = '4TPCmR2uN3hDM1FbTsf7ZtFXwXGSz4u1Kxv5YHj6eruX';
export const MULTIHOPPER_TRANSFER_HOOK_PROGRAM_ID = '2JEv3pD6nczEvn1xDXaEzehkJofPPjoQQpnW5nGY3r52';
export const SPL_TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const SPL_MEMO_PROGRAM_ID = 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr';

export const PROTOCOL_PROGRAMS = [
  { label: 'OOBE SAP v2', programId: OOBE_SAP_V2_PROGRAM_ID },
  { label: 'MultiHopper Core', programId: MULTIHOPPER_CORE_PROGRAM_ID },
  { label: 'MultiHopper Orchestrator', programId: MULTIHOPPER_ORCHESTRATOR_PROGRAM_ID },
  { label: 'MultiHopper Transfer Hook', programId: MULTIHOPPER_TRANSFER_HOOK_PROGRAM_ID }
] as const;

export const DEFAULT_DEVNET_RPC = 'https://api.devnet.solana.com';
export const DEFAULT_MAINNET_RPC = 'https://api.mainnet-beta.solana.com';

const BASE58_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,88}$/;

export interface SolanaNetworkStatus {
  connected: boolean;
  rpcEndpoint: string;
  slot: number | null;
  latencyMs: number;
  note: string;
}

export type FetchLike = typeof fetch;

export function detectClusterFromRpc(rpcEndpoint: string): 'mainnet-beta' | 'devnet' | 'custom' {
  const lower = rpcEndpoint.toLowerCase();
  if (lower.includes('devnet')) return 'devnet';
  if (lower.includes('mainnet')) return 'mainnet-beta';
  return 'custom';
}

export function buildSolanaExplorerUrl(
  kind: 'tx' | 'address',
  value: string,
  rpcEndpoint: string = DEFAULT_DEVNET_RPC
): string {
  const cluster = detectClusterFromRpc(rpcEndpoint);
  const query = cluster === 'devnet' ? '?cluster=devnet' : '';
  return `https://explorer.solana.com/${kind}/${encodeURIComponent(value)}${query}`;
}

async function callSolanaRpc<T>(
  rpcEndpoint: string,
  method: string,
  params: unknown[],
  timeoutMs: number,
  fetchImpl: FetchLike
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(rpcEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const json = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
    if (json.error) {
      throw new Error(json.error.message ?? `RPC error ${json.error.code ?? 'unknown'}`);
    }
    return json.result as T;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Lightweight, zero-key read-only Solana JSON-RPC probe (defaults to Solana Devnet).
 */
export async function probeSolanaRpc(
  rpcEndpoint: string = DEFAULT_DEVNET_RPC,
  timeoutMs: number = 3500,
  fetchImpl: FetchLike = fetch
): Promise<SolanaNetworkStatus> {
  const start = Date.now();
  try {
    const result = await callSolanaRpc<number | undefined>(rpcEndpoint, 'getSlot', [], timeoutMs, fetchImpl);
    const slot = typeof result === 'number' ? result : null;
    const clusterLabel = detectClusterFromRpc(rpcEndpoint) === 'mainnet-beta' ? 'Mainnet-Beta' : 'Devnet';
    return {
      connected: slot !== null,
      rpcEndpoint,
      slot,
      latencyMs: Date.now() - start,
      note: slot !== null ? `Live Solana ${clusterLabel} slot #${slot.toLocaleString()}` : 'RPC returned empty slot'
    };
  } catch (err) {
    return {
      connected: false,
      rpcEndpoint,
      slot: null,
      latencyMs: Date.now() - start,
      note: `Offline / Local Mode (${err instanceof Error ? err.message : 'network unavailable'})`
    };
  }
}

/**
 * Live Solana RPC mint inspection via getAccountInfo(encoding: "jsonParsed").
 * Extracts real on-chain mintAuthority, freezeAuthority, decimals, supply, and Token-2022 owner.
 */
export async function inspectMintAuthorities(
  mintAddress: string,
  rpcEndpoint: string = DEFAULT_MAINNET_RPC,
  timeoutMs: number = 4500,
  fetchImpl: FetchLike = fetch
): Promise<MintInspectionResult> {
  const trimmed = mintAddress.trim();
  const start = Date.now();

  if (!BASE58_REGEX.test(trimmed)) {
    return {
      mint: trimmed,
      found: false,
      provenance: 'RPC_ERROR',
      rpcEndpoint,
      owner: null,
      isToken2022: false,
      mintAuthority: null,
      freezeAuthority: null,
      mintAuthorityRevoked: false,
      freezeAuthorityRevoked: false,
      decimals: null,
      supply: null,
      latencyMs: Date.now() - start,
      note: 'Invalid Base58 Solana mint address format'
    };
  }

  try {
    type ParsedMintAccount = {
      value: {
        owner: string;
        data?: {
          program?: string;
          parsed?: {
            type?: string;
            info?: {
              mintAuthority?: string | null;
              freezeAuthority?: string | null;
              decimals?: number;
              supply?: string;
            };
          };
        };
      } | null;
    };

    const result = await callSolanaRpc<ParsedMintAccount>(
      rpcEndpoint,
      'getAccountInfo',
      [trimmed, { encoding: 'jsonParsed' }],
      timeoutMs,
      fetchImpl
    );

    const acc = result?.value ?? null;
    if (!acc) {
      return {
        mint: trimmed,
        found: false,
        provenance: 'LIVE_RPC',
        rpcEndpoint,
        owner: null,
        isToken2022: false,
        mintAuthority: null,
        freezeAuthority: null,
        mintAuthorityRevoked: false,
        freezeAuthorityRevoked: false,
        decimals: null,
        supply: null,
        latencyMs: Date.now() - start,
        note: 'Mint account not found on selected Solana RPC cluster'
      };
    }

    const owner = acc.owner ?? null;
    const isToken2022 = owner === TOKEN_2022_PROGRAM_ID;
    const isSplToken = owner === SPL_TOKEN_PROGRAM_ID || isToken2022;
    const info = acc.data?.parsed?.info;
    const isMintType = acc.data?.parsed?.type === 'mint';

    if (!isSplToken || !isMintType || !info) {
      return {
        mint: trimmed,
        found: true,
        provenance: 'LIVE_RPC',
        rpcEndpoint,
        owner,
        isToken2022,
        mintAuthority: null,
        freezeAuthority: null,
        mintAuthorityRevoked: false,
        freezeAuthorityRevoked: false,
        decimals: null,
        supply: null,
        latencyMs: Date.now() - start,
        note: `Account exists (owner ${owner ?? 'unknown'}) but is not a parsed SPL/Token-2022 mint`
      };
    }

    const mintAuthority = info.mintAuthority ?? null;
    const freezeAuthority = info.freezeAuthority ?? null;
    const mintAuthorityRevoked = mintAuthority === null;
    const freezeAuthorityRevoked = freezeAuthority === null;

    return {
      mint: trimmed,
      found: true,
      provenance: 'LIVE_RPC',
      rpcEndpoint,
      owner,
      isToken2022,
      mintAuthority,
      freezeAuthority,
      mintAuthorityRevoked,
      freezeAuthorityRevoked,
      decimals: typeof info.decimals === 'number' ? info.decimals : null,
      supply: typeof info.supply === 'string' ? info.supply : null,
      latencyMs: Date.now() - start,
      note: `${isToken2022 ? 'Token-2022' : 'SPL Token'} mint inspected live (${mintAuthorityRevoked ? 'mint revoked' : 'ACTIVE mint auth'}, ${freezeAuthorityRevoked ? 'freeze revoked' : 'ACTIVE freeze auth'})`
    };
  } catch (err) {
    return {
      mint: trimmed,
      found: false,
      provenance: 'RPC_ERROR',
      rpcEndpoint,
      owner: null,
      isToken2022: false,
      mintAuthority: null,
      freezeAuthority: null,
      mintAuthorityRevoked: false,
      freezeAuthorityRevoked: false,
      decimals: null,
      supply: null,
      latencyMs: Date.now() - start,
      note: `RPC inspection failed (${err instanceof Error ? err.message : 'network error'})`
    };
  }
}

/**
 * Live verification of any Solana transaction signature via getSignatureStatuses(searchTransactionHistory: true).
 */
export async function verifyOnChainSignature(
  txSignature: string,
  rpcEndpoint: string = DEFAULT_MAINNET_RPC,
  timeoutMs: number = 4500,
  fetchImpl: FetchLike = fetch
): Promise<SignatureVerificationResult> {
  const sig = txSignature.trim();
  const start = Date.now();
  const explorerUrl = buildSolanaExplorerUrl('tx', sig, rpcEndpoint);

  if (!BASE58_REGEX.test(sig) || sig.length < 64) {
    return {
      signature: sig,
      found: false,
      confirmed: false,
      confirmationStatus: null,
      slot: null,
      err: null,
      rpcEndpoint,
      explorerUrl,
      provenance: 'RPC_ERROR',
      latencyMs: Date.now() - start,
      note: 'Invalid Solana transaction signature format (expected 64-88 Base58 chars)'
    };
  }

  try {
    type SigStatuses = {
      value: Array<{
        slot: number;
        confirmations: number | null;
        err: unknown;
        confirmationStatus?: 'processed' | 'confirmed' | 'finalized';
      } | null>;
    };

    const result = await callSolanaRpc<SigStatuses>(
      rpcEndpoint,
      'getSignatureStatuses',
      [[sig], { searchTransactionHistory: true }],
      timeoutMs,
      fetchImpl
    );

    const status = result?.value?.[0] ?? null;
    if (!status) {
      return {
        signature: sig,
        found: false,
        confirmed: false,
        confirmationStatus: null,
        slot: null,
        err: null,
        rpcEndpoint,
        explorerUrl,
        provenance: 'LIVE_RPC',
        latencyMs: Date.now() - start,
        note: 'Signature not found on selected Solana RPC cluster'
      };
    }

    const confirmationStatus = status.confirmationStatus ?? null;
    const confirmed =
      status.err === null && (confirmationStatus === 'confirmed' || confirmationStatus === 'finalized');

    return {
      signature: sig,
      found: true,
      confirmed,
      confirmationStatus,
      slot: status.slot,
      err: status.err,
      rpcEndpoint,
      explorerUrl,
      provenance: 'LIVE_RPC',
      latencyMs: Date.now() - start,
      note:
        status.err !== null
          ? `On-chain transaction FAILED at slot #${status.slot.toLocaleString()}`
          : `Verified on-chain (${confirmationStatus ?? 'processed'}) at slot #${status.slot.toLocaleString()}`
    };
  } catch (err) {
    return {
      signature: sig,
      found: false,
      confirmed: false,
      confirmationStatus: null,
      slot: null,
      err: null,
      rpcEndpoint,
      explorerUrl,
      provenance: 'RPC_ERROR',
      latencyMs: Date.now() - start,
      note: `RPC signature check failed (${err instanceof Error ? err.message : 'network error'})`
    };
  }
}

/**
 * Probes the 4 real OOBE SAP v2 & MultiHopper Solana program IDs via getMultipleAccounts.
 */
export async function verifyProgramAccounts(
  rpcEndpoint: string = DEFAULT_MAINNET_RPC,
  timeoutMs: number = 4500,
  fetchImpl: FetchLike = fetch
): Promise<ProgramVerificationSummary> {
  const start = Date.now();
  const cluster = detectClusterFromRpc(rpcEndpoint);

  try {
    type MultipleAccounts = {
      value: Array<{
        executable: boolean;
        owner: string;
        lamports: number;
      } | null>;
    };

    const pubkeys = PROTOCOL_PROGRAMS.map((p) => p.programId);
    const result = await callSolanaRpc<MultipleAccounts>(
      rpcEndpoint,
      'getMultipleAccounts',
      [pubkeys, { encoding: 'base64' }],
      timeoutMs,
      fetchImpl
    );

    const programs: ProgramAccountStatus[] = PROTOCOL_PROGRAMS.map((p, idx) => {
      const acc = result?.value?.[idx] ?? null;
      return {
        label: p.label,
        programId: p.programId,
        exists: acc !== null,
        executable: acc?.executable === true,
        owner: acc?.owner ?? null,
        lamports: typeof acc?.lamports === 'number' ? acc.lamports : null,
        explorerUrl: buildSolanaExplorerUrl('address', p.programId, rpcEndpoint)
      };
    });

    const liveCount = programs.filter((p) => p.executable).length;
    return {
      rpcEndpoint,
      cluster,
      provenance: 'LIVE_RPC',
      latencyMs: Date.now() - start,
      programs,
      note: `${liveCount}/${programs.length} protocol programs verified executable on ${cluster}`
    };
  } catch (err) {
    return {
      rpcEndpoint,
      cluster,
      provenance: 'RPC_ERROR',
      latencyMs: Date.now() - start,
      programs: PROTOCOL_PROGRAMS.map((p) => ({
        label: p.label,
        programId: p.programId,
        exists: false,
        executable: false,
        owner: null,
        lamports: null,
        explorerUrl: buildSolanaExplorerUrl('address', p.programId, rpcEndpoint)
      })),
      note: `Program RPC check unavailable (${err instanceof Error ? err.message : 'offline'})`
    };
  }
}
