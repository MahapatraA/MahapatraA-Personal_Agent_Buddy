export function parseDatabaseUrl(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }

  let parsed: URL;

  try {
    parsed = new URL(value);
  } catch {
    throw new Error('Invalid DATABASE_URL: expected a valid PostgreSQL connection URL.');
  }

  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('Invalid DATABASE_URL: expected a postgresql:// connection URL.');
  }

  return value;
}

export function validateProductionDatabaseUrl(databaseUrl: string, source: NodeJS.ProcessEnv): void {
  const url = new URL(databaseUrl);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.searchParams.has('host') || url.searchParams.has('hostaddr') || url.searchParams.has('ssl') ||
      url.searchParams.has('uselibpqcompat') || url.searchParams.getAll('sslmode').length > 1 ||
      (!loopback && url.searchParams.get('sslmode') !== 'verify-full') ||
      (url.searchParams.has('sslmode') && !['verify-full'].includes(url.searchParams.get('sslmode')!))) {
    throw new Error('Production DATABASE_URL requires verified TLS for remote connections.');
  }
  if (source.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('TLS verification must not be disabled in production.');
}
