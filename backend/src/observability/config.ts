export type LogLevel = 'info' | 'warn' | 'error' | 'off';
export interface ObservabilityConfig {
  level: LogLevel;
  metricsToken?: string;
  workerMetricsPort?: number;
}
export function observabilityConfig(source: NodeJS.ProcessEnv = process.env): ObservabilityConfig {
  const level = source.LOG_LEVEL ?? (source.NODE_ENV === 'test' ? 'off' : 'info');
  if (level !== 'info' && level !== 'warn' && level !== 'error' && level !== 'off') {
    throw new Error('Invalid LOG_LEVEL.');
  }
  const token = source.METRICS_TOKEN || undefined;
  if (token && !/^[A-Za-z0-9_-]{32,256}$/.test(token)) throw new Error('Invalid METRICS_TOKEN.');
  const port = source.WORKER_METRICS_PORT ? Number(source.WORKER_METRICS_PORT) : undefined;
  if (port !== undefined && (!token || !Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new Error('WORKER_METRICS_PORT requires METRICS_TOKEN and a valid port.');
  }
  return { level, metricsToken: token, workerMetricsPort: port };
}
