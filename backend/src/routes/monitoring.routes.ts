import { Router } from 'express';
import { authenticate } from '../middleware/auth.middleware';
import { rateLimit } from '../middleware/rate-limit.middleware';
import { parse, userId } from '../controllers/conversation.controller';
import { HttpError } from '../errors/http-error';
import { jobsConfig } from '../jobs/config';
import { discoveryConfig } from '../discovery/source';
import { MonitoringRepository } from '../monitoring/repository';
import { monitoringSettingsSchema, sourceFingerprint } from '../monitoring/types';

export function createMonitoringRouter(repository = new MonitoringRepository(), jobsEnabled = () => !!jobsConfig(), config = discoveryConfig) {
  const router = Router();
  router.use(authenticate, (_req, res, next) => { res.set('Cache-Control', 'no-store'); next(); }, rateLimit({ max: 30, windowMs: 60000, key: req => req.user!.id }));
  router.get('/settings', async (req, res) => {
    const sources = config(), fingerprint = sourceFingerprint(sources), stored = await repository.settings(userId(req));
    res.json({ ...stored, available: jobsEnabled() && sources.length > 0, sources, currentSourceFingerprint: fingerprint, needsConsent: stored.enabled && stored.sourceFingerprint !== fingerprint });
  });
  router.put('/settings', async (req, res) => {
    const { consent: _consent, ...input } = parse(monitoringSettingsSchema, req.body);
    const sources = config();
    if (!jobsEnabled() || !sources.length) throw new HttpError(503, 'Job monitoring is unavailable.');
    if (input.sourceFingerprint !== sourceFingerprint(sources)) throw new HttpError(409, 'Job sources or matching rules changed. Review and authorize the current boards.');
    res.json(await repository.configure(userId(req), input));
  });
  router.delete('/settings', async (req, res) => { await repository.disable(userId(req)); res.status(204).end(); });
  return router;
}
