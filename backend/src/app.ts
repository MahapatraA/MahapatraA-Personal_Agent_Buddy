import { securityHeaders, limitOpenRequests } from './middleware/security.middleware';
import { rateLimit } from './middleware/rate-limit.middleware';
import { metricsHandler, observeRequests } from './observability/http';
import { observabilityConfig } from './observability/config';
import express, { Express } from 'express';
import { trustedProxy } from './config/proxy';
import { healthRouter } from './routes/health.routes';
import { authRouter } from './routes/auth.routes';
import { notFoundHandler } from './middleware/notFound.middleware';
import { createConversationRouter } from './routes/conversation.routes';
import { LockedVoiceService } from './voice/locked-voice';
import { createLockedVoiceRouter } from './routes/locked-voice.routes';
import { createChatRouter } from './routes/chat.routes';
import { ChatService } from './services/chat.service';
import { createCalendarRouter } from './routes/calendar.routes';
import { CalendarService } from './integrations/calendar/service';
import { createGoogleRouter } from './routes/google.routes';
import { EmailIntelligenceService } from './integrations/email-intelligence/service';
import { GoogleService } from './integrations/google/service';
import { createNotificationRouter } from './routes/notification.routes';
import { NotificationService } from './integrations/notifications/service';
import { createApplicationsRouter } from './routes/applications.routes';
import { createMonitoringRouter } from './routes/monitoring.routes';
import { DiscoveryService } from './discovery/service';
import { createDiscoveryRouter } from './routes/discovery.routes';
import { createJobsRouter } from './routes/jobs.routes';
import { createBriefingsRouter } from './routes/briefings.routes';
import { createMemoryRouter } from './routes/memory.routes';
import { createApprovalsRouter } from './routes/approvals.routes';
import { errorHandler } from './middleware/error.middleware';

export const createApp = (chatService = new ChatService(), googleService = new GoogleService(), intelligence = new EmailIntelligenceService(googleService), notifications = new NotificationService(), calendar = new CalendarService(), discovery = new DiscoveryService()): Express => {
  const app = express();

  app.set('trust proxy', trustedProxy());
  app.disable('x-powered-by');
  app.disable('etag');
  app.use(securityHeaders);
  app.all('/internal/metrics', metricsHandler(observabilityConfig().metricsToken));
  app.use(observeRequests());
  app.use('/api', rateLimit({ max: 300, windowMs: 60000, key: req => req.ip ?? 'unknown' }), limitOpenRequests(64));
  app.use(express.json({ limit: '32kb', inflate: false }));

  app.use('/api/health', healthRouter);
  app.use('/api/auth', authRouter);
  app.use('/api/conversations', createConversationRouter());
  const lockedVoice=new LockedVoiceService();
  app.use('/api/chat', createChatRouter(chatService,googleService,(owner,family,scope)=>lockedVoice.revokeConsent(owner,family,scope)));
  app.use('/api/locked-voice', createLockedVoiceRouter(lockedVoice));
  app.use('/api/integrations/calendar', createCalendarRouter(calendar));
  app.use('/api/integrations/google', createGoogleRouter(googleService, intelligence));
  app.use('/api/notifications', createNotificationRouter(notifications));

  app.use('/api/approvals', createApprovalsRouter());
  app.use('/api/memory', createMemoryRouter());
  app.use('/api/briefings', createBriefingsRouter(undefined, undefined, googleService, calendar));
  app.use('/api/applications', createApplicationsRouter());
  app.use('/api/job-monitoring', createMonitoringRouter());
  app.use('/api/job-discovery', createDiscoveryRouter(discovery));
  app.use('/api/jobs', createJobsRouter());
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
};

export const app = createApp();
