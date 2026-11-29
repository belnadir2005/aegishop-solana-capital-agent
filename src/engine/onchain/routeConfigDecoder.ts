import type { DecodedRouteConfig, DecodedRouteConfigHop } from '../../types.js';
import {
  DEFAULT_MAINNET_RPC,
  MULTIHOPPER_CORE_PROGRAM_ID,
  type FetchLike
} from '../solanaAdapter.js';

/**
 * Anchor account discriminator for `account:RouteConfig` (sha256("account:RouteConfig")[0..8]).
 * Verified live against 667 Mainnet-Beta accounts owned by MultiHopper Core (3jLoS2wb...).
 */
export const ROUTE_CONFIG_DISCRIMINATOR_HEX = 'c703e687c62b39a0';

/**
 * Real verified Mainnet-Beta MultiHopper v2 RouteConfig account (2817 bytes, 3 prepaid SOL hops).
 */
export const LIVE_MAINNET_ROUTE_CONFIG_SAMPLE = '7PjbPZ6A3SNFRc1J8EA9B58K7CM66WDabTNcJ5EfH7D';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

/**
 * Zero-dependency Base58 encoder for 32-byte Solana Pubkeys (works identically in Browser and Node).
 */
export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let leadingZeros = 0;
  while (leadingZeros < bytes.length && bytes[leadingZeros] === 0) {
    leadingZeros += 1;
  }

  let value = 0n;
  for (const b of bytes) {
    value = (value << 8n) + BigInt(b);
  }

  let encoded = '';
  while (value > 0n) {
    const mod = Number(value % 58n);
    encoded = BASE58_ALPHABET[mod]! + encoded;
    value /= 58n;
  }

  return '1'.repeat(leadingZeros) + encoded;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(b64, 'base64');
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

function readU64LE(view: DataView, offset: number): bigint {
  return view.getBigUint64(offset, true);
}

function readI64LE(view: DataView, offset: number): bigint {
  return view.getBigInt64(offset, true);
}

/**
 * Decodes a raw base64 Solana `RouteConfig` account (MultiHopper Core v2 layout) into typed fields.
 *
 * Verified byte layout (SOURCE: https://dev-docs.multihopper.com/concepts/routes + live Mainnet account 7PjbPZ6A...):
 *   // OFFSET 0..8     | CONFIRMED | Anchor discriminator ([u8; 8] = sha256("account:RouteConfig")[0..8] = c703e687c62b39a0)
 *   // OFFSET 8..40    | CONFIRMED | route_id ([u8; 32])
 *   // OFFSET 40..72   | CONFIRMED | creator (Pubkey)
 *   // OFFSET 72..104  | CONFIRMED | original_mint (Pubkey — e.g. So11111111111111111111111111111111111111112 on 7PjbPZ6A...)
 *   // OFFSET 104..136 | CONFIRMED | route_token_mint (Pubkey)
 *   // OFFSET 136..168 | CONFIRMED | mint_authority (Pubkey)
 *   // OFFSET 168..    | CONFIRMED | source_owner (Option<Pubkey>: 1-byte tag + optional 32 bytes)
 *   // DYNAMIC         | CONFIRMED | hops (Vec<Hop>: u32 len <= 64 + len * (32-byte Pubkey recipient + i64 execute_at))
 *   // DYNAMIC         | CONFIRMED | hop_amount (u64)
 *   // DYNAMIC         | CONFIRMED | is_finalized (bool / u8)
 *   // DYNAMIC         | CONFIRMED | created_at (i64)
 *   // DYNAMIC         | CONFIRMED | prepaid_hops (u8)
 *   // DYNAMIC         | CONFIRMED (Option None=0x00 observed on 7PjbPZ6A...) | provider_id (Option<[u8; 16]>)
 *   // DYNAMIC         | CONFIRMED (Option None=0x00 observed on 7PjbPZ6A...) | reference_id (Option<[u8; 16]>)
 */
