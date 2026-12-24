import express, { Express } from 'express';
import { healthRouter } from './routes/health.routes';
import { authRouter } from './routes/auth.routes';
import { notFoundHandler } from './middleware/notFound.middleware';
import { createConversationRouter } from './routes/conversation.routes';
import { createChatRouter } from './routes/chat.routes';
import { ChatService } from './services/chat.service';
import { createGoogleRouter } from './routes/google.routes';
import { EmailIntelligenceService } from './integrations/email-intelligence/service';
import { GoogleService } from './integrations/google/service';
import { errorHandler } from './middleware/error.middleware';

export const createApp = (chatService = new ChatService(), googleService = new GoogleService(), intelligence = new EmailIntelligenceService(googleService)): Express => {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '32kb' }));

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/conversations', createConversationRouter());
  app.use('/api/chat', createChatRouter(chatService));
  app.use('/api/integrations/google', createGoogleRouter(googleService, intelligence));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

export const app = createApp();
