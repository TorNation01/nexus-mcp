import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { Logger } from 'pino';

import type { RegisteredTool } from './tool-registry.js';
import { ToolRegistrar } from './tool-registry.js';
import type {
  ModuleConfigBase,
  ModuleRegistryEntry,
  NexusConfig,
  NexusModule,
  SharedServices,
} from './types.js';

export interface LoadResult {
  registry: ModuleRegistryEntry[];
  modules: Map<string, NexusModule>;
  tools: RegisteredTool[];
}

export class ModuleLoader {
  private modulesDir: string;
  private logger: Logger;

  constructor(modulesDir: string, logger: Logger) {
    this.modulesDir = modulesDir;
    this.logger = logger;
  }

  private discoverModuleDirs(): string[] {
    if (!existsSync(this.modulesDir)) return [];
    return readdirSync(this.modulesDir)
      .filter((entry) => !entry.startsWith('_') && !entry.startsWith('.'))
      .map((entry) => join(this.modulesDir, entry))
      .filter((p) => statSync(p).isDirectory());
  }

  async load(services: SharedServices, config: NexusConfig): Promise<LoadResult> {
    const registry: ModuleRegistryEntry[] = [];
    const modules = new Map<string, NexusModule>();
    const tools: RegisteredTool[] = [];

    const dirs = this.discoverModuleDirs();
    this.logger.info({ count: dirs.length }, 'discovering modules');

    for (const dir of dirs) {
      const name = dir.split(/[\\/]/).pop() ?? '';
      const result = await this.loadOne(dir, name, services, config);
      registry.push(result.entry);
      if (result.module) modules.set(name, result.module);
      tools.push(...result.tools);
    }

    return { registry, modules, tools };
  }

  private async loadOne(
    dir: string,
    name: string,
    services: SharedServices,
    config: NexusConfig,
  ): Promise<{ entry: ModuleRegistryEntry; module: NexusModule | null; tools: RegisteredTool[] }> {
    const log = this.logger.child({ module: name });

    if (config.modules.disabled.includes(name)) {
      log.info('module disabled in config, skipping');
      return {
        entry: this.disabledEntry(name),
        module: null,
        tools: [],
      };
    }

    const enabledList = config.modules.enabled;
    const enableAll = enabledList.length === 0;
    if (!enableAll && !enabledList.includes(name)) {
      log.info('module not in enabled list, skipping');
      return {
        entry: this.disabledEntry(name),
        module: null,
        tools: [],
      };
    }

    const indexPath = this.findIndex(dir);
    if (!indexPath) {
      log.warn('no index.ts/index.js found, skipping');
      return {
        entry: {
          name,
          version: 'unknown',
          description: '',
          status: 'error',
          tools: [],
          loadedAt: new Date(),
          error: 'index.ts not found',
        },
        module: null,
        tools: [],
      };
    }

    let module: NexusModule | null = null;
    const registrar = new ToolRegistrar({
      module: name,
      logger: log,
      rateLimiter: services.rateLimiter,
    });

    try {
      const fileUrl = pathToFileURL(resolve(indexPath)).href;
      const imported = (await import(fileUrl)) as Record<string, unknown>;
      const candidate =
        (imported.default as NexusModule | undefined) ??
        this.findModuleExport(imported, name);

      if (!candidate || typeof candidate.register !== 'function') {
        throw new Error('module does not export a valid NexusModule (missing register)');
      }

      module = candidate;
      const moduleConfig = (await this.resolveModuleConfig(module, services, name)) as ModuleConfigBase;
      await module.register(registrar, moduleConfig, services);

      log.info({ tools: registrar.tools.length }, 'module loaded');
      return {
        entry: {
          name: module.name,
          version: module.version,
          description: module.description,
          status: 'active',
          tools: registrar.tools.map((t) => t.name),
          loadedAt: new Date(),
        },
        module,
        tools: registrar.tools,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log.error({ error: message }, 'failed to load module');
      return {
        entry: {
          name,
          version: module?.version ?? 'unknown',
          description: module?.description ?? '',
          status: 'error',
          tools: registrar.tools.map((t) => t.name),
          loadedAt: new Date(),
          error: message,
        },
        module: null,
        tools: [],
      };
    }
  }

  private findIndex(dir: string): string | null {
    const candidates = ['index.ts', 'index.js', 'dist/index.js'];
    for (const c of candidates) {
      const p = join(dir, c);
      if (existsSync(p)) return p;
    }
    return null;
  }

  private disabledEntry(name: string): ModuleRegistryEntry {
    return {
      name,
      version: 'unknown',
      description: '',
      status: 'disabled',
      tools: [],
      loadedAt: new Date(),
    };
  }

  private findModuleExport(
    exports: Record<string, unknown>,
    name: string,
  ): NexusModule | undefined {
    const camel = name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase());
    const candidateKeys = [
      `${camel}Module`,
      camel,
      'module',
      'nexusModule',
      'default',
    ];
    for (const key of candidateKeys) {
      const value = exports[key];
      if (isNexusModule(value)) return value;
    }
    for (const value of Object.values(exports)) {
      if (isNexusModule(value)) return value;
    }
    return undefined;
  }

  private async resolveModuleConfig(
    module: NexusModule,
    services: SharedServices,
    name: string,
  ): Promise<ModuleConfigBase> {
    if (!module.configSchema) return {};
    const loaded = services.config.loadModuleConfig(name, module.configSchema);
    return (loaded ?? {}) as ModuleConfigBase;
  }
}

function isNexusModule(value: unknown): value is NexusModule {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.name === 'string' &&
    typeof v.version === 'string' &&
    typeof v.register === 'function'
  );
}
