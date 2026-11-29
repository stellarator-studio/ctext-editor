/**
 * Date annotation (design: .work/design/date-annotation.md).
 *
 * cText writes a date as an entity whose entityid is the id of its era, with
 * the date as attributes (alphabetical, as cText writes them):
 *   <entity day="10" entityid="901967" month="1" type="date" year="41">四十一年春正月癸酉</entity>
 * - year: the year of the era, or g1–g60 for a sexagenary year (六十年乙卯 → 乙卯 year="g52")
 * - month: 1–12, or r1–r12 for a leap month (閏六月 → r6)
 * - day: the sexagenary day 1–60 (甲子 = 1), not the day of the month
 *
 * What the text leaves out comes from the context. Chronicles (本紀) write
 * 甲戌、是月、是日 and take year and month from the last full date; a year
 * merely mentioned (蠲乾隆二十三年至三十五年逋賦) does not move that timeline.
 */
import type { Mark, Node as PMNode } from 'prosemirror-model';
import { project, docRange, SEP } from './projection';
import type { DictEntry } from './annotate';
import type { Diagnostic } from './validate';

// ---------------------------------------------------------------- numerals

const DIGIT: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const UNIT: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** 十八 → 18, 千有八百二十六 → 1826, 廿八 → 28, 一八二六 → 1826. null if not a numeral. */
export function parseChineseNumber(s: string): number | null {
  const t = s.replaceAll('有', '');
  if (!t || [...t].some((c) => !(c in DIGIT) && !(c in UNIT) && c !== '廿' && c !== '卅')) return null;
  // positional digits without units: 一八二六
  if (t.length > 1 && [...t].every((c) => c in DIGIT)) return Number([...t].map((c) => DIGIT[c]).join(''));
  let total = 0;
  let digit: number | null = null;
  for (const c of t) {
    if (c in DIGIT) {
      if (digit !== null) return null; // 二三 inside a unit numeral
      digit = DIGIT[c];
    } else if (c === '廿' || c === '卅') {
      total += c === '廿' ? 20 : 30;
      digit = null;
    } else {
      total += (digit ?? 1) * UNIT[c];
      digit = null;
    }
  }
  return total + (digit ?? 0);
}

const STEMS = '甲乙丙丁戊己庚辛壬癸';
const BRANCHES = '子丑寅卯辰巳午未申酉戌亥';

/** 甲子 → 1 … 癸亥 → 60; null if not a valid stem–branch pair. */
export function sexagenary(s: string): number | null {
  if (s.length !== 2) return null;
  const i = STEMS.indexOf(s[0]);
  const j = BRANCHES.indexOf(s[1]);
  if (i < 0 || j < 0 || i % 2 !== j % 2) return null;
  return ((((6 * i - 5 * j) % 60) + 60) % 60) + 1;
}

/** 1 → 甲子 … 60 → 癸亥 */
export const ganzhiName = (n: number) => STEMS[(n - 1) % 10] + BRANCHES[(n - 1) % 12];

/** year=g52 → 乙卯年, month=r6 → 閏6月, day=10 → 癸酉 (for display) */
export function describeAttr(k: string, v: string): string {
  if (k === 'day' && /^\d+$/.test(v) && +v >= 1 && +v <= 60) return ganzhiName(+v);
  if (k === 'year' && /^g\d+$/.test(v)) return `${ganzhiName(+v.slice(1))}年`;
  if (k === 'month' && /^r\d+$/.test(v)) return `閏${v.slice(1)}月`;
  return '';
}

// ---------------------------------------------------------------- dates

export interface ParsedDate {
  /** year of the era */
  year?: number;
  /** sexagenary number of the year (戊戌年, 乙卯春正月) */
  gzYear?: number;
  /** relative year: 0 for 是年／本年, 1 for 明年／次年 */
  relative?: number;
  month?: number;
  /** 閏 before the month (閏月 alone: the leap month after the current one) */
  leap?: boolean;
  /** sexagenary number of the day — or of the year, right after a year (六十年乙卯) */
  ganzhi?: number;
  /** 是月, 是日: the same month / day as the context */
  same?: 'month' | 'day';
}

