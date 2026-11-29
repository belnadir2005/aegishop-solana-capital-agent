export type ExecutionMode = 'SIMULATED' | 'DEVNET_ANCHOR' | 'LIVE_GATED';

export type DataProvenance = 'LIVE_ONCHAIN' | 'LIVE_RPC' | 'HYBRID_RPC' | 'LOCAL_SIMULATION' | 'REPLAY_FIXTURE';

export type GateDataSource = 'LIVE_RPC' | 'REPLAY_FIXTURE';

export type AuthorityPolicyMode = 'REGULATED_ISSUER_VERIFIED' | 'REVOKED_AUTHORITY_REQUIRED';

export type AceBillingTier = 'PAID_CREDITS' | 'FREE_REFERENCE_NON_QUALIFYING' | 'REPLAY_FIXTURE';

export interface RegulatedIssuerPin {
  mint: string;
  symbol: string;
  issuer: string;
  mintAuthority: string;
  freezeAuthority: string;
  decimals: number;
  policyMode: 'REGULATED_ISSUER_VERIFIED';
}

export interface TokenSafetyMeta {
  symbol: string;
  mint: string;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  isToken2022: boolean;
  liquidityUsd: number;
  provenance?: GateDataSource;
  mintAuthority?: string | null;
  freezeAuthority?: string | null;
  decimals?: number;
  supply?: string;
}

export interface MintInspectionResult {
  mint: string;
  found: boolean;
  provenance: 'LIVE_RPC' | 'RPC_ERROR';
  rpcEndpoint: string;
  owner: string | null;
  isToken2022: boolean;
  mintAuthority: string | null;
  freezeAuthority: string | null;
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  decimals: number | null;
  supply: string | null;
  latencyMs: number;
  note: string;
}

export interface SignatureVerificationResult {
  signature: string;
  found: boolean;
  confirmed: boolean;
  confirmationStatus: 'processed' | 'confirmed' | 'finalized' | null;
  slot: number | null;
  err: unknown;
  rpcEndpoint: string;
  explorerUrl: string;
  provenance: 'LIVE_RPC' | 'RPC_ERROR';
  latencyMs: number;
  note: string;
}

export interface ProgramAccountStatus {
  label: string;
  programId: string;
  exists: boolean;
  executable: boolean;
  owner: string | null;
  lamports: number | null;
  explorerUrl: string;
}

export interface ProgramVerificationSummary {
  rpcEndpoint: string;
  cluster: 'mainnet-beta' | 'devnet' | 'custom';
  provenance: 'LIVE_RPC' | 'RPC_ERROR';
  latencyMs: number;
  programs: ProgramAccountStatus[];
  note: string;
}

export interface PortfolioSnapshot {
  totalValueUsd: number;
  usdcBalance: number;
  solBalance: number;
  solPriceUsd: number;
  dailyStartValueUsd: number;
  realizedPnlTodayUsd: number;
  tradesExecutedLastHour: number;
}

export interface X402PaymentChallenge {
  scheme: 'exact' | 'upto' | string;
  network: string;
  payTo: string;
  asset: string;
  maxAmountRequired: string;
  resource?: string;
  description?: string;
}

export interface X402ProbeResult {
  endpointUrl: string;
  httpStatus: number | null;
  paymentRequired: boolean;
  challenge: X402PaymentChallenge | null;
  livePaidReceiptId: string | null;
  spendCapBlocked?: boolean;
  provenance: 'LIVE_X402' | 'REPLAY_FIXTURE';
  latencyMs: number;
  note: string;
}

export interface AceUsageRecord {
  requestId: string;
  toolName: string;
  endpoint: string;
  creditsCharged: number;
  billingTier: AceBillingTier;
  timestampIso: string;
  querySummary?: string;
}

export interface AceConvictionSignal {
  source: 'ACE_X402_LIVE' | 'ACE_X402_REPLAY';
  pair: string;
  direction: 'LONG_SOL' | 'REBALANCE_USDC' | 'HOLD';
  convictionScore: number; // 0..100
  regime: 'TRENDING_UP' | 'RANGE_BOUND' | 'HIGH_VOLATILITY_RISK';
  x402ReceiptId: string;
  x402CostUsdc: number;
  toolName: string;
  endpoint: string;
  creditsCharged: number;
  requestId: string;
  billingTier: AceBillingTier;
  rationale: string;
  timestampIso: string;
  challenge?: X402PaymentChallenge | null;
}

export interface TradeIntent {
  id: string;
  action: 'SWAP_AND_ROUTE' | 'TREASURY_REBALANCE' | 'CUSTOM_PREFLIGHT';
  inputToken: TokenSafetyMeta;
  outputToken: TokenSafetyMeta;
  amountUsd: number;
  quotedSlippageBps: number;
  hopsRequested: number;
  hopDelaySeconds?: number;
  providerId?: string;
  conviction: AceConvictionSignal;
  requestedAtIso: string;
}

