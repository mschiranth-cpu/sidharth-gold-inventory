import { createHash } from 'node:crypto';
import type { GoldLedgerEntry } from '@prisma/client';
import { ledgerDate, type ListInput } from './gold-ledger.schema';

type Location = { id: string; workbook: string; sheet: string; rowNumber: number };
type Row = GoldLedgerEntry & { source: Location | null };
type MetricRow = Pick<GoldLedgerEntry, 'entryDate' | 'description' | 'stage' | 'values' | 'revision' | 'importId' | 'sourceRowId'>;
type LegacyFlow = {
  route: string; status: string; purity: string; weight: number | null;
  from_sheet: string; from_row: number | null; from_date: string | null; from_details: string;
  to_sheet: string; to_row: number | null; to_date: string | null; to_details: string;
  reconciled_weight?: number | null; process_loss?: number | null;
  remaining_weight?: number | null; reference?: number | null;
  from_stage?: string | null; to_stage?: string | null;
};
type LegacyFlag = { src: string; row: number; type: string; msg: string; date: string | null };
export type Source = { flags?: LegacyFlag[]; factoryFlows?: LegacyFlow[] };
type Endpoint = { entryId: string | null; label: string; date: string | null; details: string; revision?: number };
export type LedgerFlow = {
  id: string; route: string; status: string; purity: string; from: Endpoint | null; to: Endpoint | null;
  sent: number | null; received: number | null; reference: number | null; difference: number | null;
};
type Finding = { id: string; type: string; date: string | null; source: string; sourceRow: number | null; entryId: string | null; message: string };
type Filters = Pick<ListInput, 'from' | 'to' | 'purity'>;
type OriginalEdit = { recordId: string; before: unknown };

const round = (value: number) => Math.round(value * 10_000) / 10_000;
const difference = (a: number | null, b: number | null) => a !== null && b !== null ? round(a - b) : null;
const values = (row: Pick<Row, 'values'>) => row.values as Record<string, unknown>;
const field = (row: Pick<Row, 'values'>, name: string) => {
  const value = values(row)[name];
  return typeof value === 'number' ? value : null;
};
const str = (row: Row, name: string) => {
  const value = values(row)[name];
  return typeof value === 'string' ? value : '';
};
const stable = (prefix: 'flow' | 'finding', ...key: unknown[]) => prefix + '-' +
  createHash('sha256').update(JSON.stringify(key)).digest('hex').slice(0, 32);
const sameWeight = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(round(a - b)) <= 0.02;
const samePurity = (a: string, b: string) => a.split('/').some((value) => b.split('/').includes(value));
const usableDate = (date: string | null) => ledgerDate.safeParse(date).success;
const dayGap = (a: string | null, b: string | null) =>
  usableDate(a) && usableDate(b) ? Math.abs(Date.parse(a!) - Date.parse(b!)) / 86_400_000 : Infinity;
const opening = (row: Pick<Row, 'values' | 'description'>) => values(row).opening === true ||
  (values(row).opening === undefined && (field(row, 'sin') === 1 || /\b(opening|o\/p)\b/i.test(row.description)));
const receivedWeight = (row: Row) => field(row, 'issue_weight');
const processOutput = (row: Row) => field(row, row.stage === 'Setting' ? 'final_weight' : 'return_weight');
const sourceLabel = (row: Row) => row.source ? row.source.sheet + ' # ' + row.source.rowNumber : row.stage;
const endpoint = (row: Row | undefined, label?: string): Endpoint | null => row ?
  { entryId: row.id, label: label ?? sourceLabel(row), date: row.entryDate, details: row.description, revision: row.revision } : null;

function flow(route: string, purity: string, status: string, from: Endpoint | null, to: Endpoint | null,
  sent: number | null, received: number | null, reference: number | null = null, key?: string): LedgerFlow {
  const endKey = (end: Endpoint | null) => end && [end.entryId ?? end.label, end.revision ?? null];
  return {
    id: stable('flow', route, key ?? endKey(from), endKey(to), purity, sent, received), route, purity, status, from, to,
    sent, received, reference, difference: difference(sent, received),
  };
}