const SEASON = '[春夏秋冬]';
/** numerals in dates: 兩 is left out (兩年、兩月 are spans of time) */
const DATE_NUM = '〇零一二三四五六七八九十百千有廿卅';
const GZ = `[${STEMS}][${BRANCHES}]`;
/** a month follows (for a 干支 year written without 年: 乙卯春正月, 戊戌閏月) */
const MONTH_AHEAD = `(?=${SEASON}?(?:閏|(?:正|臘|冬|[${DATE_NUM}]{1,3})月))`;
// groups: 1 year, 2 干支 year (戊戌年, or 戊戌 before a month), 3 relative year
const YEAR = `(?:(元|[${DATE_NUM}]+)[年載]|(${GZ})(?:[年歲]|${MONTH_AHEAD})|(是|其|今|本|此|明|次|翌|越|來)[年歲])`;
// groups: 閏, month number ('' for 閏月 without a number)
const MONTH = `(閏)?(正|臘|冬|[${DATE_NUM}]{1,3}|(?<=閏))月`;
// groups: 1–3 year, 4–6 month and 干支 after a year, 7–9 month alone and 干支, 10 是月／是日, 11 lone 干支.
// A lone 干支 right after a year (六十年乙卯) or an era (乾隆戊戌) is that year's name: a separate date.
const DATE_SOURCE = `${SEASON}?(?:${YEAR}(?:${SEASON}?${MONTH}(${GZ})?)?|${MONTH}(${GZ})?)|是([月日])|(${GZ})`;
const LONE_GZ = 11;
const DATE_EXACT = new RegExp(`^(?:${DATE_SOURCE})$`);

const REL: Record<string, number> = { 是: 0, 其: 0, 今: 0, 本: 0, 此: 0, 明: 1, 次: 1, 翌: 1, 越: 1, 來: 1 };

function parseMonth(m: string): number | null {
  if (m === '正') return 1;
  if (m === '冬') return 11;
  if (m === '臘') return 12;
  const n = parseChineseNumber(m);
  return n !== null && n >= 1 && n <= 12 ? n : null;
}

/** Match groups of DATE_SOURCE → ParsedDate. */
function fromGroups(g: (string | undefined)[]): ParsedDate | null {
  const [abs, gzy, rel, leap1, mon1, gz1, leap2, mon2, gz2, same, bare] = g;
  const out: ParsedDate = {};
  if (abs !== undefined) {
    const y = abs === '元' ? 1 : parseChineseNumber(abs);
    if (y === null || y < 1) return null;
    out.year = y;
  } else if (gzy !== undefined) {
    const y = sexagenary(gzy);
    if (y === null) return null;
    out.gzYear = y;
  } else if (rel !== undefined) out.relative = REL[rel];
  const mon = mon1 ?? mon2;
  if (mon) {
    const m = parseMonth(mon);
    if (m === null) return null;
    out.month = m;
  }
  if (leap1 ?? leap2) out.leap = true;
  const z = gz1 ?? gz2 ?? bare;
  if (z !== undefined) out.ganzhi = sexagenary(z) ?? undefined;
  if (z !== undefined && out.ganzhi === undefined) return null;
  if (same) out.same = same === '月' ? 'month' : 'day';
  return out;
}

/** 十八年二月 → {year: 18, month: 2}; 閏六月癸亥 → {month: 6, leap, ganzhi: 60}; 是月 → {same: 'month'}. */
export function parseChineseDate(text: string): ParsedDate | null {
  const m = DATE_EXACT.exec(text.trim());
  return m ? fromGroups(m.slice(1)) : null;
}

// ---------------------------------------------------------------- entity spans

export interface EntitySpan {
  from: number;
  to: number;
  mark: Mark;
  text: string;
}

/** All entity spans of the document, in order (a span may cover layout atoms). */
export function entitySpans(doc: PMNode): EntitySpan[] {
  const out: EntitySpan[] = [];
  let cur: EntitySpan | null = null;
  doc.descendants((node, pos) => {
    if (node.isBlock) {
      cur = null;
      return true;
    }
    const m = node.marks.find((x) => x.type.name === 'entity');
    if (!m) cur = null;
    else if (cur && cur.to === pos && cur.mark.eq(m)) {
      cur.to = pos + node.nodeSize;
      cur.text += node.text ?? '';
    } else {
      cur = { from: pos, to: pos + node.nodeSize, mark: m, text: node.text ?? '' };
      out.push(cur);
    }
    return false;
  });
  return out;
}

