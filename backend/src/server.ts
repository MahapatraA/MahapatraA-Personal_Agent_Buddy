import { Server } from 'node:http';
import { app } from './app';
import { env } from './config/env';
import { closeDatabase } from './db/client';

const server: Server = app.listen(env.port, () => {
  console.log(`Buddy backend listening on port ${env.port} [${env.nodeEnv}]`);
});

server.on('error', (error) => {
  console.error('Failed to start Buddy backend:', error);
  process.exit(1);
});

let shuttingDown = false;
const shutdown = (signal: NodeJS.Signals): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  const deadline = setTimeout(() => process.exit(1), 15000);
  deadline.unref();
  console.log(`Received ${signal}. Shutting down Buddy backend.`);

  server.close(async (error?: Error) => {
    if (error) {
      console.error('Error while shutting down:', error);
      process.exit(1);
    }

    try {
      await closeDatabase();
      clearTimeout(deadline);
      process.exit(0);
    } catch {
      process.exit(1);
    }
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