const missing = (subject: string) => 'Open: ' + subject;
const candidate = 'Possible match: verify';
const ambiguous = 'Ambiguous: verify';
const certified = 'Cross-certified';

function closest<T>(pool: T[], distance: (item: T) => number): { row?: T; tied: boolean } {
  let best: T[] = [];
  let min = Infinity;
  for (const item of pool) {
    const gap = distance(item);
    if (gap < min) { min = gap; best = [item]; }
    else if (gap === min) best.push(item);
  }
  return { row: best.length === 1 ? best[0] : undefined, tied: best.length > 1 };
}

function fillingDestination(description: string) {
  if (/\b(metal\s+)?returned?\b/i.test(description) && !/casting/i.test(description)) return null;
  const names: [string, RegExp][] = [
    ['Close setting', /close\s*set/i], ['Setting', /set(?:ting)?/i], ['Magnet', /magnet/i],
    ['Polish', /pol(?:ish|sih| isyh)?|polsih|polisyh/i], ['Casting', /cast/i], ['Chain', /\bchain\b/i],
    ['Delivery', /deliver|dispatch|sold|sale/i],
  ];
  return names.find(([, pattern]) => pattern.test(description))?.[0] ?? null;
}

function reconcile(rows: Row[]): LedgerFlow[] {
  const fills = rows.filter((row) => row.stage === 'Filling');
  const allMagnet = rows.filter((row) => row.stage === 'Magnet');
  const magnets = allMagnet.filter(receivedWeight);
  const polishes = rows.filter((row) => row.stage === 'Polish');
  const settings = rows.filter((row) => row.stage === 'Setting');
  const settingPolish = rows.filter((row) => row.stage === 'Setting polish' && receivedWeight(row));
  const settingIntake = settings.filter(receivedWeight);
  const polishInputs = polishes.filter(receivedWeight);
  const result: LedgerFlow[] = [];
  const add = (route: string, status: string, from: Row | undefined, to: Row | undefined,
    sent: number | null, received: number | null, ref: number | null = null) => {
    if ([from, to].some((row) => row && !usableDate(row.entryDate))) status = 'Invalid date: review';
    result.push(flow(route, (from ?? to)!.purity, status, endpoint(from), endpoint(to), sent, received, ref));
  };
  const weightCandidates = (pool: Row[], source: Row, amount: number | null) =>
    pool.filter((row) => row.id !== source.id && samePurity(row.purity, source.purity) && sameWeight(receivedWeight(row), amount));
  const nearest = (pool: Row[], source: Row, amount: number | null) => closest(
    weightCandidates(pool, source, amount), (row) => dayGap(row.entryDate, source.entryDate));
  const returnPool = [...allMagnet, ...polishes, ...settings];

  for (const row of fills.filter((item) => !/\b(opening|o\/p)\b/i.test(item.description))) {
    const amountIn = receivedWeight(row);
    const amountOut = processOutput(row);
    const ref = field(row, 'source_ref');
    if (amountIn) {
      const shouldMatch = ref !== null || /\b(return|polish|magnet|setting)\b/i.test(row.description);
      const pool = shouldMatch ? returnPool.filter((input) => samePurity(input.purity, row.purity) &&
        sameWeight(processOutput(input), amountIn)) : [];
      const byRef = pool.filter((input) => ref !== null && field(input, 'source_ref') === ref);
      const match = closest(byRef.length ? byRef : pool, (input) => dayGap(input.entryDate, row.entryDate));
      add('Into Filling', match.tied ? ambiguous : match.row ? (byRef.length ? certified : candidate) : 'Received into Filling',
        row, match.row, amountIn, match.row ? processOutput(match.row) : null, ref);
    }
    if (!amountOut) continue;
    const destination = fillingDestination(row.description);
    if (destination === 'Delivery' || /\b(delivery|deliver|dispatch|sold|sale)\b/i.test(row.description)) {
      add('Out of Filling', 'Direct exit recorded', row, undefined, amountOut, null, ref);
      continue;
    }
    if (destination && !['Setting', 'Polish', 'Magnet'].includes(destination)) {
      add('Out of Filling', missing('no downstream match'), row, undefined, amountOut, null, ref);
      continue;
    }
    const sin = field(row, 'sin');
    const referenced = destination !== 'Setting' && sin !== null ? magnets.filter((target) =>
      field(target, 'source_ref') === sin && target.entryDate === row.entryDate && samePurity(target.purity, row.purity)) : [];
    if (referenced.length === 1) {
      const target = referenced[0];
      add('Out of Filling', sameWeight(amountOut, receivedWeight(target)) ? certified : 'Reference/weight mismatch',
        row, target, amountOut, receivedWeight(target), ref);
    } else if (referenced.length > 1) {
      add('Out of Filling', 'Ambiguous reference', row, undefined, amountOut, null, ref);
    } else {
      const match = nearest(destination === 'Setting' ? settingIntake : magnets, row, amountOut);
      add('Out of Filling', match.tied ? ambiguous : match.row ? (destination ? certified : candidate) : missing('no downstream match'),
        row, match.row, amountOut, match.row ? receivedWeight(match.row) : null, ref);
    }
  }

  const matchedPolish = new Set<string>();
  for (const row of magnets) {
    if (!processOutput(row)) continue;
    const target = row.sourceRowId ? polishInputs.find((item) => item.sourceRowId === row.sourceRowId) : undefined;
    if (target) matchedPolish.add(target.id);
    const amount = processOutput(row);
    add('Magnet → Polish', !target ? missing('no polish entry') : sameWeight(amount, receivedWeight(target)) ?
      certified : 'Reference/weight mismatch', row, target, amount, target ? receivedWeight(target) : null);
  }
  for (const target of polishInputs) {
    if (!matchedPolish.has(target.id) && !magnets.some((item) => target.sourceRowId && item.sourceRowId === target.sourceRowId)) {
      add('Magnet → Polish', missing('no magnet return'), undefined, target, receivedWeight(target), null);
    }
  }

  const matchedSetting = new Set<string>();
  for (const row of polishes.filter(processOutput)) {
    const amount = processOutput(row);
    const sameDay = weightCandidates(settingIntake, row, amount).filter((target) => target.entryDate === row.entryDate);
    const target = sameDay.length === 1 ? sameDay[0] : undefined;
    if (target) matchedSetting.add(target.id);
    add('Polish → Setting', target ? candidate : sameDay.length ? ambiguous : missing('no setting match'),
      row, target, amount, target ? receivedWeight(target) : null);
  }
  for (const target of settingIntake.filter((row) => !matchedSetting.has(row.id))) {
    add('Polish → Setting', missing('no polish match'), undefined, target, receivedWeight(target), null);
  }

  const returns = settings.filter((row) => field(row, 'gross_return_weight'));
  const choices = returns.map((row) => {
    const gross = field(row, 'gross_return_weight');
    const parts = values(row).gross_return_parts;
    const weights: (number | null)[] = Array.isArray(parts) && parts.length ? parts : [gross];
    const matches = settingPolish.flatMap((target) => {
      const part = weights.find((weight) => sameWeight(weight, receivedWeight(target)));
      return part != null && samePurity(target.purity, row.purity) ? [{ target, part }] : [];
    });
    const chosen = closest(matches, (item) => dayGap(item.target.entryDate, row.entryDate));
    return { row, gross, tied: chosen.tied, chosen: chosen.row };
  });
  const used = new Set<string>();
  for (const choice of choices) {
    const target = choice.chosen?.target;
    const competitors = target ? choices.filter((peer) => peer.chosen?.target.id === target.id) : [];
    const best = closest(competitors, (item) => dayGap(item.row.entryDate, target!.entryDate));
    const confirmedTarget = target && best.row?.row.id === choice.row.id ? target : undefined;
    if (confirmedTarget) used.add(confirmedTarget.id);
    const status = confirmedTarget ? certified : choice.tied || best.tied ? ambiguous : target ? candidate : missing('no polish match');
    add('Setting → Polish', status, choice.row, confirmedTarget, confirmedTarget ? choice.chosen!.part : choice.gross,
      confirmedTarget ? processOutput(confirmedTarget) : null, confirmedTarget ? field(confirmedTarget, 'source_ref') : null);
  }
  for (const target of settingPolish.filter((row) => !used.has(row.id))) {
    const returned = processOutput(target);
    add('Setting → Polish', returned === null ? missing('received, not returned') : 'Polish leg recorded',
      undefined, target, receivedWeight(target), returned);
  }
  for (const row of returns.filter(processOutput)) {
    const amount = processOutput(row);
    const match = nearest(fills, row, amount);
    add('Setting → Filling / exit', match.tied ? ambiguous : match.row ? certified : missing('no next-stage match'),
      row, match.row, amount, match.row ? receivedWeight(match.row) : null);
  }

  const omit = new Set(['issue', 'return', 'setting', 'polish', 'filling', 'repair', 'from', 'received']);
  const tokens = (row: Row) => new Set((row.description.toLowerCase().match(/[a-z]{3,}/g) ?? []).filter((word) => !omit.has(word)));
  const receiversByToken = new Map<string, Row[]>();
  for (const row of rows.filter((item) => receivedWeight(item) && usableDate(item.entryDate))) {
    for (const word of tokens(row)) {
      const group = receiversByToken.get(word);
      if (group) group.push(row);
      else receiversByToken.set(word, [row]);
    }
  }
  const sourceKey = new Map(rows.map((item) => [item.id, item.sourceRowId ?? item.id]));
  const paired = new Set(result.filter((item) => item.from?.entryId && item.to?.entryId)
    .map((item) => sourceKey.get(item.from!.entryId!) + '/' + sourceKey.get(item.to!.entryId!)));
  const edges: { source: Row; target: Row; amount: number | null }[] = [];
  for (const source of rows.filter((row) =>
    field(row, row.stage === 'Setting' ? 'gross_return_weight' : 'return_weight') && usableDate(row.entryDate))) {
    const destinations = new Set([...tokens(source)].flatMap((word) => receiversByToken.get(word) ?? []));
    for (const target of destinations) {
      if (source.id === target.id || (source.sourceRowId && source.sourceRowId === target.sourceRowId) ||
        paired.has(sourceKey.get(source.id) + '/' + sourceKey.get(target.id)) || !samePurity(source.purity, target.purity) ||
        source.entryDate! > target.entryDate! || dayGap(source.entryDate, target.entryDate) > 90) continue;
      const amount = source.stage === 'Setting' && ['Polish', 'Setting polish'].includes(target.stage)
        ? field(source, 'gross_return_weight') : processOutput(source);
      if (sameWeight(amount, receivedWeight(target))) edges.push({ source, target, amount });
    }
  }
  const count = (key: 'source' | 'target') => {
    const counts = new Map<string, number>();
    for (const edge of edges) counts.set(edge[key].id, (counts.get(edge[key].id) ?? 0) + 1);
    return counts;
  };
  const starts = count('source'), ends = count('target');
  for (const { source, target, amount } of edges) {
    add('Rework / alternate handoff', starts.get(source.id) === 1 && ends.get(target.id) === 1 ? candidate : ambiguous,
      source, target, amount, receivedWeight(target));
  }
  return result;
}