// ---------------------------------------------------------------- context

export type Closeness = 'adjacent' | 'block' | 'far';
type Attrs = Record<string, string>;

export interface EraContext {
  entityid: string;
  /** era name (順治), if known */
  label: string;
  /** how close the last era or date is */
  closeness: Closeness;
  /** current date of the timeline: the last date with a month, else the last date with a year.
   *  year is an attribute value: '41', or 'g35' for a 干支 year */
  year?: string;
  month?: string;
  day?: string;
  /** the date right before is a year alone: a 干支 after it names the year (六十年乙卯) */
  afterYear?: boolean;
  /** the era name is right before: a 干支 after it names the year (乾隆戊戌) */
  afterEra?: boolean;
}

const VALID_YEAR = /^(?:[1-9]\d*|g\d+)$/;
const isYearOnly = (a: Attrs) => !!a.year && !a.month && !a.day;
/** 41 + 1 → 42; g60 + 1 → g1 */
const shiftYear = (y: string, by: number) => (y.startsWith('g') ? `g${((((+y.slice(1) - 1 + by) % 60) + 60) % 60) + 1}` : String(+y + by));

/** Era names by entityid: tagged eras in the document, then dictionary entries of type era. */
export function eraNames(doc: PMNode, dict: Iterable<DictEntry> = []): Map<string, string> {
  const out = new Map<string, string>();
  for (const s of entitySpans(doc)) if (s.mark.attrs.type === 'era' && !out.has(s.mark.attrs.entityid)) out.set(s.mark.attrs.entityid, s.text);
  for (const e of dict) if (e.type === 'era' && !out.has(e.entityid)) out.set(e.entityid, e.surface);
  return out;
}

function closeness(doc: PMNode, from: number, to: number): Closeness {
  if (from > to) return 'far';
  const a = doc.resolve(from);
  const b = doc.resolve(to);
  if (!a.sameParent(b)) return 'far';
  return doc.textBetween(from, to, '', '').trim() === '' ? 'adjacent' : 'block';
}

/** An era or date seen so far, tagged or (for candidates) about to be. */
interface Seen {
  from: number;
  to: number;
  type: 'era' | 'date';
  entityid: string;
  attrs: Attrs;
  label: string;
}

/**
 * Folds eras and dates in document order into the context for the next date.
 * The current date is the last date with a month that starts a clause
 * (。二月己酉，…); dates inside a sentence (命戊戌年八月舉行, 蠲四十年逋賦) are
 * mentions and do not move it. Without such a date, the last year is used.
 */
class Timeline {
  private last: Seen | null = null;
  private cur: Seen | null = null;
  private anyYear: Seen | null = null;
  constructor(
    private doc: PMNode,
    private names: Map<string, string>,
  ) {}

  add(s: Seen, clauseStart: boolean) {
    const prev = this.last;
    this.last = s;
    if (s.type !== 'date') return;
    if (clauseStart && s.attrs.month) {
      // 是月 keeps the day of the same month (a later 是日 still refers to it)
      const keep = this.cur && !s.attrs.day && this.cur.attrs.year === s.attrs.year && this.cur.attrs.month === s.attrs.month;
      this.cur = keep ? { ...s, attrs: { ...this.cur!.attrs, ...s.attrs } } : s;
    }
    const y = s.attrs.year ?? '';
    // 六十年乙卯: the 干支 only names the year before it, which stays the year of the timeline
    const namesPrev = y.startsWith('g') && prev?.type === 'date' && /^\d+$/.test(prev.attrs.year ?? '') && isYearOnly(prev.attrs) && closeness(this.doc, prev.to, s.from) === 'adjacent';
    if (VALID_YEAR.test(y) && !namesPrev) this.anyYear = s;
  }

