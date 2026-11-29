export interface DevnetMemoAnchorProof {
  signature: string | null;
  slot: number | null;
  explorerUrl: string | null;
  memoPayload: string | null;
}

export interface MainnetUsageProofs {
  steveCapitalAgentId: string | null;
  agentWalletAddress: string | null;
  walletFundedUsdcVerified: boolean;
  steveArenaProfileUrl: string | null;
  mainnetMultiHopperTxSignatures: string[];
  /** Must contain >= 5 qualifying PAID Ace Serp MCP request IDs (purchased credits only; free reference tools excluded). */
  paidAceSerpRequestIds: string[];
  /** Must tag @OOBEonSol, @SteveCapitalOS, @Multihopper, and @acedatacloud. */
  publicXPostUrl: string | null;
  demoVideoUrl: string | null;
}

export interface VerifiedProofsConfig {
  /** Devnet Testnet Audit Anchor — explicitly NOT Mainnet usage-bounty proof. */
  devnetMemoAnchor: DevnetMemoAnchorProof;
  /** 6-Gate Mainnet Usage-Bounty Proofs — update ONLY with real, verified mainnet hashes/links. */
  mainnetUsageProofs: MainnetUsageProofs;
}

export const REQUIRED_X_TAGS = [
  '@OOBEonSol',
  '@SteveCapitalOS',
  '@Multihopper',
  '@acedatacloud'
] as const;

/**
 * Single Source of Truth for all live Devnet & Mainnet proof artifacts.
 * Both the Browser UI Proof Registry (`src/ui/main.ts`) and `scripts/check-eligibility.ts`
 * read directly from this object. Never fabricate signatures, wallet addresses, or URLs.
 */
export const VERIFIED_PROOFS: VerifiedProofsConfig = {
  devnetMemoAnchor: {
    signature: null,
    slot: null,
    explorerUrl: null,
    memoPayload: null
  },
  mainnetUsageProofs: {
    steveCapitalAgentId: null,
    agentWalletAddress: null,
    walletFundedUsdcVerified: false,
    steveArenaProfileUrl: null,
    mainnetMultiHopperTxSignatures: [],
    paidAceSerpRequestIds: [],
    publicXPostUrl: null,
    demoVideoUrl: null
  }
};
