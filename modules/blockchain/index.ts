import { z } from 'zod';
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  parseEther,
  type Address,
  type PublicClient,
  type WalletClient,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ChainSchema = z.object({
  name: z.string().describe('Logical name (e.g. "mainnet", "base", "arbitrum").'),
  chainId: z.number().int().positive(),
  rpcUrl: z.string().url(),
  nativeSymbol: z.string().default('ETH'),
});

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  chains: z.array(ChainSchema).default([]),
  defaultChain: z.string().optional(),
});

type Config = z.infer<typeof ConfigSchema>;
type Chain = z.infer<typeof ChainSchema>;

const blockchainModule: NexusModule<Config> = {
  name: 'blockchain',
  version: '1.0.0',
  description:
    'EVM read tools (balance, tx, block, contract reads, gas) plus an opt-in send_transaction flow that takes the private key per-call — never from config.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'blockchain' });
    const chainsByName = new Map<string, Chain>();
    const clientsByName = new Map<string, PublicClient>();
    for (const c of config.chains) chainsByName.set(c.name, c);

    const getClient = (name?: string): { chain: Chain; client: PublicClient } => {
      const chainName = name ?? config.defaultChain;
      if (!chainName) throw new Error('chain required (no defaultChain configured)');
      const chain = chainsByName.get(chainName);
      if (!chain) throw new Error(`unknown chain "${chainName}"`);
      let client = clientsByName.get(chain.name);
      if (!client) {
        client = createPublicClient({ transport: http(chain.rpcUrl) });
        clientsByName.set(chain.name, client);
      }
      return { chain, client };
    };

    server.tool(
      'blockchain.list_chains',
      'List configured EVM chains.',
      {},
      async () =>
        ok(
          Array.from(chainsByName.values()).map((c) => ({
            name: c.name,
            chainId: c.chainId,
            nativeSymbol: c.nativeSymbol,
          })),
        ),
    );

    server.tool(
      'blockchain.get_balance',
      'Get the native balance for an address.',
      { chain: z.string().optional(), address: z.string() },
      async (input) => {
        try {
          const params = input as { chain?: string; address: string };
          if (!isAddress(params.address)) return fail('invalid address', 'BAD_INPUT');
          const { chain, client } = getClient(params.chain);
          const wei = await client.getBalance({ address: params.address as Address });
          return ok({
            chain: chain.name,
            address: params.address,
            wei: wei.toString(),
            formatted: formatEther(wei),
            symbol: chain.nativeSymbol,
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.gas_price',
      'Current gas price (wei + gwei).',
      { chain: z.string().optional() },
      async (input) => {
        try {
          const params = input as { chain?: string };
          const { chain, client } = getClient(params.chain);
          const wei = await client.getGasPrice();
          return ok({
            chain: chain.name,
            wei: wei.toString(),
            gwei: (Number(wei) / 1e9).toFixed(3),
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.get_transaction',
      'Get a transaction by hash.',
      { chain: z.string().optional(), hash: z.string() },
      async (input) => {
        try {
          const params = input as { chain?: string; hash: string };
          if (!/^0x[0-9a-fA-F]{64}$/.test(params.hash)) {
            return fail('invalid tx hash', 'BAD_INPUT');
          }
          const { chain, client } = getClient(params.chain);
          const tx = await client.getTransaction({ hash: params.hash as `0x${string}` });
          return ok({ chain: chain.name, transaction: serializeBigints(tx) });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.get_block',
      'Get a block by number ("latest" or numeric).',
      { chain: z.string().optional(), block: z.union([z.string(), z.number()]).optional() },
      async (input) => {
        try {
          const params = input as { chain?: string; block?: string | number };
          const { chain, client } = getClient(params.chain);
          const blockTag = params.block === undefined || params.block === 'latest' ? 'latest' : undefined;
          const block = blockTag
            ? await client.getBlock({ blockTag: 'latest' })
            : await client.getBlock({ blockNumber: BigInt(params.block!) });
          return ok({ chain: chain.name, block: serializeBigints(block) });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.call_contract',
      'Read-only contract call. Pass the ABI fragment for the function you want to call.',
      {
        chain: z.string().optional(),
        address: z.string(),
        abi: z
          .array(z.record(z.string(), z.unknown()))
          .describe('JSON ABI array (just the relevant function fragment is enough).'),
        functionName: z.string(),
        args: z.array(z.unknown()).optional().default([]),
      },
      async (input) => {
        try {
          const params = input as {
            chain?: string;
            address: string;
            abi: Array<Record<string, unknown>>;
            functionName: string;
            args?: unknown[];
          };
          if (!isAddress(params.address)) return fail('invalid address', 'BAD_INPUT');
          const { chain, client } = getClient(params.chain);
          const data = await client.readContract({
            address: params.address as Address,
            abi: params.abi as never,
            functionName: params.functionName,
            args: (params.args ?? []) as never,
          });
          return ok({ chain: chain.name, result: serializeBigints(data) });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.send_transaction',
      'Sign and send a native-token transfer. Private key MUST be passed on the call (never read from config). Requires confirm=true.',
      {
        chain: z.string().optional(),
        privateKey: z
          .string()
          .regex(/^0x[0-9a-fA-F]{64}$/)
          .describe('Hex private key. Stays in memory for this call only.'),
        to: z.string(),
        valueEther: z.string().describe('Amount in ETH/native, as a decimal string ("0.01").'),
        confirm: z.boolean(),
        gasLimit: z.number().int().positive().optional(),
      },
      async (input) => {
        try {
          const params = input as {
            chain?: string;
            privateKey: string;
            to: string;
            valueEther: string;
            confirm: boolean;
            gasLimit?: number;
          };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          if (!isAddress(params.to)) return fail('invalid to address', 'BAD_INPUT');
          const { chain } = getClient(params.chain);
          const account = privateKeyToAccount(params.privateKey as `0x${string}`);
          const wallet: WalletClient = createWalletClient({
            account,
            transport: http(chain.rpcUrl),
          });
          const hash = await wallet.sendTransaction({
            account,
            chain: null,
            to: params.to as Address,
            value: parseEther(params.valueEther),
            gas: params.gasLimit ? BigInt(params.gasLimit) : undefined,
          });
          log.info({ chain: chain.name, from: account.address, to: params.to, hash }, 'tx sent');
          return ok({ chain: chain.name, hash, from: account.address });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );
  },

  async healthCheck() {
    return { healthy: true };
  },
};

function isAddress(s: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(s);
}

function serializeBigints<T>(value: T): unknown {
  return JSON.parse(
    JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
  );
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default blockchainModule;
export { blockchainModule };
