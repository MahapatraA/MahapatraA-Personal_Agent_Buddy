import { Router } from 'express';
import {
  loginController,
  logoutController,
  meController,
  refreshController,
  registerController
} from '../controllers/auth.controller';
import { authIpLimit, authAccountLimit } from '../middleware/rate-limit.middleware';
import { authenticate } from '../middleware/auth.middleware';

export const authRouter = Router();

authRouter.post('/register', authIpLimit, authAccountLimit, registerController);
authRouter.post('/login', authIpLimit, authAccountLimit, loginController);
authRouter.post('/refresh', authIpLimit, refreshController);
authRouter.post('/logout', authIpLimit, logoutController);
authRouter.get('/me', authenticate, meController);