  at(pos: number): EraContext | null {
    const last = this.last;
    if (!last) return null;
    const close = closeness(this.doc, last.to, pos);
    const src = this.cur ?? this.anyYear;
    // a date right after an era name belongs to it; otherwise to the era of the current date
    const id = last.type === 'era' && close === 'adjacent' ? last.entityid : (src?.entityid ?? last.entityid);
    const cur = src?.entityid === id ? src.attrs : undefined;
    return {
      entityid: id,
      label: this.names.get(id) ?? (last.type === 'era' && last.entityid === id ? last.label : ''),
      closeness: close,
      ...(cur?.year && VALID_YEAR.test(cur.year) ? { year: cur.year } : {}),
      ...(cur?.month ? { month: cur.month } : {}),
      ...(cur?.day ? { day: cur.day } : {}),
      ...(close === 'adjacent' && last.type === 'date' && /^\d+$/.test(last.attrs.year ?? '') && isYearOnly(last.attrs) ? { afterYear: true } : {}),
      ...(close === 'adjacent' && last.type === 'era' ? { afterEra: true } : {}),
    };
  }
}

const seenOf = (s: EntitySpan): Seen | null =>
  s.mark.attrs.type === 'era' || s.mark.attrs.type === 'date'
    ? { from: s.from, to: s.to, type: s.mark.attrs.type, entityid: String(s.mark.attrs.entityid), attrs: s.mark.attrs.extra ?? {}, label: s.text }
    : null;

/** Clause boundaries: a lone 干支 comes right after one. */
const CLAUSE_START = new RegExp(`[${SEP}。，；：、」』）]`);
/** Sentence boundaries: a date that moves the timeline comes right after one (。二月己酉，…). */
const SENTENCE_START = new RegExp(`[${SEP}。；！？」』]`);

/** Whether the text before `from` (or before the era name right before it) ends a sentence. */
function clauseStarter(doc: PMNode, pr = project(doc)) {
  const index = new Map<number, number>();
  pr.pos.forEach((p, i) => p >= 0 && index.set(p, i));
  return (from: number, eraFrom?: number) => {
    const i = index.get(eraFrom ?? from);
    return i === undefined || i === 0 || SENTENCE_START.test(pr.text[i - 1]);
  };
}

/** Feeds tagged spans into a timeline, with the era right before a date counted as part of it. */
function feed(t: Timeline, spans: EntitySpan[], isStart: (from: number, eraFrom?: number) => boolean, until = Infinity) {
  let prevEra: EntitySpan | null = null;
  for (const s of spans) {
    if (s.to > until) break;
    const x = seenOf(s);
    if (!x) continue;
    const eraFrom = prevEra && prevEra.to === s.from ? prevEra.from : undefined;
    t.add(x, isStart(s.from, eraFrom));
    prevEra = x.type === 'era' ? s : null;
  }
}

/** The context of a date at `pos`: its era and the current date of the timeline. */
export function eraContextAt(doc: PMNode, pos: number, spans = entitySpans(doc), names = eraNames(doc)): EraContext | null {
  const t = new Timeline(doc, names);
  feed(t, spans, clauseStarter(doc), pos);
  return t.at(pos);
}

/** Attributes (year, month, day) of a parsed date in a context; null if the year cannot be resolved. */
export function dateAttrs(d: ParsedDate, ctx: Omit<EraContext, 'entityid' | 'label' | 'closeness'> | null): Attrs | null {
  // a lone 干支 right after a year (六十年乙卯) or an era (乾隆戊戌) names the year
  const onlyGanzhi = d.ganzhi !== undefined && d.year === undefined && d.gzYear === undefined && d.relative === undefined && d.month === undefined && !d.leap && !d.same;
  if (onlyGanzhi && (ctx?.afterYear || ctx?.afterEra)) return { year: `g${d.ganzhi}` };
  const hasYear = d.year !== undefined || d.gzYear !== undefined || d.relative !== undefined;
  const inherits = d.month !== undefined || d.leap || d.ganzhi !== undefined || d.same !== undefined;
  const year =
    d.year !== undefined
      ? String(d.year)
      : d.gzYear !== undefined
        ? `g${d.gzYear}`
        : d.relative !== undefined
          ? ctx?.year !== undefined
            ? shiftYear(ctx.year, d.relative)
            : undefined
          : inherits
            ? ctx?.year
            : undefined;
  if (year === undefined) return null;
  const out: Attrs = { year };
  let month: string | undefined;
  if (d.month !== undefined) month = `${d.leap ? 'r' : ''}${d.month}`;
  else if (d.leap) month = ctx?.month && !ctx.month.startsWith('r') ? `r${ctx.month}` : undefined;
  else if (!hasYear && (d.ganzhi !== undefined || d.same)) month = ctx?.month;
  if (month !== undefined) out.month = month;
  const day = d.ganzhi !== undefined ? String(d.ganzhi) : d.same === 'day' ? ctx?.day : undefined;
  if (day !== undefined) out.day = day;
  return out;
}

