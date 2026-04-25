import type { ClientConfig, ClientIdentity, NexusConfig } from '../types.js';

export class AuthService {
  private tokenIndex: Map<string, ClientConfig> = new Map();

  constructor(config: NexusConfig) {
    this.rebuild(config);
  }

  rebuild(config: NexusConfig): void {
    this.tokenIndex.clear();
    for (const client of config.clients) {
      if (!client.token) continue;
      this.tokenIndex.set(client.token, client);
    }
  }

  authenticate(authHeader: string | undefined): ClientIdentity | null {
    if (!authHeader) return null;
    const [scheme, token] = authHeader.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !token) return null;
    const client = this.tokenIndex.get(token.trim());
    if (!client) return null;
    return { id: client.id, role: client.role };
  }

  authenticateToken(token: string | undefined): ClientIdentity | null {
    if (!token) return null;
    const client = this.tokenIndex.get(token.trim());
    if (!client) return null;
    return { id: client.id, role: client.role };
  }
}
