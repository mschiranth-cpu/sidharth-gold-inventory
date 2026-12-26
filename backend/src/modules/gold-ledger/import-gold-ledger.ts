/** One-time Gold Ledger import. Pass the private payload from the workbook exporter. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { parseArgs } from 'node:util';
import { ledgerDate, stages, purities } from './gold-ledger.schema';

const sourceRow = z.object({
  id: z.string().uuid(), workbook: z.enum(['Kishan.xlsx', 'polish.xlsx', 'DETAILS 2.xlsx']),
  sheet: z.string().min(1).max(100), rowNumber: z.number().int().positive(),
  cells: z.array(z.object({ column: z.string().regex(/^[A-Z]{1,3}$/), type: z.string(),
    value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
    cached: z.union([z.string(), z.number(), z.boolean(), z.null()]).optional(),
    cachedType: z.string().optional() })).min(1),
});
const entry = z.object({
  id: z.string().uuid(), sourceRowId: z.string().uuid(), section: z.enum(['filling', 'polish', 'factory']),
  entryDate: ledgerDate.nullable(), purity: z.enum(purities),
  stage: z.enum([...stages, 'Polish register']), description: z.string(),
  sortOrder: z.number().int().positive(), values: z.record(z.unknown()),
});
const payloadSchema = z.object({
  version: z.literal(1),
  manifest: z.object({ workbooks: z.array(z.object({ name: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/),
    sheets: z.array(z.object({ name: z.string(), rows: z.number().int().nonnegative() })) })).length(3),
    counts: z.object({ sourceRows: z.number().int().positive(), entries: z.number().int().positive(),
      filling: z.number().int().nonnegative(), polish: z.number().int().nonnegative(), factory: z.number().int().nonnegative(),
      originalChecks: z.number().int().nonnegative(), originalFlags: z.number().int().nonnegative() }),
    legacy: z.object({ factoryFlows: z.array(z.unknown()), flags: z.array(z.unknown()),
      fillingPeriods: z.array(z.unknown()), polishMonthly: z.array(z.unknown()), polishVolMonthly: z.array(z.unknown()) }) }),
  rows: z.array(sourceRow).max(100_000),
  entries: z.array(entry).max(100_000),
}).strict();

const batchSize = 250;
const importId = 'sidharth-inventory-reference-v1';

async function main() {
  const { values: args } = parseArgs({ options: {
    input: { type: 'string' }, apply: { type: 'boolean' }, 'expect-database': { type: 'string' },
  } });
  if (!args.input) throw new Error('Supply --input with the prepared private JSON file.');
  const raw = await readFile(args.input);
  const payload = payloadSchema.parse(JSON.parse(raw.toString('utf8')));
  const { counts, workbooks, legacy } = payload.manifest;
  const sourceIds = new Set(payload.rows.map((row) => row.id));
  function requireCount(actual: number, expected: number, name: string) {
    if (actual !== expected) throw new Error('Import count mismatch for ' + name);
  }
  requireCount(payload.rows.length, counts.sourceRows, 'source rows');
  requireCount(sourceIds.size, counts.sourceRows, 'unique source rows');
  requireCount(payload.entries.length, counts.entries, 'entries');
  requireCount(new Set(payload.entries.map((row) => row.id)).size, counts.entries, 'unique entries');
  requireCount(legacy.factoryFlows.length, counts.originalChecks, 'original handoff checks');
  requireCount(legacy.flags.length, counts.originalFlags, 'original flags');
  for (const section of ['filling', 'polish', 'factory'] as const) {
    requireCount(payload.entries.filter((row) => row.section === section).length, counts[section], section);
  }
  const sheetCounts = new Map<string, number>();
  for (const row of payload.rows) {
    const key = row.workbook + '/' + row.sheet;
    sheetCounts.set(key, (sheetCounts.get(key) ?? 0) + 1);
  }
  const known = new Set<string>();
  for (const book of workbooks) {
    for (const sheet of book.sheets) {
      const key = book.name + '/' + sheet.name;
      if (known.has(key)) throw new Error('Duplicate sheet in the import manifest.');
      known.add(key);
      requireCount(sheetCounts.get(key) ?? 0, sheet.rows, 'sheet source rows');
    }
  }
  if ([...sheetCounts.keys()].some((key) => !known.has(key)) || payload.entries.some((row) => !sourceIds.has(row.sourceRowId))) {
    throw new Error('Invalid workbook source mapping.');
  }
  const fingerprint = createHash('sha256').update(raw).digest('hex');
  if (!args.apply) {
    console.log(JSON.stringify({ status: 'validated', ...counts, fingerprint }));
    return;
  }
  if (!args['expect-database'] || !process.env.DATABASE_URL) {
    throw new Error('Set DATABASE_URL explicitly and supply --expect-database to apply.');
  }

  const prisma = new PrismaClient();
  try {
    const rows = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    if (rows[0]?.name !== args['expect-database']) throw new Error('The connected database does not match --expect-database.');
    const status = await prisma.$transaction(async (tx) => {
      const existing = await tx.goldLedgerImport.findUnique({ where: { id: importId } });
      if (existing) {
        if ((existing.manifest as Prisma.JsonObject).fingerprint !== fingerprint) {
          throw new Error('An earlier reference import exists with a different fingerprint. Review differences instead of overwriting saved entries.');
        }
      } else {
        await tx.goldLedgerImport.create({
          data: { id: importId, manifest: { ...payload.manifest, fingerprint } as Prisma.InputJsonValue },
        });
        for (let i = 0; i < payload.rows.length; i += batchSize) {
          const data = payload.rows.slice(i, i + batchSize).map((row) => ({ ...row, importId }));
          await tx.goldLedgerSourceRow.createMany({ data });
        }
        for (let i = 0; i < payload.entries.length; i += batchSize) {
          const data = payload.entries.slice(i, i + batchSize).map((row) => ({
            ...row, values: row.values as Prisma.InputJsonValue, importId,
          }));
          await tx.goldLedgerEntry.createMany({ data });
        }
      }
      requireCount(await tx.goldLedgerSourceRow.count({ where: { importId } }), counts.sourceRows, 'saved source rows');
      for (const section of ['filling', 'polish', 'factory'] as const) {
        requireCount(await tx.goldLedgerEntry.count({ where: { section, importId } }), counts[section], 'saved ' + section);
      }
      return existing ? 'already_imported' : 'imported';
    }, { isolationLevel: 'Serializable', timeout: 120_000 });
    console.log(JSON.stringify({ status, ...counts, fingerprint }));
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const safe = error instanceof Prisma.PrismaClientKnownRequestError || error instanceof Prisma.PrismaClientInitializationError
    ? 'Database operation failed. Confirm the database connection, migration and import permissions.'
    : error instanceof z.ZodError ? 'Invalid import payload: ' + error.issues.slice(0, 5).map((issue) => issue.path.join('.')).join(', ')
    : error instanceof Error ? error.message : 'Import failed.';
  console.error(safe);
  process.exitCode = 1;
});
