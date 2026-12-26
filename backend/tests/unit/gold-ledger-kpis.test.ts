import { summarizeFactory, summarizeFilling, summarizePolish } from '../../src/modules/gold-ledger/gold-ledger.analysis';

function row(values: Record<string, number | string | boolean | null>, overrides: Partial<Parameters<typeof summarizeFilling>[0][number]> = {}) {
  return { values, entryDate: '2026-01-02', description: '', stage: 'Filling', revision: 1,
    importId: 'import', sourceRowId: 'source', ...overrides };
}

describe('Gold Ledger KPI calculations', () => {
  it('counts movements and retains the last dated balance, including an explicit zero', () => {
    const summary = summarizeFilling([
      row({ opening: true, issue: 100, bal: 100 }),
      row({ issue: 12, ret: 5, bal: 107 }),
      row({ issue: null, ret: 107, bal: 0 }, { entryDate: '2026-01-03' }),
      row({ issue: null, ret: null, bal: 12, outlier_date: true }, { entryDate: '2026-01-04' }),
    ]);
    expect(summary).toMatchObject({ count: 4, issued: 12, returned: 112, closing: 0, closingDate: '2026-01-03' });
    expect(summarizeFilling([])).toMatchObject({ issued: null, returned: null, closing: null });
  });

  it('combines saved loss and recalculated edits while distinguishing missing weights', () => {
    const summary = summarizePolish([
      row({ recv1: 100, recv2: 92, ret2: 89, bal2: 7, note: 'Checked' }),
      row({ recv1: 100, recv2: 80, ret2: 77, bal2: 7 }, { revision: 2 }),
      row({ recv1: null, recv2: 45, ret2: null }, { importId: null }),
      row({ recv1: 0, recv2: 0, ret2: 0 }, { importId: null }),
    ]);
    expect(summary).toMatchObject({ count: 4, handled: 200, loss: 10, lossRate: 0.05, largestLoss: 7, noted: 1, withoutLoss: 1 });
    expect(summarizePolish([row({ recv1: 0, bal2: 0 })])).toMatchObject({ handled: 0, loss: 0, lossRate: null });
  });

  it('counts unique source rows separately from stages and only measures paired polish losses', () => {
    const summary = summarizeFactory([
      row({ issue_weight: 100, return_weight: 92 }, { stage: 'Magnet' }),
      row({ issue_weight: 92 }, { stage: 'Polish', entryDate: null }),
      row({ issue_weight: 85, return_weight: 12, final_weight: 80 }, { stage: 'Setting', sourceRowId: 'second' }),
      row({ issue_weight: 80, return_weight: 78 }, { stage: 'Close setting', sourceRowId: null }),
    ]);
    expect(summary).toMatchObject({ count: 4, sourceRows: 2, dateExceptions: 1, input: 357,
      output: 250, polishDelta: 8, pairedPolishRows: 1 });
    expect(summarizeFactory([row({ issue_weight: 50 }, { stage: 'Magnet' })]).polishDelta).toBeNull();
  });
});