function historicalFlows(rows: Row[], original: LegacyFlow[]) {
  const byLocation = new Map<string, Row[]>();
  for (const row of rows) {
    if (!row.source) continue;
    const key = row.source.sheet + '/' + row.source.rowNumber;
    byLocation.set(key, [...(byLocation.get(key) ?? []), row]);
  }
  const routeStages: Record<string, [string, string | string[]]> = {
    'Into Filling': ['Filling', ['Magnet', 'Polish', 'Setting']],
    'Out of Filling': ['Filling', ['Magnet', 'Setting']],
    'Magnet → Polish': ['Magnet', 'Polish'],
    'Polish → Setting': ['Polish', 'Setting'],
    'Setting → Polish': ['Setting', 'Setting polish'],
    'Setting → Filling / exit': ['Setting', 'Filling'],
  };
  const find = (sheet: string, row: number | null, stage: string | string[] | undefined, weight: number | null, receiving: boolean) => {
    const all = byLocation.get(sheet + '/' + row) ?? [];
    return all.find((item) => [stage].flat().includes(item.stage)) ||
      all.find((item) => sameWeight(receiving ? receivedWeight(item) : processOutput(item), weight)) || all[0];
  };
  return original.map((legacy) => {
    const hints = routeStages[legacy.route];
    const origin = find(legacy.from_sheet, legacy.from_row, legacy.from_stage ?? hints?.[0], legacy.weight, false);
    const from = legacy.from_sheet ? {
      entryId: origin?.id ?? null, revision: origin?.revision,
      label: legacy.from_sheet + ' # ' + legacy.from_row, date: legacy.from_date, details: legacy.from_details,
    } : null;
    const destination = find(legacy.to_sheet, legacy.to_row, legacy.to_stage ?? hints?.[1], legacy.reconciled_weight ?? null, true);
    const received = legacy.reconciled_weight ?? (destination && ['Magnet → Polish', 'Polish → Setting'].includes(legacy.route)
      ? receivedWeight(destination) : null);
    const to = legacy.to_sheet ? {
      entryId: destination?.id ?? null, revision: destination?.revision,
      label: legacy.to_sheet + ' # ' + legacy.to_row, date: legacy.to_date, details: legacy.to_details,
    } : null;
    const result = flow(legacy.route, legacy.purity, legacy.status.replace(' — ', ': '), from, to, legacy.weight,
      received, legacy.reference ?? null);
    if (legacy.process_loss != null) result.difference = legacy.process_loss;
    return result;
  });
}

