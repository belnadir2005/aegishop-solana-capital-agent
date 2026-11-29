import readline from 'node:readline';
import { AegisHopAgent, preflightRoute } from '../engine/agentCore.js';
import type { MarketScenarioId } from '../engine/aceConviction.js';
import {
  fetchAndDecodeRouteConfig,
  LIVE_MAINNET_ROUTE_CONFIG_SAMPLE
} from '../engine/onchain/routeConfigDecoder.js';
import {
  DEFAULT_MAINNET_RPC,
  inspectMintAuthorities,
  verifyOnChainSignature,
  type FetchLike
} from '../engine/solanaAdapter.js';

export const VALID_SCENARIOS: readonly MarketScenarioId[] = [
  'BULL_MOMENTUM',
  'TREASURY_REBALANCE',
  'HIGH_VOL_HOLD',
  'RUG_INJECTION',
  'SLIPPAGE_ATTACK',
  'DRAWDOWN_BREACH',
  'NAN_POISON'
] as const;

export const MCP_TOOLS = [
  {
    name: 'evaluate_capital_intent',
    description:
      'Runs the 8-Gate BigInt Risk Policy Guardrail + 4-Stage MultiHopper Token-2022 Pre-Flight Planner (1..64 hops) + SHA-256 Audit Ledger on a named scenario.',
    inputSchema: {
      type: 'object',
      properties: {
        scenario: {
          type: 'string',
          enum: [...VALID_SCENARIOS]
        }
      },
      required: ['scenario']
    }
  },
  {
    name: 'preflight_route',
    description:
      'Standalone pre-flight guardrail for external Solana agents: evaluates custom amount, outputMint, hops (1..64), delay, slippage, and conviction against BigInt policy caps.',
    inputSchema: {
      type: 'object',
      properties: {
        outputMint: { type: 'string' },
        amountUsd: { type: 'number' },
        hopsRequested: { type: 'integer', minimum: 1, maximum: 64 },
        hopDelaySeconds: { type: 'integer', minimum: 1, maximum: 3600 },
        quotedSlippageBps: { type: 'number' },
        convictionScore: { type: 'number' }
      },
      required: ['outputMint', 'amountUsd', 'hopsRequested']
    }
  },
  {
    name: 'verify_audit_chain',
    description: 'Recomputes SHA-256 hash chain across all OOBE SAP decision ledger entries to prove zero tampering.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'get_agent_status',
    description: 'Returns current portfolio balances, risk policy caps, SAP v2 program ID & PDA, kill-switch status, and ledger length.',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'inspect_live_solana_mint',
    description:
      'Calls live Solana JSON-RPC getAccountInfo(jsonParsed) on a mint address to verify mintAuthority, freezeAuthority, decimals, supply, and Token-2022 ownership.',
    inputSchema: {
      type: 'object',
      properties: {
        mint: { type: 'string', description: 'Base58 Solana SPL or Token-2022 mint address' },
        rpcUrl: { type: 'string', description: 'Optional Solana RPC URL (defaults to mainnet-beta)' }
      },
      required: ['mint']
    }
  },
  {
    name: 'verify_tx_proof',
    description:
      'Calls live Solana JSON-RPC getSignatureStatuses(searchTransactionHistory: true) to verify a Steve Capital, MultiHopper, or Devnet transaction signature.',
    inputSchema: {
      type: 'object',
      properties: {
        signature: { type: 'string', description: 'Base58 Solana transaction signature (64-88 chars)' },
        rpcUrl: { type: 'string', description: 'Optional Solana RPC URL (defaults to mainnet-beta)' }
      },
      required: ['signature']
    }
  },
  {
    name: 'decode_multihopper_route_config',
    description:
      'Fetches a live MultiHopper Core RouteConfig account from Solana RPC and decodes its binary Borsh fields (hops, prepaid_hops, hop_amount, original_mint, timelocks).',
    inputSchema: {
      type: 'object',
      properties: {
        accountAddress: {
          type: 'string',
          description: `Base58 RouteConfig account (defaults to verified Mainnet sample ${LIVE_MAINNET_ROUTE_CONFIG_SAMPLE})`
        },
        rpcUrl: { type: 'string', description: 'Optional Solana RPC URL (defaults to mainnet-beta)' }
      }
    }
  }
] as const;

export interface McpHandlerDeps {
  fetchImpl?: FetchLike;
}

