import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import GoldLedgerPage from '../../pages/gold-ledger/GoldLedgerPage';

const fixtures = vi.hoisted(() => {
  const filling = { section: 'filling', count: 53, closing: 110, closingDate: '2026-01-10', issued: 82, returned: 54 };
  const polish = { section: 'polish', count: 32, handled: 380, loss: 19, lossRate: 0.05, largestLoss: 3, noted: 2, withoutLoss: 1 };
  const factory = { section: 'factory', count: 67, sourceRows: 41, input: 136, output: 120,
    polishDelta: 4, pairedPolishRows: 8, dateExceptions: 2 };
  const flows = Array.from({ length: 30 }, (_, index) => ({
    id: String(index), route: index === 29 ? 'Manual handoff' : 'Out of Filling',
    status: index === 29 ? 'Awaiting receipt' : index === 28 ? 'Possible match: verify' : 'Direct exit recorded',
    purity: '92', from: null, to: null, sent: index, received: null, difference: null, reference: null, review: null,
  }));
  const findings = [
    { id: 'a', type: 'Missing return', date: null, source: 'Polish', sourceRow: 3, entryId: null, message: 'Return is blank.', review: null },
    { id: 'b', type: 'Factory date stored as text', date: null, source: 'Factory', sourceRow: 4, entryId: null, message: 'Check Excel format.', review: null },
  ];
  return {
    entries: { filling, polish, factory },
    summary: { metrics: { filling92: filling, filling75: filling, polish, factory }, flows, findings,
      periods: [], fillingSeries: [], polishMonthly: [], stageTotals: [],
      importSummary: { workbooks: [{ name: 'Reference.xlsx', sheets: [{ name: 'Sheet', rows: 50 }] }] } },
  };
});

vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => ({ user: { id: 'owner' } }) }));
vi.mock('../../services/goldLedger.service', () => ({
  useGoldLedgerAccess: () => ({ data: true }),
  getLedgerAnalysis: async () => fixtures.summary,
  getLedgerEntries: async ({ section }: { section: keyof typeof fixtures.entries }) => {
    const metrics = fixtures.entries[section];
    return { entries: [], total: metrics.count, metrics };
  },
  getLedgerArchive: async () => ({ archived: [], total: 50 }),
}));

function showLedger() {
  render(<QueryClientProvider client={new QueryClient()}><GoldLedgerPage /></QueryClientProvider>);
}

describe('Gold Ledger KPI cards', () => {
  it('shows a KPI region with explanations for every ledger tab', async () => {
    showLedger();
    const tabs = ['Overview', '92 Filling', '75 Filling', 'Polish Loss', 'Factory Overview', 'Factory Records',
      'Flow Reconciliation', 'Data Quality', 'Workbook Reference'];
    const navigation = within(screen.getByRole('navigation', { name: 'Gold Ledger sections' }));
    for (const tab of tabs) {
      fireEvent.click(navigation.getByRole('button', { name: tab, exact: true }));
      const kpis = await screen.findByRole('region', { name: tab + ' KPIs' });
      expect(kpis.querySelectorAll('dt').length).toBeGreaterThanOrEqual(3);
      expect(kpis.querySelectorAll('dd').length).toBe(2 * kpis.querySelectorAll('dt').length);
    }
  });

  it('counts matching handoffs beyond page one and recalculates after filtering', async () => {
    showLedger();
    fireEvent.click(screen.getByRole('button', { name: 'Flow Reconciliation', exact: true }));
    const kpis = within(await screen.findByRole('region', { name: 'Flow Reconciliation KPIs' }));
    expect(kpis.getByText('30', { exact: true })).toBeInTheDocument();
    expect(screen.getByText(/30 results · Page 1 of 2/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Needs review'));
    expect(kpis.getByText('2', { exact: true })).toBeInTheDocument();
    expect(screen.getByText(/2 results · Page 1 of 1/)).toBeInTheDocument();
  });
});
