import { useDeferredValue, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PlusIcon, ArrowDownTrayIcon, ArrowRightIcon } from '@heroicons/react/24/outline';
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useAuth } from '../../contexts/AuthContext';
import Button from '../../components/common/Button';
import Modal from '../../components/common/Modal';
import {
  getLedgerAnalysis, getLedgerArchive, getLedgerEntries, useGoldLedgerAccess,
  type LedgerAnalysis, type LedgerEntry, type LedgerSection, type Review, type SourceRow,
} from '../../services/goldLedger.service';
import { displayWeight, EntryEditor, errorText, factoryStages, formatValue, inputStyle, purityOptions, ReviewEditor, WorkbookCells } from './LedgerEditor';
import { factoryOverviewKpis, findingResolved, flowKpis, flowNeedsReview, KpiCards, openingDifferences,
  overviewKpis, qualityKpis, registerKpis } from './GoldLedgerKpis';

const tabs = [
  ['overview', 'Overview'], ['filling92', '92 Filling'], ['filling75', '75 Filling'],
  ['polish', 'Polish Loss'], ['factory', 'Factory Overview'], ['records', 'Factory Records'],
  ['flows', 'Flow Reconciliation'], ['quality', 'Data Quality'], ['archive', 'Workbook Reference'],
] as const;
type Tab = typeof tabs[number][0];
const pageSize = 25;
const wrapper = 'rounded-xl border border-champagne-200/80 bg-white';
const compact = new Intl.NumberFormat('en-IN');
const includes = (actual: string, query: string) => actual.toLowerCase().includes(query.trim().toLowerCase());

function exportCsv(name: string, headers: string[], rows: unknown[][]) {
  const literal = (value: unknown) => {
    const text = value == null ? '' : String(value);
    const safe = typeof value !== 'number' && /^[\s\uFEFF]*[=+\-@]/.test(text) ? "'" + text : text;
    return '"' + safe.replace(/"/g, '""') + '"';
  };
  const csv = [headers, ...rows].map((row) => row.map(literal).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8;' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name + '.csv';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function Table({ headings, children }: { headings: string[]; children: ReactNode }) {
  return <div className={'overflow-x-auto ' + wrapper}>
    <table className="w-full border-collapse text-left text-sm">
      <thead className="bg-champagne-50 text-onyx-600">
        <tr>{headings.map((value) => <th scope="col" key={value} className="whitespace-nowrap px-3 py-3 font-semibold">{value}</th>)}</tr>
      </thead>
      <tbody className="divide-y divide-champagne-100">{children}</tbody>
    </table>
  </div>;
}
function Cells({ children }: { children: ReactNode[] }) {
  return <tr className="hover:bg-champagne-50/50">{children.map((child, i) => <td key={i} className="px-3 py-2.5 align-top">{child}</td>)}</tr>;
}
function Pager({ total, page, setPage }: { total: number; page: number; setPage: (page: number) => void }) {
  const last = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-onyx-600">
      <span>{compact.format(total)} results · Page {page} of {last}</span>
      <div className="flex gap-2">
        <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage(Math.max(1, Math.min(last, page - 1)))}>Previous</Button>
        <Button variant="secondary" size="sm" disabled={page >= last} onClick={() => setPage(page + 1)}>Next</Button>
      </div>
    </div>
  );
}
function Empty({ children }: { children: ReactNode }) {
  return <div className={'px-4 py-8 text-center text-sm text-onyx-600 ' + wrapper}>{children}</div>;
}
function Status({ value, good = false }: { value: string; good?: boolean }) {
  return <span className={'inline-block rounded-full px-2 py-0.5 text-xs font-semibold ' +
    (good ? 'bg-emerald-50 text-emerald-800' : 'bg-champagne-100 text-champagne-900')}>{value}</span>;
}
const fillingHeadings = ['Date', 'Description', 'Received (g)', 'Sent (g)', 'Recorded balance (g)', 'Source'];
const polishHeadings = ['Date', 'Description', 'Stage 1 in (g)', 'Stage 1 out (g)', 'Stage 2 in (g)', 'Stage 2 out (g)', 'Stage 2 loss (g)', 'Source'];
const factoryHeadings = ['Date', 'Process', 'Purity', 'Description', 'Received (g)', 'Returned (g)', 'Final weight (g)', 'Source'];

