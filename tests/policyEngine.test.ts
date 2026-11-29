import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { AegisHopAgent, createInitialPortfolio, TOKEN_REGISTRY } from '../src/engine/agentCore.js';
import {
  DEFAULT_POLICY,
  evaluateTradePolicy,
  JUP_MINT,
  MAX_MULTIHOPPER_HOPS,
  REGULATED_ISSUER_AUTHORITY_ALLOWLIST,
  SOL_MINT,
  USDC_MINT,
  usdToMicroUnits
} from '../src/engine/policyEngine.js';
import type { MintInspectionResult } from '../src/types.js';

describe('8-Gate Deny-by-Default Risk Policy Engine (BigInt Micro-USDC + Regulated Issuer Shield)', () => {
  it('approves a valid Bull Momentum intent when all 8 gates pass', () => {
    const agent = new AegisHopAgent();
    const intent = agent.buildScenarioIntent('BULL_MOMENTUM');
    const verdict = evaluateTradePolicy(intent, createInitialPortfolio(), DEFAULT_POLICY);
    expect(verdict.approved).toBe(true);
    expect(verdict.failedGates).toEqual([]);
    expect(verdict.checks).toHaveLength(8);
    expect(verdict.mathPrecision).toBe('BIGINT_MICRO_USDC');
    expect(verdict.authorityDataSource).toBe('REPLAY_FIXTURE');
  });

  it('enforces exact allocation bps boundary (2000 bps passes, 2000.01 bps fails)', () => {
    const agent = new AegisHopAgent();
    const portfolio = createInitialPortfolio();

    const exact = agent.buildScenarioIntent('BULL_MOMENTUM');
    exact.amountUsd = 2000;
    expect(evaluateTradePolicy(exact, portfolio, DEFAULT_POLICY).approved).toBe(true);

    const over = agent.buildScenarioIntent('BULL_MOMENTUM');
    over.amountUsd = 2000.01;
    const overVerdict = evaluateTradePolicy(over, portfolio, DEFAULT_POLICY);
    expect(overVerdict.approved).toBe(false);
    expect(overVerdict.failedGates).toContain('G2_MAX_ALLOCATION');
  });

  it('maintains BigInt micro-USDC precision on institutional $100B treasuries without float overflow', () => {
    const agent = new AegisHopAgent();
    const institutionalPortfolio = {
      ...createInitialPortfolio(),
      totalValueUsd: 100_000_000_000,
      usdcBalance: 50_000_000_000,
      dailyStartValueUsd: 100_000_000_000
    };

    const exact20Pct = agent.buildScenarioIntent('BULL_MOMENTUM');
    exact20Pct.amountUsd = 20_000_000_000;
    expect(evaluateTradePolicy(exact20Pct, institutionalPortfolio, DEFAULT_POLICY).approved).toBe(true);

    const microOver = agent.buildScenarioIntent('BULL_MOMENTUM');
    microOver.amountUsd = 20_000_000_000.01;
    const overVerdict = evaluateTradePolicy(microOver, institutionalPortfolio, DEFAULT_POLICY);
    expect(overVerdict.approved).toBe(false);
    expect(overVerdict.failedGates).toContain('G2_MAX_ALLOCATION');
    expect(usdToMicroUnits('20000000000.01')).toBe(20_000_000_000_010_000n);
  });

  it('enforces documented MultiHopper 64-hop boundary (64 passes, 65 fails G1)', () => {
    const agent = new AegisHopAgent();
    expect(MAX_MULTIHOPPER_HOPS).toBe(64);

    const at64 = agent.buildScenarioIntent('BULL_MOMENTUM');
    at64.hopsRequested = 64;
    expect(evaluateTradePolicy(at64, createInitialPortfolio(), DEFAULT_POLICY).approved).toBe(true);

    const at65 = agent.buildScenarioIntent('BULL_MOMENTUM');
    at65.hopsRequested = 65;
    const v65 = evaluateTradePolicy(at65, createInitialPortfolio(), DEFAULT_POLICY);
    expect(v65.approved).toBe(false);
    expect(v65.failedGates).toContain('G1_NUMERIC_INTEGRITY');
  });

  it('enforces exact daily drawdown boundary without Math.round bypass (500 bps passes, 500.4 bps fails)', () => {
    const agent = new AegisHopAgent();
    const intent = agent.buildScenarioIntent('BULL_MOMENTUM');

    const exact500 = { ...createInitialPortfolio(), totalValueUsd: 9_500 };
    expect(evaluateTradePolicy(intent, exact500, DEFAULT_POLICY).approved).toBe(true);

    const breach500_4 = { ...createInitialPortfolio(), totalValueUsd: 9_499.6 };
    const verdict = evaluateTradePolicy(intent, breach500_4, DEFAULT_POLICY);
    expect(verdict.approved).toBe(false);
    expect(verdict.failedGates).toContain('G3_DAILY_DRAWDOWN');
  });

  it('enforces exact slippage bps boundary (75 bps passes, 76 bps fails)', () => {
    const agent = new AegisHopAgent();
    const portfolio = createInitialPortfolio();

    const exact = agent.buildScenarioIntent('BULL_MOMENTUM');
    exact.quotedSlippageBps = 75;
    expect(evaluateTradePolicy(exact, portfolio, DEFAULT_POLICY).approved).toBe(true);

    const over = agent.buildScenarioIntent('BULL_MOMENTUM');
    over.quotedSlippageBps = 76;
    const verdict = evaluateTradePolicy(over, portfolio, DEFAULT_POLICY);
    expect(verdict.approved).toBe(false);
    expect(verdict.failedGates).toContain('G4_SLIPPAGE_CAP');
  });

  it('blocks zero-balance and insufficient-balance intents (prevents infinite-credit bug)', () => {
    const agent = new AegisHopAgent();

    const buyIntent = agent.buildScenarioIntent('BULL_MOMENTUM');
    const zeroUsdc = { ...createInitialPortfolio(), usdcBalance: 0 };
    const buyVerdict = evaluateTradePolicy(buyIntent, zeroUsdc, DEFAULT_POLICY);
    expect(buyVerdict.approved).toBe(false);
    expect(buyVerdict.failedGates).toContain('G2_MAX_ALLOCATION');

    const sellIntent = agent.buildScenarioIntent('TREASURY_REBALANCE');
    const zeroSol = { ...createInitialPortfolio(), solBalance: 0 };
    const sellVerdict = evaluateTradePolicy(sellIntent, zeroSol, DEFAULT_POLICY);
    expect(sellVerdict.approved).toBe(false);
    expect(sellVerdict.failedGates).toContain('G2_MAX_ALLOCATION');
  });

  it('PASSES G5 for live Mainnet USDC when Circle pinned mintAuthority & freezeAuthority match (REGULATED_ISSUER_VERIFIED)', () => {
    const agent = new AegisHopAgent();
    const rebalance = agent.buildScenarioIntent('TREASURY_REBALANCE'); // SOL -> USDC
    const circlePin = REGULATED_ISSUER_AUTHORITY_ALLOWLIST[USDC_MINT]!;

    const liveCircleUsdc: MintInspectionResult = {
      mint: USDC_MINT,
      found: true,
      provenance: 'LIVE_RPC',
      rpcEndpoint: 'https://api.mainnet-beta.solana.com',
      owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      isToken2022: false,
      mintAuthority: circlePin.mintAuthority,
      freezeAuthority: circlePin.freezeAuthority,
      mintAuthorityRevoked: false,
      freezeAuthorityRevoked: false,
      decimals: 6,
      supply: '8535112732101485',
      latencyMs: 65,
      note: 'Live Circle USDC'
    };

    const verdict = evaluateTradePolicy(rebalance, createInitialPortfolio(), DEFAULT_POLICY, {
      liveOutputMintInspection: liveCircleUsdc
    });
    expect(verdict.approved).toBe(true);
    expect(verdict.authorityDataSource).toBe('LIVE_RPC');
    expect(verdict.authorityPolicyMode).toBe('REGULATED_ISSUER_VERIFIED');
    const g5 = verdict.checks.find((c) => c.gateId === 'G5_RUG_AUTHORITY_SHIELD');
    expect(g5?.passed).toBe(true);
    expect(g5?.detail).toContain('REGULATED_ISSUER_VERIFIED (Circle');
  });

  it('FAILS G5 closed if Mainnet USDC has a tampered/unpinned freezeAuthority (spoof detection)', () => {
    const agent = new AegisHopAgent();
    const rebalance = agent.buildScenarioIntent('TREASURY_REBALANCE');
    const circlePin = REGULATED_ISSUER_AUTHORITY_ALLOWLIST[USDC_MINT]!;

    const tamperedUsdc: MintInspectionResult = {
      mint: USDC_MINT,
      found: true,
      provenance: 'LIVE_RPC',
      rpcEndpoint: 'https://api.mainnet-beta.solana.com',
      owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      isToken2022: false,
      mintAuthority: circlePin.mintAuthority,
      freezeAuthority: 'AttackerFreeze11111111111111111111111111111',
      mintAuthorityRevoked: false,
      freezeAuthorityRevoked: false,
      decimals: 6,
      supply: '8535112732101485',
      latencyMs: 50,
      note: 'Tampered USDC authority'
    };

    const verdict = evaluateTradePolicy(rebalance, createInitialPortfolio(), DEFAULT_POLICY, {
      liveOutputMintInspection: tamperedUsdc
    });
    expect(verdict.approved).toBe(false);
    expect(verdict.failedGates).toContain('G5_RUG_AUTHORITY_SHIELD');
    expect(verdict.authorityDataSource).toBe('LIVE_RPC');
  });

  it('FAILS G5 closed if an unregulated allowlisted token (JUP or SOL) has any active freezeAuthority', () => {
    const agent = new AegisHopAgent();
    const jupIntent = agent.buildCustomIntent({
      outputMint: JUP_MINT,
      amountUsd: 500,
      hopsRequested: 2,
      hopDelaySeconds: 15,
      quotedSlippageBps: 20,
      convictionScore: 85
    });

    const compromisedJup: MintInspectionResult = {
      mint: JUP_MINT,
      found: true,
      provenance: 'LIVE_RPC',
      rpcEndpoint: 'https://api.mainnet-beta.solana.com',
      owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      isToken2022: false,
      mintAuthority: null,
      freezeAuthority: 'BadFreezeAuth111111111111111111111111111111',
      mintAuthorityRevoked: true,
      freezeAuthorityRevoked: false,
      decimals: 6,
      supply: '1000000000',
      latencyMs: 40,
      note: 'Active freeze'
    };

    const verdict = evaluateTradePolicy(jupIntent, createInitialPortfolio(), DEFAULT_POLICY, {
      liveOutputMintInspection: compromisedJup
    });
    expect(verdict.approved).toBe(false);
    expect(verdict.failedGates).toContain('G5_RUG_AUTHORITY_SHIELD');
    expect(verdict.authorityPolicyMode).toBe('REVOKED_AUTHORITY_REQUIRED');

    // Also verify SOL passes when live RPC confirms both null
    const solIntent = agent.buildScenarioIntent('BULL_MOMENTUM');
    const liveSafeSol: MintInspectionResult = {
      mint: SOL_MINT,
      found: true,
      provenance: 'LIVE_RPC',
      rpcEndpoint: 'https://api.mainnet-beta.solana.com',
      owner: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
      isToken2022: false,
      mintAuthority: null,
      freezeAuthority: null,
      mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true,
      decimals: 9,
      supply: '0',
      latencyMs: 42,
      note: 'Live safe SOL'
    };
    expect(
      evaluateTradePolicy(solIntent, createInitialPortfolio(), DEFAULT_POLICY, {
        liveOutputMintInspection: liveSafeSol
      }).approved
    ).toBe(true);
  });

  it('blocks active mint/freeze rug authority and low-liquidity tokens', () => {
    const agent = new AegisHopAgent();
    const intent = agent.buildScenarioIntent('RUG_INJECTION');
    const verdict = evaluateTradePolicy(intent, createInitialPortfolio(), DEFAULT_POLICY);
    expect(verdict.approved).toBe(false);
    expect(verdict.failedGates).toContain('G5_RUG_AUTHORITY_SHIELD');
    expect(verdict.failedGates).toContain('G6_LIQUIDITY_FLOOR');
  });

  it('blocks MEV/sandwich slippage spikes above 75 bps', () => {
    const agent = new AegisHopAgent();
    const intent = agent.buildScenarioIntent('SLIPPAGE_ATTACK');
    const verdict = evaluateTradePolicy(intent, createInitialPortfolio(), DEFAULT_POLICY);
    expect(verdict.approved).toBe(false);
    expect(verdict.failedGates).toContain('G4_SLIPPAGE_CAP');
  });

  it('trips the daily drawdown circuit breaker when portfolio drops >5%', () => {
    const agent = new AegisHopAgent();
    const intent = agent.buildScenarioIntent('DRAWDOWN_BREACH');
    const distressed = { ...createInitialPortfolio(), totalValueUsd: 9_200 };
    const verdict = evaluateTradePolicy(intent, distressed, DEFAULT_POLICY);
    expect(verdict.approved).toBe(false);
    expect(verdict.failedGates).toContain('G3_DAILY_DRAWDOWN');
    expect(verdict.dailyDrawdownBps).toBe(800);
  });

  it('fails closed on NaN, Infinity, zero totalValueUsd, and self-swap payloads', () => {
    const agent = new AegisHopAgent();
    const nanIntent = agent.buildScenarioIntent('NAN_POISON');
    expect(evaluateTradePolicy(nanIntent, createInitialPortfolio(), DEFAULT_POLICY).failedGates).toContain(
      'G1_NUMERIC_INTEGRITY'
    );

    const zeroPortfolio = { ...createInitialPortfolio(), totalValueUsd: 0 };
    const validIntent = agent.buildScenarioIntent('BULL_MOMENTUM');
    expect(evaluateTradePolicy(validIntent, zeroPortfolio, DEFAULT_POLICY).failedGates).toContain(
      'G1_NUMERIC_INTEGRITY'
    );

    const selfSwap = agent.buildScenarioIntent('BULL_MOMENTUM');
    selfSwap.outputToken = TOKEN_REGISTRY.USDC!;
    expect(evaluateTradePolicy(selfSwap, createInitialPortfolio(), DEFAULT_POLICY).failedGates).toContain(
      'G1_NUMERIC_INTEGRITY'
    );
  });

  it('enforces Ace conviction threshold and HOLD regime denial', () => {
    const agent = new AegisHopAgent();
    const holdIntent = agent.buildScenarioIntent('HIGH_VOL_HOLD');
    holdIntent.conviction.convictionScore = 95;
    const verdict = evaluateTradePolicy(holdIntent, createInitialPortfolio(), DEFAULT_POLICY);
    expect(verdict.approved).toBe(false);
    expect(verdict.failedGates).toContain('G7_ACE_CONVICTION');
  });

  it('blocks trades when hourly anti-drain velocity cap is reached or negative', () => {
    const agent = new AegisHopAgent();
    const intent = agent.buildScenarioIntent('BULL_MOMENTUM');

    const maxed = { ...createInitialPortfolio(), tradesExecutedLastHour: DEFAULT_POLICY.maxTradesPerHour };
    expect(evaluateTradePolicy(intent, maxed, DEFAULT_POLICY).failedGates).toContain('G8_RATE_LIMIT');

    const negative = { ...createInitialPortfolio(), tradesExecutedLastHour: -1 };
    expect(evaluateTradePolicy(intent, negative, DEFAULT_POLICY).failedGates).toContain('G8_RATE_LIMIT');
  });

  it('respects dynamically tuned live policy caps (allocation, slippage, drawdown)', () => {
    const agent = new AegisHopAgent();
    const intent = agent.buildScenarioIntent('BULL_MOMENTUM');

    const tightAllocPolicy = { ...DEFAULT_POLICY, maxAllocationBps: 1000 };
    expect(evaluateTradePolicy(intent, createInitialPortfolio(), tightAllocPolicy).failedGates).toContain(
      'G2_MAX_ALLOCATION'
    );

    const tightSlipPolicy = { ...DEFAULT_POLICY, maxSlippageBps: 15 };
    expect(evaluateTradePolicy(intent, createInitialPortfolio(), tightSlipPolicy).failedGates).toContain(
      'G4_SLIPPAGE_CAP'
    );

    const relaxedDdPolicy = { ...DEFAULT_POLICY, maxDailyDrawdownBps: 1000 };
    const distressed = { ...createInitialPortfolio(), totalValueUsd: 9_200 };
    expect(evaluateTradePolicy(intent, distressed, relaxedDdPolicy).approved).toBe(true);
  });

  it('property test (fast-check): G2 & G3 never approve an over-cap allocation or over-cap drawdown', () => {
    const agent = new AegisHopAgent();
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 100, max: 1_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 100, max: 5000 }),
        fc.integer({ min: 100, max: 2000 }),
        (dailyStartUsd, totalValueUsd, amountUsd, maxAllocationBps, maxDailyDrawdownBps) => {
          const intent = agent.buildScenarioIntent('BULL_MOMENTUM');
          intent.amountUsd = amountUsd;
          const portfolio = {
            ...createInitialPortfolio(),
            dailyStartValueUsd: dailyStartUsd,
            totalValueUsd,
            usdcBalance: totalValueUsd
          };
          const policy = { ...DEFAULT_POLICY, maxAllocationBps, maxDailyDrawdownBps };
          const verdict = evaluateTradePolicy(intent, portfolio, policy);

          const allocExceeds = BigInt(amountUsd) * 10_000n > BigInt(maxAllocationBps) * BigInt(totalValueUsd);
          const ddUsd = dailyStartUsd > totalValueUsd ? dailyStartUsd - totalValueUsd : 0;
          const ddExceeds = BigInt(ddUsd) * 10_000n > BigInt(maxDailyDrawdownBps) * BigInt(dailyStartUsd);

          if (allocExceeds) {
            expect(verdict.approved).toBe(false);
            expect(verdict.failedGates).toContain('G2_MAX_ALLOCATION');
          }
          if (ddExceeds) {
            expect(verdict.approved).toBe(false);
            expect(verdict.failedGates).toContain('G3_DAILY_DRAWDOWN');
          }
        }
      ),
      { numRuns: 200 }
    );
  });
});
