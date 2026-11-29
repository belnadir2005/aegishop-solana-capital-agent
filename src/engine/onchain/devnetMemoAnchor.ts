import { buildSolanaExplorerUrl, DEFAULT_DEVNET_RPC, SPL_MEMO_PROGRAM_ID } from '../solanaAdapter.js';

export interface DevnetAnchorResult {
  anchored: boolean;
  signature: string | null;
  explorerUrl: string | null;
  signerPubkey: string | null;
  memoPayload: string;
  note: string;
}

interface OptionalSolanaWeb3 {
  Connection: new (endpoint: string, commitment?: string) => {
    getBalance(pubkey: unknown, commitment?: string): Promise<number>;
  };
  Keypair: {
    fromSecretKey(secretKey: Uint8Array): Promise<{ publicKey: { toBase58(): string } }>;
  };
  PublicKey: new (value: string) => unknown;
  TransactionInstruction: new (opts: {
    programId: unknown;
    keys: Array<{ pubkey: unknown; isSigner: boolean; isWritable: boolean }>;
    data: Buffer;
  }) => unknown;
  Transaction: new () => { add(ix: unknown): unknown };
  sendAndConfirmTransaction(
    connection: unknown,
    transaction: unknown,
    signers: unknown[],
    options?: { commitment?: string }
  ): Promise<string>;
}

/**
 * Optional Solana Devnet SPL Memo anchor module.
 * Isolated under src/engine/onchain/ and backed by `optionalDependencies.@solana/web3.js`
 * so the browser bundle and core engine remain 100% zero-runtime-dependency and compile
 * cleanly with `tsc --noEmit` even when `--omit=optional` is used.
 *
 * Public `requestAirdrop` on api.devnet.solana.com permanently returns HTTP 410 Gone,
 * so this module fails fast unless `SOLANA_DEVNET_KEYPAIR_JSON` is provided and funded
 * via https://faucet.solana.com. Never writes or commits private keys.
 */
export async function anchorMemoOnDevnet(
  memoPayload: string,
  options?: {
    rpcEndpoint?: string;
    keypairSecretJson?: string;
  }
): Promise<DevnetAnchorResult> {
  const rpcEndpoint = options?.rpcEndpoint ?? process.env.SOLANA_RPC_URL ?? DEFAULT_DEVNET_RPC;
  const secretJson = options?.keypairSecretJson ?? process.env.SOLANA_DEVNET_KEYPAIR_JSON;

  if (!secretJson || !secretJson.trim().startsWith('[')) {
    return {
      anchored: false,
      signature: null,
      explorerUrl: null,
      signerPubkey: null,
      memoPayload,
      note: 'SOLANA_DEVNET_KEYPAIR_JSON is not set. Run `npx tsx src/cli.ts gen-devnet-keypair`, fund the printed public key at https://faucet.solana.com, then run `SOLANA_DEVNET_KEYPAIR_JSON=\'[...]\' npm run demo:devnet`.'
    };
  }

  let web3: OptionalSolanaWeb3;
  try {
    const optionalPkg = '@solana/web3.js';
    web3 = (await import(/* @vite-ignore */ optionalPkg)) as OptionalSolanaWeb3;
  } catch (importErr) {
    const code = (importErr as { code?: string })?.code ?? '';
    const msg = importErr instanceof Error ? importErr.message : String(importErr);
    if (code === 'ERR_MODULE_NOT_FOUND' || code === 'MODULE_NOT_FOUND' || msg.includes('Cannot find package')) {
      return {
        anchored: false,
        signature: null,
        explorerUrl: null,
        signerPubkey: null,
        memoPayload,
        note: 'Optional dependency @solana/web3.js is not installed (--omit=optional). Run `npm install @solana/web3.js` to enable live Devnet SPL Memo anchoring.'
      };
    }
    return {
      anchored: false,
      signature: null,
      explorerUrl: null,
      signerPubkey: null,
      memoPayload,
      note: `Failed to load @solana/web3.js (${msg})`
    };
  }

  try {
    const connection = new web3.Connection(rpcEndpoint, 'confirmed');
    const payer = await web3.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(secretJson) as number[]));
    const signerPubkey = payer.publicKey.toBase58();
    const balance = await connection.getBalance(payer.publicKey, 'confirmed');

    if (balance < 5_000) {
      return {
        anchored: false,
        signature: null,
        explorerUrl: null,
        signerPubkey,
        memoPayload,
        note: `Insufficient Devnet SOL (${balance} lamports) on ${signerPubkey}. Fund this address at https://faucet.solana.com and re-run \`npm run demo:devnet\`.`
      };
    }

    const memoIx = new web3.TransactionInstruction({
      programId: new web3.PublicKey(SPL_MEMO_PROGRAM_ID),
      keys: [{ pubkey: payer.publicKey, isSigner: true, isWritable: false }],
      data: Buffer.from(memoPayload, 'utf8')
    });

    const tx = new web3.Transaction().add(memoIx);
    const signature = await web3.sendAndConfirmTransaction(connection, tx, [payer], {
      commitment: 'confirmed'
    });
    const explorerUrl = buildSolanaExplorerUrl('tx', signature, rpcEndpoint);

    return {
      anchored: true,
      signature,
      explorerUrl,
      signerPubkey,
      memoPayload,
      note: `Anchored live SPL Memo on Solana Devnet (${signature.slice(0, 12)}…)`
    };
  } catch (err) {
    return {
      anchored: false,
      signature: null,
      explorerUrl: null,
      signerPubkey: null,
      memoPayload,
      note: `Devnet anchor failed (${err instanceof Error ? err.message : 'unknown error'})`
    };
  }
}
