import type { ReactNode } from 'react';
import type { FactoryMetrics, LedgerAnalysis, LedgerFinding, LedgerFlow, RegisterMetrics, Review } from '../../services/goldLedger.service';
import { displayWeight } from './LedgerEditor';

type Kpi = { label: string; value: ReactNode; description: string };
const number = new Intl.NumberFormat('en-IN');
const percentage = new Intl.NumberFormat('en-IN', { style: 'percent', maximumFractionDigits: 2 });
const count = (value: number) => number.format(value);
const asOf = (date: string | null) => date ? 'Latest recorded balance in range, as of ' + date + '.' : 'No dated balance in this view.';

export function KpiCards({ label, items }: { label: string; items: Kpi[] }) {
  return <section aria-label={label}>
    <dl className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-4">
      {items.map((item) => <div key={item.label} className="min-w-0 rounded-xl border border-champagne-200/80 bg-champagne-50/40 px-4 py-3">
        <dt className="text-sm font-semibold text-onyx-700">{item.label}</dt>
        <dd className="mt-1 break-words text-2xl font-semibold leading-tight tabular-nums text-onyx-900">{item.value}</dd>
        <dd className="mt-1.5 text-xs leading-relaxed text-onyx-600">{item.description}</dd>
      </div>)}
    </dl>
  </section>;
}

export function openingDifferences(periods: LedgerAnalysis['periods'], from: string, to: string) {
  const differences = periods.flatMap(({ start, difference }) => difference !== null &&
    (!from || (start && start >= from)) && (!to || (start && start <= to)) ? [difference] : []);
  return { count: differences.filter((value) => value !== 0).length,
    weight: differences.length ? differences.reduce((sum, value) => sum + Math.abs(value), 0) : null };
}

function openingKpi(gaps: ReturnType<typeof openingDifferences>): Kpi {
  return { label: 'Opening balance differences', value: displayWeight(gaps.weight),
    description: gaps.weight === null ? 'No comparable opening and prior closing balances in range.' :
      count(gaps.count) + ' mismatched openings. Adds the size of each difference from the prior closing balance.' };
}

export function overviewKpis(summary: LedgerAnalysis, needsReview: number, gaps: ReturnType<typeof openingDifferences>): Kpi[] {
  const { filling92, filling75, polish, factory } = summary.metrics;
  return [
    openingKpi(gaps),
    { label: '92 Filling closing balance', value: displayWeight(filling92.closing), description: asOf(filling92.closingDate) },
    { label: '75 Filling closing balance', value: displayWeight(filling75.closing), description: asOf(filling75.closingDate) },
    { label: 'Stage 2 polish loss', value: displayWeight(polish.loss),
      description: 'Recorded or calculated loss across ' + count(polish.count - polish.withoutLoss) + ' jobs with a loss value.' },
    { label: 'Polish loss rate', value: polish.lossRate === null ? '—' : percentage.format(polish.lossRate),
      description: 'Total Stage 2 loss as a share of the recorded Stage 1 received weight.' },
    { label: 'Factory movements', value: count(factory.count), description: 'One movement per recorded process step.' },
    { label: 'Handoffs to review', value: count(needsReview), description: 'Open, possible or date-related matches awaiting a decision.' },
    { label: 'Data quality findings', value: count(summary.findings.length), description: 'Workbook and ledger checks in the selected range.' },
  ];
}

export function registerKpis(metrics: RegisterMetrics, periods: number, gaps: ReturnType<typeof openingDifferences>): Kpi[] {
  if (metrics.section === 'filling') return [
    { label: 'Closing balance', value: displayWeight(metrics.closing), description: asOf(metrics.closingDate) },
    { label: 'Issued to Filling', value: displayWeight(metrics.issued),
      description: 'Gold handed to Filling in the filtered entries. Opening balances stay separate.' },
    { label: 'Returned from Filling', value: displayWeight(metrics.returned), description: 'Gold sent back from Filling in the filtered entries.' },
    { label: 'Ledger periods', value: count(periods), description: 'Opening-balance blocks overlapping the selected date range.' },
    openingKpi(gaps),
  ];
  if (metrics.section === 'polish') return [
    { label: 'Polish jobs', value: count(metrics.count), description: 'Jobs matching the current dates, purity and search.' },
    { label: 'Weight handled', value: displayWeight(metrics.handled), description: 'Sum of Stage 1 received weights.' },
    { label: 'Stage 2 loss', value: displayWeight(metrics.loss),
      description: metrics.withoutLoss > 0 ? count(metrics.withoutLoss) + ' jobs have no Stage 2 loss value.' : 'Sum of recorded or calculated Stage 2 losses.' },
    { label: 'Polish loss rate', value: metrics.lossRate === null ? '—' : percentage.format(metrics.lossRate),
      description: 'Stage 2 loss divided by Stage 1 weight handled. A positive input weight is required.' },
    { label: 'Largest single loss', value: displayWeight(metrics.largestLoss), description: 'Highest recorded or calculated Stage 2 loss in this view.' },
    { label: 'Jobs with notes', value: count(metrics.noted), description: 'Jobs with notes saved in the workbook or in Ativa.' },
  ];
  return [
    { label: 'Movement lines', value: count(metrics.count), description: 'All movements matching dates, purity, process and search.' },
    { label: 'Input weight', value: displayWeight(metrics.input), description: 'Sum across stages. Gold passing through several stages can count more than once.' },
    { label: 'Output weight', value: displayWeight(metrics.output), description: 'Total from saved return or final weights across the displayed stages.' },
    { label: 'Polish-stage delta', value: displayWeight(metrics.polishDelta),
      description: 'Input minus return for ' + count(metrics.pairedPolishRows) + ' paired Magnet, Polish or Setting polish movements.' },
  ];
}