function recordColumns(entry: LedgerEntry) {
  const { values } = entry;
  if (entry.section === 'filling') return [values.issue, values.ret, values.bal];
  if (entry.section === 'polish') {
    const stage2 = entry.revision === 1 && entry.source ? values.bal2 :
      typeof values.recv2 === 'number' && typeof values.ret2 === 'number' ? Math.round((values.recv2 - values.ret2) * 10000) / 10000 : null;
    return [values.recv1, values.ret1, values.recv2, values.ret2, stage2];
  }
  return [values.issue_weight, values.return_weight ?? values.gross_return_weight, values.final_weight];
}
const locationLabel = (row: LedgerEntry) => row.source ? row.source.sheet + ' #' + row.source.rowNumber : 'Entered in Ativa';
function ActionLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button type="button" onClick={onClick} className="text-left font-medium text-champagne-800 underline decoration-champagne-300 underline-offset-4 hover:text-onyx-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-champagne-700">{children}</button>;
}

export default function GoldLedgerPage() {
  const access = useGoldLedgerAccess();
  const { user } = useAuth();
  if (access.isError) return <div className="p-6"><Empty>
    <p role="alert">Ativa could not check Gold Ledger access.</p>
    <Button className="mt-3" size="sm" variant="secondary" onClick={() => void access.refetch()}>Retry</Button>
  </Empty></div>;
  if (access.isPending) return <div role="status" className="p-6 text-sm text-onyx-600">Checking Gold Ledger access…</div>;
  if (access.data !== true || !user) return <div className="p-6"><Empty>Gold Ledger access is restricted to its administrator.</Empty></div>;
  return <GoldLedgerWorkspace key={user.id} scope={user.id} />;
}

