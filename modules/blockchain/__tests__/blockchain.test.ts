import { describe, it, expect, vi } from 'vitest';
import pino from 'pino';

const mockGetBalance = vi.fn();
const mockGetGasPrice = vi.fn();
const mockGetTransaction = vi.fn();
const mockGetBlock = vi.fn();
const mockReadContract = vi.fn();
const mockSendTransaction = vi.fn();

vi.mock('viem', async () => {
  const actual = await vi.importActual<typeof import('viem')>('viem');
  return {
    ...actual,
    createPublicClient: vi.fn().mockImplementation(() => ({
      getBalance: mockGetBalance,
      getGasPrice: mockGetGasPrice,
      getTransaction: mockGetTransaction,
      getBlock: mockGetBlock,
      readContract: mockReadContract,
    })),
    createWalletClient: vi.fn().mockImplementation(() => ({
      sendTransaction: mockSendTransaction,
    })),
    http: vi.fn().mockReturnValue('mock-transport'),
  };
});

import blockchainModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'blockchain', startedAt: 0 };

function makeServices(): SharedServices {
  return {
    logger: silent,
    config: {} as never,
    secrets: {} as never,
    rateLimiter: new RateLimiter({ default: { requestsPerMinute: 600, burst: 60 }, modules: {} }),
    eventBus: new EventBus(silent),
    httpClient: {} as never,
    registry: () => [],
  };
}

async function setup() {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'blockchain',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await blockchainModule.register(
    registrar,
    {
      enabled: true,
      defaultChain: 'mainnet',
      chains: [
        { name: 'mainnet', chainId: 1, rpcUrl: 'https://rpc.test', nativeSymbol: 'ETH' },
      ],
    },
    services,
  );
  return registrar.tools;
}

describe('blockchain module', () => {
  it('list_chains shows configured chains', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'blockchain.list_chains')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
  });

  it('get_balance rejects invalid address', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'blockchain.get_balance')!;
    const result = await tool.handler({ address: 'nope' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('BAD_INPUT');
  });

  it('get_balance returns wei + formatted', async () => {
    mockGetBalance.mockResolvedValue(10n ** 18n);
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'blockchain.get_balance')!;
    const result = await tool.handler(
      { address: '0x' + 'ab'.repeat(20) },
      ctx,
    );
    expect(result.success).toBe(true);
    if (result.success) {
      const data = result.data as { wei: string; formatted: string };
      expect(data.wei).toBe('1000000000000000000');
      expect(data.formatted).toBe('1');
    }
  });

  it('get_transaction rejects bad hash', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'blockchain.get_transaction')!;
    const result = await tool.handler({ hash: '0xnotahash' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('BAD_INPUT');
  });

  it('send_transaction requires confirm', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'blockchain.send_transaction')!;
    const result = await tool.handler(
      {
        privateKey: '0x' + 'a'.repeat(64),
        to: '0x' + 'b'.repeat(40),
        valueEther: '0.001',
        confirm: false,
      },
      ctx,
    );
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('CONFIRM_REQUIRED');
  });

  it('send_transaction signs and broadcasts when confirmed', async () => {
    mockSendTransaction.mockResolvedValue('0x' + 'cd'.repeat(32));
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'blockchain.send_transaction')!;
    const result = await tool.handler(
      {
        privateKey: '0x' + 'a'.repeat(64),
        to: '0x' + 'b'.repeat(40),
        valueEther: '0.001',
        confirm: true,
      },
      ctx,
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { hash: string }).hash).toMatch(/^0x[0-9a-f]+$/);
    }
    expect(mockSendTransaction).toHaveBeenCalled();
  });

  it('gas_price returns wei + gwei', async () => {
    mockGetGasPrice.mockResolvedValue(20_000_000_000n);
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'blockchain.gas_price')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { gwei: string }).gwei).toBe('20.000');
    }
  });
});
