import { z } from 'zod';

export const stages = ['Filling', 'Magnet', 'Polish', 'Setting polish', 'Setting', 'Close setting'] as const;
export const purities = ['75', '85', '92', '85/92', 'Unspecified'] as const;
export const sections = ['filling', 'polish', 'factory', 'handoff'] as const;

export const ledgerDate = z.string().refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number(value.slice(0, 4)) < 1900) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}, 'Enter a valid date.');
const weight = z.number().finite().min(0).max(100_000_000).nullable();
const balance = z.number().finite().min(-100_000_000).max(100_000_000).nullable();
const text = z.string().trim().max(2000);
const number = z.number().int().min(0).max(1_000_000_000).nullable();
const common = {
  entryDate: ledgerDate.nullable(),
  description: text,
};
export const entryInput = z.discriminatedUnion('section', [
  z.object({ ...common, section: z.literal('filling'), purity: z.enum(['92', '75']), stage: z.literal('Filling'),
    values: z.object({ sin: number, issue: weight, ret: weight, bal: balance, note: text,
      opening: z.boolean() }).strict() }).strict(),
  z.object({ ...common, section: z.literal('polish'), purity: z.enum(purities), stage: z.literal('Polish register'),
    values: z.object({ recv1: weight, ret1: weight, recv2: weight, ret2: weight, note: text }).strict() }).strict(),
  z.object({ ...common, section: z.literal('factory'), purity: z.enum(purities), stage: z.enum(stages),
    values: z.object({ sin: number, source_ref: number, issue_weight: weight, return_weight: weight,
      gross_return_weight: weight, gross_return_parts: z.array(z.number().finite().positive().max(100_000_000)).max(30),
      final_weight: balance, balance, pcs: number, stone_weight: balance, source_cumulative_loss: balance,
      note: text }).strict() }).strict(),
  z.object({ ...common, section: z.literal('handoff'), purity: z.enum(purities), stage: z.literal('Manual handoff'),
    values: z.object({ from: z.string().trim().min(1).max(100), to: z.string().trim().min(1).max(100),
      sent: weight, received: weight, receivedDate: ledgerDate.nullable(), note: text }).strict() }).strict(),
]);
export type EntryInput = z.infer<typeof entryInput>;

export const entryUpdate = z.object({ entry: entryInput, revision: z.number().int().positive() }).strict();
export const reviewInput = z.object({
  status: z.enum(['Unreviewed', 'Confirmed by checker', 'Needs investigation', 'Not applicable']),
  note: text,
  revision: z.number().int().nonnegative(),
}).strict();
export type ReviewInput = z.infer<typeof reviewInput>;

export const listInput = z.object({
  section: z.enum(sections).optional(),
  purity: z.enum(purities).optional(),
  stage: z.string().trim().min(1).max(50).optional(),
  q: z.string().trim().max(150).optional(),
  from: ledgerDate.optional(),
  to: ledgerDate.optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(25),
}).refine(({ from, to }) => !from || !to || from <= to, { message: 'Choose an end date on or after the start date.' });
export type ListInput = z.infer<typeof listInput>;
