import { randomUUID } from 'node:crypto';
import { REFRESH_TOKEN_TTL_SECONDS } from '../config/auth';
import { getDatabase } from '../db/client';
import { conflict, unauthorized } from '../errors/http-error';
import { isUniqueViolation } from '../errors/pg-error';
import { createUser, findUserByEmail, findUserById } from '../repositories/user.repository';
import { createRefreshToken, findRefreshTokenByHash, revokeRefreshTokenIfActive, lockRefreshFamily, revokeRefreshFamily } from '../repositories/refresh-token.repository';
import { User } from '../db/schema';
import { CredentialsInput, RefreshTokenInput } from '../validation/auth';
import { hashPassword, verifyPassword, verifyUnknownUser } from '../utils/password';
import { signAccessToken } from '../utils/jwt';
import { generateRefreshToken, hashRefreshToken } from '../utils/refresh-token';

export interface PublicUser {
  id: string;
  email: string;
}

export interface AuthSession {
  user: PublicUser;
  accessToken: string;
  refreshToken: string;
}

export interface TokenPair {
  accessToken: string;
  refreshToken: string;
}

function toPublicUser(user: User): PublicUser {
  return { id: user.id, email: user.email };
}

function refreshTokenExpiry(now: Date): Date {
  return new Date(now.getTime() + REFRESH_TOKEN_TTL_SECONDS * 1000);
}

export async function register(input: CredentialsInput): Promise<AuthSession> {
  const existing = await findUserByEmail(getDatabase(), input.email);

  if (existing !== undefined) {
    throw conflict('An account with this email already exists.');
  }

  const passwordHash = await hashPassword(input.password);
  const refreshToken = generateRefreshToken();
  const tokenHash = hashRefreshToken(refreshToken);
  const expiresAt = refreshTokenExpiry(new Date());

  let user: User;
  const familyId = randomUUID();

  try {
    user = await getDatabase().transaction(async (tx) => {
      const created = await createUser(tx, { email: input.email, passwordHash });
      await createRefreshToken(tx, { userId: created.id, familyId, tokenHash, expiresAt });
      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      throw conflict('An account with this email already exists.');
    }

    throw error;
  }

  return {
    user: toPublicUser(user),
    accessToken: signAccessToken(user.id, familyId),
    refreshToken
  };
}

async function issueSession(user: User): Promise<AuthSession> {
  const refreshToken = generateRefreshToken();
  const tokenHash = hashRefreshToken(refreshToken);
  const expiresAt = refreshTokenExpiry(new Date());

  const { familyId } = await createRefreshToken(getDatabase(), { userId: user.id, tokenHash, expiresAt });

  return {
    user: toPublicUser(user),
    accessToken: signAccessToken(user.id, familyId),
    refreshToken
  };
}

export async function login(input: CredentialsInput): Promise<AuthSession> {
  const user = await findUserByEmail(getDatabase(), input.email);

  if (user === undefined) {
    await verifyUnknownUser(input.password);
    throw unauthorized('Invalid email or password.');
  }

  const passwordMatches = await verifyPassword(user.passwordHash, input.password);

  if (!passwordMatches) {
    throw unauthorized('Invalid email or password.');
  }

  return issueSession(user);
}

export async function refresh(input: RefreshTokenInput): Promise<TokenPair> {
  const presentedHash = hashRefreshToken(input.refreshToken);
  const newRefreshToken = generateRefreshToken();
  const newTokenHash = hashRefreshToken(newRefreshToken);

  const session = await getDatabase().transaction(async (tx) => {
    const initial = await findRefreshTokenByHash(tx, presentedHash);
    if (!initial) return undefined;
    await lockRefreshFamily(tx, initial.familyId);
    const record = await findRefreshTokenByHash(tx, presentedHash);
    const now = new Date();
    if (!record || record.expiresAt <= now) return undefined;
    if (record.revokedAt !== null) {
      await revokeRefreshFamily(tx, record.familyId, now);
      return undefined; // commit revocation before returning an error
    }
    const revokedId = await revokeRefreshTokenIfActive(tx, presentedHash, now);
    if (!revokedId) return undefined;
    await createRefreshToken(tx, {
      userId: record.userId, familyId: record.familyId,
      tokenHash: newTokenHash, expiresAt: record.expiresAt
    });
    return { userId: record.userId, familyId: record.familyId };
  });

  if (!session) throw unauthorized('Invalid or expired refresh token.');

  return {
    accessToken: signAccessToken(session.userId, session.familyId),
    refreshToken: newRefreshToken
  };
}

export async function logout(input: RefreshTokenInput): Promise<{ message: string }> {
  const tokenHash = hashRefreshToken(input.refreshToken);

  await getDatabase().transaction(async (tx) => {
    const record = await findRefreshTokenByHash(tx, tokenHash);
    if (!record) return;
    await lockRefreshFamily(tx, record.familyId);
    await revokeRefreshFamily(tx, record.familyId, new Date());
  });

  return { message: 'Logged out successfully' };
}

export async function getCurrentUser(userId: string): Promise<{ user: PublicUser }> {
  const user = await findUserById(getDatabase(), userId);

  if (user === undefined) {
    throw unauthorized('Authentication required.');
  }

  return { user: toPublicUser(user) };
}
