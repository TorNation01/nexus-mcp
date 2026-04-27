import type { ClientIdentity, NexusConfig } from '../types.js';

export class AccessControl {
  private config: NexusConfig;

  constructor(config: NexusConfig) {
    this.config = config;
  }

  updateConfig(config: NexusConfig): void {
    this.config = config;
  }

  canAccessModule(client: ClientIdentity, moduleName: string): boolean {
    const role = this.config.roles[client.role];
    if (!role) return false;
    if (role.modules === '*') return true;
    for (const entry of role.modules) {
      if (entry === moduleName) return true;
      if (entry.endsWith('*') && entry.length > 1) {
        const prefix = entry.slice(0, -1);
        if (moduleName.startsWith(prefix)) return true;
      }
    }
    return false;
  }

  canAccessTool(client: ClientIdentity, toolName: string): boolean {
    const moduleName = this.extractModuleName(toolName);
    if (!moduleName) return false;
    return this.canAccessModule(client, moduleName);
  }

  filterTools(client: ClientIdentity, tools: string[]): string[] {
    return tools.filter((t) => this.canAccessTool(client, t));
  }

  private extractModuleName(toolName: string): string | null {
    const dotIdx = toolName.indexOf('.');
    if (dotIdx > 0) return toolName.slice(0, dotIdx);
    const usIdx = toolName.indexOf('_');
    if (usIdx > 0) return toolName.slice(0, usIdx);
    return null;
  }
}
