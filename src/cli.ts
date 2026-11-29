import { generateKeyPairSync } from 'node:crypto';
import { AegisHopAgent } from './engine/agentCore.js';
import {
  encodeBase58,
  fetchAndDecodeRouteConfig,
  LIVE_MAINNET_ROUTE_CONFIG_SAMPLE
} from './engine/onchain/routeConfigDecoder.js';
import { DEFAULT_POLICY, evaluateTradePolicy, USDC_MINT } from './engine/policyEngine.js';
import {
  DEFAULT_DEVNET_RPC,
  DEFAULT_MAINNET_RPC,
  inspectMintAuthorities,
  probeSolanaRpc,
  verifyOnChainSignature,
  verifyProgramAccounts
} from './engine/solanaAdapter.js';

async function runGenDevnetKeypair(): Promise<void> {
  let pubkeyBase58: string;
  let secretBytes: number[];

  try {
    const optionalPkg = '@solana/web3.js';
    const web3 = (await import(/* @vite-ignore */ optionalPkg)) as {
      Keypair: { generate(): Promise<{ publicKey: { toBase58(): string }; secretKey: Uint8Array }> };
    };
    const kp = await web3.Keypair.generate();
    pubkeyBase58 = kp.publicKey.toBase58();
    secretBytes = Array.from(kp.secretKey);
  } catch {
    // Graceful zero-dep fallback via Node Ed25519
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const pubDer = publicKey.export({ format: 'der', type: 'spki' });
    const privDer = privateKey.export({ format: 'der', type: 'pkcs8' });
    const pubRaw = new Uint8Array(pubDer.subarray(pubDer.length - 32));
    const privRaw = new Uint8Array(privDer.subarray(privDer.length - 32));
    pubkeyBase58 = encodeBase58(pubRaw);
    secretBytes = [...Array.from(privRaw), ...Array.from(pubRaw)];
  }

  const secretJson = JSON.stringify(secretBytes);
  console.log('\n=== Ephemeral Solana Devnet Keypair (STDOUT ONLY — NEVER SAVED TO DISK) ===');
  console.log(`Public Key (paste into https://faucet.solana.com):\n  ${pubkeyBase58}\n`);
  console.log('PowerShell (after funding at https://faucet.solana.com):');
  console.log(`  $env:SOLANA_DEVNET_KEYPAIR_JSON='${secretJson}'; npm run demo:devnet\n`);
  console.log('Bash/zsh (after funding at https://faucet.solana.com):');
  console.log(`  SOLANA_DEVNET_KEYPAIR_JSON='${secretJson}' npm run demo:devnet\n`);
}

