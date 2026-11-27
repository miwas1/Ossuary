// The clarification email, from a template in code (HAR-06): it names only the figures one supplier left out,
// and nothing about any other supplier. Pure: no I/O. It is shown in an ActionPreview and delivered to the demo
// outbox only after approval (HAR-08); Exhume never sends real email.
export interface ClarifyInput {
  supplierName: string;
  contactName?: string | undefined;
  contactEmail?: string | undefined;
  /** What the supplier left out, in our own words: "freight", "insurance", "duty rate for gadgets" is not asked of a supplier. */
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
/** What a supplier can be asked for: charges and terms. Our own duty rates and FX are never the supplier's to give. */
export function askableMissing(missing: readonly string[]): string[] {
  const out: string[] = [];
  for (const m of missing) {
    if (/^duty rate/i.test(m)) continue;
    if (/^freight/i.test(m)) out.push("the freight charge, or confirmation that it is included in your price");
    else if (/^insurance/i.test(m)) out.push("the insurance charge, or confirmation that it is included in your price");
    else if (/^charge "/i.test(m)) out.push(`the amount of ${m.replace(/^charge /i, "")}`);
    else if (/no validity/i.test(m)) out.push("the date until which this quote is valid");
    else if (/unit|pack size|quantity|unit price|currency|FX/i.test(m)) out.push(`a clear ${m.replace(/^line \d+: /, "")}`);
  }
  return [...new Set(out)];
}
export function draftClarification(i: ClarifyInput): ClarifyDraft {
  const asks = askableMissing(i.missing);
  const hello = i.contactName?.trim() ? `Dear ${i.contactName.trim()},` : `Dear ${i.supplierName.trim() || "supplier"},`;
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
    "(Drafted by Exhume, an AI assistant. Reviewed and approved by a person before it is sent.)",
  ].join("\n");
  return { to: i.contactEmail?.trim() || null, subject: `Clarification needed on your quotation (${i.fileName})`, body, asks };
}
