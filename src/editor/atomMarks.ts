/**
 * Which span marks (note, entity, …) a layout atom gets from where it is placed.
 *
 * - Inserted at the cursor (scanskip, scanbreak): the marks text typed there
 *   would get, so a ␣ added inside or at the end of {{…}} belongs to the note.
 * - Dropped or split in (page markers, any dragged atom): only the marks shared
 *   by both neighbours. An atom dragged out of an <entity> or note no longer
 *   carries it; one dropped in the middle of a span joins it (so the span is
 *   not cut in two).
 */
import type { Mark, Node as PMNode, ResolvedPos } from 'prosemirror-model';
import type { EditorState, Transaction } from 'prosemirror-state';

/** Marks for an atom inserted at the cursor. */
export function insertMarks(state: EditorState, pos = state.selection.from): readonly Mark[] {
  if (pos === state.selection.from && state.storedMarks) return state.storedMarks;
  return state.doc.resolve(pos).marks();
}

const shared = (a: readonly Mark[], b: readonly Mark[]) => a.filter((m) => m.isInSet(b));

/** Marks shared by the inline nodes right before `$pos` and right after `$end` (default `$pos`). */
export function spanningMarks($pos: ResolvedPos, $end: ResolvedPos = $pos): readonly Mark[] {
  const before = $pos.nodeBefore;
  const after = $end.nodeAfter;
  if (!before || !after) return [];
  return shared(before.marks, after.marks);
}

/** Give the inline atom at `pos` the marks shared by its neighbours. Returns true if changed. */
export function normalizeAtomMarks(tr: Transaction, pos: number): boolean {
  const node: PMNode | null = tr.doc.nodeAt(pos);
  if (!node || !node.isInline || node.isText) return false;
  const want = spanningMarks(tr.doc.resolve(pos), tr.doc.resolve(pos + node.nodeSize));
  if (node.marks.length === want.length && node.marks.every((m) => m.isInSet(want))) return false;
  for (const m of node.marks) if (!m.isInSet(want)) tr.removeNodeMark(pos, m);
  for (const m of want) if (!m.isInSet(node.marks)) tr.addNodeMark(pos, m);
  return true;
}