function mergeReconciliation(rows: Row[], original: LegacyFlow[], edits: OriginalEdit[]) {
  const firstEdits = new Map(edits.map((edit) => [edit.recordId, edit.before]));
  const snapshot = rows.filter((row) => row.importId).map((row) => {
    if (row.revision === 1) return row;
    const proof = firstEdits.get(row.id) as {
      date: string | null; purity: string; stage: string; description: string; values: Row['values'];
    } | undefined;
    if (!proof?.values) throw new Error('Original factory values are missing from the audit history.');
    return { ...row, revision: 1, entryDate: proof.date, purity: proof.purity, stage: proof.stage,
      description: proof.description, values: proof.values };
  });
  const history = historicalFlows(snapshot, original);
  if (rows.every((row) => row.importId && row.revision === 1)) return history;

  // A new or corrected entry can create or remove a match for another entry.
  // Compare both ledgers with the same rules, so differences between the old
  // dashboard and the current matcher do not reclassify untouched history.
  const groupKey = (item: LedgerFlow) => JSON.stringify([
    item.route, item.from?.entryId ?? item.from?.label ?? null,
    item.from ? null : item.to?.entryId ?? item.to?.label ?? null,
  ]);
  const groups = (flows: LedgerFlow[]) => {
    const result = new Map<string, LedgerFlow[]>();
    for (const item of flows) {
      const key = groupKey(item);
      const group = result.get(key);
      if (group) group.push(item);
      else result.set(key, [item]);
    }
    return result;
  };
  const signature = (group: LedgerFlow[] = []) => group.map((item) => JSON.stringify(
    [item.id, item.status, item.reference, item.difference])).sort().join('\n');
  const before = groups(reconcile(snapshot));
  const after = groups(reconcile(rows));
  const changed = new Set([...before.keys(), ...after.keys()]
    .filter((key) => signature(before.get(key)) !== signature(after.get(key))));
  return [
    ...history.filter((item) => !changed.has(groupKey(item))),
    ...[...changed].flatMap((key) => after.get(key) ?? []),
  ];
}

