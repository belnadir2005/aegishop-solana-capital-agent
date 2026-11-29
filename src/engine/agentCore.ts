import type {
  AuditLedgerEntry,
  DataProvenance,
  ExecutionMode,
  MintInspectionResult,
  MultiHopRoutePlan,
  PolicyVerdict,
  PortfolioSnapshot,
  RiskPolicyConfig,
  TokenSafetyMeta,
  TradeIntent
} from '../types.js';
import {
  ACE_SERP_MCP_ENDPOINT,
  buildAceConvictionSignal,
  type MarketScenarioId
} from './aceConviction.js';
import { buildSolanaMemoAnchorPayload, TamperEvidentAuditLedger } from './auditLedger.js';
import { planMultiHopperRoute } from './multiHopper.js';
import {
  DEFAULT_POLICY,
  evaluateTradePolicy,
  JUP_MINT,
  REGULATED_ISSUER_AUTHORITY_ALLOWLIST,
  RUG_TEST_MINT,
  SOL_MINT,
  USDC_MINT
} from './policyEngine.js';
import { OOBE_SAP_V2_PROGRAM_ID } from './solanaAdapter.js';

const CIRCLE_USDC_PIN = REGULATED_ISSUER_AUTHORITY_ALLOWLIST[USDC_MINT]!;

export const TOKEN_REGISTRY: Record<string, TokenSafetyMeta> = {
  USDC: {
    symbol: 'USDC',
    mint: USDC_MINT,
    mintAuthorityRevoked: false,
    freezeAuthorityRevoked: false,
    mintAuthority: CIRCLE_USDC_PIN.mintAuthority,
    freezeAuthority: CIRCLE_USDC_PIN.freezeAuthority,
    decimals: CIRCLE_USDC_PIN.decimals,
    isToken2022: false,
    liquidityUsd: 850_000_000,
    provenance: 'REPLAY_FIXTURE'
  },
  SOL: {
    symbol: 'SOL',
    mint: SOL_MINT,
    mintAuthorityRevoked: true,
    freezeAuthorityRevoked: true,
    mintAuthority: null,
    freezeAuthority: null,
    decimals: 9,
    isToken2022: false,
    liquidityUsd: 420_000_000,
    provenance: 'REPLAY_FIXTURE'
  },
  JUP: {
    symbol: 'JUP',
    mint: JUP_MINT,
    mintAuthorityRevoked: true,
    freezeAuthorityRevoked: true,
    mintAuthority: null,
    freezeAuthority: null,
    decimals: 6,
    isToken2022: false,
    liquidityUsd: 95_000_000,
    provenance: 'REPLAY_FIXTURE'
  },
  RUGX: {
    symbol: 'RUGX',
    mint: RUG_TEST_MINT,
    mintAuthorityRevoked: false,
    freezeAuthorityRevoked: false,
    mintAuthority: 'RugAuth111111111111111111111111111111111111',
    freezeAuthority: 'RugFreeze1111111111111111111111111111111111',
    decimals: 6,
    isToken2022: true,
    liquidityUsd: 18_500,
    provenance: 'REPLAY_FIXTURE'
  }
};

export function createInitialPortfolio(): PortfolioSnapshot {
  return {
    totalValueUsd: 10_000,
    usdcBalance: 6_500,
    solBalance: 20,
    solPriceUsd: 175,
    dailyStartValueUsd: 10_000,
    realizedPnlTodayUsd: 0,
    tradesExecutedLastHour: 0
  };
}

export interface CustomIntentParams {
  outputMint: string;
  outputSymbol?: string;
  amountUsd: number;
  hopsRequested: number;
  hopDelaySeconds: number;
  quotedSlippageBps: number;
  convictionScore: number;
  liveInspection?: MintInspectionResult | null;
}

export interface ExecuteIntentOptions {
  overridePortfolio?: PortfolioSnapshot;
  liveOutputMintInspection?: MintInspectionResult | null;
  liveRpcInspector?: (mint: string) => Promise<MintInspectionResult>;
  onChainAnchor?: (memoPayload: string) => Promise<{
    anchored: boolean;
    signature: string | null;
    explorerUrl: string | null;
    note?: string;
  }>;
}

/**
 * Reusable standalone pre-flight route guardrail API for external Solana capital agents ($5k+ tier module).
 * Evaluates all 8 BigInt policy gates and returns an authentic 1..64 hop MultiHopper Token-2022 route plan
 * strictly if approved.
 */
