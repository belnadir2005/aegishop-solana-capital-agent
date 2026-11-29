import { describe, expect, it } from 'vitest';
import {
  ACE_SERP_MCP_ENDPOINT,
  DEFAULT_ACE_X402_ENDPOINT,
  isQualifyingPaidAceCall,
  parseAceUsageRecords,
  parseX402Challenge,
  probeAceX402Endpoint,
  synthesizeConvictionFromAceResearch
} from '../src/engine/aceConviction.js';
import {
  decodeRouteConfigAccount,
  fetchAndDecodeRouteConfig,
  LIVE_MAINNET_ROUTE_CONFIG_SAMPLE,
  ROUTE_CONFIG_DISCRIMINATOR_HEX
} from '../src/engine/onchain/routeConfigDecoder.js';
import {
  DEFAULT_MAINNET_RPC,
  inspectMintAuthorities,
  MULTIHOPPER_CORE_PROGRAM_ID,
  OOBE_SAP_V2_PROGRAM_ID,
  SPL_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  verifyOnChainSignature,
  verifyProgramAccounts,
  type FetchLike
} from '../src/engine/solanaAdapter.js';
import { SOL_MINT, USDC_MINT } from '../src/engine/policyEngine.js';

function makeJsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers }
  });
}

function buildRouteConfigFixtureBase64(hopsCount = 3, prepaidHops = 3): string {
  const size = 169 + 32 + 4 + hopsCount * 40 + 8 + 1 + 8 + 1 + 1 + 1;
  const buf = Buffer.alloc(size);
  Buffer.from(ROUTE_CONFIG_DISCRIMINATOR_HEX, 'hex').copy(buf, 0);
  buf.fill(0x11, 8, 40); // route_id
  buf.fill(0x22, 40, 72); // creator
  buf.fill(0x33, 72, 104); // original_mint
  buf.fill(0x44, 104, 136); // route_token_mint
  buf.fill(0x55, 136, 168); // mint_authority
  let off = 168;
  buf[off++] = 1; // source_owner Some
  buf.fill(0x66, off, off + 32);
  off += 32;
  buf.writeUInt32LE(hopsCount, off);
  off += 4;
  for (let i = 0; i < hopsCount; i++) {
    buf.fill(0x70 + i, off, off + 32);
    off += 32;
    buf.writeBigInt64LE(BigInt(1_780_000_000 + (i + 1) * 60), off);
    off += 8;
  }
  buf.writeBigUInt64LE(10_000_000n, off);
  off += 8;
  buf[off++] = 1; // is_finalized
  buf.writeBigInt64LE(1_779_999_900n, off);
  off += 8;
  buf[off++] = prepaidHops;
  buf[off++] = 0; // provider_id None
  buf[off++] = 0; // reference_id None
  return buf.toString('base64');
}

