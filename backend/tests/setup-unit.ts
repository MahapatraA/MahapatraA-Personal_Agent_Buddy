import { vi } from 'vitest';
// Route contract tests use synthetic signed sessions and mocked service dependencies.
// Integration tests never load this fixture; live family checks use PostgreSQL there.
vi.mock('../src/services/session.service', () => ({ isActiveSession: vi.fn().mockResolvedValue(true) }));
