import { Request, Response } from 'express';
import { checkDatabaseConnection } from '../db/health';
import { env } from '../config/env';

export const getHealth = (_req: Request, res: Response): void => {
  res.status(200).json({
    status: 'ok',
    environment: env.nodeEnv,
    timestamp: new Date().toISOString()
  });
};

export const getReadiness = async (_req: Request, res: Response): Promise<void> => {
  try {
    await checkDatabaseConnection();
    res.status(200).json({ status: 'ready' });
  } catch {
    res.status(503).json({ status: 'not_ready' });
  }
};
