import fs from 'node:fs';
import path from 'node:path';
import { AegisHopAgent, createInitialPortfolio } from '../src/engine/agentCore.js';
import {
  decodeRouteConfigAccount,
  ROUTE_CONFIG_DISCRIMINATOR_HEX
} from '../src/engine/onchain/routeConfigDecoder.js';
import { DEFAULT_POLICY, evaluateTradePolicy } from '../src/engine/policyEngine.js';
import {
  DEFAULT_MAINNET_RPC,
  inspectMintAuthorities,
  MULTIHOPPER_CORE_PROGRAM_ID
} from '../src/engine/solanaAdapter.js';

/**
 * Read-only proof script: fetches 3 real Mainnet-Beta MultiHopper v2 RouteConfig accounts,
 * decodes their binary Borsh layout live, inspects their real originalMint authorities live,
 * evaluates all 8 BigInt guardrail gates, and writes timestamped output to evidence/preflight-real-routes.txt.
 */
async function main() {
  const rpcUrl = process.env.SOLANA_MAINNET_RPC_URL ?? DEFAULT_MAINNET_RPC;
  const discBase64 = Buffer.from(ROUTE_CONFIG_DISCRIMINATOR_HEX, 'hex').toString('base64');

  const res = await fetch(rpcUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getProgramAccounts',
      params: [
        MULTIHOPPER_CORE_PROGRAM_ID,
        {
          encoding: 'base64',
          filters: [{ memcmp: { offset: 0, bytes: discBase64, encoding: 'base64' } }]
        }
      ]
    })
  });
  const json = (await res.json()) as {
    result?: Array<{ pubkey: string; account: { data: [string, string]; space: number } }>;
  };

  // Select 3 real v2 RouteConfig accounts (skipping legacy pre-source_owner layouts)
  const candidates = (json.result ?? []).filter((a) => a.account.space >= 2817);
  const v2Decoded: Array<{ pubkey: string; decoded: ReturnType<typeof decodeRouteConfigAccount> }> = [];
  for (const acc of candidates) {
    try {
      const decoded = decodeRouteConfigAccount(acc.account.data[0], {
        accountAddress: acc.pubkey,
        provenance: 'LIVE_RPC'
      });
      v2Decoded.push({ pubkey: acc.pubkey, decoded });
      if (v2Decoded.length === 3) break;
    } catch {
      // skip legacy schema account
    }
  }

  const agent = new AegisHopAgent();
  const portfolio = createInitialPortfolio();
  const lines: string[] = [
    `=== AegisHop Read-Only Guardrail Evaluation on ${v2Decoded.length} Real Mainnet-Beta RouteConfig Accounts ===`,
    `Timestamp: ${new Date().toISOString()}`,
    `RPC: ${rpcUrl}`,
    `Program: ${MULTIHOPPER_CORE_PROGRAM_ID}\n`
  ];

  for (const { pubkey, decoded } of v2Decoded) {
    const mintCheck = await inspectMintAuthorities(decoded.originalMint, rpcUrl);
    const intent = agent.buildCustomIntent({
      outputMint: decoded.originalMint,
      amountUsd: 1000,
      hopsRequested: Math.max(1, Math.min(64, decoded.hops.length)),
      hopDelaySeconds: 60,
      quotedSlippageBps: 25,
      convictionScore: 82,
      liveInspection: mintCheck
    });
    const verdict = evaluateTradePolicy(intent, portfolio, DEFAULT_POLICY, {
      liveOutputMintInspection: mintCheck
    });
    lines.push(
      `Account: ${pubkey} (https://explorer.solana.com/address/${pubkey})`,
      `  Decoded: originalMint=${decoded.originalMint} | hops=${decoded.hops.length} | prepaid=${decoded.prepaidHops} | hopAmountRaw=${decoded.hopAmountRaw} | invariantsOk=${decoded.invariantsOk}`,
      `  LiveMint: ${mintCheck.note}`,
      `  Verdict:  ${verdict.approved ? 'PASS (8/8)' : `FAIL (${verdict.failedGates.join(', ')})`} | authorityMode=${verdict.authorityPolicyMode} | source=${verdict.authorityDataSource}\n`
    );
  }

  const outText = lines.join('\n');
  const outPath = path.resolve(process.cwd(), 'evidence', 'preflight-real-routes.txt');
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, `${outText}\n`, 'utf8');
  console.log(outText);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
