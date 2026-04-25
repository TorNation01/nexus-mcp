import { describe, it, expect, vi, beforeEach } from 'vitest';
import pino from 'pino';

const mocks = {
  whoami: vi.fn(),
  reposGet: vi.fn(),
  listForUser: vi.fn(),
  listForAuthenticatedUser: vi.fn(),
  listIssues: vi.fn(),
  createIssue: vi.fn(),
  pullsList: vi.fn(),
  getContent: vi.fn(),
  listRuns: vi.fn(),
};

vi.mock('@octokit/rest', () => ({
  Octokit: vi.fn().mockImplementation(() => ({
    users: { getAuthenticated: mocks.whoami },
    repos: {
      listForUser: mocks.listForUser,
      listForAuthenticatedUser: mocks.listForAuthenticatedUser,
      get: mocks.reposGet,
      getContent: mocks.getContent,
    },
    issues: { listForRepo: mocks.listIssues, create: mocks.createIssue },
    pulls: { list: mocks.pullsList },
    actions: { listWorkflowRunsForRepo: mocks.listRuns },
  })),
}));

import githubModule from '../index.js';
import { ToolRegistrar } from '../../../src/tool-registry.js';
import { RateLimiter } from '../../../src/utils/rate-limiter.js';
import { EventBus } from '../../../src/utils/event-bus.js';
import type { SharedServices } from '../../../src/types.js';

const silent = pino({ level: 'silent' });
const ctx = { client: { id: 'c', role: 'admin' }, toolName: '', module: 'github', startedAt: 0 };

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

async function setup(defaultOwner?: string) {
  const services = makeServices();
  const registrar = new ToolRegistrar({
    module: 'github',
    logger: silent,
    rateLimiter: services.rateLimiter,
  });
  await githubModule.register(
    registrar,
    {
      enabled: true,
      token: 'fake-token',
      defaultOwner,
      userAgent: 'nexus-mcp-test',
    },
    services,
  );
  return registrar.tools;
}

beforeEach(() => {
  for (const fn of Object.values(mocks)) fn.mockReset();
});

describe('github module', () => {
  it('whoami returns login', async () => {
    mocks.whoami.mockResolvedValue({
      data: { login: 'nathan', name: 'Nathan' },
      headers: { 'x-oauth-scopes': 'repo,read:org' },
    });
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'github.whoami')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { login: string }).login).toBe('nathan');
    }
  });

  it('repo_info requires owner when no default', async () => {
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'github.repo_info')!;
    const result = await tool.handler({ repo: 'nexus' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('OWNER_REQUIRED');
  });

  it('list_repos uses authenticated user when no owner', async () => {
    mocks.listForAuthenticatedUser.mockResolvedValue({
      data: [{ full_name: 'nathan/nexus', private: true, fork: false, default_branch: 'main', updated_at: 'now' }],
    });
    const tools = await setup();
    const tool = tools.find((t) => t.name === 'github.list_repos')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    expect(mocks.listForAuthenticatedUser).toHaveBeenCalled();
    expect(mocks.listForUser).not.toHaveBeenCalled();
  });

  it('list_repos uses listForUser when owner provided', async () => {
    mocks.listForUser.mockResolvedValue({ data: [] });
    const tools = await setup('octocat');
    const tool = tools.find((t) => t.name === 'github.list_repos')!;
    const result = await tool.handler({}, ctx);
    expect(result.success).toBe(true);
    expect(mocks.listForUser).toHaveBeenCalledWith({ username: 'octocat', per_page: 30 });
  });

  it('get_file returns decoded utf-8', async () => {
    const content = Buffer.from('hello world', 'utf8').toString('base64');
    mocks.getContent.mockResolvedValue({ data: { type: 'file', encoding: 'base64', content } });
    const tools = await setup('nathan');
    const tool = tools.find((t) => t.name === 'github.get_file')!;
    const result = await tool.handler({ repo: 'nexus', path: 'README.md' }, ctx);
    expect(result.success).toBe(true);
    if (result.success) {
      expect((result.data as { content: string }).content).toBe('hello world');
    }
  });

  it('get_file rejects directories', async () => {
    mocks.getContent.mockResolvedValue({ data: [{ type: 'dir' }] });
    const tools = await setup('nathan');
    const tool = tools.find((t) => t.name === 'github.get_file')!;
    const result = await tool.handler({ repo: 'nexus', path: 'src' }, ctx);
    expect(result.success).toBe(false);
    if (!result.success) expect(result.code).toBe('NOT_A_FILE');
  });

  it('create_issue forwards labels', async () => {
    mocks.createIssue.mockResolvedValue({ data: { number: 42, html_url: 'https://github.com/x/y/issues/42' } });
    const tools = await setup('nathan');
    const tool = tools.find((t) => t.name === 'github.create_issue')!;
    const result = await tool.handler({ repo: 'nexus', title: 'bug', labels: ['bug'] }, ctx);
    expect(result.success).toBe(true);
    expect(mocks.createIssue).toHaveBeenCalledWith({
      owner: 'nathan',
      repo: 'nexus',
      title: 'bug',
      body: undefined,
      labels: ['bug'],
    });
  });
});