export function preflightRoute(params: {
  intent: TradeIntent;
  portfolio: PortfolioSnapshot;
  policy?: RiskPolicyConfig;
  liveOutputMintInspection?: MintInspectionResult | null;
}): { verdict: PolicyVerdict; route: MultiHopRoutePlan | null; provenance: DataProvenance } {
  const verdict = evaluateTradePolicy(params.intent, params.portfolio, params.policy ?? DEFAULT_POLICY, {
    liveOutputMintInspection: params.liveOutputMintInspection
  });
  const provenance: DataProvenance =
    verdict.authorityDataSource === 'LIVE_RPC' || params.intent.conviction.source === 'ACE_X402_LIVE'
      ? 'HYBRID_RPC'
      : 'LOCAL_SIMULATION';
  const route = verdict.approved ? planMultiHopperRoute(params.intent) : null;
  return { verdict, route, provenance };
}

export class AegisHopAgent {
  public portfolio: PortfolioSnapshot;
  public policy: RiskPolicyConfig;
  public mode: ExecutionMode;
  public killSwitchEngaged = false;
  public readonly sapProgramId: string = OOBE_SAP_V2_PROGRAM_ID;
  public readonly agentPda: string;
  public readonly ledger: TamperEvidentAuditLedger;
  private seq = 0;

  constructor(options?: {
    portfolio?: PortfolioSnapshot;
    policy?: RiskPolicyConfig;
    mode?: ExecutionMode;
    agentPda?: string;
  }) {
    this.portfolio = options?.portfolio ? { ...options.portfolio } : createInitialPortfolio();
    this.policy = options?.policy
      ? { ...options.policy, allowedMints: [...options.policy.allowedMints] }
      : { ...DEFAULT_POLICY, allowedMints: [...DEFAULT_POLICY.allowedMints] };
    this.mode = options?.mode ?? 'SIMULATED';
    this.agentPda = options?.agentPda ?? 'SAPv2AegisHop9kLmN4pQrStUvWxYz7890SolanaPDA';
    this.ledger = new TamperEvidentAuditLedger();
  }

  public setKillSwitch(engaged: boolean): void {
    this.killSwitchEngaged = engaged;
  }

  public buildScenarioIntent(scenario: MarketScenarioId): TradeIntent {
    this.seq += 1;
    const nowIso = new Date().toISOString();
    const id = `intent-${String(this.seq).padStart(3, '0')}-${scenario.toLowerCase()}`;
    const conviction = buildAceConvictionSignal(scenario, nowIso);

    switch (scenario) {
      case 'BULL_MOMENTUM':
        return {
          id,
          action: 'SWAP_AND_ROUTE',
          inputToken: TOKEN_REGISTRY.USDC!,
          outputToken: TOKEN_REGISTRY.SOL!,
          amountUsd: 1200,
          quotedSlippageBps: 22,
          hopsRequested: 3,
          hopDelaySeconds: 15,
          conviction,
          requestedAtIso: nowIso
        };
      case 'TREASURY_REBALANCE':
        return {
          id,
          action: 'TREASURY_REBALANCE',
          inputToken: TOKEN_REGISTRY.SOL!,
          outputToken: TOKEN_REGISTRY.USDC!,
          amountUsd: 850,
          quotedSlippageBps: 18,
          hopsRequested: 2,
          hopDelaySeconds: 12,
          conviction,
          requestedAtIso: nowIso
        };
      case 'HIGH_VOL_HOLD':
        return {
          id,
          action: 'SWAP_AND_ROUTE',
          inputToken: TOKEN_REGISTRY.USDC!,
          outputToken: TOKEN_REGISTRY.SOL!,
          amountUsd: 600,
          quotedSlippageBps: 35,
          hopsRequested: 2,
          hopDelaySeconds: 15,
          conviction,
          requestedAtIso: nowIso
        };
      case 'RUG_INJECTION':
        return {
          id,
          action: 'SWAP_AND_ROUTE',
          inputToken: TOKEN_REGISTRY.USDC!,
          outputToken: TOKEN_REGISTRY.RUGX!,
          amountUsd: 500,
          quotedSlippageBps: 45,
          hopsRequested: 2,
          hopDelaySeconds: 15,
          conviction,
          requestedAtIso: nowIso
        };
      case 'SLIPPAGE_ATTACK':
        return {
          id,
          action: 'SWAP_AND_ROUTE',
          inputToken: TOKEN_REGISTRY.USDC!,
          outputToken: TOKEN_REGISTRY.SOL!,
          amountUsd: 1000,
          quotedSlippageBps: 240,
          hopsRequested: 3,
          hopDelaySeconds: 15,
          conviction,
          requestedAtIso: nowIso
        };
      case 'DRAWDOWN_BREACH':
        return {
          id,
          action: 'SWAP_AND_ROUTE',
          inputToken: TOKEN_REGISTRY.USDC!,
          outputToken: TOKEN_REGISTRY.SOL!,
          amountUsd: 900,
          quotedSlippageBps: 20,
          hopsRequested: 3,
          hopDelaySeconds: 15,
          conviction,
          requestedAtIso: nowIso
        };
      case 'NAN_POISON':
        return {
          id,
          action: 'SWAP_AND_ROUTE',
          inputToken: TOKEN_REGISTRY.USDC!,
          outputToken: TOKEN_REGISTRY.SOL!,
          amountUsd: Number.NaN,
          quotedSlippageBps: 15,
          hopsRequested: 2,
          hopDelaySeconds: 15,
          conviction,
          requestedAtIso: nowIso
        };
    }
  }

