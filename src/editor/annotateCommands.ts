import type { Command } from 'prosemirror-state';
import { freshIid } from '../core/ids';
import { schema } from '../core/schema';
import { overlaps, type Candidate, type DictEntry } from '../core/annotate';
import type { DateCandidate } from '../core/dates';

/**
 * Tag candidates as <entity> in one transaction (one undo step).
 * Overlapping candidates are skipped after the first one (document order).
 * Adding marks does not move positions, so candidate ranges stay valid.
 */
export function acceptCandidates(cands: Candidate[], entries: Map<string, DictEntry>): Command {
  return (state, dispatch) => {
    const tr = state.tr;
    const done: Candidate[] = [];
    for (const c of [...cands].sort((a, b) => a.start - b.start)) {
      const e = entries.get(c.entryId);
      if (!e || done.some((d) => overlaps(d, c))) continue;
      tr.addMark(c.from, c.to, schema.marks.entity.create({ iid: freshIid(), raw: null, entityid: e.entityid, type: e.type, extra: { ...e.extra } }));
      done.push(c);
    }
    if (!done.length) return false;
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}

/**
 * Tag date candidates in one transaction: each with the chosen era id and its
 * year/month. An untagged era term right before the date is tagged as well.
 */
export function acceptDates(items: { c: DateCandidate; entityid: string }[]): Command {
  return (state, dispatch) => {
    const tr = state.tr;
    let n = 0;
    for (const { c, entityid } of items) {
      if (!c.attrs || !entityid) continue;
      if (c.eraRange && entityid === c.era?.entityid) {
        tr.addMark(c.eraRange.from, c.eraRange.to, schema.marks.entity.create({ iid: freshIid(), raw: null, entityid, type: 'era', extra: {} }));
      }
      tr.addMark(c.from, c.to, schema.marks.entity.create({ iid: freshIid(), raw: null, entityid, type: 'date', extra: { ...c.attrs } }));
      n++;
    }
    if (!n) return false;
    dispatch?.(tr.scrollIntoView());
    return true;
  };
}
