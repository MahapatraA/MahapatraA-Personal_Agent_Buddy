import type { RegisteredTool } from './registry';

/** M4 deliberately permits only read tools explicitly granted by trusted backend code. */
export class PolicyEngine {
  private readonly allowed: ReadonlySet<string>;
  constructor(allowedTools: Iterable<string>) { this.allowed = new Set(allowedTools); }
  permits(tool: RegisteredTool): boolean {
    return tool.risk === 'read' && this.allowed.has(tool.spec.name);
  }
}
