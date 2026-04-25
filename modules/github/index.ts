import { z } from 'zod';
import { Octokit } from '@octokit/rest';

import type { NexusModule } from '../../src/types.js';
import { ok, fail } from '../../src/types.js';

const ConfigSchema = z.object({
  enabled: z.boolean().optional().default(true),
  token: z.string().describe('GitHub PAT (classic or fine-grained). Use ${GITHUB_TOKEN}.'),
  defaultOwner: z.string().optional(),
  userAgent: z.string().default('nexus-mcp'),
});

type Config = z.infer<typeof ConfigSchema>;

const githubModule: NexusModule<Config> = {
  name: 'github',
  version: '1.0.0',
  description:
    'GitHub REST client via Octokit. Read-heavy: list/inspect repos, issues, PRs, files. Issue creation is allowed; everything else write-side requires confirm.',
  configSchema: ConfigSchema,

  register(server, config, services) {
    const log = services.logger.child({ module: 'github' });
    const gh = new Octokit({ auth: config.token, userAgent: config.userAgent });
    const ownerOf = (input: { owner?: string }): string | undefined =>
      input.owner ?? config.defaultOwner;

    server.tool(
      'github.whoami',
      'Identity of the authenticated token (login, scopes).',
      {},
      async () => {
        try {
          const u = await gh.users.getAuthenticated();
          return ok({ login: u.data.login, name: u.data.name, scopes: u.headers['x-oauth-scopes'] });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'github.list_repos',
      'List repos owned by the authenticated user (or org if owner is set).',
      {
        owner: z.string().optional(),
        perPage: z.number().int().positive().max(100).optional().default(30),
      },
      async (input) => {
        try {
          const params = input as { owner?: string; perPage?: number };
          const owner = ownerOf(params);
          const data = owner
            ? (await gh.repos.listForUser({ username: owner, per_page: params.perPage ?? 30 })).data
            : (await gh.repos.listForAuthenticatedUser({ per_page: params.perPage ?? 30 })).data;
          return ok({
            count: data.length,
            repos: data.map((r) => ({
              full_name: r.full_name,
              private: r.private,
              fork: r.fork,
              default_branch: r.default_branch,
              updated_at: r.updated_at,
            })),
          });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'github.repo_info',
      'Detailed info for a single repo.',
      { owner: z.string().optional(), repo: z.string() },
      async (input) => {
        try {
          const params = input as { owner?: string; repo: string };
          const owner = ownerOf(params);
          if (!owner) return fail('owner required (or set defaultOwner)', 'OWNER_REQUIRED');
          const r = await gh.repos.get({ owner, repo: params.repo });
          return ok(r.data);
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'github.list_issues',
      'List issues for a repo.',
      {
        owner: z.string().optional(),
        repo: z.string(),
        state: z.enum(['open', 'closed', 'all']).optional().default('open'),
        perPage: z.number().int().positive().max(100).optional().default(30),
      },
      async (input) => {
        try {
          const params = input as { owner?: string; repo: string; state?: 'open' | 'closed' | 'all'; perPage?: number };
          const owner = ownerOf(params);
          if (!owner) return fail('owner required', 'OWNER_REQUIRED');
          const r = await gh.issues.listForRepo({
            owner,
            repo: params.repo,
            state: params.state ?? 'open',
            per_page: params.perPage ?? 30,
          });
          const issues = r.data
            .filter((i) => !i.pull_request)
            .map((i) => ({
              number: i.number,
              title: i.title,
              state: i.state,
              user: i.user?.login,
              labels: i.labels.map((l) => (typeof l === 'string' ? l : l.name)),
              updated_at: i.updated_at,
            }));
          return ok({ owner, repo: params.repo, count: issues.length, issues });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'github.create_issue',
      'Create an issue. Always allowed (no confirm), since issues are non-destructive.',
      {
        owner: z.string().optional(),
        repo: z.string(),
        title: z.string().min(1),
        body: z.string().optional(),
        labels: z.array(z.string()).optional(),
      },
      async (input) => {
        try {
          const params = input as {
            owner?: string;
            repo: string;
            title: string;
            body?: string;
            labels?: string[];
          };
          const owner = ownerOf(params);
          if (!owner) return fail('owner required', 'OWNER_REQUIRED');
          const r = await gh.issues.create({
            owner,
            repo: params.repo,
            title: params.title,
            body: params.body,
            labels: params.labels,
          });
          log.info({ owner, repo: params.repo, number: r.data.number }, 'issue created');
          return ok({ number: r.data.number, url: r.data.html_url });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'github.list_prs',
      'List pull requests for a repo.',
      {
        owner: z.string().optional(),
        repo: z.string(),
        state: z.enum(['open', 'closed', 'all']).optional().default('open'),
        perPage: z.number().int().positive().max(100).optional().default(30),
      },
      async (input) => {
        try {
          const params = input as { owner?: string; repo: string; state?: 'open' | 'closed' | 'all'; perPage?: number };
          const owner = ownerOf(params);
          if (!owner) return fail('owner required', 'OWNER_REQUIRED');
          const r = await gh.pulls.list({
            owner,
            repo: params.repo,
            state: params.state ?? 'open',
            per_page: params.perPage ?? 30,
          });
          const prs = r.data.map((p) => ({
            number: p.number,
            title: p.title,
            state: p.state,
            user: p.user?.login,
            head: p.head.ref,
            base: p.base.ref,
            updated_at: p.updated_at,
          }));
          return ok({ owner, repo: params.repo, count: prs.length, prs });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'github.get_file',
      'Read a file from a repo at a given path/ref. Returns base64-decoded UTF-8 content.',
      {
        owner: z.string().optional(),
        repo: z.string(),
        path: z.string(),
        ref: z.string().optional(),
      },
      async (input) => {
        try {
          const params = input as { owner?: string; repo: string; path: string; ref?: string };
          const owner = ownerOf(params);
          if (!owner) return fail('owner required', 'OWNER_REQUIRED');
          const r = await gh.repos.getContent({
            owner,
            repo: params.repo,
            path: params.path,
            ref: params.ref,
          });
          const file = r.data as { type?: string; encoding?: string; content?: string };
          if (file.type !== 'file' || typeof file.content !== 'string') {
            return fail('path is not a file', 'NOT_A_FILE');
          }
          const text = Buffer.from(file.content, 'base64').toString('utf8');
          return ok({ owner, repo: params.repo, path: params.path, content: text });
        } catch (error) {
          return fail(toMessage(error));
        }
      },
    );

    server.tool(
      'github.list_actions',
      'List recent workflow runs for a repo.',
      {
        owner: z.string().optional(),
        repo: z.string(),
        perPage: z.number().int().positive().max(100).optional().default(20),
      },
      async (input) => {
        try {
          const params = input as { owner?: string; repo: string; perPage?: number };
          const owner = ownerOf(params);
          if (!owner) return fail('owner required', 'OWNER_REQUIRED');
          const r = await gh.actions.listWorkflowRunsForRepo({
            owner,
            repo: params.repo,
            per_page: params.perPage ?? 20,
          });
          const runs = r.data.workflow_runs.map((w) => ({
            id: w.id,
            name: w.name,
            status: w.status,
            conclusion: w.conclusion,
            event: w.event,
            head_branch: w.head_branch,
            created_at: w.created_at,
          }));
          return ok({ owner, repo: params.repo, count: runs.length, runs });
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

function toMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default githubModule;
export { githubModule };
