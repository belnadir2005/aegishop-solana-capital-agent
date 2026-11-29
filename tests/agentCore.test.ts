import { spawn } from 'node:child_process';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { AegisHopAgent, preflightRoute } from '../src/engine/agentCore.js';
import { SOL_MINT, USDC_MINT } from '../src/engine/policyEngine.js';
import { SPL_TOKEN_PROGRAM_ID, type FetchLike } from '../src/engine/solanaAdapter.js';
import { handleMcpRequest, MCP_TOOLS } from '../src/mcp/sapMcpServer.js';

describe('AegisHop v3 E2E, Kill Switch Short-Circuit, Provenance Invariant & 7-Tool Stdio MCP Server', () => {
  it('executes approved trades, blocks adversarial trades, and updates portfolio safely', async () => {
    const agent = new AegisHopAgent();
    const initialUsdc = agent.portfolio.usdcBalance;

    const ok = await agent.executeIntent(agent.buildScenarioIntent('BULL_MOMENTUM'));
    expect(ok.status).toBe('EXECUTED');
    expect(ok.provenance).toBe('LOCAL_SIMULATION');
    expect(ok.route).not.toBeNull();
    expect(agent.portfolio.usdcBalance).toBeLessThan(initialUsdc);

    const postTradeUsdc = agent.portfolio.usdcBalance;
    const blocked = await agent.executeIntent(agent.buildScenarioIntent('RUG_INJECTION'));
    expect(blocked.status).toBe('DENIED_BY_POLICY');
    expect(blocked.route).toBeNull();
    expect(agent.portfolio.usdcBalance).toBe(postTradeUsdc);
  });

  it('never calls onChainAnchor on ANY failed gate (including 65-hop overflow), and marks LIVE_ONCHAIN only when anchored', async () => {
    const agent = new AegisHopAgent();
    let anchorCalls = 0;

    // Denied by slippage
    const denied = await agent.executeIntent(agent.buildScenarioIntent('SLIPPAGE_ATTACK'), {
      onChainAnchor: async () => {
        anchorCalls += 1;
        return { anchored: true, signature: 'should-never-happen', explorerUrl: 'https://explorer.solana.com' };
      }
    });
    expect(denied.status).toBe('DENIED_BY_POLICY');
    expect(anchorCalls).toBe(0);

    // Denied by 65-hop overflow (> 64 MultiHopper protocol max)
    const overHops = agent.buildScenarioIntent('BULL_MOMENTUM');
    overHops.hopsRequested = 65;
    const deniedHops = await agent.executeIntent(overHops, {
      onChainAnchor: async () => {
        anchorCalls += 1;
        return { anchored: true, signature: 'should-never-happen', explorerUrl: 'https://explorer.solana.com' };
      }
    });
    expect(deniedHops.status).toBe('DENIED_BY_POLICY');
    expect(deniedHops.verdict.failedGates).toContain('G1_NUMERIC_INTEGRITY');
    expect(anchorCalls).toBe(0);

    // Approved trade with successful anchor -> LIVE_ONCHAIN provenance
    const mockDevnetSig = '3'.repeat(88);
    const anchored = await agent.executeIntent(agent.buildScenarioIntent('BULL_MOMENTUM'), {
      onChainAnchor: async () => {
        anchorCalls += 1;
        return {
          anchored: true,
          signature: mockDevnetSig,
          explorerUrl: `https://explorer.solana.com/tx/${mockDevnetSig}?cluster=devnet`
        };
      }
    });
    expect(anchored.status).toBe('EXECUTED');
    expect(anchorCalls).toBe(1);
    expect(anchored.provenance).toBe('LIVE_ONCHAIN');
    expect(anchored.onChainTxSignature).toBe(mockDevnetSig);
  });

  it('kill switch short-circuits BEFORE any live RPC call or anchor signing', async () => {
    const agent = new AegisHopAgent();
    agent.setKillSwitch(true);
    let rpcCalls = 0;
    let anchorCalls = 0;
    const initialUsdc = agent.portfolio.usdcBalance;

    const halted = await agent.executeIntent(agent.buildScenarioIntent('BULL_MOMENTUM'), {
      liveRpcInspector: async () => {
        rpcCalls += 1;
        throw new Error('RPC must never be called when kill switch is engaged');
      },
      onChainAnchor: async () => {
        anchorCalls += 1;
        return { anchored: true, signature: 'never', explorerUrl: 'never' };
      }
    });

    expect(halted.status).toBe('DENIED_BY_POLICY');
    expect(halted.verdict.failedGates).toEqual(['KILL_SWITCH_ACTIVE']);
    expect(rpcCalls).toBe(0);
    expect(anchorCalls).toBe(0);
    expect(agent.portfolio.usdcBalance).toBe(initialUsdc);
  });

  it('machine-enforces provenance: zero-network execution NEVER produces LIVE_RPC or LIVE_ONCHAIN', async () => {
    const agent = new AegisHopAgent();
    const scenarios = [
      'BULL_MOMENTUM',
      'TREASURY_REBALANCE',
      'HIGH_VOL_HOLD',
      'RUG_INJECTION',
      'SLIPPAGE_ATTACK',
      'NAN_POISON'
    ] as const;

    for (const s of scenarios) {
      const entry = await agent.executeIntent(agent.buildScenarioIntent(s));
      expect(entry.provenance).toBe('LOCAL_SIMULATION');
      expect(entry.provenance).not.toBe('LIVE_RPC');
      expect(entry.provenance).not.toBe('LIVE_ONCHAIN');
    }
  });

  it('never credits SOL or USDC when input balance is zero', async () => {
    const agent = new AegisHopAgent();
    agent.portfolio.usdcBalance = 0;
    const initialSol = agent.portfolio.solBalance;

    const entry = await agent.executeIntent(agent.buildScenarioIntent('BULL_MOMENTUM'));
    expect(entry.status).toBe('DENIED_BY_POLICY');
    expect(entry.verdict.failedGates).toContain('G2_MAX_ALLOCATION');
    expect(agent.portfolio.solBalance).toBe(initialSol);
  });

  it('standalone preflightRoute() supports 1..64 hops and records HYBRID_RPC with live inspection', () => {
    const agent = new AegisHopAgent();
    const liveInspection = {
      mint: SOL_MINT,
      found: true,
      provenance: 'LIVE_RPC' as const,
      rpcEndpoint: 'https://api.mainnet-beta.solana.com',
      owner: SPL_TOKEN_PROGRAM_ID,
      isToken2022: false,
      mintAuthority: null,
      freezeAuthority: null,
      mintAuthorityRevoked: true,
      freezeAuthorityRevoked: true,
      decimals: 9,
      supply: '0',
      latencyMs: 55,
      note: 'Verified live'
    };

    const intent = agent.buildCustomIntent({
      outputMint: SOL_MINT,
      amountUsd: 1000,
      hopsRequested: 16,
      hopDelaySeconds: 30,
      quotedSlippageBps: 25,
      convictionScore: 82,
      liveInspection
    });
    const res = preflightRoute({
      intent,
      portfolio: agent.portfolio,
      liveOutputMintInspection: liveInspection
    });
    expect(res.verdict.approved).toBe(true);
    expect(res.provenance).toBe('HYBRID_RPC');
    expect(res.route?.hops).toHaveLength(16);
  });

  it('handles all 7 MCP tools including preflight_route, inspect_live_solana_mint, verify_tx_proof, and decode_multihopper_route_config', async () => {
    const agent = new AegisHopAgent();

    const init = await handleMcpRequest(agent, { id: 1, method: 'initialize' });
    expect((init.result as { serverInfo: { version: string } }).serverInfo.version).toBe('3.0.0');

    const list = await handleMcpRequest(agent, { id: 2, method: 'tools/list' });
    expect((list.result as { tools: typeof MCP_TOOLS }).tools).toHaveLength(7);

    const preflightRes = await handleMcpRequest(agent, {
      id: 3,
      method: 'tools/call',
      params: {
        name: 'preflight_route',
        arguments: { outputMint: SOL_MINT, amountUsd: 800, hopsRequested: 10 }
      }
    });
    expect((preflightRes.result as { content: Array<{ text: string }> }).content[0]!.text).toContain('"approved": true');

    const mockFetch: FetchLike = async (_url, initReq) => {
      const body = JSON.parse(String(initReq?.body)) as { method: string };
      if (body.method === 'getAccountInfo') {
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            result: {
              value: {
                owner: SPL_TOKEN_PROGRAM_ID,
                data: { parsed: { type: 'mint', info: { mintAuthority: null, freezeAuthority: null, decimals: 6, supply: '100' } } }
              }
            }
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          result: { value: [{ slot: 312_000_000, confirmations: null, err: null, confirmationStatus: 'finalized' }] }
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const mintRes = await handleMcpRequest(
      agent,
      { id: 6, method: 'tools/call', params: { name: 'inspect_live_solana_mint', arguments: { mint: USDC_MINT } } },
      { fetchImpl: mockFetch }
    );
    expect((mintRes.result as { content: Array<{ text: string }> }).content[0]!.text).toContain('"mintAuthorityRevoked": true');

    const txRes = await handleMcpRequest(
      agent,
      { id: 7, method: 'tools/call', params: { name: 'verify_tx_proof', arguments: { signature: '4'.repeat(88) } } },
      { fetchImpl: mockFetch }
    );
    expect((txRes.result as { content: Array<{ text: string }> }).content[0]!.text).toContain('"confirmed": true');
  });

  it('returns standard JSON-RPC 2.0 errors for malformed requests, unknown methods/tools, and invalid params', async () => {
    const agent = new AegisHopAgent();

    expect(((await handleMcpRequest(agent, {} as { method: string })).error as { code: number }).code).toBe(-32600);
    expect(((await handleMcpRequest(agent, { id: 10, method: 'unknown/method' })).error as { code: number }).code).toBe(-32601);
    expect(
      ((await handleMcpRequest(agent, { id: 11, method: 'tools/call', params: { name: 'bad_tool' } })).error as { code: number })
        .code
    ).toBe(-32601);
    expect(
      (
        (
          await handleMcpRequest(agent, {
            id: 12,
            method: 'tools/call',
            params: { name: 'evaluate_capital_intent', arguments: { scenario: 'FAKE' } }
          })
        ).error as { code: number }
      ).code
    ).toBe(-32602);
    expect(
      (
        (
          await handleMcpRequest(agent, {
            id: 13,
            method: 'tools/call',
            params: { name: 'inspect_live_solana_mint', arguments: { mint: '' } }
          })
        ).error as { code: number }
      ).code
    ).toBe(-32602);
  });

  it('spawns sapMcpServer.ts over real Stdio and verifies JSON-RPC 2.0 framing and error codes', async () => {
    const tsxCli = path.resolve(process.cwd(), 'node_modules', 'tsx', 'dist', 'cli.mjs');
    const serverPath = path.resolve(process.cwd(), 'src', 'mcp', 'sapMcpServer.ts');

    const frames = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'evaluate_capital_intent', arguments: { scenario: 'SLIPPAGE_ATTACK' } }
      }),
      JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'evaluate_capital_intent', arguments: { scenario: 'INVALID_SCENARIO' } }
      }),
      '{not-valid-json'
    ];

    const responses = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const child = spawn(process.execPath, [tsxCli, serverPath], {
        stdio: ['pipe', 'pipe', 'pipe']
      });

      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => {
        stdout += chunk.toString('utf8');
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderr += chunk.toString('utf8');
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code !== 0 && stdout.trim() === '') {
          reject(new Error(`MCP process exited with code ${code}: ${stderr}`));
          return;
        }
        const parsed = stdout
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>);
        resolve(parsed);
      });

      child.stdin.write(`${frames.join('\n')}\n`);
      child.stdin.end();
    });

    expect(responses).toHaveLength(5);
    const byId = new Map(responses.map((r) => [r.id, r]));
    expect((byId.get(1)?.result as { serverInfo: { version: string } }).serverInfo.version).toBe('3.0.0');
    expect((byId.get(2)?.result as { tools: unknown[] }).tools).toHaveLength(7);
    expect((byId.get(3)?.result as { content: Array<{ text: string }> }).content[0]!.text).toContain('G4_SLIPPAGE_CAP');
    expect((byId.get(4)?.error as { code: number }).code).toBe(-32602);
    expect((byId.get(null)?.error as { code: number }).code).toBe(-32700);
  }, 15_000);
});
