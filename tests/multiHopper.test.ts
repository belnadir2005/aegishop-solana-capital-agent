import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { AegisHopAgent } from '../src/engine/agentCore.js';
import {
  FLAT_FEE_LAMPORTS_PER_HOP,
  FLAT_FEE_LAMPORTS_PER_ROUTE,
  MULTIHOPPER_MAX_HOPS,
  planMultiHopperRoute
} from '../src/engine/multiHopper.js';
import {
  MULTIHOPPER_CORE_PROGRAM_ID,
  MULTIHOPPER_ORCHESTRATOR_PROGRAM_ID,
  MULTIHOPPER_TRANSFER_HOOK_PROGRAM_ID
} from '../src/engine/solanaAdapter.js';

describe('MultiHopper Token-2022 4-Stage Route Pre-Flight Planner (1..64 Hops)', () => {
  it('models the authentic 4-stage lifecycle, real Solana program IDs, 64-hop max, and 1:1 custody backing', () => {
    const agent = new AegisHopAgent();
    const intent = agent.buildScenarioIntent('BULL_MOMENTUM');
    const plan = planMultiHopperRoute(intent);

    expect(plan.maxAllowedHops).toBe(64);
    expect(MULTIHOPPER_MAX_HOPS).toBe(64);
    expect(plan.coreProgramId).toBe(MULTIHOPPER_CORE_PROGRAM_ID);
    expect(plan.orchestratorProgramId).toBe(MULTIHOPPER_ORCHESTRATOR_PROGRAM_ID);
    expect(plan.transferHookProgramId).toBe(MULTIHOPPER_TRANSFER_HOOK_PROGRAM_ID);
    expect(plan.collateralBacking).toBe('1:1');
    expect(plan.wrapperExtensions).toEqual(['PermanentDelegate', 'MetadataPointer', 'TransferHook']);
    expect(plan.stages.map((s) => s.stage)).toEqual([
      'VAULT_DEPOSIT',
      'WRAPPER_MINT_T22',
      'TIMELOCKED_HOPS',
      'WRAPPER_BURN_REDEEM'
    ]);
    expect(plan.protocolRevShareUsd).toBe(3); // exact 25 bps of $1200
  });

  it.each([1, 2, 5, 32, 64])(
    'enforces exact BigInt micro-USDC conservation, flat SOL lamport fee, and monotonic timelocks across %i hop(s)',
    (hopCount) => {
      const agent = new AegisHopAgent();
      const intent = agent.buildScenarioIntent('BULL_MOMENTUM');
      intent.amountUsd = 1500;
      intent.hopsRequested = hopCount;
      intent.hopDelaySeconds = 20;

      const plan = planMultiHopperRoute(intent);
      expect(plan.hops).toHaveLength(hopCount);
      expect(plan.prepaidHops).toBe(hopCount);
      expect(plan.totalInputUsd).toBe(1500);
      expect(plan.protocolRevShareUsd).toBe(3.75);
      expect(BigInt(plan.solFlatFeeLamports)).toBe(
        FLAT_FEE_LAMPORTS_PER_ROUTE + FLAT_FEE_LAMPORTS_PER_HOP * BigInt(hopCount)
      );

      // Exact BigInt micro-USDC conservation invariant
      const totalIn = BigInt(plan.totalInputMicro);
      const netOut = BigInt(plan.netOutputMicro);
      const protocolFee = BigInt(plan.protocolFeeMicro);
      const integratorFee = BigInt(plan.integratorFeeMicro);
      expect(netOut + protocolFee + integratorFee).toBe(totalIn);

      let prevTs = plan.baseTimestampUnix;
      for (let i = 0; i < plan.hops.length; i++) {
        const hop = plan.hops[i]!;
        expect(hop.hopIndex).toBe(i + 1);
        expect(hop.prepaidHopVerified).toBe(true);
        expect(hop.orchestratorProgramId).toBe(MULTIHOPPER_ORCHESTRATOR_PROGRAM_ID);
        expect(hop.transferHookProgramId).toBe(MULTIHOPPER_TRANSFER_HOOK_PROGRAM_ID);
        expect(hop.executeAtUnix).toBeGreaterThan(prevTs);
        prevTs = hop.executeAtUnix;

        expect(BigInt(hop.amountOutMicro) + BigInt(hop.protocolFeeMicro)).toBe(BigInt(hop.amountInMicro));
        if (i > 0) {
          expect(hop.amountInMicro).toBe(plan.hops[i - 1]!.amountOutMicro);
        }
      }
    }
  );

  it('property test (fast-check, 500 runs): exact BigInt value conservation holds across all 1..64 hops', () => {
    const agent = new AegisHopAgent();
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50_000_000 }),
        fc.integer({ min: 1, max: 64 }),
        fc.integer({ min: 1, max: 3600 }),
        (amountUsd, hopsRequested, hopDelaySeconds) => {
          const intent = agent.buildScenarioIntent('BULL_MOMENTUM');
          intent.amountUsd = amountUsd;
          intent.hopsRequested = hopsRequested;
          intent.hopDelaySeconds = hopDelaySeconds;

          const plan = planMultiHopperRoute(intent);
          const conserved =
            BigInt(plan.netOutputMicro) + BigInt(plan.protocolFeeMicro) + BigInt(plan.integratorFeeMicro);
          expect(conserved).toBe(BigInt(plan.totalInputMicro));

          for (let i = 1; i < plan.hops.length; i++) {
            expect(plan.hops[i]!.executeAtUnix).toBeGreaterThan(plan.hops[i - 1]!.executeAtUnix);
          }
        }
      ),
      { numRuns: 500 }
    );
  });

  it('rejects hop counts at 0 and 65, plus invalid amounts, slippage, and delays', () => {
    const agent = new AegisHopAgent();

    const zeroAmt = agent.buildScenarioIntent('BULL_MOMENTUM');
    zeroAmt.amountUsd = 0;
    expect(() => planMultiHopperRoute(zeroAmt)).toThrow();

    const negSlip = agent.buildScenarioIntent('BULL_MOMENTUM');
    negSlip.quotedSlippageBps = -5;
    expect(() => planMultiHopperRoute(negSlip)).toThrow();

    const maxSlip = agent.buildScenarioIntent('BULL_MOMENTUM');
    maxSlip.quotedSlippageBps = 10_000;
    expect(() => planMultiHopperRoute(maxSlip)).toThrow();

    const zeroHops = agent.buildScenarioIntent('BULL_MOMENTUM');
    zeroHops.hopsRequested = 0;
    expect(() => planMultiHopperRoute(zeroHops)).toThrow();

    const over64Hops = agent.buildScenarioIntent('BULL_MOMENTUM');
    over64Hops.hopsRequested = 65;
    expect(() => planMultiHopperRoute(over64Hops)).toThrow(/1 to 64/);

    const zeroDelay = agent.buildScenarioIntent('BULL_MOMENTUM');
    zeroDelay.hopDelaySeconds = 0;
    expect(() => planMultiHopperRoute(zeroDelay)).toThrow();

    const hugeDelay = agent.buildScenarioIntent('BULL_MOMENTUM');
    hugeDelay.hopDelaySeconds = 3601;
    expect(() => planMultiHopperRoute(hugeDelay)).toThrow();
  });
});
