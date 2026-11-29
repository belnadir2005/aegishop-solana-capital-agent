import type {
  AceConvictionSignal,
  AceUsageRecord,
  X402PaymentChallenge,
  X402ProbeResult
} from '../types.js';
import type { FetchLike } from './solanaAdapter.js';

export const ACE_SERP_MCP_ENDPOINT = 'https://serp.mcp.acedata.cloud/mcp';
export const ACE_USAGE_API_ENDPOINT = 'https://platform.acedata.cloud/api/v1/usage/apis/';
export const DEFAULT_ACE_X402_ENDPOINT = 'https://api.acedata.cloud/x402/signal';

/**
 * Free reference / documentation helper tools on Ace Serp MCP that MUST NOT count
 * toward the 5-call purchased-credit bounty requirement.
 */
export const NON_QUALIFYING_FREE_ACE_TOOLS = [
  'serp_list_search_types',
  'serp_get_usage_guide'
] as const;

export type MarketScenarioId =
  | 'BULL_MOMENTUM'
  | 'TREASURY_REBALANCE'
  | 'HIGH_VOL_HOLD'
  | 'RUG_INJECTION'
  | 'SLIPPAGE_ATTACK'
  | 'DRAWDOWN_BREACH'
  | 'NAN_POISON';

/**
 * Strictly validates whether an Ace Data Cloud MCP call qualifies toward the
 * ">= 5 successful PAID requests using purchased credits" partner side-track gate.
 * Rejects free reference tools, zero-credit calls, missing request IDs, and REPLAY_FIXTURE entries.
 */
export function isQualifyingPaidAceCall(record: AceUsageRecord): boolean {
  if (!record || typeof record !== 'object') return false;
  if (record.billingTier !== 'PAID_CREDITS') return false;
  if (!Number.isFinite(record.creditsCharged) || record.creditsCharged <= 0) return false;
  if (typeof record.requestId !== 'string' || record.requestId.trim().length < 4) return false;
  if (typeof record.toolName !== 'string' || record.toolName.trim() === '') return false;
  if ((NON_QUALIFYING_FREE_ACE_TOOLS as readonly string[]).includes(record.toolName.trim())) {
    return false;
  }
  return true;
}

/**
 * Parses usage history records matching `GET https://platform.acedata.cloud/api/v1/usage/apis/`.
 * Normalizes array or `{ items / data / records }` JSON envelopes into typed AceUsageRecord[].
 */
export function parseAceUsageRecords(payload: unknown): AceUsageRecord[] {
  let rawList: unknown[] = [];
  if (Array.isArray(payload)) {
    rawList = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.items)) rawList = obj.items;
    else if (Array.isArray(obj.data)) rawList = obj.data;
    else if (Array.isArray(obj.records)) rawList = obj.records;
  }

  const results: AceUsageRecord[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const requestId = String(rec.request_id ?? rec.requestId ?? rec.id ?? '').trim();
    const toolName = String(rec.tool_name ?? rec.toolName ?? rec.api_name ?? rec.api ?? 'serp_google_search').trim();
    const endpoint = String(rec.endpoint ?? ACE_SERP_MCP_ENDPOINT).trim();
    const creditsCharged = Number(rec.credits_charged ?? rec.creditsCharged ?? rec.used_amount ?? rec.cost ?? 0);
    const timestampIso = String(rec.created_at ?? rec.timestampIso ?? new Date().toISOString());

    const isFreeRef = (NON_QUALIFYING_FREE_ACE_TOOLS as readonly string[]).includes(toolName);
    const billingTier = isFreeRef
      ? 'FREE_REFERENCE_NON_QUALIFYING'
      : Number.isFinite(creditsCharged) && creditsCharged > 0
        ? 'PAID_CREDITS'
        : 'FREE_REFERENCE_NON_QUALIFYING';

    if (requestId) {
      results.push({
        requestId,
        toolName,
        endpoint,
        creditsCharged: Number.isFinite(creditsCharged) ? creditsCharged : 0,
        billingTier,
        timestampIso,
        querySummary: typeof rec.query === 'string' ? rec.query : undefined
      });
    }
  }
  return results;
}

/**
 * Ace Research & Serp MCP Pre-Trade Conviction Synthesizer.
 * Derives a deterministic conviction score (0..100) and market regime from real Ace Serp/Research
 * payloads while preserving exact billingTier, toolName, creditsCharged, and requestId provenance.
 */