function GoldLedgerWorkspace({ scope }: { scope: string }) {
  const client = useQueryClient();
  const [tab, setTab] = useState<Tab>('overview');
  const [page, setPage] = useState(1);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [purity, setPurity] = useState('');
  const [stage, setStage] = useState('');
  const [search, setSearch] = useState('');
  const [flowRoute, setFlowRoute] = useState('');
  const [needsReview, setNeedsReview] = useState(false);
  const [archiveFilter, setArchiveFilter] = useState({ workbook: '', sheet: '', row: '' });
  const [selectedSource, setSelectedSource] = useState<SourceRow | null>(null);
  const [editor, setEditor] = useState<{ id?: string; section: LedgerSection; purity?: string } | null>(null);
  const [review, setReview] = useState<{ id: string; review: Review | null } | null>(null);
  const [notice, setNotice] = useState('');
  const queryText = useDeferredValue(search);
  const isFilling = tab === 'filling92' || tab === 'filling75';
  const section = isFilling ? 'filling' : tab === 'polish' ? 'polish' : 'factory';
  const selectedPurity = isFilling ? tab.slice(-2) : purity;
  const isRegister = ['filling92', 'filling75', 'polish', 'records'].includes(tab);
  const rangeValid = !from || !to || from <= to;
  const commonFilters = { from: from || undefined, to: to || undefined, purity: selectedPurity || undefined };
  const analysisFilters = tab === 'archive' ? {} : commonFilters;
  const params = { ...commonFilters, section, q: queryText || undefined, stage: tab === 'records' ? stage || undefined : undefined, page, limit: pageSize };
  const entries = useQuery({
    queryKey: ['gold-ledger', scope, 'entries', params], queryFn: () => getLedgerEntries(params),
    enabled: isRegister && rangeValid,
  });
  const analysis = useQuery({
    queryKey: ['gold-ledger', scope, 'analysis', analysisFilters], queryFn: () => getLedgerAnalysis(analysisFilters),
    enabled: tab === 'archive' || rangeValid,
  });
  const archiveParams = { workbook: archiveFilter.workbook || undefined, sheet: archiveFilter.sheet || undefined,
    row: archiveFilter.row || undefined, page, limit: pageSize };
  const archive = useQuery({
    queryKey: ['gold-ledger', scope, 'archive', archiveParams], queryFn: () => getLedgerArchive(archiveParams), enabled: tab === 'archive',
  });
  const summary = analysis.data;
  const periods = summary?.periods ?? [];
  const openingGaps = openingDifferences(periods, from, to);
  const workbookCatalog = summary?.importSummary?.workbooks;
  const archiveBooks = workbookCatalog?.filter((book) => !archiveFilter.workbook || book.name === archiveFilter.workbook);
  const active = tabs.find(([name]) => name === tab)?.[1];
  const newSection: LedgerSection = tab === 'flows' ? 'handoff' : section;
  const setView = (name: Tab) => {
    setTab(name); setPage(1); setSearch(''); setStage(''); setFlowRoute(''); setNeedsReview(false); setNotice('');
  };
  const edit = (id: string) => setEditor({ section, id });
  const refresh = (message: string) => {
    setNotice(message);
    void client.invalidateQueries({ queryKey: ['gold-ledger', scope] });
  };
  const flows = summary?.flows ?? [];
  const flowRoutes = Array.from(new Set(flows.map((item) => item.route))).sort();
  const needsAttention = flows.filter(flowNeedsReview).length;
  const viewedFlows = flows.filter((item) => (!flowRoute || flowRoute === item.route) && (!needsReview || flowNeedsReview(item)) &&
    includes([item.route, item.status, item.purity, item.from?.label, item.from?.details, item.to?.label, item.to?.details, item.reference].join(' '), queryText));
  const findings = (summary?.findings ?? []).filter((item) => (!needsReview || !findingResolved(item.review)) &&
    includes([item.type, item.source, item.sourceRow, item.message].join(' '), queryText));

  return (
    <main className="mx-auto max-w-[1550px] space-y-5 pb-8 text-onyx-900">
      <header className="flex flex-wrap items-end justify-between gap-4 border-b border-champagne-200 pb-5">
        <div><h1 className="text-3xl font-semibold tracking-tight">Gold Ledger</h1>
          <p className="mt-1 text-sm text-onyx-600">Track gold movements, reconcile handoffs and review original workbook rows.</p></div>
        {tab !== 'quality' && tab !== 'archive' && <Button iconLeft={<PlusIcon className="h-4 w-4" />}
          onClick={() => setEditor({ section: newSection, purity: selectedPurity })}>
          {newSection === 'handoff' ? 'New manual handoff' : newSection === 'factory' ? 'New factory movement' : 'New entry'}
        </Button>}
      </header>
      <nav aria-label="Gold Ledger sections" className="flex flex-wrap gap-1 border-b border-champagne-200">
        {tabs.map(([name, label]) => <button key={name} type="button" aria-current={tab === name ? 'page' : undefined}
          className={'-mb-px rounded-t-lg border-b-2 px-3 py-2.5 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-champagne-700 ' +
            (tab === name ? 'border-champagne-700 bg-champagne-50 text-champagne-900' : 'border-transparent text-onyx-600 hover:bg-champagne-50')}
          onClick={() => setView(name)}>{label}</button>)}
      </nav>
      {tab !== 'archive' && (
        <div className={'grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-4 ' + wrapper}>
          <label className="text-sm font-medium">From date<input type="date" className={inputStyle} value={from} onChange={(e) => { setFrom(e.target.value); setPage(1); }} /></label>
          <label className="text-sm font-medium">To date<input type="date" className={inputStyle} value={to} onChange={(e) => { setTo(e.target.value); setPage(1); }} /></label>
          {isFilling ? <div className="self-end rounded-lg bg-champagne-50 px-3 py-2 text-sm">Purity {selectedPurity}</div> :
            <label className="text-sm font-medium">Purity<select className={inputStyle} value={purity} onChange={(e) => { setPurity(e.target.value); setPage(1); }}>
              <option value="">All purities</option>{purityOptions.map((value) => <option key={value}>{value}</option>)}
            </select></label>}
          <Button variant="ghost" size="sm" className="self-end justify-self-start" onClick={() => {
            setFrom(''); setTo(''); setPurity(''); setStage(''); setFlowRoute(''); setSearch(''); setNeedsReview(false); setPage(1);
          }}>Clear filters</Button>
        </div>
      )}
      {tab !== 'archive' && !rangeValid && <p role="alert" className="text-sm text-red-800">Choose an end date on or after the start date.</p>}
      {notice && <p role="status" className="rounded-lg bg-emerald-50 px-4 py-2 text-sm text-emerald-900">{notice}</p>}
      {analysis.isError && rangeValid && tab !== 'archive' && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{errorText(analysis.error)}</p>}
      {rangeValid && ['overview', 'factory', 'flows', 'quality'].includes(tab) && analysis.isPending && <Empty>Loading ledger analysis…</Empty>}

      {tab === 'overview' && summary && rangeValid && <div className="space-y-4">
        <KpiCards label="Overview KPIs" items={overviewKpis(summary, needsAttention, openingGaps)} />
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" size="sm" onClick={() => { setView('flows'); setNeedsReview(true); }} iconRight={<ArrowRightIcon className="h-4 w-4" />}>Review open handoffs</Button>
          <Button variant="secondary" size="sm" onClick={() => setView('quality')}>Review data quality</Button>
          <Button variant="secondary" size="sm" onClick={() => setView('archive')}>Browse workbook reference</Button>
        </div>
        <FillingPeriods summary={summary} edit={edit} />
        <LedgerTrends summary={summary} />
        <PolishMonths summary={summary} />
      </div>}

      {isRegister && rangeValid && <section aria-label={active} className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-[210px] flex-1 text-sm font-medium">Search descriptions, serial numbers or source rows
            <input type="search" className={inputStyle} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} maxLength={150} />
          </label>
          {tab === 'records' && <label className="text-sm font-medium">Process<select className={inputStyle} value={stage} onChange={(e) => { setStage(e.target.value); setPage(1); }}>
            <option value="">All processes</option>{factoryStages.map((item) => <option key={item}>{item}</option>)}
          </select></label>}
          {!!entries.data?.entries.length && <Button variant="secondary" size="sm" iconLeft={<ArrowDownTrayIcon className="h-4 w-4" />} onClick={() => {
            const headings = isFilling ? fillingHeadings : tab === 'polish' ? polishHeadings : factoryHeadings;
            exportCsv('gold-ledger-' + tab, headings, entries.data!.entries.map((row) => [
              row.entryDate, ...(row.section === 'factory' ? [row.stage, row.purity] : []), row.description, ...recordColumns(row), locationLabel(row),
            ]));
          }}>Export page CSV</Button>}
        </div>
        {entries.data?.metrics && <KpiCards label={active + ' KPIs'}
          items={registerKpis(entries.data.metrics, periods.length, openingGaps)} />}
        {isFilling && summary && <FillingPeriods summary={summary} edit={edit} />}
        {tab === 'polish' && summary && <PolishMonths summary={summary} />}
        {entries.isPending && <Empty>Loading entries…</Empty>}
        {entries.isError && <p role="alert">{errorText(entries.error)}</p>}
        {entries.data && entries.data.entries.length === 0 && <Empty>No entries match the filters.</Empty>}
        {!!entries.data?.entries.length && <Table headings={[...(isFilling ? fillingHeadings : tab === 'polish' ? polishHeadings : factoryHeadings), 'Actions']}>
          {entries.data.entries.map((row) => (
            <Cells key={row.id}>{[
              formatValue(row.entryDate), ...(row.section === 'factory' ? [row.stage, row.purity] : []),
              <span key="description" className="block min-w-44">{row.description}{typeof row.values.sin === 'number' && <small className="block text-onyx-600">Serial {row.values.sin}</small>}</span>,
              ...recordColumns(row).map(displayWeight), locationLabel(row),
              <ActionLink key="edit" onClick={() => edit(row.id)}>Edit entry</ActionLink>,
            ]}</Cells>
          ))}
        </Table>}
        {entries.data && <Pager total={entries.data.total} page={page} setPage={setPage} />}
      </section>}

      {tab === 'factory' && summary && rangeValid && <section className="space-y-3">
        <KpiCards label="Factory Overview KPIs" items={factoryOverviewKpis(summary.metrics.factory)} />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Movement by process</h2>
          <Button variant="secondary" size="sm" onClick={() => setView('records')}>Browse factory records</Button>
        </div>
        <Table headings={['Process', 'Purity', 'Movements', 'Received', 'Returned / final', 'Process loss']}>
          {summary.stageTotals.map((row) => <Cells key={row.stage + row.purity}>{[
            row.stage, row.purity, compact.format(row.count), displayWeight(row.received), displayWeight(row.returned), displayWeight(row.loss),
          ]}</Cells>)}
        </Table>
      </section>}

      {rangeValid && (tab === 'flows' || tab === 'quality') && summary && <section className="space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <label className="min-w-[210px] flex-1 text-sm font-medium">Search {tab === 'flows' ? 'handoffs' : 'findings'}
            <input type="search" className={inputStyle} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
          </label>
          {tab === 'flows' && <label className="text-sm font-medium">Route
            <select className={inputStyle} value={flowRoute} onChange={(e) => { setFlowRoute(e.target.value); setPage(1); }}>
              <option value="">All routes</option>{flowRoutes.map((route) => <option key={route}>{route}</option>)}
            </select>
          </label>}
          <label className="flex items-center gap-2 pb-2 text-sm font-medium"><input type="checkbox" className="accent-champagne-700" checked={needsReview}
            onChange={(e) => { setNeedsReview(e.target.checked); setPage(1); }} /> Needs review</label>
          <Button variant="secondary" size="sm" onClick={() => tab === 'flows'
            ? exportCsv('gold-ledger-handoffs', ['Route', 'Purity', 'From', 'To', 'Sent', 'Received', 'Difference', 'Check', 'Review', 'Note'],
              viewedFlows.map((r) => [r.route, r.purity, r.from?.label, r.to?.label, r.sent, r.received, r.difference, r.status, r.review?.status, r.review?.note]))
            : exportCsv('gold-ledger-findings', ['Finding', 'Date', 'Source', 'Row', 'Details', 'Review', 'Note'],
              findings.map((r) => [r.type, r.date, r.source, r.sourceRow, r.message, r.review?.status, r.review?.note]))}>Export results CSV</Button>
        </div>
        {tab === 'flows' ? <>
          <KpiCards label="Flow Reconciliation KPIs" items={flowKpis(viewedFlows)} />
          <p className="text-sm text-onyx-600">A dash marks a missing linked step or an unrecorded weight. The difference shows sent weight minus received weight, or the process loss saved for an imported handoff. Use Review to record what you found.</p>
          {viewedFlows.length === 0 ? <Empty>No handoffs match the filters.</Empty> :
            <Table headings={['Route', 'From', 'To', 'Sent', 'Received', 'Difference', 'Check', 'Actions']}>
              {viewedFlows.slice((page - 1) * pageSize, page * pageSize).map((item, index) => (
                <Cells key={item.id + '/' + index}>{[
                  <span key="route">{item.route}<small className="block text-onyx-600">{item.purity}</small></span>,
                  item.from ? <div key="from" className="min-w-36">{item.from.entryId ? <ActionLink onClick={() => edit(item.from!.entryId!)}>{item.from.label}</ActionLink> : item.from.label}
                    <small className="block text-onyx-600">{item.from.date} {item.from.details}</small></div> : '—',
                  item.to ? <div key="to" className="min-w-36">{item.to.entryId ? <ActionLink onClick={() => edit(item.to!.entryId!)}>{item.to.label}</ActionLink> : item.to.label}
                    <small className="block text-onyx-600">{item.to.date} {item.to.details}</small></div> : '—',
                  displayWeight(item.sent), displayWeight(item.received), displayWeight(item.difference),
                  <div key="status" className="min-w-32"><Status value={item.status} good={!flowNeedsReview(item)} />
                    {item.review && <small className="mt-1 block text-onyx-600">{item.review.status} {item.review.note}</small>}</div>,
                  <ActionLink key="review" onClick={() => setReview({ id: item.id, review: item.review })}>Review</ActionLink>,
                ]}</Cells>
              ))}
            </Table>}
          <Pager total={viewedFlows.length} page={page} setPage={setPage} />
        </> : <>
          <KpiCards label="Data Quality KPIs" items={qualityKpis(findings)} />
          <p className="text-sm text-onyx-600">Use the workbook source and row to check each finding. Findings without a linked entry may need to be reviewed in Workbook Reference.</p>
          {findings.length === 0 ? <Empty>No data quality findings match the filters.</Empty> :
            <Table headings={['Finding', 'Date', 'Workbook source', 'Details', 'Review', 'Actions']}>
              {findings.slice((page - 1) * pageSize, page * pageSize).map((item, index) => (
                <Cells key={item.id + '/' + index}>{[
                  item.type, formatValue(item.date), item.entryId
                    ? <ActionLink key="source" onClick={() => edit(item.entryId!)}>{item.source} {item.sourceRow && '#' + item.sourceRow}</ActionLink> : item.source,
                  item.message, item.review ? item.review.status + ' ' + item.review.note : 'Unreviewed',
                  <ActionLink key="review" onClick={() => setReview({ id: item.id, review: item.review })}>Review</ActionLink>,
                ]}</Cells>
              ))}
            </Table>}
          <Pager total={findings.length} page={page} setPage={setPage} />
        </>}
      </section>}

      {tab === 'archive' && <section className="space-y-3">
        <p className="text-sm text-onyx-600">Find original values, formulas and saved results. Open an entry in its register to correct the ledger.</p>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="text-sm font-medium">Workbook<select className={inputStyle} value={archiveFilter.workbook}
            onChange={(e) => { setArchiveFilter({ workbook: e.target.value, sheet: '', row: archiveFilter.row }); setPage(1); }}>
            <option value="">All workbooks</option>{workbookCatalog?.map((book) => <option key={book.name}>{book.name}</option>)}
          </select></label>
          <label className="text-sm font-medium">Sheet<select className={inputStyle} value={archiveFilter.sheet}
            onChange={(e) => { setArchiveFilter({ ...archiveFilter, sheet: e.target.value }); setPage(1); }}>
            <option value="">All sheets</option>{workbookCatalog?.find((book) => book.name === archiveFilter.workbook)?.sheets
              .map((sheet) => <option key={sheet.name} value={sheet.name}>{sheet.name} ({sheet.rows} rows)</option>)}
          </select></label>
          <label className="text-sm font-medium">Excel row number<input className={inputStyle} type="number" min={1} max={1048576} value={archiveFilter.row}
            onChange={(e) => { setArchiveFilter({ ...archiveFilter, row: e.target.value }); setPage(1); }} /></label>
        </div>
        {archive.data && <KpiCards label="Workbook Reference KPIs" items={[
          { label: 'Workbooks', value: archiveBooks ? compact.format(archiveBooks.length) : '—', description: 'Original workbooks in the selected catalog.' },
          { label: 'Worksheets', value: archiveBooks ? compact.format(archiveBooks.reduce((total, book) =>
            total + book.sheets.filter((sheet) => !archiveFilter.sheet || sheet.name === archiveFilter.sheet).length, 0)) : '—',
            description: 'Catalog sheets matching the workbook and sheet filters.' },
          { label: 'Matching original rows', value: compact.format(archive.data.total), description: 'Saved source rows matching all reference filters, including the Excel row number.' },
        ]} />}
        {archive.isPending && <Empty>Loading workbook reference…</Empty>}
        {archive.isError && <p role="alert">{errorText(archive.error)}</p>}
        {!!archive.data?.archived.length && <Table headings={['Workbook', 'Sheet', 'Row', 'Saved cells', 'Actions']}>
          {archive.data.archived.map((row) => <Cells key={row.id}>{[
            row.workbook, row.sheet, row.rowNumber, row.cells?.length, <ActionLink key="source" onClick={() => setSelectedSource(row)}>Open original row</ActionLink>,
          ]}</Cells>)}
        </Table>}
        {archive.data && archive.data.total === 0 && <Empty>No workbook rows match the filters.</Empty>}
        {archive.data && <Pager total={archive.data.total} page={page} setPage={setPage} />}
      </section>}
      {selectedSource && <Modal isOpen size="xl" onClose={() => setSelectedSource(null)} title={selectedSource.sheet + ' · row ' + selectedSource.rowNumber}>
        <p className="mb-3 text-sm text-onyx-600">{selectedSource.workbook}</p><WorkbookCells row={selectedSource} />
      </Modal>}
      {editor && <EntryEditor scope={scope} section={editor.section} purity={editor.purity} edit={editor.id}
        onClose={() => setEditor(null)} onSaved={() => { setEditor(null); setPage(1); refresh('Entry saved.'); }} />}
      {review && <ReviewEditor id={review.id} review={review.review} onClose={() => setReview(null)}
        onSaved={() => { setReview(null); refresh('Review saved.'); }} />}
    </main>
  );
}

