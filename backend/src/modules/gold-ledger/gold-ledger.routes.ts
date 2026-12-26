import { Router, type Request, type Response, type RequestHandler } from 'express';
import { UserRole } from '@prisma/client';
import { z, ZodError } from 'zod';
import { authenticate } from '../auth/auth.middleware';
import type { AuthenticatedRequest } from '../auth/auth.types';
import { entryInput, entryUpdate, listInput, reviewInput } from './gold-ledger.schema';
import { entryDetail, getLedgerAnalysis, LedgerError, listArchive, listEntries, saveEntry, saveReview } from './gold-ledger.service';

const router = Router();
const ownerEmail = 'ativa.web.it@gmail.com';
const currentUser = (req: Request) => (req as AuthenticatedRequest).user;
const isOwner = (req: Request) => {
  const user = currentUser(req);
  return user?.role === UserRole.ADMIN && user.email === ownerEmail;
};
const send = (res: Response, data: unknown, code = 200) => res.status(code).json({ success: true, data });
const fail = (res: Response, status: number, message: string) =>
  res.status(status).json({ success: false, error: { message } });

function handle(run: (req: Request, res: Response) => Promise<unknown>): RequestHandler {
  return async (req, res, next) => {
    try { await run(req, res); }
    catch (error) {
      if (error instanceof LedgerError) { fail(res, error.status, error.message); return; }
      if (error instanceof ZodError) { fail(res, 400, error.issues[0]?.message || 'Invalid ledger values.'); return; }
      next(error);
    }
  };
}

router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
router.use(authenticate);
router.get('/access', (req, res) => { send(res, { allowed: isOwner(req) }); });
router.use((req, res, next) => {
  if (!isOwner(req)) { fail(res, 403, 'Gold Ledger access is restricted to its administrator.'); return; }
  next();
});

const entryId = z.string().uuid();
router.get('/entries', handle(async (req, res) => send(res, await listEntries(listInput.parse(req.query)))));
router.get('/entries/:id', handle(async (req, res) => send(res, await entryDetail(entryId.parse(req.params.id)))));
router.post('/entries', handle(async (req, res) => send(res, await saveEntry(entryInput.parse(req.body), currentUser(req).userId), 201)));
router.put('/entries/:id', handle(async (req, res) => {
  const { entry, revision } = entryUpdate.parse(req.body);
  return send(res, await saveEntry(entry, currentUser(req).userId, { id: entryId.parse(req.params.id), revision }));
}));
router.get('/analysis', handle(async (req, res) => send(res, await getLedgerAnalysis(listInput.parse(req.query)))));
router.put('/reviews/:id', handle(async (req, res) => send(res, await saveReview(
  z.string().regex(/^(flow|finding)-[a-f0-9]{32}$/).parse(req.params.id), reviewInput.parse(req.body), currentUser(req).userId,
))));
router.get('/archive', handle(async (req, res) => send(res, await listArchive(z.object({
  workbook: z.string().max(100).optional(), sheet: z.string().max(100).optional(),
  row: z.coerce.number().int().positive().max(1_048_576).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(50).default(25),
}).parse(req.query)))));

export default router;
