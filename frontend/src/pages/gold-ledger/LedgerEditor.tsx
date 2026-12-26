import { useState, type FormEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { isAxiosError } from 'axios';
import Button from '../../components/common/Button';
import Modal from '../../components/common/Modal';
import {
  getLedgerEntry, saveLedgerEntry, saveLedgerReview, type LedgerEntry,
  type LedgerInput, type LedgerSection, type Review, type SourceRow,
} from '../../services/goldLedger.service';

export const inputStyle = 'w-full rounded-lg border border-champagne-200 bg-white px-3 py-2 text-sm text-onyx-900 focus:border-champagne-600 focus:outline-none focus:ring-2 focus:ring-champagne-300/70';
export const purityOptions = ['75', '85', '92', '85/92', 'Unspecified'];
export const factoryStages = ['Filling', 'Magnet', 'Polish', 'Setting polish', 'Setting', 'Close setting'];
export const formatValue = (value: unknown): string => value == null ? '—' : typeof value === 'object'
  ? JSON.stringify(value) : String(value);
export const displayWeight = (weight: unknown) => typeof weight === 'number'
  ? new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 }).format(weight) + ' g' : '—';

export function errorText(error: unknown) {
  if (isAxiosError(error)) return error.response?.data?.error?.message || 'The server could not complete this request.';
  return error instanceof Error ? error.message : 'The request failed. Try again.';
}

type Field = { key: string; label: string; kind: 'weight' | 'integer' | 'text' | 'date' | 'parts' | 'check'; required?: boolean };
const weight = (key: string, label: string, required = false): Field => ({ key, label, kind: 'weight', required });
const note: Field = { key: 'note', label: 'Notes', kind: 'text' };
const lineNumber: Field = { key: 'sin', label: 'Ledger serial number', kind: 'integer' };
const fields: Record<LedgerSection, Field[]> = {
  filling: [
    lineNumber, { key: 'opening', label: 'Opening balance for a new period', kind: 'check' },
    weight('issue', 'Received / issue (g)'), weight('ret', 'Sent / return (g)'), weight('bal', 'Recorded balance (g)'), note,
  ],
  polish: [
    weight('recv1', 'Stage 1 received (g)'), weight('ret1', 'Stage 1 returned (g)'),
    weight('recv2', 'Stage 2 received (g)'), weight('ret2', 'Stage 2 returned (g)'), note,
  ],
  factory: [
    lineNumber, { key: 'source_ref', label: 'Referenced serial number', kind: 'integer' },
    weight('issue_weight', 'Received / issue (g)'), weight('return_weight', 'Returned / sent (g)'),
    weight('gross_return_weight', 'Gross return weight (g)'),
    { key: 'gross_return_parts', label: 'Gross return components (g, comma-separated)', kind: 'parts' },
    weight('final_weight', 'Final weight (g)'), weight('stone_weight', 'Stone weight (g)'),
    { key: 'pcs', label: 'Pieces', kind: 'integer' }, weight('balance', 'Recorded balance (g)'),
    weight('source_cumulative_loss', 'Recorded cumulative loss (g)'), note,
  ],
  handoff: [
    { key: 'from', label: 'From department', kind: 'text', required: true },
    { key: 'to', label: 'To department', kind: 'text', required: true },
    weight('sent', 'Sent weight (g)', true), weight('received', 'Received weight (g)'),
    { key: 'receivedDate', label: 'Received date', kind: 'date' }, note,
  ],
};
const titles: Record<LedgerSection, string> = { filling: 'Filling entry', polish: 'Polish entry', factory: 'Factory movement', handoff: 'Manual handoff' };

