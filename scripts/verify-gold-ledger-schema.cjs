const fs = require('node:fs');
const path = require('node:path');

async function verify(backend) {
  const fromBackend = (dependency) => require(path.join(backend, 'node_modules', dependency));
  const settings = fromBackend('dotenv').parse(fs.readFileSync(path.join(backend, '.env')));
  const url = new URL(settings.DATABASE_URL);
  if (!['localhost', '127.0.0.1'].includes(url.hostname) ||
      decodeURIComponent(url.pathname) !== '/gold_inventory_db' ||
      (url.searchParams.get('schema') || 'public') !== 'public') {
    throw new Error('Unexpected production database target');
  }

  const { PrismaClient } = fromBackend('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url: url.href } } });
  try {
    const [result] = await prisma.$queryRaw`
      SELECT current_database() = 'gold_inventory_db'
        AND EXISTS (
          SELECT 1 FROM public.users
          WHERE email = 'ativa.web.it@gmail.com' AND role = 'ADMIN' AND "isActive"
        )
        AND (SELECT count(*) FROM public.gold_ledger_imports
             WHERE id = 'sidharth-inventory-reference-v1'
               AND manifest ? 'fingerprint') = 1
        AND EXISTS (SELECT 1 FROM public.gold_ledger_source_rows WHERE "importId" = 'sidharth-inventory-reference-v1')
        AND EXISTS (SELECT 1 FROM public.gold_ledger_entries WHERE "importId" = 'sidharth-inventory-reference-v1')
        AND to_regclass('public.gold_ledger_reviews') IS NOT NULL
        AND to_regclass('public.gold_ledger_changes') IS NOT NULL AS ready
    `;
    if (!result?.ready) throw new Error('Gold Ledger database preparation incomplete');
    console.log('Production Gold Ledger migration, imported records and administrator verified.');
  } finally {
    await prisma.$disconnect();
  }
}

verify(process.argv[2]).catch(() => {
  console.error('Could not verify the production Gold Ledger schema, reference import and active administrator.');
  process.exitCode = 1;
});
