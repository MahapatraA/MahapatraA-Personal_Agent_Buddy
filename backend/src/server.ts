import { telemetry } from './observability/telemetry';
import { Server } from 'node:http';
import { app } from './app';
import { env } from './config/env';
import { closeDatabase } from './db/client';
import { jobsConfig } from './jobs/config';

if (env.isProduction) jobsConfig(); // Fail startup for invalid enabled worker configuration.

const server: Server = app.listen(env.port, () => {
  telemetry.record('service_event', 'api', 'started');
});

server.headersTimeout = 15000;
server.requestTimeout = 30000;
server.keepAliveTimeout = 5000;
server.maxHeadersCount = 64;

server.on('error', () => {
  telemetry.record('service_event', 'api', 'fatal');
  process.exit(1);
});

let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();

  server.close(async (error?: Error) => {
    if (error) {
      telemetry.record('service_event', 'api', 'fatal');
      process.exit(1);
    }

    try {
      await closeDatabase();
      clearTimeout(deadline);
      telemetry.record('service_event', 'api', 'stopped');
      process.exit(0);
    } catch {
      telemetry.record('service_event', 'api', 'fatal');
      process.exit(1);
    }
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

const fatal = () => { telemetry.record('service_event', 'api', 'fatal'); process.exit(1); };
process.on('uncaughtException', fatal);
process.on('unhandledRejection', fatal);
