// Which charges each incoterm puts inside the quoted price (HAR-06). A charge "included" by the incoterm is a
// legitimate zero. A charge neither stated nor included is "not quoted", never zero. Pure: no I/O.
export const INCOTERMS = ["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"] as const;
export type Incoterm = (typeof INCOTERMS)[number];

export interface Included {
  freight: boolean;
  insurance: boolean;
  duty: boolean;
}
const NONE: Included = { freight: false, insurance: false, duty: false };
const TABLE: Record<Incoterm, Included> = {
  EXW: NONE,
  FCA: NONE,
  FAS: NONE,
  FOB: NONE,
  CFR: { freight: true, insurance: false, duty: false },
  CIF: { freight: true, insurance: true, duty: false },
  CPT: { freight: true, insurance: false, duty: false },
  CIP: { freight: true, insurance: true, duty: false },
  DAP: { freight: true, insurance: true, duty: false },
  DPU: { freight: true, insurance: true, duty: false },
  DDP: { freight: true, insurance: true, duty: true },
};
/** The incoterm as printed ("Incoterms 2020 CIF Lagos", "fob") to its code, or null. */
export function parseIncoterm(text: string | null | undefined): Incoterm | null {
  if (!text) return null;
  const m = text.toUpperCase().match(/\b(EXW|FCA|FAS|FOB|CFR|CIF|CPT|CIP|DAP|DPU|DDP)\b/);
  return (m?.[1] as Incoterm | undefined) ?? null;
}
export const includedBy = (term: Incoterm | null): Included => (term ? TABLE[term] : NONE);