function manualFlow(row: Row) {
  const sent = field(row, 'sent'), received = field(row, 'received');
  const delta = difference(sent, received);
  const from = endpoint(row, str(row, 'from'))!;
  const to = { entryId: null, label: str(row, 'to'), date: str(row, 'receivedDate') || null, details: str(row, 'note') };
  const status = received === null ? 'Awaiting receipt' : to.date && row.entryDate && to.date < row.entryDate
    ? 'Receipt date precedes send' : delta === 0 ? 'Balanced' : delta! > 0 ? 'Short receipt' : 'Extra receipt';
  return flow('Manual handoff', row.purity, status, from, to, sent, received);
}

function polishWeights(row: Pick<Row, 'revision' | 'importId' | 'values'>) {
  const adjusted = row.revision > 1 || !row.importId;
  const stage1 = adjusted ? difference(field(row, 'recv1'), field(row, 'ret1')) : field(row, 'bal1');
  const stage2 = adjusted ? difference(field(row, 'recv2'), field(row, 'ret2')) : field(row, 'bal2');
  return { stage1, stage2, total: stage1 === null && stage2 === null ? null : round((stage1 ?? 0) + (stage2 ?? 0)) };
}

function sumRecorded(weights: (number | null)[]) {
  const recorded = weights.filter((weight): weight is number => weight !== null);
  return recorded.length ? round(recorded.reduce((total, weight) => total + weight, 0)) : null;
}