export interface RiskPolicyConfig {
  maxAllocationBps: number;      // e.g. 2000 = 20% of portfolio per trade
  maxSlippageBps: number;        // e.g. 75 = 0.75%
  maxDailyDrawdownBps: number;   // e.g. 500 = 5%
  minConvictionScore: number;    // e.g. 65 / 100
  minLiquidityUsd: number;       // e.g. 250000
  maxTradesPerHour: number;      // e.g. 6
  requireRevokedAuthorities: boolean;
  allowedMints: string[];
}

export interface GateCheckResult {
  gateId: string;
  label: string;
  passed: boolean;
  detail: string;
  source: GateDataSource;
  policyMode?: AuthorityPolicyMode;
}

export interface PolicyVerdict {
  approved: boolean;
  failedGates: string[];
  checks: GateCheckResult[];
  effectiveAllocationBps: number;
  dailyDrawdownBps: number;
  authorityDataSource: GateDataSource;
  authorityPolicyMode: AuthorityPolicyMode;
  mathPrecision: 'BIGINT_MICRO_USDC';
}

export type MultiHopLifecycleStage =
  | 'VAULT_DEPOSIT'
  | 'WRAPPER_MINT_T22'
  | 'TIMELOCKED_HOPS'
  | 'WRAPPER_BURN_REDEEM';

export interface MultiHopLifecycleStep {
  stage: MultiHopLifecycleStage;
  programId: string;
  programLabel: string;
  description: string;
  extensions?: readonly string[];
  collateralRatio?: '1:1';
}

export interface TimelockedHop {
  hopIndex: number;
  orchestratorProgramId: string;
  transferHookProgramId: string;
  intermediateAccount: string;
  executeAtUnix: number;
  delaySeconds: number;
  prepaidHopVerified: boolean;
  keeperShareBps: number;
  amountInMicro: string;
  protocolFeeMicro: string;
  amountOutMicro: string;
  amountInUsd: number;
  feeUsd: number;
  amountOutUsd: number;
}

export interface MultiHopRoutePlan {
  routeId: string;
  providerId: string;
  coreProgramId: string;
  orchestratorProgramId: string;
  transferHookProgramId: string;
  wrapperExtensions: readonly ['PermanentDelegate', 'MetadataPointer', 'TransferHook'];
  collateralBacking: '1:1';
  inputSymbol: string;
  outputSymbol: string;
  maxAllowedHops: 64;
  prepaidHops: number;
  baseTimestampUnix: number;
  totalInputMicro: string;
  protocolFeeMicro: string;
  integratorFeeMicro: string;
  netOutputMicro: string;
  solFlatFeeLamports: string;
  totalInputUsd: number;
  totalFeesUsd: number;
  netOutputUsd: number;
  protocolRevShareUsd: number; // 0.25% (25 bps) integrator FeeSchedule share
  stages: MultiHopLifecycleStep[];
  hops: TimelockedHop[];
}

export interface DecodedRouteConfigHop {
  hopIndex: number;
  recipient: string;
  executeAtUnix: number;
  executeAtIso: string;
}

export interface DecodedRouteConfig {
  accountAddress: string | null;
  discriminatorHex: string;
  routeIdHex: string;
  creator: string;
  originalMint: string;
  routeTokenMint: string;
  mintAuthority: string;
  sourceOwner: string | null;
  hops: DecodedRouteConfigHop[];
  hopAmountRaw: string;
  isFinalized: boolean;
  createdAtUnix: number;
  createdAtIso: string;
  prepaidHops: number;
  providerIdHex: string | null;
  referenceIdHex: string | null;
  invariantsOk: boolean;
  invariantNotes: string[];
  provenance: 'LIVE_RPC' | 'FIXTURE';
}

export interface SapExecutionReceipt {
  sapVersion: 'SAP-v2.0';
  sapProgramId: string;
  agentPda: string;
  intentId: string;
  mode: ExecutionMode;
  provenance: DataProvenance;
  status: 'EXECUTED' | 'DENIED_BY_POLICY';
  memoLog: string;
  memoAnchorPayload: string;
  routeId: string | null;
  x402ReceiptId: string;
  onChainTxSignature: string | null;
  explorerUrl: string | null;
  timestampIso: string;
}

export interface AuditLedgerEntry {
  index: number;
  timestampIso: string;
  intentId: string;
  status: 'EXECUTED' | 'DENIED_BY_POLICY';
  provenance: DataProvenance;
  summary: string;
  prevHash: string;
  entryHash: string;
  memoAnchorPayload: string;
  onChainTxSignature: string | null;
  explorerUrl: string | null;
  verdict: PolicyVerdict;
  route: MultiHopRoutePlan | null;
  receipt: SapExecutionReceipt;
}
