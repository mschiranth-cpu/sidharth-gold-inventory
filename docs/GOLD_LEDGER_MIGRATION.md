# Gold Ledger workbook migration

Gold Ledger is the final workspace item after Payroll for the designated ledger administrator.
The sidebar asks the API whether the current account has access. The API checks the current
account's role and exact email on every request for entries, reports, workbook references or edits.

Retain the original `Kishan.xlsx`, `polish.xlsx` and `DETAILS 2.xlsx` outside application source.
The first import stores nonempty original rows by workbook, sheet and row number, including
formula expressions and Excel's saved results. It creates separately editable ledger entries
and retains the original report and reconciliation snapshot. Workbook Reference shows the
unchanged source cells. Calculation output and source provenance are read-only. An imported
entry's business values can be corrected, with a revision check and recorded change history.
A corrected handoff with changed evidence gets its own review.

## Rehearse and prepare the payload

Use the directory containing the original dashboard builder, its site files and all three workbooks.
The exporter rebuilds from temporary copies. It writes a private import file only when the
destination does not exist. Keep the payload, workbook copies, validation logs and database backups
in access-controlled storage outside Git and deployment sync.

```powershell
python -X utf8 scripts/prepare-gold-ledger-import.py --source '<reference dashboard folder>' --output '<private path>/ledger-import.json'

# From backend/. Dry validation does not connect to a database.
node -r ts-node/register src/modules/gold-ledger/import-gold-ledger.ts --input '<private path>/ledger-import.json'
```

Rehearse the additive migration and import against a separate PostgreSQL database. Confirm the
active database with an explicitly supplied connection and expected database name before applying.
The versioned migration creates the five Gold Ledger tables and their indexes and foreign keys.
It does not alter existing application tables. Generate Prisma Client for the updated schema using the installed CLI.

```powershell
# From backend/, with DATABASE_URL explicitly set for the verified target.
node -r ts-node/register src/modules/gold-ledger/import-gold-ledger.ts --input '<private path>/ledger-import.json' --apply --expect-database '<verified database name>'
```

The import is atomic. It verifies counts for the source rows and each operational register.
The same input is safe to rerun. A changed payload after a successful import stops for review
so it cannot reset edited entries. Ledger notes that existed only in the standalone browser
would require the old dashboard's separate notes JSON export. Workbooks contain the workbook notes.

## Production release

After backing up PostgreSQL, apply only the reviewed Gold Ledger SQL and verify the workbook
import. The release helper has an explicit option for these two Prisma source files. It verifies
the existing deployment baseline and live import, builds with a staged Prisma Client, and
backs up the affected production files before switching the application.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy-workspace.ps1 -WithGoldLedgerSchema
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy-workspace.ps1 -WithGoldLedgerSchema -Validate
# Run Apply in an elevated PowerShell session so it can control the backend service.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\deploy-workspace.ps1 -WithGoldLedgerSchema -Apply
```

Use the routine deployment command for later releases. A rollback restores the previous
application files and Prisma Client and keeps the imported ledger data in PostgreSQL.

Verify the imported counts, an authorized read, direct denial from another account, and public
health/readiness after the release. Prove create/edit/review flows in the rehearsal database to
avoid adding test entries to the production ledger. After production is healthy and the change
is verified, publish only the reviewed source and migration files to main.
