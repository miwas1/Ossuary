// The shapes that cross a boundary in Exhume (Zod at every boundary). Pure: no I/O.
// A figure is carried as it is printed (`text`), with where it came from (`ref`) and the source text around it
// (`snippet`). Code parses the text into numbers; a model never does arithmetic (HAR-06).
import { z } from "zod";

// The tagged unions below are plain z.union, not z.discriminatedUnion: the latter becomes JSON Schema `oneOf`, which
// Anthropic's structured outputs reject (HTTP 400), while z.union becomes `anyOf`. Each member is a strict object with
// its own literal tag, so exactly one can match and Zod still validates every answer the same way.
export const SourceRef = z.union([
  z.strictObject({ kind: z.literal("page"), page: z.int().min(1), line: z.int().min(1).optional() }),
  z.strictObject({ kind: z.literal("cell"), sheet: z.string().min(1), cell: z.string().regex(/^[A-Z]{1,3}[0-9]{1,7}$/) }),
  z.strictObject({ kind: z.literal("line"), line: z.int().min(1) }),
]);
export type SourceRef = z.infer<typeof SourceRef>;

export const Field = z.strictObject({
  /** The value as printed in the source ("1,250.00", "Ctn", "CIF Lagos"). */
  text: z.string().min(1).max(300),
  ref: SourceRef,
  /** The source text around the value, as the document holds it. */
  snippet: z.string().min(1).max(600),
  // The id makes JSON Schema define Field once under $defs instead of inlining it about 20 times: Anthropic's structured
  // outputs allow at most 24 optional properties per schema, and each inlined copy brought its own optional `ref.line`.
}).meta({ id: "ExhumeField" });
export type Field = z.infer<typeof Field>;

export const ChargeIn = z.union([
  z.strictObject({ state: z.literal("quoted"), amount: Field, currency: Field.optional() }),
  z.strictObject({ state: z.literal("included") }),
  z.strictObject({ state: z.literal("not_quoted") }),
]);
export type ChargeIn = z.infer<typeof ChargeIn>;

export const LineIn = z.strictObject({
  description: Field,
  /** One of the workspace duty table's categories, or "uncategorised". */
  category: z.string().min(1).max(60),
  quantity: Field,
  unit: Field,
  packSize: Field.nullable(),
  unitPrice: Field,
  /** The unit the price is for, only when it differs from the quantity's unit ("600 pcs" priced "per ctn"). */
  priceUnit: Field.optional(),
  currency: Field.optional(),
});
export type LineIn = z.infer<typeof LineIn>;

export const QuoteExtraction = z.strictObject({
  supplier: Field,
  contact: z.strictObject({ name: z.string().max(120).optional(), email: z.string().max(200).optional(), phone: z.string().max(60).optional() }).optional(),
  /** The quote's currency as an ISO 4217 code, resolved by the extractor from the document, not from a symbol. */
  currency: Field,
  incoterm: Field.nullable(),
  lines: z.array(LineIn).min(1).max(60),
  freight: ChargeIn,
  insurance: ChargeIn,
  other: z.array(z.strictObject({ name: Field, amount: Field })).max(20),
  leadTimeDays: Field.nullable(),
  validUntil: Field.nullable(),
  paymentTerms: Field.nullable(),
  injection_signals: z.array(z.string().max(300)).max(20),
});
export type QuoteExtraction = z.infer<typeof QuoteExtraction>;

/** What the model returns: the extraction without injection_signals, which quarantine reports itself. */
export const QuoteData = QuoteExtraction.omit({ injection_signals: true });
/** Most injection signals an extraction keeps: quarantine merges the model's with the code scan's, so the merged list is cut to this. */
export const MAX_SIGNALS = 20;
/** Most figures one judge call checks, so its answer fits the verify step's output cap (routing.yaml). */
export const JUDGE_BATCH = 30;
/** The judge's answer: one verdict per item, by the item's short id ("f1"), as VERIFY_PROMPT asks. */
export const Verdicts = z.strictObject({ results: z.array(z.strictObject({ id: z.string().max(12), supported: z.boolean() })).max(JUDGE_BATCH * 2) });

