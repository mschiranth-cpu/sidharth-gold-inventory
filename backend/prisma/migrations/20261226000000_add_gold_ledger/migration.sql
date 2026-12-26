-- CreateTable
CREATE TABLE "gold_ledger_imports" (
    "id" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "importedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gold_ledger_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gold_ledger_source_rows" (
    "id" TEXT NOT NULL,
    "importId" TEXT NOT NULL,
    "workbook" TEXT NOT NULL,
    "sheet" TEXT NOT NULL,
    "rowNumber" INTEGER NOT NULL,
    "cells" JSONB NOT NULL,

    CONSTRAINT "gold_ledger_source_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gold_ledger_entries" (
    "id" TEXT NOT NULL,
    "section" TEXT NOT NULL,
    "entryDate" TEXT,
    "purity" TEXT NOT NULL,
    "stage" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "values" JSONB NOT NULL,
    "importId" TEXT,
    "sourceRowId" TEXT,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gold_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gold_ledger_reviews" (
    "id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "note" TEXT NOT NULL,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "gold_ledger_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "gold_ledger_changes" (
    "id" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "gold_ledger_changes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "gold_ledger_source_rows_workbook_sheet_rowNumber_idx" ON "gold_ledger_source_rows"("workbook", "sheet", "rowNumber");

-- CreateIndex
CREATE UNIQUE INDEX "gold_ledger_source_rows_importId_workbook_sheet_rowNumber_key" ON "gold_ledger_source_rows"("importId", "workbook", "sheet", "rowNumber");

-- CreateIndex
CREATE INDEX "gold_ledger_entries_section_entryDate_id_idx" ON "gold_ledger_entries"("section", "entryDate", "id");

-- CreateIndex
CREATE INDEX "gold_ledger_entries_importId_idx" ON "gold_ledger_entries"("importId");

-- CreateIndex
CREATE INDEX "gold_ledger_changes_recordId_createdAt_idx" ON "gold_ledger_changes"("recordId", "createdAt");

-- AddForeignKey
ALTER TABLE "gold_ledger_source_rows" ADD CONSTRAINT "gold_ledger_source_rows_importId_fkey" FOREIGN KEY ("importId") REFERENCES "gold_ledger_imports"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gold_ledger_entries" ADD CONSTRAINT "gold_ledger_entries_importId_fkey" FOREIGN KEY ("importId") REFERENCES "gold_ledger_imports"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "gold_ledger_entries" ADD CONSTRAINT "gold_ledger_entries_sourceRowId_fkey" FOREIGN KEY ("sourceRowId") REFERENCES "gold_ledger_source_rows"("id") ON DELETE SET NULL ON UPDATE CASCADE;

