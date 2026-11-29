import { AegisHopAgent, preflightRoute } from '../src/engine/agentCore.js';
import { SOL_MINT, USDC_MINT } from '../src/engine/policyEngine.js';
import { inspectMintAuthorities } from '../src/engine/solanaAdapter.js';

/**
 * Runnable example showing how an external Solana capital agent imports AegisHop's
 * zero-dependency preflightRoute() guardrail before executing a MultiHopper Token-2022 route.
 */
async function runExternalAgentExample() {
  const guard = new AegisHopAgent();
  const liveUsdc = await inspectMintAuthorities(USDC_MINT);

  const intent = guard.buildCustomIntent({
    outputMint: USDC_MINT,
    amountUsd: 1000,
    hopsRequested: 12,
    hopDelaySeconds: 30,
    quotedSlippageBps: 25,
    convictionScore: 84,
    liveInspection: liveUsdc.provenance === 'LIVE_RPC' ? liveUsdc : null
  });

  const result = preflightRoute({
    intent,
    portfolio: guard.portfolio,
    policy: guard.policy,
    liveOutputMintInspection: liveUsdc.provenance === 'LIVE_RPC' ? liveUsdc : null
  });

  console.log('=== External Agent Pre-Flight Guardrail Check ===');
  console.log('Approved:         ', result.verdict.approved);
  console.log('Provenance:       ', result.provenance);
  console.log('Authority Mode:   ', result.verdict.authorityPolicyMode);
  console.log('Hops Planned:     ', result.route?.hops.length ?? 0, '/ 64 max');
  console.log('Integrator 25bps: ', result.route ? `$${result.route.protocolRevShareUsd.toFixed(4)}` : 'N/A');

  // Demonstrate fail-closed on 65 hops (> protocol max of 64)
  const overMaxIntent = guard.buildCustomIntent({
    outputMint: SOL_MINT,
    amountUsd: 500,
    hopsRequested: 65,
    hopDelaySeconds: 15,
    quotedSlippageBps: 20,
    convictionScore: 90
  });
  const blocked = preflightRoute({ intent: overMaxIntent, portfolio: guard.portfolio });
  console.log('65-Hop Check:     ', blocked.verdict.approved ? 'UNEXPECTED PASS' : `BLOCKED (${blocked.verdict.failedGates.join(', ')})`);
}

runExternalAgentExample().catch((err) => {
  console.error(err);
  process.exit(1);
});
