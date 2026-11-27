// The clarification email, from a template in code (HAR-06): it names only the figures one supplier left out,
// and nothing about any other supplier. Pure: no I/O. It is shown in an ActionPreview and delivered to the demo
// outbox only after approval (HAR-08); Exhume never sends real email.
// Every line of it is in our own words (L2): it never copies text from the quote (a charge's name, a unit as
// printed), and it never asks a supplier about the workspace's own gaps (an FX rate, a duty rate or category).
export interface ClarifyInput {
  supplierName: string;
  contactName?: string | undefined;
  contactEmail?: string | undefined;
  /** What the supplier left out, as analysis words it ("freight", "line 2: unit price not verified", "no validity date"). */
  missing: readonly string[];
  /** Quote reference the supplier will recognise: the file name they sent. */
  fileName: string;
}
export interface ClarifyDraft {
  to: string | null;
  subject: string;
  body: string;
  asks: string[];
}

/** Each gap a supplier can fill, by the words analysis uses for it, and what we ask for. Anything else is ours to fix. */
const ASKS: readonly [RegExp, (m: RegExpExecArray) => string][] = [
  [/^freight\b/i, () => "the freight charge, or confirmation that it is included in your price"],
  [/^insurance\b/i, () => "the insurance charge, or confirmation that it is included in your price"],
  [/^other charge (\d+)\b/i, (m) => `the amount and currency of additional charge ${m[1]} on your quotation`],
  [/^line (\d+): (?:can't read the quantity|the quantity isn't a positive number|quantity not verified)$/i, (m) => `the quantity for item ${m[1]}`],
  [/^line (\d+): (?:can't read the unit price|the unit price is negative|unit price not verified)$/i, (m) => `the unit price for item ${m[1]}`],
  [/^line (\d+): (?:unknown unit|unit not verified|can't read the pack size|pack size not verified|the unit needs a pack size to convert to a base unit|unknown price unit|price unit not verified|the price unit needs a pack size to convert|the price unit can't be converted to the quantity's unit)$/i, (m) => `the unit of sale, and the pack size, for item ${m[1]}`],
  [/^(?:line \d+: )?(?:the currency isn't recognised|the currency sign doesn't match the quote's currency|currency not verified|unknown currency)$/i, () => "the currency of your prices"],
  [/^(?:unknown incoterm\b|incoterm not verified$)/i, () => "your delivery terms (the Incoterm, for example FOB or CIF)"],
  [/^(?:no validity date|the validity date is not verified|the validity date can't be read)$/i, () => "the date until which this quote is valid"],
];
/** What a supplier can be asked for: charges, figures and terms of its own quote. Never our FX or duty rates or categories. */
export function askableMissing(missing: readonly string[]): string[] {
  const out: string[] = [];
  for (const m of missing) {
    if (/FX rate|duty/i.test(m)) continue;
    for (const [re, ask] of ASKS) {
      const hit = re.exec(m.trim());
      if (hit) {
        out.push(ask(hit));
        break;
      }
    }
  }
  return [...new Set(out)];
}
/** A name for the greeting only if it reads as a plain name (letters, spaces, & ' . -, at most 60 characters); otherwise none. */
const plainName = (s: string | undefined): string | null => {
  const t = s?.trim().replace(/\s+/g, " ") ?? "";
  return /^[\p{L}][\p{L}\p{M} &'.-]{0,59}$/u.test(t) ? t : null;
};
export function draftClarification(i: ClarifyInput): ClarifyDraft {
  const asks = askableMissing(i.missing);
  const hello = `Dear ${plainName(i.contactName) ?? plainName(i.supplierName) ?? "supplier"},`;
  const list = asks.map((a, n) => `${n + 1}. ${a}`).join("\n");
  const body = [
    hello,
    "",
    `Thank you for your quotation (${i.fileName}). To compare it fairly, please confirm:`,
    "",
    list,
    "",
    "Please reply with the figures and we will complete our review.",
    "",
    "Kind regards",
    "(Drafted by Exhume from a template, and approved by a person before it is sent.)",
  ].join("\n");
  return { to: i.contactEmail?.trim() || null, subject: `Clarification needed on your quotation (${i.fileName})`, body, asks };
}