async function main() {
  const cmd = process.argv[2] ?? 'demo';
  const anchorDevnet = process.argv.includes('--devnet-anchor');
  const devnetRpc = process.env.SOLANA_RPC_URL ?? DEFAULT_DEVNET_RPC;
  const mainnetRpc = process.env.SOLANA_MAINNET_RPC_URL ?? DEFAULT_MAINNET_RPC;

  if (cmd === 'gen-devnet-keypair') {
    await runGenDevnetKeypair();
    return;
  }

  if (cmd === 'verify-anchor') {
    const sig = process.argv[3];
    if (!sig) {
      console.error('Usage: tsx src/cli.ts verify-anchor <txSignature> [rpcUrl]');
      process.exit(1);
    }
    const targetRpc = process.argv[4] ?? devnetRpc;
    const res = await verifyOnChainSignature(sig, targetRpc);
    console.log(JSON.stringify(res, null, 2));
    process.exit(res.confirmed ? 0 : 1);
  }

  const agent = new AegisHopAgent({ mode: anchorDevnet ? 'DEVNET_ANCHOR' : 'SIMULATED' });

  console.log('\n=== AegisHop v3 — Protocol-Accurate Solana Capital Guardrail & MultiHopper Pre-Flight Engine ===');
  const devnet = await probeSolanaRpc(devnetRpc);
  console.log(`[Solana Devnet RPC]  ${devnet.note} (${devnet.latencyMs}ms)`);

  const programs = await verifyProgramAccounts(mainnetRpc);
  console.log(`[Protocol Programs]  ${programs.note} (${programs.latencyMs}ms)`);
  for (const p of programs.programs) {
    console.log(
      `   - ${p.label.padEnd(26)} ${p.programId} | exists=${p.exists} executable=${p.executable}`
    );
  }

  // Live Mainnet-Beta Circle USDC mint authority check + G5 REGULATED_ISSUER_VERIFIED proof
  const liveUsdc = await inspectMintAuthorities(USDC_MINT, mainnetRpc);
  const rebalanceProbe = agent.buildScenarioIntent('TREASURY_REBALANCE');
  const usdcVerdict = evaluateTradePolicy(rebalanceProbe, agent.portfolio, DEFAULT_POLICY, {
    liveOutputMintInspection: liveUsdc
  });
  const g5 = usdcVerdict.checks.find((c) => c.gateId === 'G5_RUG_AUTHORITY_SHIELD');
  console.log(`[Live Mainnet USDC]  ${liveUsdc.note}`);
  console.log(`[G5 Live Verdict]    passed=${g5?.passed} | mode=${g5?.policyMode} | ${g5?.detail}`);

  // Live Mainnet-Beta binary RouteConfig account decode
  const routeDecode = await fetchAndDecodeRouteConfig(LIVE_MAINNET_ROUTE_CONFIG_SAMPLE, mainnetRpc);
  if (routeDecode.ok && routeDecode.decoded) {
    console.log(
      `[Live RouteConfig]   ${routeDecode.decoded.accountAddress} -> ${routeDecode.decoded.hops.length} hops, prepaid=${routeDecode.decoded.prepaidHops}, originalMint=${routeDecode.decoded.originalMint}, amountRaw=${routeDecode.decoded.hopAmountRaw}, invariantsOk=${routeDecode.decoded.invariantsOk} (${routeDecode.latencyMs}ms)`
    );
  } else {
    console.log(`[Live RouteConfig]   ${routeDecode.note}`);
  }

  console.log(`[SAP v2 Program ID]  ${agent.sapProgramId}`);
  console.log(`[SAP v2 Agent PDA]   ${agent.agentPda}\n`);

  if (cmd === 'demo') {
    const devnetModule = anchorDevnet ? await import('./engine/onchain/devnetMemoAnchor.js') : null;
    const scenarios = ['BULL_MOMENTUM', 'RUG_INJECTION', 'SLIPPAGE_ATTACK', 'TREASURY_REBALANCE', 'NAN_POISON'] as const;
    let lastAnchorNote: string | null = null;

    for (const s of scenarios) {
      const intent = agent.buildScenarioIntent(s);
      const entry = await agent.executeIntent(intent, {
        liveOutputMintInspection: s === 'TREASURY_REBALANCE' && liveUsdc.provenance === 'LIVE_RPC' ? liveUsdc : undefined,
        onChainAnchor:
          devnetModule && s === 'BULL_MOMENTUM'
            ? async (payload) => {
                const r = await devnetModule.anchorMemoOnDevnet(payload);
                lastAnchorNote = r.note;
                return r;
              }
            : undefined
      });
      const badge = entry.status === 'EXECUTED' ? 'PASS/EXEC' : 'BLOCKED  ';
      console.log(`[#${entry.index}] ${badge} [${entry.provenance}] | ${entry.summary}`);
      console.log(`     Memo:   ${entry.receipt.memoLog}`);
      console.log(`     Anchor: ${entry.memoAnchorPayload}`);
      if (entry.onChainTxSignature && entry.explorerUrl) {
        console.log(`     TxSig:  ${entry.onChainTxSignature}`);
        console.log(`     Link:   ${entry.explorerUrl}`);
      }
      console.log(`     Hash:   ${entry.entryHash.slice(0, 24)}...`);
    }

    if (anchorDevnet && lastAnchorNote) {
      console.log(`\n[Devnet Anchor Status] ${lastAnchorNote}`);
    }

    const integrity = await agent.ledger.verifyIntegrity();
    console.log(`\n[SHA-256 Chain Verification] valid=${integrity.valid} | entries=${integrity.count}`);
    console.log(
      `[Final Simulated Portfolio]  Total=$${agent.portfolio.totalValueUsd.toFixed(2)} | USDC=$${agent.portfolio.usdcBalance.toFixed(2)} | SOL=${agent.portfolio.solBalance.toFixed(4)}\n`
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