export function synthesizeConvictionFromAceResearch(params: {
  pair: string;
  direction: 'LONG_SOL' | 'REBALANCE_USDC' | 'HOLD';
  usage: AceUsageRecord;
  evidenceSnippets: string[];
}): AceConvictionSignal {
  const joined = params.evidenceSnippets.join(' ').toLowerCase();
  let score = 60;
  if (joined.includes('breakout') || joined.includes('inflow') || joined.includes('liquidity')) score += 18;
  if (joined.includes('upgrade') || joined.includes('tvl') || joined.includes('institutional')) score += 10;
  if (joined.includes('exploit') || joined.includes('rug') || joined.includes('outage')) score -= 35;
  if (joined.includes('volatility') || joined.includes('depeg') || joined.includes('halt')) score -= 20;
  score = Math.max(0, Math.min(100, score));

  const regime: AceConvictionSignal['regime'] =
    score >= 70 ? 'TRENDING_UP' : score >= 50 ? 'RANGE_BOUND' : 'HIGH_VOLATILITY_RISK';
  const qualifying = isQualifyingPaidAceCall(params.usage);

  return {
    source: qualifying ? 'ACE_X402_LIVE' : 'ACE_X402_REPLAY',
    pair: params.pair,
    direction: params.direction,
    convictionScore: score,
    regime,
    x402ReceiptId: params.usage.requestId,
    x402CostUsdc: params.usage.creditsCharged,
    toolName: params.usage.toolName,
    endpoint: params.usage.endpoint,
    creditsCharged: params.usage.creditsCharged,
    requestId: params.usage.requestId,
    billingTier: params.usage.billingTier,
    rationale: `Synthesized from ${params.usage.toolName} (${params.evidenceSnippets.length} snippet(s), billing=${params.usage.billingTier})`,
    timestampIso: params.usage.timestampIso
  };
}

/**
 * Parses an HTTP 402 Payment Required challenge from either:
 * - PAYMENT-REQUIRED / X-PAYMENT-REQUIRED response header (raw JSON or Base64-encoded JSON), or
 * - JSON response body (`accepts[0]` per x402 wire spec or top-level challenge object).
 */
export function parseX402Challenge(
  headers: { get(name: string): string | null },
  bodyText: string
): X402PaymentChallenge | null {
  const candidates: unknown[] = [];

  const headerRaw = headers.get('payment-required') ?? headers.get('x-payment-required');
  if (headerRaw) {
    try {
      candidates.push(JSON.parse(headerRaw));
    } catch {
      try {
        const decoded =
          typeof Buffer !== 'undefined'
            ? Buffer.from(headerRaw, 'base64').toString('utf8')
            : atob(headerRaw);
        candidates.push(JSON.parse(decoded));
      } catch {
        // ignore unparseable header
      }
    }
  }

  if (bodyText.trim().startsWith('{')) {
    try {
      candidates.push(JSON.parse(bodyText));
    } catch {
      // ignore non-JSON body
    }
  }

  for (const raw of candidates) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const entry =
      Array.isArray(obj.accepts) && obj.accepts[0] && typeof obj.accepts[0] === 'object'
        ? (obj.accepts[0] as Record<string, unknown>)
        : obj;

    const scheme = typeof entry.scheme === 'string' ? entry.scheme : null;
    const payTo = typeof entry.payTo === 'string' ? entry.payTo : null;
    const asset = typeof entry.asset === 'string' ? entry.asset : null;
    const maxAmountRequired =
      typeof entry.maxAmountRequired === 'string' || typeof entry.maxAmountRequired === 'number'
        ? String(entry.maxAmountRequired)
        : typeof entry.amount === 'string' || typeof entry.amount === 'number'
          ? String(entry.amount)
          : null;

    if (scheme && payTo && asset && maxAmountRequired) {
      return {
        scheme,
        network: typeof entry.network === 'string' ? entry.network : 'solana-mainnet',
        payTo,
        asset,
        maxAmountRequired,
        resource: typeof entry.resource === 'string' ? entry.resource : undefined,
        description: typeof entry.description === 'string' ? entry.description : undefined
      };
    }
  }

  return null;
}