export function WorkbookCells({ row }: { row: SourceRow }) {
  return (
    <div className="overflow-auto rounded-lg border border-champagne-200">
      <table className="w-full text-left text-sm">
        <thead className="bg-champagne-50 text-onyx-600"><tr><th className="p-2">Column</th><th className="p-2">Original value or formula</th><th className="p-2">Saved result</th></tr></thead>
        <tbody>{row.cells?.map((cell) => (
          <tr key={cell.column} className="border-t border-champagne-100">
            <th scope="row" className="p-2 font-medium">{cell.column}</th>
            <td className="break-all p-2">{formatValue(cell.value)}</td>
            <td className="p-2">{formatValue(cell.cached)}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}

function fieldStart(field: Field, entry?: LedgerEntry) {
  const value = entry?.values[field.key];
  if (field.key === 'opening') return String(value ?? (entry?.values.sin === 1 || /\b(opening|o\/p)\b/i.test(entry?.description ?? '')));
  return value == null ? '' : Array.isArray(value) ? value.join(', ') : String(value);
}

function EntryForm({ section, defaultPurity, entry, onClose, onSaved }: {
  section: LedgerSection; defaultPurity?: string; entry?: LedgerEntry; onClose: () => void; onSaved: (entry: LedgerEntry) => void;
}) {
  const [description, setDescription] = useState(entry?.description ?? '');
  const [date, setDate] = useState(entry?.entryDate ?? '');
  const [purity, setPurity] = useState(entry?.purity ?? (defaultPurity || (section === 'polish' ? 'Unspecified' : '92')));
  const [stage, setStage] = useState(entry?.stage ?? ({ filling: 'Filling', polish: 'Polish register', factory: 'Filling', handoff: 'Manual handoff' })[section]);
  const [data, setData] = useState<Record<string, string>>(() =>
    Object.fromEntries(fields[section].map((field) => [field.key, fieldStart(field, entry)])));
  const mutation = useMutation({ mutationFn: (input: LedgerInput) => saveLedgerEntry(input, entry), onSuccess: onSaved });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (mutation.isPending) return;
    const values = Object.fromEntries(fields[section].map(({ key, kind }) => {
      const value = (data[key] ?? '').trim();
      if (kind === 'check') return [key, value === 'true'];
      if (kind === 'parts') return [key, value ? value.split(',').map((part) => Number(part.trim())) : []];
      if (kind === 'weight' || kind === 'integer') return [key, value ? Number(value) : null];
      return [key, kind === 'date' && !value ? null : value];
    }));
    mutation.mutate({ section, entryDate: date || null, purity, stage, description, values });
  };
  const replace = (key: string, value: string) => setData((current) => ({ ...current, [key]: value }));
  const allowedPurities = section === 'filling' ? ['92', '75'] : purityOptions;
  return (
    <form className="space-y-4" onSubmit={submit}>
      {entry?.source && <p className="rounded-lg bg-champagne-50 px-3 py-2 text-sm text-onyx-600">{entry.source.workbook} / {entry.source.sheet} / row {entry.source.rowNumber}</p>}
      {section === 'filling' && <p className="text-sm text-onyx-600">Issue is the weight received into Filling. Return is the weight sent out.</p>}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm font-medium">Date<input className={inputStyle} type="date" value={date} onChange={(e) => setDate(e.target.value)} required={!entry || section === 'handoff'} /></label>
        <label className="space-y-1 text-sm font-medium">Purity<select className={inputStyle} value={purity} onChange={(e) => setPurity(e.target.value)}>
          {allowedPurities.map((value) => <option key={value}>{value}</option>)}
        </select></label>
      </div>
      {section === 'factory' && <label className="block space-y-1 text-sm font-medium">Process<select className={inputStyle} value={stage} onChange={(e) => setStage(e.target.value)}>
        {factoryStages.map((value) => <option key={value}>{value}</option>)}
      </select></label>}
      <label className="block space-y-1 text-sm font-medium">Description<textarea className={inputStyle} rows={2} required={!entry || Boolean(entry.description)} value={description} maxLength={2000} onChange={(e) => setDescription(e.target.value)} /></label>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {fields[section].map((field) => (
          <label key={field.key} className={'space-y-1 text-sm font-medium ' + (field.key === 'note' || field.kind === 'parts' ? 'sm:col-span-2' : '')}>
            {field.kind === 'check' ? <span className="flex gap-2 rounded-lg border border-champagne-200 bg-champagne-50 p-2">
              <input className="accent-champagne-700" type="checkbox" checked={data[field.key] === 'true'} onChange={(e) => replace(field.key, String(e.target.checked))} />{field.label}
            </span> : <>{field.label}<input className={inputStyle}
              type={field.kind === 'weight' || field.kind === 'integer' ? 'number' : field.kind === 'date' ? 'date' : 'text'}
              step={field.kind === 'integer' ? 1 : field.kind === 'weight' ? 'any' : undefined}
              min={field.kind === 'integer' || (field.kind === 'weight' && !['bal', 'balance', 'final_weight', 'stone_weight', 'source_cumulative_loss'].includes(field.key)) ? 0 : undefined}
              maxLength={field.kind === 'text' || field.kind === 'parts' ? 2000 : undefined} required={field.required}
              value={data[field.key]} onChange={(e) => replace(field.key, e.target.value)} /></>}
          </label>
        ))}
      </div>
      {section === 'polish' && <p className="text-sm text-onyx-600">Loss is calculated from the received and returned weights.</p>}
      {mutation.isError && <p role="alert" className="rounded-lg bg-red-50 p-3 text-sm text-red-800">{errorText(mutation.error)}</p>}
      <div className="flex flex-wrap justify-end gap-2 border-t border-champagne-100 pt-4">
        <Button variant="secondary" type="button" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
        <Button type="submit" isLoading={mutation.isPending}>{entry ? 'Save changes' : 'Save entry'}</Button>
      </div>
    </form>
  );
}

export function EntryEditor({ scope, edit, section, purity, onClose, onSaved }: {
  scope: string; edit?: string; section: LedgerSection; purity?: string; onClose: () => void; onSaved: (entry: LedgerEntry) => void;
}) {
  const detail = useQuery({ queryKey: ['gold-ledger', scope, 'entry', edit], queryFn: () => getLedgerEntry(edit!), enabled: Boolean(edit) });
  const actual = detail.data?.entry.section ?? section;
  const changes = detail.data?.changes ?? [];
  return (
    <Modal isOpen onClose={onClose} size="xl" title={(edit ? 'Edit ' : 'New ') + titles[actual].toLowerCase()}>
      {edit && detail.isPending && <p role="status">Loading entry…</p>}
      {detail.isError && <p role="alert">{errorText(detail.error)}</p>}
      {(!edit || detail.data) && <EntryForm section={actual} defaultPurity={purity} entry={detail.data?.entry} onClose={onClose} onSaved={onSaved} />}
      {detail.data?.entry.source && <details className="mt-5 rounded-lg border border-champagne-200 p-3">
        <summary className="mb-2 cursor-pointer text-sm font-semibold">Original workbook row</summary>
        <WorkbookCells row={detail.data.entry.source} />
      </details>}
      {changes.length > 0 && <details className="mt-3 rounded-lg border border-champagne-200 p-3 text-sm">
        <summary className="cursor-pointer font-semibold">Change history</summary>
        <ul className="mt-2 space-y-1">{changes.map((change) => <li key={change.id}>
          {change.action === 'create' ? 'Created' : 'Edited'} on {new Date(change.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}
        </li>)}</ul>
      </details>}
    </Modal>
  );
}

export function ReviewEditor({ id, review, onClose, onSaved }: { id: string; review: Review | null; onClose: () => void; onSaved: () => void }) {
  const [status, setStatus] = useState(review?.status ?? 'Unreviewed');
  const [noteText, setNoteText] = useState(review?.note ?? '');
  const mutation = useMutation({ mutationFn: () => saveLedgerReview(id, { status, note: noteText, revision: review?.revision ?? 0 }), onSuccess: onSaved });
  return (
    <Modal isOpen onClose={onClose} title="Review ledger item">
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); if (!mutation.isPending) mutation.mutate(); }}>
        <label className="block space-y-1 text-sm font-medium">Review status<select className={inputStyle} value={status} onChange={(e) => setStatus(e.target.value)}>
          {['Unreviewed', 'Confirmed by checker', 'Needs investigation', 'Not applicable'].map((option) => <option key={option}>{option}</option>)}
        </select></label>
        <label className="block space-y-1 text-sm font-medium">Review note<textarea className={inputStyle} maxLength={2000} rows={3} value={noteText} onChange={(e) => setNoteText(e.target.value)} /></label>
        {mutation.isError && <p role="alert" className="text-sm text-red-800">{errorText(mutation.error)}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onClose} disabled={mutation.isPending}>Cancel</Button>
          <Button type="submit" isLoading={mutation.isPending}>Save review</Button>
        </div>
      </form>
    </Modal>
  );
}