export function factoryOverviewKpis(metrics: FactoryMetrics): Kpi[] {
  return [
    { label: 'Source entries', value: count(metrics.sourceRows), description: 'Distinct original workbook rows linked to factory movements.' },
    { label: 'Stage movements', value: count(metrics.count), description: 'One movement for each active process step, including entries made in Ativa.' },
    { label: 'Weight through stages', value: displayWeight(metrics.input), description: 'Sum of inputs. Each stage can count the same gold again.' },
    { label: 'Date exceptions', value: count(metrics.dateExceptions), description: 'Movements in this view with a blank or invalid date.' },
  ];
}

export function findingResolved(review: Review | null) {
  return review?.status === 'Confirmed by checker' || review?.status === 'Not applicable';
}

export function flowCategory(flow: LedgerFlow) {
  if (flow.review?.status === 'Confirmed by checker') return 'certified';
  if (flow.review?.status === 'Not applicable') return null;
  if (/invalid date/i.test(flow.status)) return 'invalid';
  if (/possible|ambiguous|verify/i.test(flow.status)) return 'possible';
  if (flow.review?.status === 'Needs investigation' || /^open|mismatch|exceeds|conflict|awaiting|^short|^extra|precedes|^partial/i.test(flow.status)) return 'open';
  if (flow.status === 'Cross-certified') return 'certified';
  if (flow.status === 'Direct exit recorded') return 'direct';
  return null;
}

export function flowNeedsReview(flow: LedgerFlow) {
  const category = flowCategory(flow);
  return category === 'open' || category === 'possible' || category === 'invalid';
}

export function flowKpis(flows: LedgerFlow[]): Kpi[] {
  const totals = { certified: 0, open: 0, possible: 0, direct: 0, invalid: 0 };
  for (const flow of flows) {
    const category = flowCategory(flow);
    if (category) totals[category]++;
  }
  return [
    { label: 'Handoffs shown', value: count(flows.length), description: 'All results matching the current filters, across every page.' },
    { label: 'Cross-certified', value: count(totals.certified), description: 'Matches supported by workbook evidence or confirmed by a checker.' },
    { label: 'Open / mismatch', value: count(totals.open), description: 'Missing linked entries, inconsistent weights or handoffs marked for investigation.' },
    { label: 'Possible matches', value: count(totals.possible), description: 'Candidate matches that still need a checker to verify the supporting entries.' },
    { label: 'Direct exits', value: count(totals.direct), description: 'Delivery or dispatch recorded in Filling. Check sales evidence for the recipient.' },
    { label: 'Invalid dates', value: count(totals.invalid), description: 'Correct the source date before certifying these handoffs.' },
  ];
}

export function qualityKpis(findings: LedgerFinding[]): Kpi[] {
  const textDate = (item: LedgerFinding) => /date stored as text/i.test(item.type);
  const resolved = findings.filter((item) => findingResolved(item.review)).length;
  return [
    { label: 'Findings shown', value: count(findings.length), description: 'All findings matching this view, across every page.' },
    { label: 'Needs a decision', value: count(findings.filter((item) => !textDate(item) && !findingResolved(item.review)).length),
      description: 'Unresolved findings that need a source or ledger check.' },
    { label: 'Resolved', value: count(resolved), description: 'Findings confirmed by a checker or marked not applicable.' },
    { label: 'Dates stored as text', value: count(findings.filter(textDate).length), description: 'Workbook formatting findings. Check dates if Excel sorting or filtering is affected.' },
  ];
}
