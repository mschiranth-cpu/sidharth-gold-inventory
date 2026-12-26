import { Prisma } from '@prisma/client';
import { prisma } from '../../config/database';
import { computeLedger, summarizeFactory, summarizeFilling, summarizePolish, type Source, type LedgerFlow } from './gold-ledger.analysis';
import { ledgerDate, type EntryInput, type ListInput, type ReviewInput } from './gold-ledger.schema';

export class LedgerError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const sourceLocation = { select: { id: true, workbook: true, sheet: true, rowNumber: true } } as const;

function whereFor(query: ListInput): Prisma.GoldLedgerEntryWhereInput {
  const { section, q, from, to, purity, stage } = query;
  const search = q?.replace(/[\\%_]/g, '\\$&');
  return {
    section, purity, stage,
    entryDate: from || to ? { gte: from, lte: to } : undefined,
    OR: search ? [
      { description: { contains: search, mode: 'insensitive' } },
      { source: { sheet: { contains: search, mode: 'insensitive' } } },
      ...(/^\d+$/.test(q!) && Number(q) <= 1_000_000
        ? [{ source: { rowNumber: Number(q) } }, { values: { path: ['sin'], equals: Number(q) } },
          { values: { path: ['source_ref'], equals: Number(q) } }] : []),
    ] : undefined,
  };
}