  public buildCustomIntent(params: CustomIntentParams): TradeIntent {
    this.seq += 1;
    const nowIso = new Date().toISOString();
    const trimmedMint = params.outputMint.trim();
    const knownToken = Object.values(TOKEN_REGISTRY).find((t) => t.mint === trimmedMint);
    const live = params.liveInspection && params.liveInspection.mint === trimmedMint ? params.liveInspection : null;

    const outputToken: TokenSafetyMeta = knownToken
      ? {
          ...knownToken,
          ...(live && live.provenance === 'LIVE_RPC'
            ? {
                mintAuthorityRevoked: live.found && live.mintAuthorityRevoked,
                freezeAuthorityRevoked: live.found && live.freezeAuthorityRevoked,
                isToken2022: live.isToken2022,
                provenance: 'LIVE_RPC' as const,
                mintAuthority: live.mintAuthority,
                freezeAuthority: live.freezeAuthority,
                decimals: live.decimals ?? undefined,
                supply: live.supply ?? undefined
              }
            : {})
        }
      : {
          symbol: params.outputSymbol?.trim() || `MINT_${trimmedMint.slice(0, 4)}`,
          mint: trimmedMint,
          mintAuthorityRevoked: live && live.provenance === 'LIVE_RPC' ? live.found && live.mintAuthorityRevoked : false,
          freezeAuthorityRevoked:
            live && live.provenance === 'LIVE_RPC' ? live.found && live.freezeAuthorityRevoked : false,
          isToken2022: live?.isToken2022 ?? false,
          liquidityUsd: 500_000,
          provenance: live && live.provenance === 'LIVE_RPC' ? 'LIVE_RPC' : 'REPLAY_FIXTURE',
          mintAuthority: live?.mintAuthority ?? null,
          freezeAuthority: live?.freezeAuthority ?? null,
          decimals: live?.decimals ?? undefined,
          supply: live?.supply ?? undefined
        };

    const inputToken = outputToken.mint === USDC_MINT ? TOKEN_REGISTRY.SOL! : TOKEN_REGISTRY.USDC!;
    const requestId = `ace-custom-${String(this.seq).padStart(4, '0')}`;

    return {
      id: `intent-${String(this.seq).padStart(3, '0')}-custom`,
      action: 'CUSTOM_PREFLIGHT',
      inputToken,
      outputToken,
      amountUsd: params.amountUsd,
      quotedSlippageBps: params.quotedSlippageBps,
      hopsRequested: params.hopsRequested,
      hopDelaySeconds: params.hopDelaySeconds,
      conviction: {
        source: 'ACE_X402_REPLAY',
        pair: `${inputToken.symbol}/${outputToken.symbol}`,
        direction: inputToken.symbol === 'SOL' ? 'REBALANCE_USDC' : 'LONG_SOL',
        convictionScore: params.convictionScore,
        regime: params.convictionScore >= 65 ? 'TRENDING_UP' : 'HIGH_VOLATILITY_RISK',
        x402ReceiptId: requestId,
        x402CostUsdc: 0,
        toolName: 'serp_google_search',
        endpoint: ACE_SERP_MCP_ENDPOINT,
        creditsCharged: 0,
        requestId,
        billingTier: 'REPLAY_FIXTURE',
        rationale: 'Custom Judge Pre-Flight Intent submitted via Guardrail Control Deck.',
        timestampIso: nowIso
      },
      requestedAtIso: nowIso
    };
  }

