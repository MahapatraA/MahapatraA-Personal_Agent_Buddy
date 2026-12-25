import { Request, Response } from 'express';

export const notFoundHandler = (_req: Request, res: Response): void => {
  res.status(404).json({
    error: {
      status: 404,
      message: 'Route not found.',
      requestId: res.getHeader('X-Request-ID')
    }
  });
};