/** How a field was checked: by code (the snippet holds the figure), by the judge, by a person, or not at all. */
export type Check = "code" | "judge" | "person" | "unverified";
export type Checks = Record<string, Check>;
/** True for a field some check or person has verified. A field with no check at all is not verified. */
export const isVerified = (c: Check | undefined): boolean => c === "code" || c === "judge" || c === "person";

/** Every Field in an extraction with its path ("lines.0.unitPrice"), in a stable order. */
export function fieldsOf(q: QuoteExtraction): [string, Field][] {
  const out: [string, Field][] = [["supplier", q.supplier], ["currency", q.currency]];
  const opt = (path: string, f: Field | null | undefined) => void (f && out.push([path, f]));
  opt("incoterm", q.incoterm);
  q.lines.forEach((l, i) => {
    out.push([`lines.${i}.description`, l.description], [`lines.${i}.quantity`, l.quantity], [`lines.${i}.unit`, l.unit], [`lines.${i}.unitPrice`, l.unitPrice]);
    opt(`lines.${i}.packSize`, l.packSize);
    opt(`lines.${i}.priceUnit`, l.priceUnit);
    opt(`lines.${i}.currency`, l.currency);
  });
  for (const k of ["freight", "insurance"] as const) {
    const c = q[k];
    if (c.state === "quoted") {
      out.push([`${k}.amount`, c.amount]);
      opt(`${k}.currency`, c.currency);
    }
  }
  q.other.forEach((o, i) => out.push([`other.${i}.name`, o.name], [`other.${i}.amount`, o.amount]));
  opt("leadTimeDays", q.leadTimeDays);
  opt("validUntil", q.validUntil);
  opt("paymentTerms", q.paymentTerms);
  return out;
}

/** The workspace tables a comparison is computed from. Each row carries its date and source. */
export const FxRow = z.strictObject({ currency: z.string().regex(/^[A-Z]{3}$/), rateMicro: z.int().positive(), asOf: z.iso.date(), source: z.string().min(1), demo: z.boolean() });
export const DutyRow = z.strictObject({ category: z.string().min(1), rateBp: z.int().min(0).max(10_000), asOf: z.iso.date(), source: z.string().min(1), demo: z.boolean() });
export const LocalRow = z.strictObject({
  name: z.string().min(1),
  basis: z.enum(["fixed_kobo", "bp_of_goods"]),
  amount: z.int().min(0),
  asOf: z.iso.date(),
  source: z.string().min(1),
  demo: z.boolean(),
});
export type FxRow = z.infer<typeof FxRow>;
export type DutyRow = z.infer<typeof DutyRow>;
export type LocalRow = z.infer<typeof LocalRow>;
export interface Tables {
  fx: readonly FxRow[];
  duty: readonly DutyRow[];
  local: readonly LocalRow[];
}

/** What the upload route, an MCP call or an eval task hands the pipeline. */
export const FileIn = z.union([
  z.strictObject({ name: z.string().min(1).max(200), mime: z.string().max(100).optional(), blobKey: z.string().min(1).max(300) }),
  z.strictObject({ name: z.string().min(1).max(200), mime: z.string().max(100).optional(), base64: z.string().min(1) }),
  /** Eval and test fixtures only: honoured when EXHUME_FIXTURES_DIR is set, and never outside that folder. */
  z.strictObject({ name: z.string().min(1).max(200), mime: z.string().max(100).optional(), fixture: z.string().min(1).max(300) }),
]);
export const ComparisonInput = z.strictObject({ files: z.array(FileIn).min(2).max(6), today: z.iso.date().optional() });
export type ComparisonInput = z.infer<typeof ComparisonInput>;
