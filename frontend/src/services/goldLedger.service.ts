import { useQuery } from '@tanstack/react-query';
import { useAuth } from '../contexts/AuthContext';
import { apiGet, apiPost, apiPut } from './api';

export type LedgerSection = 'filling' | 'polish' | 'factory' | 'handoff';
export type SourceCell = { column: string; type: string; value: string | number | boolean | null; cached?: string | number | boolean | null };
export type SourceRow = { id: string; workbook: string; sheet: string; rowNumber: number; cells?: SourceCell[] };
export type LedgerEntry = {
  id: string; section: LedgerSection; entryDate: string | null; purity: string;
  stage: string; description: string; revision: number;
  values: Record<string, unknown>; source?: SourceRow | null;
};
export type LedgerInput = Pick<LedgerEntry, 'section' | 'entryDate' | 'purity' | 'stage' | 'description' | 'values'>;
export type Review = { status: string; note: string; revision: number };
export type LedgerFinding = { id: string; type: string; date: string | null; source: string; sourceRow: number | null;
  message: string; entryId: string | null; review: Review | null };
export type FlowEndpoint = { entryId: string | null; label: string; date: string | null; details: string };
export type LedgerFlow = { id: string; route: string; status: string; purity: string; from: FlowEndpoint | null; to: FlowEndpoint | null;
  sent: number | null; received: number | null; difference: number | null; reference: number | null; review: Review | null };
export type FillingMetrics = { section: 'filling'; count: number; closing: number | null; closingDate: string | null;
  issued: number | null; returned: number | null };
export type PolishMetrics = { section: 'polish'; count: number; handled: number | null; loss: number | null;
  lossRate: number | null; largestLoss: number | null; noted: number; withoutLoss: number };
export type FactoryMetrics = { section: 'factory'; count: number; sourceRows: number; dateExceptions: number;
  input: number | null; output: number | null; polishDelta: number | null; pairedPolishRows: number };
export type RegisterMetrics = FillingMetrics | PolishMetrics | FactoryMetrics;
export type LedgerAnalysis = {
  totals: { entries: number; filling: number; polish: number; factory: number };
  metrics: { filling92: FillingMetrics; filling75: FillingMetrics; polish: PolishMetrics; factory: FactoryMetrics };
  stageTotals: { stage: string; purity: string; count: number; received: number; returned: number; loss: number }[];
  polishMonthly: { month: string; loss: number; received: number }[];
  fillingSeries: { date: string; filling92?: number; filling75?: number }[];
  periods: { purity: string; firstId: string; start: string | null; end: string | null; count: number;
    opening: number | null; closing: number | null; issued: number; returned: number; difference: number | null }[];
  flows: LedgerFlow[]; findings: LedgerFinding[];
  importSummary: { counts: { sourceRows: number; entries: number }; importedAt: string;
    workbooks: { name: string; sheets: { name: string; rows: number }[] }[] } | null;
};
export type LedgerChange = { id: string; action: string; createdAt: string; before: Record<string, unknown> | null;
  after: Record<string, unknown> };
type Envelope<T> = { success: true; data: T };
type Filters = Record<string, string | number | undefined>;

export function useGoldLedgerAccess() {
  const { user, isAuthenticated } = useAuth();
  return useQuery({
    queryKey: ['gold-ledger-access', user?.id, user?.role],
    queryFn: async () => (await apiGet<Envelope<{ allowed: boolean }>>('/gold-ledger/access')).data.allowed,
    enabled: isAuthenticated && user?.role === 'ADMIN',
    staleTime: 60_000,
    retry: false,
  });
}

export async function getLedgerEntries(params: Filters) {
  return (await apiGet<Envelope<{ entries: LedgerEntry[]; total: number; metrics: RegisterMetrics | null }>>('/gold-ledger/entries', { params })).data;
}
export async function getLedgerEntry(id: string) {
  return (await apiGet<Envelope<{ entry: LedgerEntry; changes: LedgerChange[] }>>('/gold-ledger/entries/' + id)).data;
}
export async function getLedgerAnalysis(params: Filters) {
  return (await apiGet<Envelope<LedgerAnalysis>>('/gold-ledger/analysis', { params })).data;
}
export async function getLedgerArchive(params: Filters) {
  return (await apiGet<Envelope<{ archived: SourceRow[]; total: number }>>('/gold-ledger/archive', { params })).data;
}
export async function saveLedgerEntry(input: LedgerInput, edit?: LedgerEntry) {
  return edit
    ? (await apiPut<Envelope<LedgerEntry>>('/gold-ledger/entries/' + edit.id, { entry: input, revision: edit.revision })).data
    : (await apiPost<Envelope<LedgerEntry>>('/gold-ledger/entries', input)).data;
}
export async function saveLedgerReview(id: string, review: Review) {
  return (await apiPut<Envelope<Review>>('/gold-ledger/reviews/' + id, review)).data;
}