describe('Live Solana RPC Adapter, RouteConfig Binary Decoder & Ace Data Cloud MCP / x402 Client', () => {
  it('inspectMintAuthorities parses live SPL and Token-2022 jsonParsed responses accurately', async () => {
    const mockFetch: FetchLike = async () =>
      makeJsonResponse({
        jsonrpc: '2.0',
        id: 1,
        result: {
          value: {
            owner: TOKEN_2022_PROGRAM_ID,
            data: {
              program: 'spl-token-2022',
              parsed: {
                type: 'mint',
                info: {
                  mintAuthority: null,
                  freezeAuthority: 'FreezeAuth111111111111111111111111111111111',
                  decimals: 6,
                  supply: '500000000000'
                }
              }
            }
          }
        }
      });

    const res = await inspectMintAuthorities(USDC_MINT, DEFAULT_MAINNET_RPC, 2000, mockFetch);
    expect(res.provenance).toBe('LIVE_RPC');
    expect(res.found).toBe(true);
    expect(res.isToken2022).toBe(true);
    expect(res.mintAuthorityRevoked).toBe(true);
    expect(res.freezeAuthorityRevoked).toBe(false);
    expect(res.decimals).toBe(6);
  });

  it('inspectMintAuthorities rejects malformed Base58 mint addresses without hitting network', async () => {
    let called = false;
    const mockFetch: FetchLike = async () => {
      called = true;
      return makeJsonResponse({});
    };
    const res = await inspectMintAuthorities('not-a-valid-mint!!!', DEFAULT_MAINNET_RPC, 2000, mockFetch);
    expect(called).toBe(false);
    expect(res.provenance).toBe('RPC_ERROR');
    expect(res.found).toBe(false);
  });

  it('inspectMintAuthorities handles SPL Token revoked mints cleanly', async () => {
    const mockFetch: FetchLike = async () =>
      makeJsonResponse({
        jsonrpc: '2.0',
        id: 1,
        result: {
          value: {
            owner: SPL_TOKEN_PROGRAM_ID,
            data: {
              program: 'spl-token',
              parsed: {
                type: 'mint',
                info: { mintAuthority: null, freezeAuthority: null, decimals: 9, supply: '1000000000' }
              }
            }
          }
        }
      });

    const res = await inspectMintAuthorities(SOL_MINT, DEFAULT_MAINNET_RPC, 2000, mockFetch);
    expect(res.provenance).toBe('LIVE_RPC');
    expect(res.isToken2022).toBe(false);
    expect(res.mintAuthorityRevoked).toBe(true);
    expect(res.freezeAuthorityRevoked).toBe(true);
  });

  it('verifyOnChainSignature confirms finalized transactions and flags failed on-chain txs', async () => {
    const validSig = '5'.repeat(88);
    const okFetch: FetchLike = async () =>
      makeJsonResponse({
        jsonrpc: '2.0',
        id: 1,
        result: {
          value: [{ slot: 310_000_000, confirmations: null, err: null, confirmationStatus: 'finalized' }]
        }
      });

    const ok = await verifyOnChainSignature(validSig, DEFAULT_MAINNET_RPC, 2000, okFetch);
    expect(ok.provenance).toBe('LIVE_RPC');
    expect(ok.found).toBe(true);
    expect(ok.confirmed).toBe(true);
    expect(ok.confirmationStatus).toBe('finalized');

    const errFetch: FetchLike = async () =>
      makeJsonResponse({
        jsonrpc: '2.0',
        id: 1,
        result: {
          value: [{ slot: 310_000_001, confirmations: 10, err: { InstructionError: [0, 'Custom'] }, confirmationStatus: 'confirmed' }]
        }
      });

    const failed = await verifyOnChainSignature(validSig, DEFAULT_MAINNET_RPC, 2000, errFetch);
    expect(failed.found).toBe(true);
    expect(failed.confirmed).toBe(false);
  });

  it('verifyProgramAccounts checks all 4 authentic SAP v2 & MultiHopper program IDs and degrades cleanly offline', async () => {
    const okFetch: FetchLike = async () =>
      makeJsonResponse({
        jsonrpc: '2.0',
        id: 1,
        result: {
          value: [
            { executable: true, owner: 'BPFLoaderUpgradeab1e11111111111111111111111', lamports: 1141440 },
            { executable: true, owner: 'BPFLoaderUpgradeab1e11111111111111111111111', lamports: 1141440 },
            { executable: true, owner: 'BPFLoaderUpgradeab1e11111111111111111111111', lamports: 1141440 },
            { executable: true, owner: 'BPFLoaderUpgradeab1e11111111111111111111111', lamports: 1141440 }
          ]
        }
      });

    const summary = await verifyProgramAccounts(DEFAULT_MAINNET_RPC, 2000, okFetch);
    expect(summary.provenance).toBe('LIVE_RPC');
    expect(summary.programs).toHaveLength(4);
    expect(summary.programs[0]!.programId).toBe(OOBE_SAP_V2_PROGRAM_ID);
    expect(summary.programs[1]!.programId).toBe(MULTIHOPPER_CORE_PROGRAM_ID);
    expect(summary.programs.every((p) => p.executable)).toBe(true);

    const offline = await verifyProgramAccounts(DEFAULT_MAINNET_RPC, 2000, async () => {
      throw new Error('ECONNREFUSED');
    });
    expect(offline.provenance).toBe('RPC_ERROR');
    expect(offline.programs.every((p) => !p.executable)).toBe(true);
  });

  it('decodeRouteConfigAccount decodes binary MultiHopper RouteConfig layout and rejects bad discriminators / >64 hops', () => {
    const b64 = buildRouteConfigFixtureBase64(3, 3);
    const decoded = decodeRouteConfigAccount(b64, {
      accountAddress: LIVE_MAINNET_ROUTE_CONFIG_SAMPLE,
      provenance: 'FIXTURE'
    });
    expect(decoded.discriminatorHex).toBe(ROUTE_CONFIG_DISCRIMINATOR_HEX);
    expect(decoded.hops).toHaveLength(3);
    expect(decoded.prepaidHops).toBe(3);
    expect(decoded.hopAmountRaw).toBe('10000000');
    expect(decoded.isFinalized).toBe(true);
    expect(decoded.invariantsOk).toBe(true);
    expect(decoded.provenance).toBe('FIXTURE');

    // Corrupt discriminator -> must throw
    const badDisc = Buffer.from(b64, 'base64');
    badDisc[0] = 0x00;
    expect(() => decodeRouteConfigAccount(badDisc.toString('base64'))).toThrow(/discriminator/i);

    // >64 hops -> must throw
    const over64 = Buffer.from(b64, 'base64');
    over64.writeUInt32LE(65, 201);
    expect(() => decodeRouteConfigAccount(over64.toString('base64'))).toThrow(/64/);
  });

  it('fetchAndDecodeRouteConfig validates MultiHopper Core ownership and decodes live RPC response', async () => {
    const fixture = buildRouteConfigFixtureBase64(2, 2);
    const mockFetch: FetchLike = async () =>
      makeJsonResponse({
        jsonrpc: '2.0',
        id: 1,
        result: { value: { owner: MULTIHOPPER_CORE_PROGRAM_ID, data: [fixture, 'base64'] } }
      });

    const res = await fetchAndDecodeRouteConfig(LIVE_MAINNET_ROUTE_CONFIG_SAMPLE, DEFAULT_MAINNET_RPC, 2000, mockFetch);
    expect(res.ok).toBe(true);
    expect(res.decoded?.provenance).toBe('LIVE_RPC');
    expect(res.decoded?.hops).toHaveLength(2);
    expect(res.decoded?.invariantsOk).toBe(true);
  });

  it('isQualifyingPaidAceCall rejects free reference tools, zero credits, and REPLAY_FIXTURE, and accepts paid serp_google_search', () => {
    expect(
      isQualifyingPaidAceCall({
        requestId: 'ace-req-free-1',
        toolName: 'serp_list_search_types',
        endpoint: ACE_SERP_MCP_ENDPOINT,
        creditsCharged: 0.01,
        billingTier: 'PAID_CREDITS',
        timestampIso: new Date().toISOString()
      })
    ).toBe(false);

    expect(
      isQualifyingPaidAceCall({
        requestId: 'ace-req-free-2',
        toolName: 'serp_get_usage_guide',
        endpoint: ACE_SERP_MCP_ENDPOINT,
        creditsCharged: 0.01,
        billingTier: 'PAID_CREDITS',
        timestampIso: new Date().toISOString()
      })
    ).toBe(false);

    expect(
      isQualifyingPaidAceCall({
        requestId: 'ace-req-zero',
        toolName: 'serp_google_search',
        endpoint: ACE_SERP_MCP_ENDPOINT,
        creditsCharged: 0,
        billingTier: 'PAID_CREDITS',
        timestampIso: new Date().toISOString()
      })
    ).toBe(false);

    expect(
      isQualifyingPaidAceCall({
        requestId: 'ace-req-replay',
        toolName: 'serp_google_search',
        endpoint: ACE_SERP_MCP_ENDPOINT,
        creditsCharged: 0.005,
        billingTier: 'REPLAY_FIXTURE',
        timestampIso: new Date().toISOString()
      })
    ).toBe(false);

    const paidValid = {
      requestId: 'ace-paid-9f8e7d6c',
      toolName: 'serp_google_search',
      endpoint: ACE_SERP_MCP_ENDPOINT,
      creditsCharged: 0.005,
      billingTier: 'PAID_CREDITS' as const,
      timestampIso: new Date().toISOString()
    };
    expect(isQualifyingPaidAceCall(paidValid)).toBe(true);

    const synthesized = synthesizeConvictionFromAceResearch({
      pair: 'USDC/SOL',
      direction: 'LONG_SOL',
      usage: paidValid,
      evidenceSnippets: ['Solana TVL breakout and deep institutional liquidity inflow']
    });
    expect(synthesized.source).toBe('ACE_X402_LIVE');
    expect(synthesized.convictionScore).toBeGreaterThanOrEqual(80);
    expect(synthesized.billingTier).toBe('PAID_CREDITS');
  });

  it('parseAceUsageRecords parses GET /api/v1/usage/apis/ envelopes and filters non-qualifying calls', () => {
    const parsed = parseAceUsageRecords({
      items: [
        { request_id: 'req-001', tool_name: 'serp_google_search', credits_charged: 0.01, created_at: '2026-11-29T10:00:00Z' },
        { request_id: 'req-002', tool_name: 'serp_list_search_types', credits_charged: 0, created_at: '2026-11-29T10:01:00Z' },
        { request_id: 'req-003', tool_name: 'serp_google_search', credits_charged: 0, created_at: '2026-11-29T10:02:00Z' }
      ]
    });
    expect(parsed).toHaveLength(3);
    expect(parsed.filter(isQualifyingPaidAceCall)).toHaveLength(1);
    expect(parsed[0]!.requestId).toBe('req-001');
  });

  it('parseX402Challenge & probeAceX402Endpoint enforce spend caps and complete 402 -> 200 paid round-trip', async () => {
    const challengeBody = {
      accepts: [
        {
          scheme: 'exact',
          network: 'solana-mainnet',
          payTo: 'AcePayTo1111111111111111111111111111111111',
          asset: USDC_MINT,
          maxAmountRequired: '5000'
        }
      ]
    };

    const b64 = Buffer.from(JSON.stringify(challengeBody), 'utf8').toString('base64');
    expect(parseX402Challenge(new Headers({ 'PAYMENT-REQUIRED': b64 }), '')?.maxAmountRequired).toBe('5000');

    // Spend cap blocks 5000 when maxPerCallMicro is 2000n
    const capped = await probeAceX402Endpoint(DEFAULT_ACE_X402_ENDPOINT, {
      paymentHeader: 'signed-x402',
      maxPerCallMicro: 2000n,
      fetchImpl: async () => makeJsonResponse(challengeBody, 402)
    });
    expect(capped.spendCapBlocked).toBe(true);
    expect(capped.livePaidReceiptId).toBeNull();

    // Within spend cap -> completes 402 -> 200 paid round-trip
    let attempt = 0;
    const paid = await probeAceX402Endpoint(DEFAULT_ACE_X402_ENDPOINT, {
      paymentHeader: 'signed-x402',
      maxPerCallMicro: 10_000n,
      maxTotalMicro: 50_000n,
      spentSoFarMicro: 0n,
      fetchImpl: async () => {
        attempt += 1;
        if (attempt === 1) return makeJsonResponse(challengeBody, 402);
        return makeJsonResponse({ ok: true }, 200, { 'X-PAYMENT-RESPONSE': 'ace-live-999' });
      }
    });
    expect(paid.httpStatus).toBe(200);
    expect(paid.livePaidReceiptId).toBe('ace-live-999');
    expect(paid.provenance).toBe('LIVE_X402');

    // Offline -> transparent REPLAY_FIXTURE fallback
    const offline = await probeAceX402Endpoint(DEFAULT_ACE_X402_ENDPOINT, {
      fetchImpl: async () => {
        throw new Error('offline');
      }
    });
    expect(offline.provenance).toBe('REPLAY_FIXTURE');
  });

  describe.skipIf(!process.env.LIVE_RPC)('Live Mainnet-Beta Read-Only Integration (LIVE_RPC=1)', () => {
    it('fetches and decodes real Mainnet-Beta RouteConfig account 7PjbPZ6A3SNFRc1J8EA9B58K7CM66WDabTNcJ5EfH7D', async () => {
      const res = await fetchAndDecodeRouteConfig(LIVE_MAINNET_ROUTE_CONFIG_SAMPLE, DEFAULT_MAINNET_RPC);
      expect(res.ok).toBe(true);
      expect(res.decoded?.originalMint).toBe(SOL_MINT);
      expect(res.decoded?.hops.length).toBeGreaterThanOrEqual(1);
      expect(res.decoded?.invariantsOk).toBe(true);
    }, 10_000);
  });
});
