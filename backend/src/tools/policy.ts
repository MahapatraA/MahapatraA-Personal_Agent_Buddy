import type { RegisteredTool } from './registry';

/** Backend grants are never inferred from model output. Writes can only be proposed for review. */
export class PolicyEngine {
  private readonly allowed: ReadonlySet<string>;
  private readonly proposals: ReadonlySet<string>;
  constructor(allowedTools: Iterable<string>, proposalTools: Iterable<string> = []) {
    this.allowed = new Set(allowedTools);
    this.proposals = new Set(proposalTools);
  }
  decision(tool: RegisteredTool): 'read' | 'approval' | 'deny' {
    if (!this.allowed.has(tool.spec.name)) return 'deny';
    if (tool.risk === 'read') return 'read';
    // High-risk actions stay denied until an explicitly implemented external execution protocol exists.
    if (tool.risk === 'write' && this.proposals.has(tool.spec.name)) return 'approval';
    return 'deny';
  }
  permits(tool: RegisteredTool): boolean { return this.decision(tool) !== 'deny'; }
}