export function summarizeFilling(rows: MetricRow[]) {
  let closing: number | null = null;
  let closingDate: string | null = null;
  // Both callers supply ledger order, so the last balance on the same date wins.
  for (const row of rows) {
    const balance = field(row, 'bal');
    const date = row.entryDate;
    if (balance === null || !date || !usableDate(date) || (values(row).outlier_date && row.revision === 1)) continue;
    if (closingDate === null || date >= closingDate) {
      closing = balance;
      closingDate = date;
    }
  }
  return {
    section: 'filling' as const,
    count: rows.length,
    closing,
    closingDate,
    issued: sumRecorded(rows.filter((row) => !opening(row)).map((row) => field(row, 'issue'))),
    returned: sumRecorded(rows.map((row) => field(row, 'ret'))),
  };
}

export function summarizePolish(rows: MetricRow[]) {
  const losses = rows.map((row) => polishWeights(row).stage2).filter((loss): loss is number => loss !== null);
  const handled = sumRecorded(rows.map((row) => field(row, 'recv1')));
  const loss = sumRecorded(losses);
  return {
    section: 'polish' as const,
    count: rows.length,
    handled,
    loss,
    lossRate: handled !== null && handled > 0 && loss !== null ? loss / handled : null,
    largestLoss: losses.length ? losses.reduce((largest, loss) => Math.max(largest, loss)) : null,
    noted: rows.filter((row) => {
      const note = values(row).note;
      return typeof note === 'string' && note.trim().length > 0;
    }).length,
    withoutLoss: rows.length - losses.length,
  };
}

export function summarizeFactory(rows: MetricRow[]) {
  const deltas = rows.filter((row) => ['Magnet', 'Polish', 'Setting polish'].includes(row.stage))
    .map((row) => difference(field(row, 'issue_weight'), field(row, 'return_weight')));
  return {
    section: 'factory' as const,
    count: rows.length,
    sourceRows: new Set(rows.flatMap((row) => row.sourceRowId ? [row.sourceRowId] : [])).size,
    dateExceptions: rows.filter((row) => !usableDate(row.entryDate)).length,
    input: sumRecorded(rows.map((row) => field(row, 'issue_weight'))),
    output: sumRecorded(rows.map((row) => {
      const returned = field(row, 'return_weight') ?? field(row, 'gross_return_weight');
      return ['Setting', 'Close setting'].includes(row.stage) ? field(row, 'final_weight') ?? returned : returned;
    })),
    polishDelta: sumRecorded(deltas),
    pairedPolishRows: deltas.filter((delta) => delta !== null).length,
  };
}

