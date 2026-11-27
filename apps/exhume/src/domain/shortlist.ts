// shortlist (action, reversible): a preferred supplier per item, with an undo record that restores the previous
// state exactly (P4-3). Pure: no I/O. The state maps an item (a category) to a supplier ID; an item with no
// entry has no preferred supplier.
export type Shortlist = Readonly<Record<string, string>>;
export type ShortlistOp = { type: "set"; item: string; supplierId: string } | { type: "clear"; item: string };
/** What undo needs: the item and what it held before (`undefined` means it had no entry). */
export interface ShortlistUndo {
  item: string;
  before: string | undefined;
}

export function applyShortlist(state: Shortlist, op: ShortlistOp): { state: Shortlist; undo: ShortlistUndo } {
  const undo: ShortlistUndo = { item: op.item, before: Object.hasOwn(state, op.item) ? state[op.item] : undefined };
  const next: Record<string, string> = { ...state };
  if (op.type === "set") next[op.item] = op.supplierId;
  else delete next[op.item];
  return { state: next, undo };
}

export function undoShortlist(state: Shortlist, undo: ShortlistUndo): Shortlist {
  const next: Record<string, string> = { ...state };
  if (undo.before === undefined) delete next[undo.item];
  else next[undo.item] = undo.before;
  return next;
}

/** The automatic step's operations: set the best supplier for each item that has no preferred supplier yet. A person's choice is never overwritten. */
export function autoOps(current: Shortlist, best: Readonly<Record<string, string>>): ShortlistOp[] {
  return Object.entries(best)
    .filter(([item]) => !Object.hasOwn(current, item))
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([item, supplierId]) => ({ type: "set", item, supplierId }));
}