// ---------------------------------------------------------------- candidates

export interface DateCandidate {
  term: string;
  from: number;
  to: number;
  start: number;
  end: number;
  before: string;
  after: string;
  fingerprint: string;
  parsed: ParsedDate;
  /** era of the date: from the context, or an untagged era term right before it */
  era: EraContext | null;
  /** year/month/day attributes, null when the year cannot be resolved */
  attrs: Attrs | null;
  /** likely a date (not a span of years such as 七十年之內); safe to accept in bulk once it has an era */
  sure: boolean;
  /** an untagged dictionary era right before the date, to tag along with it */
  eraRange?: { from: number; to: number };
}

const CONTEXT = 8;
const clean = (s: string) => s.replaceAll(SEP, '¦');
const GZ_AFTER = /[，。；：、朔晦望]/;

/**
 * Untagged dates in the text, in document order. Each candidate's context
 * includes the candidates before it, as if they were accepted, so a whole
 * chronicle (四十一年春正月癸酉…甲戌…二月…) resolves in one pass.
 * `skip`: fingerprints of rejected candidates, left out of that chain.
 */
export function findDateCandidates(doc: PMNode, dict: Iterable<DictEntry> = [], skip: ReadonlySet<string> = new Set()): DateCandidate[] {
  dict = [...dict]; // used twice; may be a one-shot iterator
  const pr = project(doc);
  const spans = entitySpans(doc);
  const names = eraNames(doc, dict);
  const tagged = new Set<number>();
  for (const s of spans) for (let p = s.from; p < s.to; p++) tagged.add(p);
  // dictionary era terms, longest first, to recognise an era that is not tagged yet
  const eraTerms: [string, DictEntry][] = [];
  for (const e of dict) if (e.type === 'era') for (const t of [e.surface, ...e.variants]) if (t) eraTerms.push([t, e]);
  eraTerms.sort((a, b) => b[0].length - a[0].length);

  const timeline = new Timeline(doc, names);
  const isStart = clauseStarter(doc, pr);
  let fed = 0;
  const out: DateCandidate[] = [];
  for (const m of pr.text.matchAll(new RegExp(DATE_SOURCE, 'g'))) {
    const start = m.index!;
    const end = start + m[0].length;
    let touched = false;
    for (let i = start; i < end; i++) if (tagged.has(pr.pos[i])) touched = true;
    if (touched) continue;
    if (/[數幾餘]/.test(pr.text[start - 1] ?? '')) continue; // 數十年: a span of years
    const parsed = parseChineseDate(m[0]);
    if (!parsed) continue;
    if (parsed.relative !== undefined && parsed.month === undefined && pr.text[end] === '月') continue; // 其年月
    const atStart = start === 0 || CLAUSE_START.test(pr.text[start - 1]);
    const lone = m[LONE_GZ] !== undefined;
    const afterDate = out.length > 0 && out[out.length - 1].end === start;
    const range = docRange(pr, start, end);
    const upTo = spans.findIndex((s) => s.to > range.from);
    const next = upTo < 0 ? spans.length : upTo;
    if (next > fed) {
      feed(timeline, spans.slice(fed, next), isStart);
      fed = next;
    }
    let era = timeline.at(range.from);
    let eraRange: { from: number; to: number } | undefined;
    const untagged = eraTerms.find(([t]) => start >= t.length && pr.text.slice(start - t.length, start) === t && ![...Array(t.length).keys()].some((k) => tagged.has(pr.pos[start - 1 - k])));
    if (untagged) {
      era = { ...(era?.entityid === untagged[1].entityid ? era : {}), entityid: untagged[1].entityid, label: untagged[0], closeness: 'adjacent', afterYear: false, afterEra: true };
      eraRange = docRange(pr, start - untagged[0].length, start);
    }
    // a lone 干支: at the start of a clause and before ，。朔 — or right after a year (六十年乙卯) or an era (乾隆戊戌)
    if (lone && !afterDate && !era?.afterEra && !(atStart && GZ_AFTER.test(pr.text[end] ?? ''))) continue;
    const attrs = dateAttrs(parsed, era);
    const before = clean(pr.text.slice(Math.max(0, start - CONTEXT), start));
    const after = clean(pr.text.slice(end, end + CONTEXT));
    const fingerprint = `date:${before.slice(-4)}[${m[0]}]${after.slice(0, 4)}`;
    const starts = eraRange ? isStart(range.from, eraRange.from) : start === 0 || SENTENCE_START.test(pr.text[start - 1]);
    // a year alone, away from its era, is often a span of years (七十年之內); a month inside
    // a sentence without its year may be in another year (命戊戌年八月舉行)
    const yearOnly = parsed.year !== undefined && parsed.month === undefined && parsed.ganzhi === undefined && !parsed.leap;
    const noYear = parsed.year === undefined && parsed.gzYear === undefined && parsed.relative === undefined && !parsed.same && !(lone && (era?.afterYear || era?.afterEra));
    const sure = !!attrs && (yearOnly ? era?.closeness === 'adjacent' : !noYear || starts);
    out.push({ term: m[0], ...range, start, end, before, after, fingerprint, parsed, era, attrs, sure, ...(eraRange ? { eraRange } : {}) });
    if (attrs && !skip.has(fingerprint)) {
      // later candidates follow this one as if it were accepted (era '' until one is chosen)
      const id = era?.entityid ?? '';
      if (eraRange) timeline.add({ ...eraRange, type: 'era', entityid: id, attrs: {}, label: untagged![0] }, false);
      timeline.add({ ...range, type: 'date', entityid: id, attrs, label: m[0] }, starts);
    }
  }
  return out;
}

