import { z } from 'zod';
import {
  createPublicClient,
  createWalletClient,
  http,
  formatEther,
  formatUnits,
  parseEther,
  type Address,
  type Abi,
  type Hex,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ChainSchema = z.object({
  name: z.string().describe('Logical name (e.g. "mainnet", "base", "arbitrum").'),
  chainId: z.number().int().positive(),
  rpcUrl: z.string().url(),
  nativeSymbol: z.string().default('ETH'),
  tokenListUrl: z.string().url().optional(),
});

const TokenListSourceSchema = z.object({
  chain: z.string(),
  url: z.string().url(),
  source: z.string().optional().default('token-list'),
});

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  chains: z.array(ChainSchema).default([]),
  tokenLists: z.array(TokenListSourceSchema).optional().default([]),
  defaultChain: z.string().optional(),
});

type Config = z.infer<typeof ConfigSchema>;
type Chain = z.infer<typeof ChainSchema>;
type TokenListSource = z.infer<typeof TokenListSourceSchema>;

interface TokenInfo {
  chainId: number;
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  logoURI?: string;
  tags?: string[];
  extensions?: Record<string, unknown>;
}

interface CachedTokenList {
  fetchedAt: number;
  name?: string;
  tokens: TokenInfo[];
}

interface SolcLike {
  compile(input: string): string;
}

interface CompileArtifact {
  contractName: string;
  abi: Abi;
  bytecode: Hex;
  deployedBytecode?: Hex;
  metadata?: string;
}

const erc20Abi = [
  {
    type: 'function',
    name: 'name',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'string' }],
  },
  {
    type: 'function',
    name: 'symbol',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'string' }],
  },
  {
    type: 'function',
    name: 'decimals',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint8' }],
  },
  {
    type: 'function',
    name: 'totalSupply',
    stateMutability: 'view',
    inputs: [],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ type: 'uint256' }],
  },
  {
    type: 'function',
    name: 'allowance',
    stateMutability: 'view',
    inputs: [
      { name: 'owner', type: 'address' },
      { name: 'spender', type: 'address' },
    ],
    outputs: [{ type: 'uint256' }],
  },
] as const satisfies Abi;

const tokenListCache = new Map<string, CachedTokenList>();
const TOKEN_CACHE_TTL_MS = 60 * 60 * 1000;