export async function listEntries(query: ListInput) {
  const where = whereFor(query);
  const requestedPage = prisma.goldLedgerEntry.findMany({
    where, include: { source: sourceLocation }, skip: (query.page - 1) * query.limit, take: query.limit,
    orderBy: [{ entryDate: { sort: 'desc', nulls: 'last' } }, { sortOrder: 'desc' }, { id: 'desc' }],
  });
  const { section } = query;
  if (!section || section === 'handoff') {
    const [total, entries] = await prisma.$transaction([prisma.goldLedgerEntry.count({ where }), requestedPage]);
    return { total, entries, metrics: null };
  }
  const [rows, entries] = await prisma.$transaction([
    prisma.goldLedgerEntry.findMany({
      where,
      select: { entryDate: true, description: true, stage: true, values: true, revision: true, importId: true, sourceRowId: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),
    requestedPage,
  ], { isolationLevel: 'RepeatableRead' });
  const metrics = section === 'filling' ? summarizeFilling(rows) : section === 'polish' ? summarizePolish(rows) : summarizeFactory(rows);
  return { total: rows.length, entries, metrics };
}

export async function entryDetail(id: string) {
  const entry = await prisma.goldLedgerEntry.findUnique({ where: { id }, include: { source: true } });
  if (!entry) throw new LedgerError(404, 'Ledger entry not found.');
  const changes = await prisma.goldLedgerChange.findMany({
    where: { recordId: id }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20,
  });
  return { entry, changes };
}

function writeValues(input: EntryInput) {
  const { values } = input;
  if (input.section === 'handoff' && !input.entryDate) throw new LedgerError(400, 'Enter the sent date.');
  if (input.section === 'handoff' && input.values.sent === null) throw new LedgerError(400, 'Enter the sent weight.');
  if (input.section === 'handoff' && input.values.received !== null && !input.values.receivedDate) {
    throw new LedgerError(400, 'Enter the receipt date when a received weight is recorded.');
  }
  if (input.section === 'factory' && input.values.gross_return_parts.length) {
    const total = input.values.gross_return_parts.reduce((sum, part) => sum + part, 0);
    if (input.values.gross_return_weight === null || Math.abs(input.values.gross_return_weight - total) > 0.0001) {
      throw new LedgerError(400, 'Gross return components must add up to the gross return weight.');
    }
  }
  return { ...input, values: { ...values, details: input.description, date: input.entryDate } };
}

export async function saveEntry(input: EntryInput, actorId: string, edit?: { id: string; revision: number }) {
  const data = writeValues(input);
  return prisma.$transaction(async (tx) => {
    if (!edit) {
      if (!input.entryDate) throw new LedgerError(400, 'Enter the date for the new entry.');
      if (!input.description) throw new LedgerError(400, 'Enter a description for the new entry.');
      const entry = await tx.goldLedgerEntry.create({ data });
      await tx.goldLedgerChange.create({
        data: { actorId, recordId: entry.id, action: 'create', after: data },
      });
      return entry;
    }
    const prior = await tx.goldLedgerEntry.findUnique({ where: { id: edit.id } });
    if (!prior) throw new LedgerError(404, 'Ledger entry not found.');
    if (prior.section !== input.section) throw new LedgerError(400, 'The register type cannot be changed.');
    if (prior.description && !input.description) throw new LedgerError(400, 'Enter a description.');

    const updated = await tx.goldLedgerEntry.updateMany({
      where: { id: edit.id, revision: edit.revision },
      data: { ...data, values: { ...(prior.values as Prisma.JsonObject), ...data.values },
        revision: { increment: 1 } },
    });
    if (!updated.count) throw new LedgerError(409, 'This entry changed since you opened it. Reload it before saving.');
    const entry = await tx.goldLedgerEntry.findUniqueOrThrow({ where: { id: edit.id } });
    await tx.goldLedgerChange.create({
      data: { actorId, recordId: entry.id, action: 'edit',
        before: { date: prior.entryDate, purity: prior.purity, stage: prior.stage, description: prior.description,
          values: prior.values as Prisma.InputJsonValue },
        after: { ...data, values: entry.values as Prisma.InputJsonValue } },
    });
    return entry;
  });
}

export async function getLedgerAnalysis(query: Pick<ListInput, 'from' | 'to' | 'purity'>) {
  const [entries, imports, savedReviews, originalEdits] = await prisma.$transaction([
    prisma.goldLedgerEntry.findMany({
      include: { source: sourceLocation }, orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
    }),
    prisma.goldLedgerImport.findFirst({ orderBy: { importedAt: 'desc' } }),
    prisma.goldLedgerReview.findMany(),
    prisma.goldLedgerChange.findMany({ where: { action: 'edit' },
      distinct: ['recordId'], select: { recordId: true, before: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
  ], { isolationLevel: 'RepeatableRead' });
  const manifest = imports?.manifest as { counts?: Record<string, number>; legacy?: Source; workbooks?: unknown[] } | undefined;
  const computed = computeLedger(entries, manifest?.legacy, query, originalEdits);
  const reviews = new Map(savedReviews.map((item) => [item.id, item]));
  const addReview = <T extends { id: string }>(item: T) => ({ ...item, review: reviews.get(item.id) ?? null });
  return {
    ...computed,
    flows: computed.flows.map(addReview),
    findings: computed.findings.map(addReview),
    importSummary: manifest ? { counts: manifest.counts, workbooks: manifest.workbooks, importedAt: imports!.importedAt } : null,
  };
}

export async function saveReview(id: string, input: ReviewInput, actorId: string) {
  const analysis = await getLedgerAnalysis({});
  if (!analysis.flows.some((flow: LedgerFlow) => flow.id === id) && !analysis.findings.some((finding) => finding.id === id)) {
    throw new LedgerError(404, 'The item has changed. Refresh the review list.');
  }
  return prisma.$transaction(async (tx) => {
    const prior = await tx.goldLedgerReview.findUnique({ where: { id } });
    const values = { status: input.status, note: input.note };
    const conflict = () => new LedgerError(409, 'This review changed since you opened it. Reload it before saving.');
    if ((prior?.revision ?? 0) !== input.revision) throw conflict();
    if (prior) {
      const saved = await tx.goldLedgerReview.updateMany({ where: { id, revision: input.revision },
        data: { ...values, revision: { increment: 1 } } });
      if (!saved.count) throw conflict();
    } else {
      try {
        await tx.goldLedgerReview.create({ data: { id, ...values } });
      } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw conflict();
        throw error;
      }
    }
    await tx.goldLedgerChange.create({
      data: { recordId: id, actorId, action: 'review', before: prior ? { status: prior.status, note: prior.note } : undefined,
        after: values },
    });
    return tx.goldLedgerReview.findUniqueOrThrow({ where: { id } });
  });
}

export async function listArchive(query: { workbook?: string; sheet?: string; row?: number; page: number; limit: number }) {
  const where = { workbook: query.workbook, sheet: query.sheet, rowNumber: query.row };
  const [total, archived] = await prisma.$transaction([
    prisma.goldLedgerSourceRow.count({ where }),
    prisma.goldLedgerSourceRow.findMany({ where, orderBy: [{ workbook: 'asc' }, { sheet: 'asc' }, { rowNumber: 'asc' }],
      skip: (query.page - 1) * query.limit, take: query.limit }),
  ]);
  return { total, archived };
}