function FillingPeriods({ summary, edit }: { summary: LedgerAnalysis; edit: (id: string) => void }) {
  return <details className={'p-3 ' + wrapper}>
    <summary className="cursor-pointer font-semibold">Filling periods and opening balance differences</summary>
    <div className="mt-3"><Table headings={['Purity', 'Period', 'Entries', 'Opening', 'Closing', 'Received', 'Sent', 'Opening difference']}>
      {summary.periods.map((period) => <Cells key={period.firstId}>{[period.purity,
        <ActionLink onClick={() => edit(period.firstId)}>{formatValue(period.start)} to {formatValue(period.end)}</ActionLink>,
        period.count, displayWeight(period.opening), displayWeight(period.closing), displayWeight(period.issued),
        displayWeight(period.returned), displayWeight(period.difference),
      ]}</Cells>)}
    </Table></div>
  </details>;
}

function PolishMonths({ summary }: { summary: LedgerAnalysis }) {
  return <details className={'p-3 ' + wrapper}>
    <summary className="cursor-pointer font-semibold">Monthly polish loss and volume</summary>
    <div className="mt-3"><Table headings={['Month', 'Stage 2 loss', 'Stage 1 received']}>
      {summary.polishMonthly.map((month) => <Cells key={month.month}>{[month.month, displayWeight(month.loss), displayWeight(month.received)]}</Cells>)}
    </Table></div>
  </details>;
}