// ---------------------------------------------------------------- lint

const fmt = (a: Attrs) =>
  ['year', 'month', 'day']
    .filter((k) => a[k])
    .map((k) => `${k}=${a[k]}`)
    .join(' ') || '（無）';

export function dateDiagnostics(doc: PMNode): Diagnostic[] {
  const out: Diagnostic[] = [];
  const spans = entitySpans(doc);
  const timeline = new Timeline(doc, eraNames(doc));
  const isStart = clauseStarter(doc);
  let prev: EntitySpan | null = null;
  for (const s of spans) {
    const x = seenOf(s);
    if (!x) continue;
    if (x.type === 'date') {
      const attrs = x.attrs;
      const at = { from: s.from, to: s.to };
      if (!attrs.year) out.push({ ...at, severity: 'warning', message: `date「${s.text}」沒有 year 屬性` });
      if (prev?.mark.attrs.type === 'era' && closeness(doc, prev.to, s.from) === 'adjacent' && String(prev.mark.attrs.entityid) !== x.entityid) {
        out.push({ ...at, severity: 'error', message: `date「${s.text}」的 entityid（${x.entityid}）與前面的 era「${prev.text}」（${prev.mark.attrs.entityid}）不同` });
      }
      const parsed = parseChineseDate(s.text);
      if (parsed && attrs.year) {
        const want = dateAttrs(parsed, timeline.at(s.from));
        if (want && ['year', 'month', 'day'].some((k) => (want[k] ?? '') !== (attrs[k] ?? ''))) {
          out.push({ ...at, severity: 'warning', message: `date「${s.text}」的屬性 ${fmt(attrs)} 與文字或前文不符（應為 ${fmt(want)}）` });
        }
      }
    }
    timeline.add(x, isStart(s.from, prev?.mark.attrs.type === 'era' && prev.to === s.from ? prev.from : undefined));
    prev = s;
  }
  return out;
}