const blockchainModule: NexusModule<Config> = {
  name: 'blockchain',
  version: '1.2.0',
  description:
    'EVM tools for balances, gas, blocks, transactions, token lists, ERC20 reads, contract reads/writes, Solidity compile/deploy, and guarded native transfers.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'blockchain' });
    const chainsByName = new Map<string, Chain>();
    const clientsByName = new Map<string, any>();
    const tokenSourcesByChain = new Map<string, TokenListSource>();

    for (const c of config.chains) {
      chainsByName.set(c.name, c);
      if (c.tokenListUrl) tokenSourcesByChain.set(c.name, { chain: c.name, url: c.tokenListUrl, source: 'chain-config' });
    }
    for (const src of config.tokenLists ?? []) tokenSourcesByChain.set(src.chain, src);

    const getClient = (name?: string): { chain: Chain; client: any } => {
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

    const getTokenList = async (chainName: string): Promise<CachedTokenList> => {
      const src = tokenSourcesByChain.get(chainName);
      if (!src) throw new Error(`no token list configured for chain "${chainName}"`);
      const cached = tokenListCache.get(chainName);
      if (cached && Date.now() - cached.fetchedAt < TOKEN_CACHE_TTL_MS) return cached;
      const response = await fetch(src.url, { headers: { 'user-agent': 'nexus-mcp-blockchain/1.2' } });
      if (!response.ok) throw new Error(`token list fetch failed ${response.status} ${response.statusText}`);
      const data = (await response.json()) as { name?: string; tokens?: unknown[] };
      const tokens = (data.tokens ?? [])
        .filter((t): t is TokenInfo => isTokenInfo(t))
        .filter((t) => chainsByName.get(chainName)?.chainId === undefined || t.chainId === chainsByName.get(chainName)?.chainId);
      const out = { fetchedAt: Date.now(), name: data.name, tokens };
      tokenListCache.set(chainName, out);
      return out;
    };

    server.tool(
      'blockchain.list_chains',
      'List configured EVM chains and whether a token list is configured.',
      {},
      async () =>
        ok(
          Array.from(chainsByName.values()).map((c) => ({
            name: c.name,
            chainId: c.chainId,
            nativeSymbol: c.nativeSymbol,
            hasTokenList: tokenSourcesByChain.has(c.name),
          })),
        ),
    );

    server.tool(
      'blockchain.list_token_lists',
      'List configured token-list sources by chain.',
      {},
      async () => ok(Array.from(tokenSourcesByChain.values())),
    );

    server.tool(
      'blockchain.list_tokens',
      'List known tokens for a chain from its configured token list. Use search to filter by symbol/name/address. Default limit 100.',
      {
        chain: z.string(),
        search: z.string().optional(),
        limit: z.number().int().positive().max(500).optional().default(100),
      },
      async (input) => {
        try {
          const params = input as { chain: string; search?: string; limit?: number };
          const list = await getTokenList(params.chain);
          const q = params.search?.toLowerCase();
          const tokens = q
            ? list.tokens.filter(
                (t) =>
                  t.symbol.toLowerCase().includes(q) ||
                  t.name.toLowerCase().includes(q) ||
                  t.address.toLowerCase() === q,
              )
            : list.tokens;
          return ok({
            chain: params.chain,
            sourceName: list.name,
            fetchedAt: new Date(list.fetchedAt).toISOString(),
            total: tokens.length,
            tokens: tokens.slice(0, params.limit ?? 100),
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.get_token',
      'Find one token by symbol or address on a configured chain token list.',
      { chain: z.string(), symbolOrAddress: z.string() },
      async (input) => {
        try {
          const params = input as { chain: string; symbolOrAddress: string };
          const list = await getTokenList(params.chain);
          const q = params.symbolOrAddress.toLowerCase();
          const matches = list.tokens.filter((t) => t.address.toLowerCase() === q || t.symbol.toLowerCase() === q);
          return ok({ chain: params.chain, matches });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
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
      'blockchain.erc20_metadata',
      'Read ERC20 name, symbol, decimals, and totalSupply directly from chain RPC.',
      { chain: z.string().optional(), token: z.string() },
      async (input) => {
        try {
          const params = input as { chain?: string; token: string };
          if (!isAddress(params.token)) return fail('invalid token address', 'BAD_INPUT');
          const { chain, client } = getClient(params.chain);
          const [name, symbol, decimals, totalSupply] = await Promise.all([
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'name' }),
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'symbol' }),
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'decimals' }),
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'totalSupply' }),
          ]);
          const d = Number(decimals);
          return ok({
            chain: chain.name,
            token: params.token,
            name,
            symbol,
            decimals: d,
            totalSupply: totalSupply.toString(),
            totalSupplyFormatted: formatUnits(totalSupply, d),
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.erc20_balance',
      'Read an ERC20 token balance for an owner address.',
      { chain: z.string().optional(), token: z.string(), owner: z.string() },
      async (input) => {
        try {
          const params = input as { chain?: string; token: string; owner: string };
          if (!isAddress(params.token)) return fail('invalid token address', 'BAD_INPUT');
          if (!isAddress(params.owner)) return fail('invalid owner address', 'BAD_INPUT');
          const { chain, client } = getClient(params.chain);
          const [decimals, symbol, balance] = await Promise.all([
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'decimals' }),
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'symbol' }),
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'balanceOf', args: [params.owner as Address] }),
          ]);
          const d = Number(decimals);
          return ok({
            chain: chain.name,
            token: params.token,
            owner: params.owner,
            wei: balance.toString(),
            formatted: formatUnits(balance, d),
            symbol,
            decimals: d,
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.erc20_allowance',
      'Read an ERC20 allowance for owner/spender.',
      { chain: z.string().optional(), token: z.string(), owner: z.string(), spender: z.string() },
      async (input) => {
        try {
          const params = input as { chain?: string; token: string; owner: string; spender: string };
          if (!isAddress(params.token)) return fail('invalid token address', 'BAD_INPUT');
          if (!isAddress(params.owner)) return fail('invalid owner address', 'BAD_INPUT');
          if (!isAddress(params.spender)) return fail('invalid spender address', 'BAD_INPUT');
          const { chain, client } = getClient(params.chain);
          const [decimals, symbol, allowance] = await Promise.all([
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'decimals' }),
            client.readContract({ address: params.token as Address, abi: erc20Abi, functionName: 'symbol' }),
            client.readContract({
              address: params.token as Address,
              abi: erc20Abi,
              functionName: 'allowance',
              args: [params.owner as Address, params.spender as Address],
            }),
          ]);
          const d = Number(decimals);
          return ok({
            chain: chain.name,
            token: params.token,
            owner: params.owner,
            spender: params.spender,
            wei: allowance.toString(),
            formatted: formatUnits(allowance, d),
            symbol,
            decimals: d,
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
          return ok({ chain: chain.name, wei: wei.toString(), gwei: (Number(wei) / 1e9).toFixed(3) });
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
          if (!/^0x[0-9a-fA-F]{64}$/.test(params.hash)) return fail('invalid tx hash', 'BAD_INPUT');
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
          const block = blockTag ? await client.getBlock({ blockTag: 'latest' }) : await client.getBlock({ blockNumber: BigInt(params.block!) });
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
        abi: z.array(z.record(z.string(), z.unknown())).describe('JSON ABI array (just the relevant function fragment is enough).'),
        functionName: z.string(),
        args: z.array(z.unknown()).optional().default([]),
      },
      async (input) => {
        try {
          const params = input as { chain?: string; address: string; abi: Array<Record<string, unknown>>; functionName: string; args?: unknown[] };
          if (!isAddress(params.address)) return fail('invalid address', 'BAD_INPUT');
          const { chain, client } = getClient(params.chain);
          const data = await client.readContract({
            address: params.address as Address,
            abi: params.abi as unknown as Abi,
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
      'blockchain.compile_solidity',
      'Compile a Solidity source string with solc. Returns ABI, bytecode, metadata, and compiler diagnostics.',
      {
        source: z.string(),
        contractName: z.string(),
        fileName: z.string().optional().default('Contract.sol'),
        optimizer: z.boolean().optional().default(true),
        runs: z.number().int().positive().optional().default(200),
      },
      async (input) => {
        try {
          const params = input as { source: string; contractName: string; fileName?: string; optimizer?: boolean; runs?: number };
          const compiled = await compileSolidity(params.source, params.contractName, params.fileName ?? 'Contract.sol', params.optimizer ?? true, params.runs ?? 200);
          return ok(compiled);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.deploy_contract',
      'Compile and deploy a Solidity contract. Private key is per-call only. Requires confirm=true.',
      {
        chain: z.string().optional(),
        privateKey: z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe('Hex private key. Stays in memory for this call only.'),
        source: z.string(),
        contractName: z.string(),
        fileName: z.string().optional().default('Contract.sol'),
        constructorArgs: z.array(z.unknown()).optional().default([]),
        confirm: z.boolean(),
        optimizer: z.boolean().optional().default(true),
        runs: z.number().int().positive().optional().default(200),
      },
      async (input) => {
        try {
          const params = input as {
            chain?: string;
            privateKey: string;
            source: string;
            contractName: string;
            fileName?: string;
            constructorArgs?: unknown[];
            confirm: boolean;
            optimizer?: boolean;
            runs?: number;
          };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          const { chain, client } = getClient(params.chain);
          const artifact = await compileSolidity(params.source, params.contractName, params.fileName ?? 'Contract.sol', params.optimizer ?? true, params.runs ?? 200);
          const account = privateKeyToAccount(params.privateKey as `0x${string}`);
          const wallet = createWalletClient({ account, transport: http(chain.rpcUrl) }) as any;
          const hash = await wallet.deployContract({
            account,
            chain: null,
            abi: artifact.abi,
            bytecode: artifact.bytecode,
            args: (params.constructorArgs ?? []) as never,
          });
          const receipt = await client.waitForTransactionReceipt({ hash });
          log.info({ chain: chain.name, from: account.address, hash, contractAddress: receipt.contractAddress }, 'contract deployed');
          return ok({ chain: chain.name, hash, from: account.address, contractAddress: receipt.contractAddress, receipt: serializeBigints(receipt), artifact });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.write_contract',
      'Write to an already deployed contract. Private key is per-call only. Requires confirm=true.',
      {
        chain: z.string().optional(),
        privateKey: z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe('Hex private key. Stays in memory for this call only.'),
        address: z.string(),
        abi: z.array(z.record(z.string(), z.unknown())),
        functionName: z.string(),
        args: z.array(z.unknown()).optional().default([]),
        valueEther: z.string().optional(),
        gasLimit: z.number().int().positive().optional(),
        confirm: z.boolean(),
      },
      async (input) => {
        try {
          const params = input as { chain?: string; privateKey: string; address: string; abi: Array<Record<string, unknown>>; functionName: string; args?: unknown[]; valueEther?: string; gasLimit?: number; confirm: boolean };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          if (!isAddress(params.address)) return fail('invalid contract address', 'BAD_INPUT');
          const { chain, client } = getClient(params.chain);
          const account = privateKeyToAccount(params.privateKey as `0x${string}`);
          const wallet = createWalletClient({ account, transport: http(chain.rpcUrl) }) as any;
          const hash = await wallet.writeContract({
            account,
            chain: null,
            address: params.address as Address,
            abi: params.abi as unknown as Abi,
            functionName: params.functionName,
            args: (params.args ?? []) as never,
            value: params.valueEther ? parseEther(params.valueEther) : undefined,
            gas: params.gasLimit ? BigInt(params.gasLimit) : undefined,
          });
          const receipt = await client.waitForTransactionReceipt({ hash });
          log.info({ chain: chain.name, from: account.address, contract: params.address, hash }, 'contract write sent');
          return ok({ chain: chain.name, hash, from: account.address, receipt: serializeBigints(receipt) });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'blockchain.verify_sourcify',
      'Submit metadata/source for best-effort Sourcify verification. Works on Sourcify-supported chains; explorer API-key verification is not stored here.',
      {
        chain: z.string().optional(),
        address: z.string(),
        metadata: z.string().describe('Solc metadata JSON string from compile_solidity/deploy_contract.'),
        source: z.string().optional().describe('Optional Solidity source string, sent as Contract.sol.'),
      },
      async (input) => {
        try {
          const params = input as { chain?: string; address: string; metadata: string; source?: string };
          if (!isAddress(params.address)) return fail('invalid contract address', 'BAD_INPUT');
          const { chain } = getClient(params.chain);
          const files: Record<string, string> = { 'metadata.json': params.metadata };
          if (params.source) files['Contract.sol'] = params.source;
          const response = await fetch('https://sourcify.dev/server/verify', {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'user-agent': 'nexus-mcp-blockchain/1.2' },
            body: JSON.stringify({ address: params.address, chain: String(chain.chainId), files }),
          });
          const text = await response.text();
          return ok({ chain: chain.name, chainId: chain.chainId, address: params.address, status: response.status, ok: response.ok, response: safeJson(text) });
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
        privateKey: z.string().regex(/^0x[0-9a-fA-F]{64}$/).describe('Hex private key. Stays in memory for this call only.'),
        to: z.string(),
        valueEther: z.string().describe('Amount in native token, as a decimal string ("0.01").'),
        confirm: z.boolean(),
        gasLimit: z.number().int().positive().optional(),
      },
      async (input) => {
        try {
          const params = input as { chain?: string; privateKey: string; to: string; valueEther: string; confirm: boolean; gasLimit?: number };
          if (params.confirm !== true) return fail('confirm=true required', 'CONFIRM_REQUIRED');
          if (!isAddress(params.to)) return fail('invalid to address', 'BAD_INPUT');
          const { chain } = getClient(params.chain);
          const account = privateKeyToAccount(params.privateKey as `0x${string}`);
          const wallet = createWalletClient({ account, transport: http(chain.rpcUrl) }) as any;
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

function isTokenInfo(value: unknown): value is TokenInfo {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.chainId === 'number' &&
    typeof v.address === 'string' &&
    isAddress(v.address) &&
    typeof v.name === 'string' &&
    typeof v.symbol === 'string' &&
    typeof v.decimals === 'number'
  );
}

async function compileSolidity(source: string, contractName: string, fileName: string, optimizer: boolean, runs: number): Promise<CompileArtifact> {
  const solcModule = (await import('solc')) as unknown as { default?: SolcLike; compile?: (input: string) => string };
  const compiler = solcModule.default ?? { compile: solcModule.compile };
  if (typeof compiler.compile !== 'function') throw new Error('solc compiler not available');
  const input = {
    language: 'Solidity',
    sources: { [fileName]: { content: source } },
    settings: {
      optimizer: { enabled: optimizer, runs },
      outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object', 'metadata'] } },
    },
  };
  const output = JSON.parse(compiler.compile(JSON.stringify(input))) as {
    errors?: Array<{ severity?: string; formattedMessage?: string; message?: string }>;
    contracts?: Record<string, Record<string, { abi: Abi; evm?: { bytecode?: { object?: string }; deployedBytecode?: { object?: string } }; metadata?: string }>>;
  };
  const fatal = (output.errors ?? []).filter((e) => e.severity === 'error');
  if (fatal.length > 0) throw new Error(fatal.map((e) => e.formattedMessage ?? e.message ?? 'solc error').join('\n'));
  const artifact = output.contracts?.[fileName]?.[contractName];
  if (!artifact?.evm?.bytecode?.object) throw new Error(`contract ${contractName} not found in ${fileName}`);
  return {
    contractName,
    abi: artifact.abi,
    bytecode: (`0x${artifact.evm.bytecode.object}`) as Hex,
    deployedBytecode: artifact.evm.deployedBytecode?.object ? (`0x${artifact.evm.deployedBytecode.object}` as Hex) : undefined,
    metadata: artifact.metadata,
  };
}

function serializeBigints<T>(value: T): unknown {
  return JSON.parse(JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)));
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default blockchainModule;
export { blockchainModule };