function LedgerTrends({ summary }: { summary: LedgerAnalysis }) {
  const weightLabel = (value: number) => displayWeight(value);
  return <div className="grid gap-4 xl:grid-cols-2">
    <section className={'min-w-0 p-4 ' + wrapper} aria-label="Filling stock trend">
      <h2 className="mb-3 text-base font-semibold">Recorded Filling balance</h2>
      {summary.fillingSeries.length === 0 ? <p className="text-sm text-onyx-600">No dated balances match the filters.</p> :
        <div className="h-56"><ResponsiveContainer width="100%" height="100%">
          <LineChart data={summary.fillingSeries} margin={{ left: 4, right: 10, bottom: 4 }}>
            <CartesianGrid stroke="#EADDB7" vertical={false} />
            <XAxis dataKey="date" tick={{ fontSize: 11 }} minTickGap={25} />
            <YAxis tick={{ fontSize: 11 }} unit=" g" />
            <Tooltip formatter={weightLabel} />
            <Legend />
            <Line type="linear" dataKey="filling92" name="92 purity" stroke="#7A5E2E" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
            <Line type="linear" dataKey="filling75" name="75 purity" stroke="#1F8A6F" strokeWidth={2} dot={false} connectNulls isAnimationActive={false} />
          </LineChart>
        </ResponsiveContainer></div>}
    </section>
    <section className={'min-w-0 p-4 ' + wrapper} aria-label="Monthly polish loss">
      <h2 className="mb-3 text-base font-semibold">Monthly polish loss</h2>
      {summary.polishMonthly.length === 0 ? <p className="text-sm text-onyx-600">No dated polish entries match the filters.</p> :
        <div className="h-56"><ResponsiveContainer width="100%" height="100%">
          <BarChart data={summary.polishMonthly} margin={{ left: 4, right: 10, bottom: 4 }}>
            <CartesianGrid stroke="#EADDB7" vertical={false} />
            <XAxis dataKey="month" tick={{ fontSize: 11 }} minTickGap={16} />
            <YAxis tick={{ fontSize: 11 }} unit=" g" />
            <Tooltip formatter={weightLabel} />
            <Bar dataKey="loss" name="Stage 2 loss" fill="#9C7A3D" radius={[3, 3, 0, 0]} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer></div>}
    </section>
  </div>;
}
