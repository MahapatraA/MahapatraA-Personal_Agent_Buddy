import { z } from 'zod';
import { memoryActionInput, reminderActionInput } from '../approvals/actions';
import { ToolRegistry } from './registry';
export function createBuiltinRegistry(now: () => Date = () => new Date()): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register({
    name: 'current_time', description: 'Get the current UTC time.', risk: 'read',
    input: z.strictObject({}), output: z.strictObject({ utc: z.string() }),
    execute: async () => ({ utc: now().toISOString() })
  });
  // These tools only produce proposals through the executor; a direct invoke cannot write.
  registry.register({
    name: 'memory_store', description: 'Propose saving an exact memory for user approval. Never saves directly.',
    risk: 'write', input: memoryActionInput, output: z.strictObject({}),
    execute: async () => { throw new Error('Approval required'); }
  });
  registry.register({
    name: 'schedule_reminder', description: 'Propose a generic push reminder at an exact ISO timestamp for user approval. Never schedules directly.',
    risk: 'write', input: reminderActionInput, output: z.strictObject({}),
    execute: async () => { throw new Error('Approval required'); }
  });
  return registry;
}
