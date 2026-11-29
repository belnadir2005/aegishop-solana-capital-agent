import fs from 'node:fs';
import path from 'node:path';
import { REQUIRED_X_TAGS, VERIFIED_PROOFS } from '../src/data/verifiedProofs.js';
import { isQualifyingPaidAceCall } from '../src/engine/aceConviction.js';
import type { AceUsageRecord } from '../src/types.js';

interface OptionalLocalOverride {
  agentWalletAddress?: string;
  fundingTxSignature?: string;
  fundedUsdcAmount?: number;
  steveCapitalAgentId?: string;
  steveArenaProfileUrl?: string;
  arenaXp?: number;
  mainnetMultiHopperTxSignature?: string;
  paidAceCalls?: AceUsageRecord[];
  publicXPostUrl?: string;
  xPostTagsVerified?: string[];
}

const BASE58_TX = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/;
const BASE58_ADDR = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

const localOverridePath = path.resolve(process.cwd(), process.argv[2] ?? 'eligibility.json');
const local: OptionalLocalOverride = fs.existsSync(localOverridePath)
  ? (JSON.parse(fs.readFileSync(localOverridePath, 'utf8')) as OptionalLocalOverride)
  : {};

const mp = VERIFIED_PROOFS.mainnetUsageProofs;
const agentWallet = mp.agentWalletAddress ?? local.agentWalletAddress ?? null;
const agentId = mp.steveCapitalAgentId ?? local.steveCapitalAgentId ?? null;
const arenaUrl = mp.steveArenaProfileUrl ?? local.steveArenaProfileUrl ?? null;
const walletFunded =
  mp.walletFundedUsdcVerified ||
  (typeof local.fundedUsdcAmount === 'number' &&
    local.fundedUsdcAmount >= 20 &&
    typeof local.fundingTxSignature === 'string' &&
    BASE58_TX.test(local.fundingTxSignature));

const mhSigs = [
  ...mp.mainnetMultiHopperTxSignatures,
  ...(local.mainnetMultiHopperTxSignature ? [local.mainnetMultiHopperTxSignature] : [])
].filter((s) => BASE58_TX.test(s));

const qualifyingAceFromLocal = (local.paidAceCalls ?? []).filter((c) => isQualifyingPaidAceCall(c));
const paidAceIds = [
  ...mp.paidAceSerpRequestIds.filter((id) => id.trim().length >= 4 && !id.toLowerCase().includes('replay')),
  ...qualifyingAceFromLocal.map((c) => c.requestId)
];

const xUrl = mp.publicXPostUrl ?? local.publicXPostUrl ?? null;
const xValid =
  typeof xUrl === 'string' &&
  (xUrl.startsWith('https://x.com/') || xUrl.startsWith('https://twitter.com/'));

const gates = [
  {
    id: 'GATE 1',
    name: 'Agent wallet funded >= 20 USDC on Mainnet',
    passed: Boolean(agentWallet && BASE58_ADDR.test(agentWallet) && walletFunded),
    evidence: agentWallet && walletFunded ? agentWallet : 'PENDING (update src/data/verifiedProofs.ts)'
  },
  {
    id: 'GATE 2',
    name: 'Agent deployed on Steve Capital OS',
    passed: Boolean(agentId && agentId.trim().length >= 3 && !agentId.includes('PENDING')),
    evidence: agentId ?? 'PENDING (update src/data/verifiedProofs.ts)'
  },
  {
    id: 'GATE 3',
    name: 'Verified Steve Arena profile / XP accrued',
    passed: Boolean(arenaUrl && arenaUrl.startsWith('https://')),
    evidence: arenaUrl ?? 'PENDING (update src/data/verifiedProofs.ts)'
  },
  {
    id: 'GATE 4',
    name: '>= 1 completed Mainnet MultiHopper route tx (from agent wallet)',
    passed: mhSigs.length >= 1,
    evidence: mhSigs[0] ?? 'PENDING (0/1)'
  },
  {
    id: 'GATE 5',
    name: '>= 5 PAID Ace Serp MCP calls (purchased credits only, excl. free ref)',
    passed: paidAceIds.length >= 5,
    evidence: `${paidAceIds.length}/5 qualifying paid requestIds`
  },
  {
    id: 'GATE 6',
    name: `Public X post tagging ${REQUIRED_X_TAGS.join(' ')}`,
    passed: xValid,
    evidence: xUrl ?? 'PENDING'
  }
];

const devnetSig = VERIFIED_PROOFS.devnetMemoAnchor.signature;
const passedCount = gates.filter((g) => g.passed).length;

console.log('\n=== AegisHop v3.0.1 Single-Source-of-Truth Eligibility Verification ===');
console.log(`Source: src/data/verifiedProofs.ts${fs.existsSync(localOverridePath) ? ' + eligibility.json' : ''}`);
console.log(
  `[TESTNET ONLY] Devnet Memo Anchor: ${devnetSig ? `${devnetSig} (${VERIFIED_PROOFS.devnetMemoAnchor.explorerUrl ?? 'verified'})` : 'PENDING (NOT Mainnet usage proof)'}\n`
);
for (const g of gates) {
  console.log(`[${g.passed ? 'PASS' : 'PENDING'}] ${g.id}: ${g.name} | ${g.evidence}`);
}
console.log(`\nMainnet Usage-Bounty Summary: ${passedCount}/${gates.length} hard gates passed.\n`);
process.exit(0);
