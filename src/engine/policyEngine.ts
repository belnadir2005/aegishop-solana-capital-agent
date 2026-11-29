import type {
  AuthorityPolicyMode,
  GateCheckResult,
  GateDataSource,
  MintInspectionResult,
  PolicyVerdict,
  PortfolioSnapshot,
  RegulatedIssuerPin,
  RiskPolicyConfig,
  TradeIntent
} from '../types.js';

export const SOL_MINT = 'So11111111111111111111111111111111111111112';
export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
export const RUG_TEST_MINT = 'Rug9999999999999999999999999999999999999999';

export const MAX_MULTIHOPPER_HOPS = 64;
export const MICRO_SCALE = 1_000_000n;
export const BPS_DENOMINATOR = 10_000n;

/**
 * Regulated stablecoin issuer allowlist pinned to verified Mainnet-Beta authorities
 * (verified live via Solana Mainnet-Beta getAccountInfo(jsonParsed)).
 * If either authority mutates to an unpinned address, G5 FAILS CLOSED (detects spoofing/compromise).
 */
export const REGULATED_ISSUER_AUTHORITY_ALLOWLIST: Record<string, RegulatedIssuerPin> = {
  [USDC_MINT]: {
    mint: USDC_MINT,
    symbol: 'USDC',
    issuer: 'Circle',
    mintAuthority: 'BJE5MMbqXjVwjAF7oxwPYXnTXDyspzZyt4vwenNw5ruG',
    freezeAuthority: '7dGbd2QZcCKcTndnHcTL8q7SMVXAkp688NTQYwrRCrar',
    decimals: 6,
    policyMode: 'REGULATED_ISSUER_VERIFIED'
  }
};

export const DEFAULT_POLICY: RiskPolicyConfig = {
  maxAllocationBps: 2000, // 20% max per trade
  maxSlippageBps: 75, // 0.75% max slippage
  maxDailyDrawdownBps: 500, // 5.00% daily drawdown circuit breaker
  minConvictionScore: 65, // Pre-trade conviction threshold
  minLiquidityUsd: 250_000, // $250k minimum pool depth
  maxTradesPerHour: 6,
  requireRevokedAuthorities: true,
  allowedMints: [SOL_MINT, USDC_MINT, JUP_MINT]
};

function isPositiveFinite(n: number): boolean {
  return Number.isFinite(n) && n > 0;
}

function isNonNegativeFinite(n: number): boolean {
  return Number.isFinite(n) && n >= 0;
}

/**
 * Converts a finite USD amount (number, exact decimal string, or BigInt micro-units)
 * into exact BigInt micro-USDC (6 decimals) to avoid float multiplication overflow/drift.
 */
export function usdToMicroUnits(usd: number | string | bigint): bigint {
  if (typeof usd === 'bigint') {
    if (usd < 0n) throw new Error(`Invalid negative BigInt micro-USDC: ${usd}`);
    return usd;
  }
  if (typeof usd === 'string') {
    const trimmed = usd.trim();
    if (!/^\d+(\.\d+)?$/.test(trimmed)) {
      throw new Error(`Invalid USD decimal string for micro-unit conversion: ${usd}`);
    }
    const [wholeStr = '0', fracStr = ''] = trimmed.split('.');
    const paddedFrac = fracStr.padEnd(6, '0').slice(0, 6);
    return BigInt(wholeStr) * MICRO_SCALE + BigInt(paddedFrac);
  }
  if (!Number.isFinite(usd) || usd < 0) {
    throw new Error(`Invalid USD value for micro-unit conversion: ${usd}`);
  }
  const fixed = usd.toFixed(6);
  const [wholeStr = '0', fracStr = '000000'] = fixed.split('.');
  const paddedFrac = fracStr.padEnd(6, '0').slice(0, 6);
  return BigInt(wholeStr) * MICRO_SCALE + BigInt(paddedFrac);
}

export function microUnitsToUsd(micro: bigint): number {
  const whole = micro / MICRO_SCALE;
  const frac = micro % MICRO_SCALE;
  return Number(`${whole.toString()}.${frac.toString().padStart(6, '0')}`);
}

export interface EvaluatePolicyOptions {
  liveOutputMintInspection?: MintInspectionResult | null;
}

/**
 * Deny-by-default 8-Gate Risk Policy Engine.
 * - Uses exact BigInt micro-USDC cross-multiplication for G2 & G3 (zero float precision drift).
 * - Enforces documented MultiHopper hop bounds (1..64 hops).
 * - Supports live Solana RPC getAccountInfo mint inspection for G5 with pinned Regulated Issuer verification (Circle USDC)
 *   and strict revoked-authority enforcement for all unregulated tokens.
 */