function fillingPeriods(rows: Row[]) {
  const periods: { purity: string; firstId: string; start: string | null; end: string | null; count: number;
    opening: number | null; closing: number | null; issued: number; returned: number; difference: number | null }[] = [];
  for (const purity of ['92', '75']) {
    const selected = rows.filter((row) => row.purity === purity);
    const ordered = selected.filter((row) => row.importId);
    const additions = selected.filter((row) => !row.importId)
      .sort((left, right) => (left.entryDate ?? '').localeCompare(right.entryDate ?? '') ||
        left.createdAt.valueOf() - right.createdAt.valueOf());
    for (const row of additions) {
      let at = ordered.length - 1;
      while (at >= 0 && ordered[at].entryDate && row.entryDate && ordered[at].entryDate! > row.entryDate) at--;
      ordered.splice(at + 1, 0, row);
    }
    let block: Row[] = [];
    let previous: number | null = null;
    const finish = () => {
      if (!block.length) return;
      const start = block[0];
      const last = block[block.length - 1];
      const dates = block.map((row) => row.entryDate).filter((date): date is string => usableDate(date)).sort();
      const startBalance = opening(start) ? field(start, 'issue') : null;
      const closing = field(last, 'bal');
      periods.push({ purity, firstId: start.id, start: dates[0] ?? null, end: dates[dates.length - 1] ?? null,
        count: block.length, opening: startBalance, closing,
        issued: round(block.reduce((sum, row) => sum + (field(row, 'issue') ?? 0), 0)),
        returned: round(block.reduce((sum, row) => sum + (field(row, 'ret') ?? 0), 0)),
        difference: difference(startBalance, previous) });
      previous = closing;
    };
    for (const row of ordered) {
      if (opening(row)) { finish(); block = []; }
      block.push(row);
    }
    finish();
  }
  return periods;
}

