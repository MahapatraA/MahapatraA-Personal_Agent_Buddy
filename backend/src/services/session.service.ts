import { getDatabase } from '../db/client';
import { hasActiveRefreshFamily } from '../repositories/refresh-token.repository';

export function isActiveSession(userId: string, familyId: string): Promise<boolean> {
  return hasActiveRefreshFamily(getDatabase(), userId, familyId, new Date());
}