export async function handleMcpRequest(
  agent: AegisHopAgent,
  req: { id?: string | number | null; method?: string; params?: Record<string, unknown> } | null | undefined,
  deps?: McpHandlerDeps
): Promise<Record<string, unknown>> {
  if (!req || typeof req !== 'object' || typeof req.method !== 'string' || req.method.trim() === '') {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid Request: missing method' }
    };
  }

  const id = req.id ?? null;

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'aegishop-sap-mcp', version: '3.0.0' },
        capabilities: { tools: {} }
      }
    };
  }

  if (req.method === 'notifications/initialized' || req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }

  if (req.method === 'tools/call') {
    if (!req.params || typeof req.params !== 'object') {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: 'Invalid params: expected object with tool name' }
      };
    }

    const name = typeof req.params.name === 'string' ? req.params.name : '';
    const args =
      req.params.arguments && typeof req.params.arguments === 'object'
        ? (req.params.arguments as Record<string, unknown>)
        : {};

    if (name === 'evaluate_capital_intent') {
      const rawScenario = args.scenario === undefined ? 'BULL_MOMENTUM' : args.scenario;
      if (typeof rawScenario !== 'string' || !VALID_SCENARIOS.includes(rawScenario as MarketScenarioId)) {
        return {
          jsonrpc: '2.0',
          id,
          error: {
            code: -32602,
            message: `Invalid params: unknown scenario "${String(rawScenario)}". Valid scenarios: ${VALID_SCENARIOS.join(', ')}`
          }
        };
      }
      const scenario = rawScenario as MarketScenarioId;
      const intent = agent.buildScenarioIntent(scenario);
      const override =
        scenario === 'DRAWDOWN_BREACH'
          ? { ...agent.portfolio, totalValueUsd: agent.portfolio.dailyStartValueUsd * 0.92 }
          : undefined;
      const entry = await agent.executeIntent(intent, override);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(entry, null, 2) }] }
      };
    }

    if (name === 'preflight_route') {
      if (typeof args.outputMint !== 'string' || args.outputMint.trim() === '') {
        return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params: outputMint required' } };
      }
      const amountUsd = Number(args.amountUsd);
      const hopsRequested = Number(args.hopsRequested);
      const hopDelaySeconds = args.hopDelaySeconds === undefined ? 15 : Number(args.hopDelaySeconds);
      const quotedSlippageBps = args.quotedSlippageBps === undefined ? 25 : Number(args.quotedSlippageBps);
      const convictionScore = args.convictionScore === undefined ? 80 : Number(args.convictionScore);

      const intent = agent.buildCustomIntent({
        outputMint: args.outputMint,
        amountUsd,
        hopsRequested,
        hopDelaySeconds,
        quotedSlippageBps,
        convictionScore
      });
      const res = preflightRoute({ intent, portfolio: agent.portfolio, policy: agent.policy });
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }] }
      };
    }

    if (name === 'verify_audit_chain') {
      const check = await agent.ledger.verifyIntegrity();
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(check, null, 2) }] }
      };
    }

    if (name === 'get_agent_status') {
      const entries = agent.ledger.getEntries();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  sapProgramId: agent.sapProgramId,
                  agentPda: agent.agentPda,
                  mode: agent.mode,
                  killSwitchEngaged: agent.killSwitchEngaged,
                  portfolio: agent.portfolio,
                  policy: agent.policy,
                  ledgerEntries: entries.length
                },
                null,
                2
              )
            }
          ]
        }
      };
    }

    if (name === 'inspect_live_solana_mint') {
      if (typeof args.mint !== 'string' || args.mint.trim() === '') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: mint must be a non-empty Base58 string' }
        };
      }
      const rpcUrl = typeof args.rpcUrl === 'string' && args.rpcUrl.trim() ? args.rpcUrl.trim() : DEFAULT_MAINNET_RPC;
      const result = await inspectMintAuthorities(args.mint, rpcUrl, 4500, deps?.fetchImpl ?? fetch);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
      };
    }

    if (name === 'verify_tx_proof') {
      if (typeof args.signature !== 'string' || args.signature.trim() === '') {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Invalid params: signature must be a non-empty Base58 string' }
        };
      }
      const rpcUrl = typeof args.rpcUrl === 'string' && args.rpcUrl.trim() ? args.rpcUrl.trim() : DEFAULT_MAINNET_RPC;
      const result = await verifyOnChainSignature(args.signature, rpcUrl, 4500, deps?.fetchImpl ?? fetch);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
      };
    }

    if (name === 'decode_multihopper_route_config') {
      const accountAddress =
        typeof args.accountAddress === 'string' && args.accountAddress.trim()
          ? args.accountAddress.trim()
          : LIVE_MAINNET_ROUTE_CONFIG_SAMPLE;
      const rpcUrl = typeof args.rpcUrl === 'string' && args.rpcUrl.trim() ? args.rpcUrl.trim() : DEFAULT_MAINNET_RPC;
      const result = await fetchAndDecodeRouteConfig(accountAddress, rpcUrl, 4500, deps?.fetchImpl ?? fetch);
      return {
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown MCP tool: ${name}` }
    };
  }

  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${req.method}` } };
}

// Start Stdio JSON-RPC 2.0 loop only when invoked directly
const isDirectRun = process.argv[1]?.endsWith('sapMcpServer.ts') || process.argv[1]?.endsWith('sapMcpServer.js');
if (isDirectRun) {
  const agent = new AegisHopAgent();
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on('line', async (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed) as { id?: string | number | null; method: string; params?: Record<string, unknown> };
      const response = await handleMcpRequest(agent, parsed);
      process.stdout.write(`${JSON.stringify(response)}\n`);
    } catch (err) {
      process.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: err instanceof Error ? err.message : 'Parse error' }
        })}\n`
      );
    }
  });
}