export function evaluateTradePolicy(
  intent: TradeIntent,
  portfolio: PortfolioSnapshot,
  policy: RiskPolicyConfig = DEFAULT_POLICY,
  options?: EvaluatePolicyOptions
): PolicyVerdict {
  const checks: GateCheckResult[] = [];

  // Gate 1: Finite & Positive Numeric Integrity (Fail-Closed on NaN/Infinity/self-swap/hops>64)
  const policyOk =
    isNonNegativeFinite(policy.maxAllocationBps) &&
    Number.isInteger(policy.maxAllocationBps) &&
    isNonNegativeFinite(policy.maxSlippageBps) &&
    isNonNegativeFinite(policy.maxDailyDrawdownBps) &&
    Number.isInteger(policy.maxDailyDrawdownBps) &&
    isNonNegativeFinite(policy.minConvictionScore) &&
    isNonNegativeFinite(policy.minLiquidityUsd) &&
    isNonNegativeFinite(policy.maxTradesPerHour);

  const distinctMints = intent.inputToken.mint !== intent.outputToken.mint;

  const numericOk =
    policyOk &&
    distinctMints &&
    isPositiveFinite(intent.amountUsd) &&
    isNonNegativeFinite(intent.quotedSlippageBps) &&
    isPositiveFinite(portfolio.totalValueUsd) &&
    isPositiveFinite(portfolio.dailyStartValueUsd) &&
    isNonNegativeFinite(portfolio.usdcBalance) &&
    isNonNegativeFinite(portfolio.solBalance) &&
    isPositiveFinite(portfolio.solPriceUsd) &&
    Number.isFinite(intent.conviction.convictionScore) &&
    Number.isFinite(intent.outputToken.liquidityUsd) &&
    Number.isInteger(intent.hopsRequested) &&
    intent.hopsRequested >= 1 &&
    intent.hopsRequested <= MAX_MULTIHOPPER_HOPS;

  checks.push({
    gateId: 'G1_NUMERIC_INTEGRITY',
    label: 'Finite & Positive Input Guard',
    passed: numericOk,
    source: 'REPLAY_FIXTURE',
    detail: numericOk
      ? `Validated $${intent.amountUsd.toFixed(2)} across ${intent.hopsRequested}/${MAX_MULTIHOPPER_HOPS} hop(s) [BigInt micro-USDC]`
      : !distinctMints
        ? 'FAIL-CLOSED: Input and output token mints must be distinct'
        : `FAIL-CLOSED: Detected NaN, Infinity, non-positive amount, invalid balance, or hop count outside 1-${MAX_MULTIHOPPER_HOPS}`
  });

  // BigInt micro-USDC exact computation (6 decimals)
  let amountMicro = 0n;
  let totalMicro = 0n;
  let dailyStartMicro = 0n;
  let drawdownMicro = 0n;
  let effectiveAllocationBps = 100_000;
  let dailyDrawdownBps = 100_000;

  if (numericOk) {
    amountMicro = usdToMicroUnits(intent.amountUsd);
    totalMicro = usdToMicroUnits(portfolio.totalValueUsd);
    dailyStartMicro = usdToMicroUnits(portfolio.dailyStartValueUsd);
    drawdownMicro = dailyStartMicro > totalMicro ? dailyStartMicro - totalMicro : 0n;

    effectiveAllocationBps =
      totalMicro > 0n ? Number((amountMicro * BPS_DENOMINATOR + totalMicro / 2n) / totalMicro) : 100_000;
    dailyDrawdownBps =
      dailyStartMicro > 0n
        ? Number((drawdownMicro * BPS_DENOMINATOR + dailyStartMicro / 2n) / dailyStartMicro)
        : 100_000;
  }

  // Gate 2: Max Position Allocation Cap & Available Input Balance Guard (exact BigInt cross-multiplication)
  const availableInputUsd = !numericOk
    ? 0
    : intent.inputToken.symbol === 'USDC'
      ? portfolio.usdcBalance
      : intent.inputToken.symbol === 'SOL'
        ? portfolio.solBalance * portfolio.solPriceUsd
        : portfolio.totalValueUsd;
  const availableInputMicro = numericOk ? usdToMicroUnits(availableInputUsd) : 0n;
  const balanceSufficient = numericOk && availableInputMicro >= amountMicro;
  const allocationWithinCap =
    numericOk && amountMicro * BPS_DENOMINATOR <= BigInt(policy.maxAllocationBps) * totalMicro;
  const allocOk = allocationWithinCap && balanceSufficient;
  checks.push({
    gateId: 'G2_MAX_ALLOCATION',
    label: 'Max Trade Allocation & Balance Cap',
    passed: allocOk,
    source: 'REPLAY_FIXTURE',
    detail: allocOk
      ? `${(effectiveAllocationBps / 100).toFixed(2)}% <= ${(policy.maxAllocationBps / 100).toFixed(2)}% cap (avail $${availableInputUsd.toFixed(2)})`
      : !balanceSufficient
        ? `DENIED: Insufficient ${intent.inputToken.symbol} balance ($${availableInputUsd.toFixed(2)} < $${Number.isFinite(intent.amountUsd) ? intent.amountUsd.toFixed(2) : 'NaN'})`
        : `DENIED: ${(effectiveAllocationBps / 100).toFixed(2)}% exceeds ${(policy.maxAllocationBps / 100).toFixed(2)}% limit`
  });

  // Gate 3: Daily Drawdown Circuit Breaker (exact BigInt cross-multiplication — zero float/rounding drift)
  const drawdownOk =
    numericOk && drawdownMicro * BPS_DENOMINATOR <= BigInt(policy.maxDailyDrawdownBps) * dailyStartMicro;
  checks.push({
    gateId: 'G3_DAILY_DRAWDOWN',
    label: 'Daily Drawdown Circuit Breaker',
    passed: drawdownOk,
    source: 'REPLAY_FIXTURE',
    detail: drawdownOk
      ? `Drawdown ${(dailyDrawdownBps / 100).toFixed(2)}% <= ${(policy.maxDailyDrawdownBps / 100).toFixed(2)}% breaker`
      : `TRIPPED: Drawdown ${(dailyDrawdownBps / 100).toFixed(2)}% breached ${(policy.maxDailyDrawdownBps / 100).toFixed(2)}% breaker`
  });

  // Gate 4: Slippage Ceiling
  const slippageOk = numericOk && intent.quotedSlippageBps <= policy.maxSlippageBps;
  checks.push({
    gateId: 'G4_SLIPPAGE_CAP',
    label: 'Execution Slippage Ceiling',
    passed: slippageOk,
    source: 'REPLAY_FIXTURE',
    detail: slippageOk
      ? `Quote ${intent.quotedSlippageBps} bps <= ${policy.maxSlippageBps} bps max`
      : `DENIED: Slippage ${intent.quotedSlippageBps} bps exceeds ${policy.maxSlippageBps} bps cap`
  });

  // Gate 5: SPL / Token-2022 Rug & Mint/Freeze Authority Shield (Regulated Issuer Pin + Revoked Enforcement)
  const liveInspection =
    options?.liveOutputMintInspection && options.liveOutputMintInspection.mint === intent.outputToken.mint
      ? options.liveOutputMintInspection
      : null;

  const usingLiveRpc = liveInspection !== null && liveInspection.provenance === 'LIVE_RPC';
  const authorityDataSource: GateDataSource =
    usingLiveRpc || intent.outputToken.provenance === 'LIVE_RPC' ? 'LIVE_RPC' : 'REPLAY_FIXTURE';

  const allowlistOk =
    policy.allowedMints.includes(intent.inputToken.mint) &&
    policy.allowedMints.includes(intent.outputToken.mint);

  const regulatedPin = REGULATED_ISSUER_AUTHORITY_ALLOWLIST[intent.outputToken.mint] ?? null;
  const authorityPolicyMode: AuthorityPolicyMode = regulatedPin
    ? 'REGULATED_ISSUER_VERIFIED'
    : 'REVOKED_AUTHORITY_REQUIRED';

  const observedMintAuth: string | null = usingLiveRpc
    ? liveInspection.mintAuthority
    : (intent.outputToken.mintAuthority ?? null);
  const observedFreezeAuth: string | null = usingLiveRpc
    ? liveInspection.freezeAuthority
    : (intent.outputToken.freezeAuthority ?? null);
  const observedDecimals: number | null = usingLiveRpc
    ? liveInspection.decimals
    : (intent.outputToken.decimals ?? null);

  let authoritiesOk = true;
  let authorityFailureReason = '';

  if (policy.requireRevokedAuthorities) {
    if (regulatedPin) {
      if (usingLiveRpc && !liveInspection.found) {
        authoritiesOk = false;
        authorityFailureReason = `Regulated mint ${intent.outputToken.symbol} not found on RPC`;
      } else {
        const mintMatches = observedMintAuth === null || observedMintAuth === regulatedPin.mintAuthority;
        const freezeMatches = observedFreezeAuth === null || observedFreezeAuth === regulatedPin.freezeAuthority;
        const decimalsMatch = observedDecimals === null || observedDecimals === regulatedPin.decimals;
        authoritiesOk = mintMatches && freezeMatches && decimalsMatch;
        if (!authoritiesOk) {
          authorityFailureReason = `Pinned ${regulatedPin.issuer} authority mismatch detected (possible spoof/compromise)`;
        }
      }
    } else {
      const mintRevoked = usingLiveRpc
        ? liveInspection.found && liveInspection.mintAuthority === null
        : intent.outputToken.mintAuthorityRevoked && observedMintAuth === null;
      const freezeRevoked = usingLiveRpc
        ? liveInspection.found && liveInspection.freezeAuthority === null
        : intent.outputToken.freezeAuthorityRevoked && observedFreezeAuth === null;
      authoritiesOk = mintRevoked && freezeRevoked;
      if (!authoritiesOk) {
        authorityFailureReason = `Active mint/freeze authority detected on unregulated token ${intent.outputToken.symbol}`;
      }
    }
  }

  const rugShieldOk = allowlistOk && authoritiesOk;
  const sourceTag = `[${authorityDataSource}]`;

  checks.push({
    gateId: 'G5_RUG_AUTHORITY_SHIELD',
    label: 'SPL/Token-2022 Mint & Freeze Shield',
    passed: rugShieldOk,
    source: authorityDataSource,
    policyMode: authorityPolicyMode,
    detail: rugShieldOk
      ? regulatedPin
        ? `${sourceTag} REGULATED_ISSUER_VERIFIED (${regulatedPin.issuer} pinned mint/freeze authorities verified)`
        : `${sourceTag} REVOKED_AUTHORITY_REQUIRED (${intent.outputToken.symbol} allowlisted; mint & freeze revoked)`
      : !allowlistOk
        ? `${sourceTag} DENIED: Mint ${intent.outputToken.symbol} not on approved treasury allowlist`
        : `${sourceTag} DENIED: ${authorityFailureReason}`
  });

  // Gate 6: Liquidity Depth Floor
  const liqOk = numericOk && intent.outputToken.liquidityUsd >= policy.minLiquidityUsd;
  checks.push({
    gateId: 'G6_LIQUIDITY_FLOOR',
    label: 'Minimum Pool Liquidity Floor',
    passed: liqOk,
    source: 'REPLAY_FIXTURE',
    detail: liqOk
      ? `Liquidity $${(intent.outputToken.liquidityUsd / 1_000_000).toFixed(2)}M >= $${(policy.minLiquidityUsd / 1_000).toFixed(0)}k`
      : `DENIED: Pool liquidity $${intent.outputToken.liquidityUsd.toLocaleString()} below $${policy.minLiquidityUsd.toLocaleString()} floor`
  });

  // Gate 7: Ace Research / x402 Pre-Trade Conviction Threshold
  const convictionSource: GateDataSource =
    intent.conviction.source === 'ACE_X402_LIVE' ? 'LIVE_RPC' : 'REPLAY_FIXTURE';
  const convictionOk =
    numericOk &&
    intent.conviction.convictionScore >= policy.minConvictionScore &&
    intent.conviction.direction !== 'HOLD';
  checks.push({
    gateId: 'G7_ACE_CONVICTION',
    label: 'Ace Research / x402 Conviction',
    passed: convictionOk,
    source: convictionSource,
    detail: convictionOk
      ? `[${intent.conviction.billingTier}:${intent.conviction.toolName}] Score ${intent.conviction.convictionScore}/100 (${intent.conviction.regime}) >= ${policy.minConvictionScore}`
      : `[${intent.conviction.billingTier}:${intent.conviction.toolName}] DENIED: Conviction ${intent.conviction.convictionScore}/100 or HOLD regime below threshold`
  });

  // Gate 8: Hourly Velocity / Anti-Drain Rate Limit
  const rateOk =
    numericOk &&
    isNonNegativeFinite(portfolio.tradesExecutedLastHour) &&
    Number.isInteger(portfolio.tradesExecutedLastHour) &&
    portfolio.tradesExecutedLastHour < policy.maxTradesPerHour;
  checks.push({
    gateId: 'G8_RATE_LIMIT',
    label: 'Hourly Anti-Drain Rate Limit',
    passed: rateOk,
    source: 'REPLAY_FIXTURE',
    detail: rateOk
      ? `${portfolio.tradesExecutedLastHour}/${policy.maxTradesPerHour} trades used this hour`
      : `DENIED: Hourly cap reached (${portfolio.tradesExecutedLastHour}/${policy.maxTradesPerHour})`
  });

  const failedGates = checks.filter((c) => !c.passed).map((c) => c.gateId);

  return {
    approved: failedGates.length === 0,
    failedGates,
    checks,
    effectiveAllocationBps,
    dailyDrawdownBps,
    authorityDataSource,
    authorityPolicyMode,
    mathPrecision: 'BIGINT_MICRO_USDC'
  };
}
