import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import dotenv from 'dotenv';

const SECRET_PATTERN = /\$\{([A-Z0-9_]+)\}/g;

export class SecretsManager {
  private secrets: Map<string, string> = new Map();
  private envPath: string;

  constructor(envPath: string = '.env') {
    this.envPath = resolve(envPath);
    this.load();
  }

  load(): void {
    this.secrets.clear();

    try {
      const raw = readFileSync(this.envPath, 'utf8');
      const parsed = dotenv.parse(raw);
      for (const [key, value] of Object.entries(parsed)) {
        this.secrets.set(key, value);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !this.secrets.has(key)) {
        this.secrets.set(key, value);
      }
    }
  }

  get(key: string): string | undefined {
    return this.secrets.get(key);
  }

  require(key: string): string {
    const value = this.secrets.get(key);
    if (value === undefined || value === '') {
      throw new Error(`Required secret "${key}" is not set`);
    }
    return value;
  }

  has(key: string): boolean {
    const value = this.secrets.get(key);
    return value !== undefined && value !== '';
  }

  resolveString(input: string): string {
    return input.replace(SECRET_PATTERN, (_match, key: string) => {
      const value = this.secrets.get(key);
      return value ?? '';
    });
  }

  resolveDeep<T>(value: T): T {
    if (value === null || value === undefined) return value;

    if (typeof value === 'string') {
      return this.resolveString(value) as unknown as T;
    }

    if (Array.isArray(value)) {
      return value.map((item) => this.resolveDeep(item)) as unknown as T;
    }

    if (typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = this.resolveDeep(v);
      }
      return out as unknown as T;
    }

    return value;
  }
}