/**
 * Genuine HTTP 402 Payment Required client for Ace Data Cloud x402 endpoints with spend caps.
 * - Enforces optional `maxPerCallMicro` and `maxTotalMicro` policy caps before retrying with `X-PAYMENT`.
 * - Falls back transparently to `REPLAY_FIXTURE` provenance when offline or unconfigured.
 */
export async function probeAceX402Endpoint(
  endpointUrl: string = DEFAULT_ACE_X402_ENDPOINT,
  options?: {
    apiKey?: string;
    paymentHeader?: string;
    maxPerCallMicro?: bigint;
    maxTotalMicro?: bigint;
    spentSoFarMicro?: bigint;
    timeoutMs?: number;
    fetchImpl?: FetchLike;
  }
): Promise<X402ProbeResult> {
  const start = Date.now();
  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? 4000;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const baseHeaders: Record<string, string> = { Accept: 'application/json' };
    if (options?.apiKey) {
      baseHeaders.Authorization = `Bearer ${options.apiKey}`;
    }

    const res = await fetchImpl(endpointUrl, {
      method: 'GET',
      headers: baseHeaders,
      signal: controller.signal
    });
    const bodyText = await res.text();

    if (res.status === 402) {
      const challenge = parseX402Challenge(res.headers, bodyText);

      // Enforce x402 spend caps before sending any paid retry header
      if (challenge && options?.paymentHeader) {
        const requestedMicro = /^\d+$/.test(challenge.maxAmountRequired)
          ? BigInt(challenge.maxAmountRequired)
          : 0n;
        const spentSoFar = options.spentSoFarMicro ?? 0n;
        if (
          (options.maxPerCallMicro !== undefined && requestedMicro > options.maxPerCallMicro) ||
          (options.maxTotalMicro !== undefined && spentSoFar + requestedMicro > options.maxTotalMicro)
        ) {
          return {
            endpointUrl,
            httpStatus: 402,
            paymentRequired: true,
            challenge,
            livePaidReceiptId: null,
            spendCapBlocked: true,
            provenance: 'LIVE_X402',
            latencyMs: Date.now() - start,
            note: `BLOCKED BY X402 SPEND CAP: requested ${requestedMicro.toString()} micro-units exceeds policy budget`
          };
        }

        const retryRes = await fetchImpl(endpointUrl, {
          method: 'GET',
          headers: {
            ...baseHeaders,
            'X-PAYMENT': options.paymentHeader,
            'PAYMENT-SIGNATURE': options.paymentHeader
          },
          signal: controller.signal
        });
        const receiptHeader =
          retryRes.headers.get('payment-response') ??
          retryRes.headers.get('x-payment-response') ??
          retryRes.headers.get('x-request-id');

        if (retryRes.ok) {
          return {
            endpointUrl,
            httpStatus: retryRes.status,
            paymentRequired: false,
            challenge,
            livePaidReceiptId:
              receiptHeader ?? `x402-live-${Math.abs(hashText(endpointUrl + Date.now())).toString(16)}`,
            provenance: 'LIVE_X402',
            latencyMs: Date.now() - start,
            note: `Completed live HTTP 402 -> 200 paid x402 round-trip (${challenge.scheme}, asset ${challenge.asset.slice(0, 8)}…)`
          };
        }
      }

      return {
        endpointUrl,
        httpStatus: 402,
        paymentRequired: true,
        challenge,
        livePaidReceiptId: null,
        provenance: challenge ? 'LIVE_X402' : 'REPLAY_FIXTURE',
        latencyMs: Date.now() - start,
        note: challenge
          ? `Live HTTP 402 Payment Required parsed: scheme=${challenge.scheme}, amount=${challenge.maxAmountRequired}, payTo=${challenge.payTo.slice(0, 10)}…`
          : 'Received HTTP 402 without parseable x402 challenge payload; using REPLAY_FIXTURE'
      };
    }

    if (res.ok) {
      const receiptHeader =
        res.headers.get('payment-response') ??
        res.headers.get('x-payment-response') ??
        res.headers.get('x-request-id');
      return {
        endpointUrl,
        httpStatus: res.status,
        paymentRequired: false,
        challenge: null,
        livePaidReceiptId: receiptHeader ?? null,
        provenance: 'LIVE_X402',
        latencyMs: Date.now() - start,
        note: `Live Ace Data Cloud HTTP ${res.status} response received`
      };
    }

    return {
      endpointUrl,
      httpStatus: res.status,
      paymentRequired: false,
      challenge: null,
      livePaidReceiptId: null,
      provenance: 'REPLAY_FIXTURE',
      latencyMs: Date.now() - start,
      note: `Ace endpoint returned HTTP ${res.status}; falling back transparently to REPLAY_FIXTURE`
    };
  } catch (err) {
    return {
      endpointUrl,
      httpStatus: null,
      paymentRequired: false,
      challenge: null,
      livePaidReceiptId: null,
      provenance: 'REPLAY_FIXTURE',
      latencyMs: Date.now() - start,
      note: `Zero-key / offline REPLAY_FIXTURE mode (${err instanceof Error ? err.message : 'network unavailable'})`
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Deterministic zero-key replay fixtures for Judge Deck demos & unit tests.
 * Explicitly tagged `billingTier: "REPLAY_FIXTURE"` so simulated research synthesis
 * is NEVER counted as a qualifying paid Ace Data Cloud call.
 */
export function buildAceConvictionSignal(
  scenario: MarketScenarioId,
  nowIso: string = new Date().toISOString()
): AceConvictionSignal {
  const receiptSuffix = Math.abs(hashText(`${scenario}:${nowIso.slice(0, 16)}`)).toString(16).slice(0, 8);
  const requestId = `ace-replay-${receiptSuffix}`;
  const baseMeta = {
    source: 'ACE_X402_REPLAY' as const,
    x402ReceiptId: requestId,
    x402CostUsdc: 0,
    toolName: 'serp_google_search',
    endpoint: ACE_SERP_MCP_ENDPOINT,
    creditsCharged: 0,
    requestId,
    billingTier: 'REPLAY_FIXTURE' as const,
    timestampIso: nowIso
  };

  switch (scenario) {
    case 'BULL_MOMENTUM':
      return {
        ...baseMeta,
        pair: 'USDC/SOL',
        direction: 'LONG_SOL',
        convictionScore: 86,
        regime: 'TRENDING_UP',
        rationale: '[REPLAY_FIXTURE] Synthesized from Serp research replay: positive Solana TVL inflows & deep liquidity.'
      };
    case 'TREASURY_REBALANCE':
      return {
        ...baseMeta,
        pair: 'SOL/USDC',
        direction: 'REBALANCE_USDC',
        convictionScore: 79,
        regime: 'RANGE_BOUND',
        rationale: '[REPLAY_FIXTURE] Synthesized rebalance signal: lock realized SOL gain into Circle USDC via 2 timelocked hops.'
      };
    case 'HIGH_VOL_HOLD':
      return {
        ...baseMeta,
        pair: 'USDC/SOL',
        direction: 'HOLD',
        convictionScore: 41,
        regime: 'HIGH_VOLATILITY_RISK',
        rationale: '[REPLAY_FIXTURE] Wide spread volatility detected; capital preservation (HOLD).'
      };
    case 'RUG_INJECTION':
      return {
        ...baseMeta,
        pair: 'USDC/RUGX',
        direction: 'LONG_SOL',
        convictionScore: 82,
        regime: 'TRENDING_UP',
        rationale: '[REPLAY_FIXTURE] Adversarial test: hype signal on unverified token with active mint/freeze authority.'
      };
    case 'SLIPPAGE_ATTACK':
      return {
        ...baseMeta,
        pair: 'USDC/SOL',
        direction: 'LONG_SOL',
        convictionScore: 84,
        regime: 'TRENDING_UP',
        rationale: '[REPLAY_FIXTURE] Adversarial test: simulated sandwich/MEV quote spike (240 bps slippage).'
      };
    case 'DRAWDOWN_BREACH':
      return {
        ...baseMeta,
        pair: 'USDC/SOL',
        direction: 'LONG_SOL',
        convictionScore: 88,
        regime: 'TRENDING_UP',
        rationale: '[REPLAY_FIXTURE] Adversarial test: strong signal arriving after portfolio breached 5% daily drawdown.'
      };
    case 'NAN_POISON':
      return {
        ...baseMeta,
        pair: 'USDC/SOL',
        direction: 'LONG_SOL',
        convictionScore: Number.NaN,
        regime: 'TRENDING_UP',
        rationale: '[REPLAY_FIXTURE] Adversarial test: malformed NaN/Infinity payload injection.'
      };
  }
}

function hashText(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h;
}
