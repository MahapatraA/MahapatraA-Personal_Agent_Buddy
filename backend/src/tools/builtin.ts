import { z } from 'zod';
import { ToolRegistry } from './registry';
export function createBuiltinRegistry(now: () => Date = () => new Date()): ToolRegistry {
  const registry = new ToolRegistry();
  registry.register({
    name: 'current_time', description: 'Get the current UTC time.', risk: 'read',
    input: z.strictObject({}), output: z.strictObject({ utc: z.string() }),
    execute: async () => ({ utc: now().toISOString() })
  });
  return registry;
}