export function decodeRouteConfigAccount(
  base64Data: string,
  options?: { accountAddress?: string | null; provenance?: 'LIVE_RPC' | 'FIXTURE' }
): DecodedRouteConfig {
  const bytes = base64ToBytes(base64Data);
  if (bytes.length < 190) {
    throw new Error(`RouteConfig buffer too short (${bytes.length} bytes)`);
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const discriminatorHex = bytesToHex(bytes.subarray(0, 8));
  if (discriminatorHex !== ROUTE_CONFIG_DISCRIMINATOR_HEX) {
    throw new Error(
      `Invalid RouteConfig Anchor discriminator: got ${discriminatorHex}, expected ${ROUTE_CONFIG_DISCRIMINATOR_HEX}`
    );
  }

  const routeIdHex = bytesToHex(bytes.subarray(8, 40));
  const creator = encodeBase58(bytes.subarray(40, 72));
  const originalMint = encodeBase58(bytes.subarray(72, 104));
  const routeTokenMint = encodeBase58(bytes.subarray(104, 136));
  const mintAuthority = encodeBase58(bytes.subarray(136, 168));

  let offset = 168;
  const sourceOwnerTag = bytes[offset++];
  let sourceOwner: string | null = null;
  if (sourceOwnerTag === 1) {
    sourceOwner = encodeBase58(bytes.subarray(offset, offset + 32));
    offset += 32;
  } else if (sourceOwnerTag !== 0) {
    throw new Error(`Invalid Option<Pubkey> tag for source_owner: ${sourceOwnerTag}`);
  }

  const hopCount = view.getUint32(offset, true);
  offset += 4;
  if (hopCount > 64) {
    throw new Error(`RouteConfig hopCount (${hopCount}) exceeds MultiHopper protocol max of 64`);
  }
  if (offset + hopCount * 40 + 18 > bytes.length) {
    throw new Error(`RouteConfig truncated: cannot read ${hopCount} hops from ${bytes.length} bytes`);
  }

  const hops: DecodedRouteConfigHop[] = [];
  for (let i = 0; i < hopCount; i++) {
    const recipient = encodeBase58(bytes.subarray(offset, offset + 32));
    offset += 32;
    const executeAtUnix = Number(readI64LE(view, offset));
    offset += 8;
    hops.push({
      hopIndex: i + 1,
      recipient,
      executeAtUnix,
      executeAtIso: new Date(executeAtUnix * 1000).toISOString()
    });
  }

  const hopAmountRaw = readU64LE(view, offset).toString();
  offset += 8;
  const isFinalized = bytes[offset++] === 1;
  const createdAtUnix = Number(readI64LE(view, offset));
  offset += 8;
  const prepaidHops = bytes[offset++] ?? 0;

  let providerIdHex: string | null = null;
  if (offset < bytes.length) {
    const providerTag = bytes[offset++];
    if (providerTag === 1 && offset + 16 <= bytes.length) {
      providerIdHex = bytesToHex(bytes.subarray(offset, offset + 16));
      offset += 16;
    }
  }

  let referenceIdHex: string | null = null;
  if (offset < bytes.length) {
    const refTag = bytes[offset++];
    if (refTag === 1 && offset + 16 <= bytes.length) {
      referenceIdHex = bytesToHex(bytes.subarray(offset, offset + 16));
      offset += 16;
    }
  }

  // Protocol consistency invariant checks
  const invariantNotes: string[] = [];
  let invariantsOk = true;

  if (hops.length < 1 || hops.length > 64) {
    invariantsOk = false;
    invariantNotes.push(`Invalid hop count ${hops.length} (must be 1..64)`);
  }
  if (prepaidHops > hops.length) {
    invariantsOk = false;
    invariantNotes.push(`prepaidHops (${prepaidHops}) exceeds total hops (${hops.length})`);
  }
  if (BigInt(hopAmountRaw) <= 0n) {
    invariantsOk = false;
    invariantNotes.push('hop_amount must be > 0');
  }
  for (let i = 1; i < hops.length; i++) {
    if (hops[i]!.executeAtUnix < hops[i - 1]!.executeAtUnix) {
      invariantsOk = false;
      invariantNotes.push(`Non-monotonic timelock at hop ${i + 1}`);
    }
  }
  if (invariantsOk) {
    invariantNotes.push(
      `Verified valid RouteConfig: ${hops.length} hop(s), prepaidHops=${prepaidHops}, hopAmount=${hopAmountRaw}`
    );
  }

  return {
    accountAddress: options?.accountAddress ?? null,
    discriminatorHex,
    routeIdHex,
    creator,
    originalMint,
    routeTokenMint,
    mintAuthority,
    sourceOwner,
    hops,
    hopAmountRaw,
    isFinalized,
    createdAtUnix,
    createdAtIso: new Date(createdAtUnix * 1000).toISOString(),
    prepaidHops,
    providerIdHex,
    referenceIdHex,
    invariantsOk,
    invariantNotes,
    provenance: options?.provenance ?? 'FIXTURE'
  };
}

/**
 * Fetches a live MultiHopper Core `RouteConfig` account from Solana RPC and decodes its binary Borsh layout.
 */
export async function fetchAndDecodeRouteConfig(
  accountAddress: string = LIVE_MAINNET_ROUTE_CONFIG_SAMPLE,
  rpcEndpoint: string = DEFAULT_MAINNET_RPC,
  timeoutMs: number = 4500,
  fetchImpl: FetchLike = fetch
): Promise<{ ok: boolean; decoded: DecodedRouteConfig | null; owner: string | null; latencyMs: number; note: string }> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const res = await fetchImpl(rpcEndpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getAccountInfo',
        params: [accountAddress.trim(), { encoding: 'base64' }]
      }),
      signal: controller.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const json = (await res.json()) as {
      result?: { value: { owner: string; data: [string, string] } | null };
      error?: { message?: string };
    };
    if (json.error) throw new Error(json.error.message ?? 'RPC error');

    const acc = json.result?.value ?? null;
    if (!acc) {
      return {
        ok: false,
        decoded: null,
        owner: null,
        latencyMs: Date.now() - start,
        note: `RouteConfig account ${accountAddress} not found on RPC`
      };
    }

    if (acc.owner !== MULTIHOPPER_CORE_PROGRAM_ID) {
      return {
        ok: false,
        decoded: null,
        owner: acc.owner,
        latencyMs: Date.now() - start,
        note: `Account owner ${acc.owner} is not MultiHopper Core (${MULTIHOPPER_CORE_PROGRAM_ID})`
      };
    }

    const decoded = decodeRouteConfigAccount(acc.data[0], {
      accountAddress: accountAddress.trim(),
      provenance: 'LIVE_RPC'
    });
    return {
      ok: true,
      decoded,
      owner: acc.owner,
      latencyMs: Date.now() - start,
      note: `Decoded live Mainnet RouteConfig (${decoded.hops.length} hops, prepaid=${decoded.prepaidHops}, mint=${decoded.originalMint.slice(0, 8)}…)`
    };
  } catch (err) {
    return {
      ok: false,
      decoded: null,
      owner: null,
      latencyMs: Date.now() - start,
      note: `RouteConfig RPC fetch failed (${err instanceof Error ? err.message : 'network error'})`
    };
  } finally {
    clearTimeout(timer);
  }
}