export function computeLedger(rows: Row[], legacy: Source | undefined, filter: Filters, originalEdits: OriginalEdit[] = []) {
  const matchDate = (date: string | null) => (!filter.from && !filter.to) ||
    (date !== null && (!filter.from || date >= filter.from) && (!filter.to || date <= filter.to));
  const matches = (row: Row) => matchDate(row.entryDate) && (!filter.purity || row.purity === filter.purity);
  const factory = rows.filter((row) => row.section === 'factory');
  const allFlows = legacy?.factoryFlows ? mergeReconciliation(factory, legacy.factoryFlows, originalEdits) : reconcile(factory);
  allFlows.push(...rows.filter((row) => row.section === 'handoff').map(manualFlow));
  const flows = allFlows.filter((item) => matchDate(item.from?.date || item.to?.date || null) && (!filter.purity || item.purity === filter.purity));
  const locations = new Map(rows.filter((row) => row.source).map((row) => {
    const loc = row.source!;
    const label = loc.workbook === 'Kishan.xlsx' ? 'Kishan / ' + loc.sheet :
      loc.workbook === 'polish.xlsx' ? 'Polish' : 'Details 2 / ' + loc.sheet;
    return [label + '/' + loc.rowNumber, row];
  }));
  const findings: Finding[] = [];
  for (const item of legacy?.flags ?? []) {
    const entry = locations.get(item.src + '/' + item.row);
    if (entry && entry.revision > 1 && !item.type.includes('corrected') && !['Sheet note', 'Date stored as text',
      'Factory date stored as text', 'Formula overwritten'].includes(item.type)) continue;
    if (!matchDate(item.date) || (filter.purity && entry?.purity !== filter.purity)) continue;
    findings.push({ id: stable('finding', item.src, item.row, item.type, item.msg), type: item.type,
      date: item.date, source: item.src, sourceRow: item.row, entryId: entry?.id ?? null, message: item.msg });
  }
  const active = rows.filter(matches);
  for (const row of active.filter((entry) => !entry.importId || entry.revision > 1)) {
    const flags: [string, string][] = [];
    if (!usableDate(row.entryDate)) flags.push(['Missing date', 'Add a valid date to include this entry in reports.']);
    if (row.section === 'factory' && ((field(row, 'stone_weight') ?? 0) < 0 || (field(row, 'final_weight') ?? 0) < 0)) {
      flags.push(['Negative factory weight', 'Check the stone weight or the final weight against the original entry.']);
    }
    if (row.section === 'filling' && field(row, 'issue') === null && field(row, 'ret') === null) {
      flags.push(['No weight', 'Both received and sent weights are blank.']);
    }
    if (row.section === 'polish' && field(row, 'recv2') !== null && field(row, 'ret2') === null) {
      flags.push(['Missing return', 'Stage 2 has a received weight and is waiting for a returned weight.']);
    }
    if (row.section === 'polish' && (polishWeights(row).stage2 ?? 0) < 0) {
      flags.push(['Negative loss', 'The returned weight exceeds the received weight.']);
    }
    for (const [type, message] of flags) findings.push({ id: stable('finding', row.id, type), type,
      date: row.entryDate, source: sourceLabel(row), sourceRow: row.source?.rowNumber ?? null, entryId: row.id, message });
  }
  const stageTotals = new Map<string, { stage: string; purity: string; count: number; received: number; returned: number; loss: number }>();
  for (const row of factory.filter(matches)) {
    const key = row.stage + '/' + row.purity;
    const summary = stageTotals.get(key) ?? { stage: row.stage, purity: row.purity, count: 0, received: 0, returned: 0, loss: 0 };
    summary.count++;
    summary.received = round(summary.received + (receivedWeight(row) ?? 0));
    summary.returned = round(summary.returned + (row.stage === 'Close setting'
      ? field(row, 'final_weight') ?? field(row, 'return_weight') ?? 0
      : processOutput(row) ?? 0));
    if (['Magnet', 'Polish', 'Setting polish'].includes(row.stage)) {
      summary.loss = round(summary.loss + (difference(receivedWeight(row), processOutput(row)) ?? 0));
    }
    stageTotals.set(key, summary);
  }
  const monthly = new Map<string, { month: string; loss: number; received: number }>();
  for (const row of active.filter((item) => item.section === 'polish' && usableDate(item.entryDate))) {
    const month = row.entryDate!.slice(0, 7);
    const aggregate = monthly.get(month) ?? { month, loss: 0, received: 0 };
    aggregate.loss = round(aggregate.loss + (polishWeights(row).stage2 ?? 0));
    aggregate.received = round(aggregate.received + (field(row, 'recv1') ?? 0));
    monthly.set(month, aggregate);
  }
  const periods = fillingPeriods(rows.filter((row) => row.section === 'filling')).filter((item) =>
    (!filter.purity || item.purity === filter.purity) &&
    (!filter.from || (item.end && item.end >= filter.from)) && (!filter.to || (item.start && item.start <= filter.to)));
  const closingByDate = new Map<string, { date: string; filling92?: number; filling75?: number }>();
  for (const row of active.filter((item) => item.section === 'filling' && usableDate(item.entryDate))) {
    if (values(row).outlier_date && row.revision === 1) continue;
    const balance = field(row, 'bal');
    if (balance === null) continue;
    const closing = closingByDate.get(row.entryDate!) ?? { date: row.entryDate! };
    if (row.purity === '92') closing.filling92 = balance;
    if (row.purity === '75') closing.filling75 = balance;
    closingByDate.set(closing.date, closing);
  }
  return {
    flows, findings, periods, stageTotals: [...stageTotals.values()],
    metrics: {
      filling92: summarizeFilling(active.filter((row) => row.section === 'filling' && row.purity === '92')),
      filling75: summarizeFilling(active.filter((row) => row.section === 'filling' && row.purity === '75')),
      polish: summarizePolish(active.filter((row) => row.section === 'polish')),
      factory: summarizeFactory(active.filter((row) => row.section === 'factory')),
    },
    fillingSeries: [...closingByDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
    polishMonthly: [...monthly.values()].sort((a, b) => a.month.localeCompare(b.month)),
    totals: { entries: active.length, filling: active.filter((row) => row.section === 'filling').length,
      polish: active.filter((row) => row.section === 'polish').length, factory: factory.filter(matches).length },
  };
}