  public async executeIntent(
    intent: TradeIntent,
    overrideOrOptions?: PortfolioSnapshot | ExecuteIntentOptions
  ): Promise<AuditLedgerEntry> {
    const opts: ExecuteIntentOptions =
      overrideOrOptions && 'totalValueUsd' in overrideOrOptions
        ? { overridePortfolio: overrideOrOptions }
        : ((overrideOrOptions as ExecuteIntentOptions | undefined) ?? {});

    // HARD INVARIANT: Emergency Kill Switch short-circuits BEFORE any RPC call, policy routing, or anchor signing!
    if (this.killSwitchEngaged) {
      const haltedVerdict: PolicyVerdict = {
        approved: false,
        failedGates: ['KILL_SWITCH_ACTIVE'],
        checks: [
          {
            gateId: 'KILL_SWITCH_ACTIVE',
            label: 'Emergency Operator Kill Switch',
            passed: false,
            source: 'REPLAY_FIXTURE',
            detail: 'HALTED: Operator kill switch short-circuited execution before RPC inspection or signing'
          }
        ],
        effectiveAllocationBps: 0,
        dailyDrawdownBps: 0,
        authorityDataSource: 'REPLAY_FIXTURE',
        authorityPolicyMode: 'REVOKED_AUTHORITY_REQUIRED',
        mathPrecision: 'BIGINT_MICRO_USDC'
      };
      const receipt = {
        sapVersion: 'SAP-v2.0' as const,
        sapProgramId: this.sapProgramId,
        agentPda: this.agentPda,
        intentId: intent.id,
        mode: this.mode,
        provenance: 'LOCAL_SIMULATION' as const,
        status: 'DENIED_BY_POLICY' as const,
        memoLog: `SAP_DENY|${intent.id}|gates=KILL_SWITCH_ACTIVE|src=LOCAL_SIMULATION|x402=${intent.conviction.x402ReceiptId}`,
        memoAnchorPayload: '',
        routeId: null,
        x402ReceiptId: intent.conviction.x402ReceiptId,
        onChainTxSignature: null,
        explorerUrl: null,
        timestampIso: intent.requestedAtIso
      };
      return this.ledger.append({
        timestampIso: intent.requestedAtIso,
        intentId: intent.id,
        status: 'DENIED_BY_POLICY',
        provenance: 'LOCAL_SIMULATION',
        summary: `HALTED ${intent.inputToken.symbol}->${intent.outputToken.symbol} (KILL_SWITCH_ACTIVE)`,
        verdict: haltedVerdict,
        route: null,
        receipt
      });
    }

    let liveInspection = opts.liveOutputMintInspection ?? null;
    if (!liveInspection && opts.liveRpcInspector) {
      liveInspection = await opts.liveRpcInspector(intent.outputToken.mint);
    }

    const activePortfolio = opts.overridePortfolio ?? this.portfolio;
    const verdict = evaluateTradePolicy(intent, activePortfolio, this.policy, {
      liveOutputMintInspection: liveInspection
    });

    // Machine-enforced provenance: LIVE_ONCHAIN requires real anchored tx; HYBRID_RPC requires live RPC/x402 success.
    const baseProvenance: DataProvenance =
      verdict.authorityDataSource === 'LIVE_RPC' || intent.conviction.source === 'ACE_X402_LIVE'
        ? 'HYBRID_RPC'
        : 'LOCAL_SIMULATION';

    if (!verdict.approved) {
      // HARD INVARIANT: Failed gates NEVER route funds and NEVER submit an on-chain transaction.
      const receipt = {
        sapVersion: 'SAP-v2.0' as const,
        sapProgramId: this.sapProgramId,
        agentPda: this.agentPda,
        intentId: intent.id,
        mode: this.mode,
        provenance: baseProvenance,
        status: 'DENIED_BY_POLICY' as const,
        memoLog: `SAP_DENY|${intent.id}|gates=${verdict.failedGates.join(',')}|src=${baseProvenance}|x402=${intent.conviction.x402ReceiptId}`,
        memoAnchorPayload: '',
        routeId: null,
        x402ReceiptId: intent.conviction.x402ReceiptId,
        onChainTxSignature: null,
        explorerUrl: null,
        timestampIso: intent.requestedAtIso
      };
      return this.ledger.append({
        timestampIso: intent.requestedAtIso,
        intentId: intent.id,
        status: 'DENIED_BY_POLICY',
        provenance: baseProvenance,
        summary: `BLOCKED ${intent.inputToken.symbol}->${intent.outputToken.symbol} (${verdict.failedGates.join(', ')})`,
        verdict,
        route: null,
        receipt
      });
    }

    const route = planMultiHopperRoute(intent);

    // Optional live Solana Devnet Memo anchor (only runs when 8/8 gates PASS and anchor hook is provided)
    let onChainTxSignature: string | null = null;
    let explorerUrl: string | null = null;
    let finalProvenance: DataProvenance = baseProvenance;

    if (opts.onChainAnchor) {
      const previewPayload = buildSolanaMemoAnchorPayload({
        index: this.ledger.getEntries().length,
        entryHash: intent.id.replace(/[^a-zA-Z0-9]/g, '').padEnd(16, '0'),
        routeId: route.routeId
      });
      const anchorRes = await opts.onChainAnchor(previewPayload);
      if (anchorRes.anchored && anchorRes.signature) {
        onChainTxSignature = anchorRes.signature;
        explorerUrl = anchorRes.explorerUrl;
        finalProvenance = 'LIVE_ONCHAIN';
      }
    }

    // Apply simulated portfolio settlement (input balance sufficiency enforced by G2_MAX_ALLOCATION)
    if (!opts.overridePortfolio) {
      if (intent.inputToken.symbol === 'USDC' && intent.outputToken.symbol === 'SOL') {
        this.portfolio.usdcBalance = Number((this.portfolio.usdcBalance - intent.amountUsd).toFixed(2));
        this.portfolio.solBalance = Number(
          (this.portfolio.solBalance + route.netOutputUsd / this.portfolio.solPriceUsd).toFixed(4)
        );
      } else if (intent.inputToken.symbol === 'SOL' && intent.outputToken.symbol === 'USDC') {
        const solSold = intent.amountUsd / this.portfolio.solPriceUsd;
        this.portfolio.solBalance = Number((this.portfolio.solBalance - solSold).toFixed(4));
        this.portfolio.usdcBalance = Number((this.portfolio.usdcBalance + route.netOutputUsd).toFixed(2));
      } else if (intent.inputToken.symbol === 'USDC') {
        this.portfolio.usdcBalance = Number((this.portfolio.usdcBalance - intent.amountUsd).toFixed(2));
      }
      this.portfolio.totalValueUsd = Number(
        (this.portfolio.usdcBalance + this.portfolio.solBalance * this.portfolio.solPriceUsd).toFixed(2)
      );
      this.portfolio.tradesExecutedLastHour += 1;
    }

    const receipt = {
      sapVersion: 'SAP-v2.0' as const,
      sapProgramId: this.sapProgramId,
      agentPda: this.agentPda,
      intentId: intent.id,
      mode: this.mode,
      provenance: finalProvenance,
      status: 'EXECUTED' as const,
      memoLog: `SAP_OK|${intent.id}|route=${route.routeId}|hops=${route.hops.length}|net=$${route.netOutputUsd.toFixed(4)}|rev25bps=$${route.protocolRevShareUsd.toFixed(4)}|src=${finalProvenance}|x402=${intent.conviction.x402ReceiptId}`,
      memoAnchorPayload: '',
      routeId: route.routeId,
      x402ReceiptId: intent.conviction.x402ReceiptId,
      onChainTxSignature,
      explorerUrl,
      timestampIso: intent.requestedAtIso
    };

    return this.ledger.append({
      timestampIso: intent.requestedAtIso,
      intentId: intent.id,
      status: 'EXECUTED',
      provenance: finalProvenance,
      summary: `EXECUTED $${intent.amountUsd.toFixed(2)} ${intent.inputToken.symbol}->${intent.outputToken.symbol} via ${route.hops.length}-hop MultiHopper T22 (1:1 vault, 25bps rev $${route.protocolRevShareUsd.toFixed(4)})`,
      verdict,
      route,
      receipt,
      onChainTxSignature,
      explorerUrl
    });
  }
}
