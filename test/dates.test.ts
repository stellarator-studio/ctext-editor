import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { toDoc } from '../src/core/toDoc';
import { serialize } from '../src/core/serialize';
import { dateDiagnostics, describeAttr, entitySpans, eraContextAt, findDateCandidates, parseChineseDate, parseChineseNumber, sexagenary } from '../src/core/dates';
import type { DictEntry } from '../src/core/annotate';
import { EditorState } from 'prosemirror-state';
import { schema } from '../src/core/schema';
import { acceptDates } from '../src/editor/annotateCommands';

const SAMPLES = resolve(import.meta.dirname, '../.work/requirement');
const era = (id: string, s: string) => `<entity entityid="${id}" type="era">${s}</entity>`;
const date = (id: string, s: string, a: Record<string, string | number>) =>
  `<entity${Object.entries({ ...a, entityid: id, type: 'date' })
    .sort(([x], [y]) => x.localeCompare(y))
    .map(([k, v]) => ` ${k}="${v}"`)
    .join('')}>${s}</entity>`;
const P = (s: string) => `<scanbegin file="1" page="1" />${s}<scanend file="1" page="1" />`;
const fmt = (a: Record<string, string> | null) => (a ? ['year', 'month', 'day'].filter((k) => a[k]).map((k) => `${k}=${a[k]}`).join(' ') : null);

describe('numerals', () => {
  it.each([
    ['十', 10], ['十八', 18], ['二十八', 28], ['三十九', 39], ['五十五', 55], ['廿八', 28], ['卅', 30],
    ['千有七百', 1700], ['千有八百二十六', 1826], ['一千八百二十六', 1826], ['二十有八', 28], ['一八二六', 1826], ['百', 100],
  ])('%s → %i', (s, n) => expect(parseChineseNumber(s)).toBe(n));
  it('rejects non-numerals', () => {
    expect(parseChineseNumber('英')).toBeNull();
    expect(parseChineseNumber('')).toBeNull();
  });
  it('sexagenary cycle', () => {
    expect([sexagenary('甲子'), sexagenary('癸酉'), sexagenary('甲戌'), sexagenary('乙卯'), sexagenary('癸亥')]).toEqual([1, 10, 11, 52, 60]);
    expect(sexagenary('甲丑')).toBeNull();
    expect([describeAttr('day', '10'), describeAttr('year', 'g52'), describeAttr('month', 'r6'), describeAttr('year', '41')]).toEqual(['癸酉', '乙卯年', '閏6月', '']);
  });
});

describe('parseChineseDate', () => {
  it.each([
    ['十八年二月', { year: 18, month: 2 }],
    ['二十八年', { year: 28 }],
    ['千有八百二十六年', { year: 1826 }],
    ['元年', { year: 1 }],
    ['四十一年春正月癸酉', { year: 41, month: 1, ganzhi: 10 }],
    ['冬十月己未', { month: 10, ganzhi: 56 }],
    ['閏六月癸亥', { month: 6, leap: true, ganzhi: 60 }],
    ['甲戌', { ganzhi: 11 }],
    ['春正月', { month: 1 }],
    ['十二年臘月', { year: 12, month: 12 }],
    ['是年', { relative: 0 }],
    ['是歲', { relative: 0 }],
    ['明年春二月', { relative: 1, month: 2 }],
    ['是月', { same: 'month' }],
    ['是日', { same: 'day' }],
    ['戊戌年', { gzYear: 35 }],
    ['戊戌年八月', { gzYear: 35, month: 8 }],
    ['乙卯春正月甲子', { gzYear: 52, month: 1, ganzhi: 1 }],
    ['己未閏三月', { gzYear: 56, month: 3, leap: true }],
  ])('%s', (s, want) => expect(parseChineseDate(s)).toEqual(want));
  it('rejects other text', () => {
    for (const s of ['英吉利', '十三月', '年', '是', '月', '兩月', '甲丑', '六十年乙卯']) expect(parseChineseDate(s)).toBeNull();
  });
});

describe('context', () => {
  const doc = toDoc(P(`${era('9', '順治')}${date('9', '十八年', { year: 18 })}，是年，${era('7', '康熙')}<scanbreak file="1" />元年`));
  const at = (s: string) => {
    let p = -1;
    doc.descendants((n, pos) => {
      if (p < 0 && n.isText && n.text!.includes(s)) p = pos + n.text!.indexOf(s);
      return p < 0;
    });
    return p;
  };
  it('follows the last date', () => {
    expect(eraContextAt(doc, at('是年'))).toMatchObject({ entityid: '9', label: '順治', year: '18', closeness: 'block' });
  });
  it('a date right after an era belongs to it, without the year of another era', () => {
    expect(eraContextAt(doc, at('元年'))).toEqual({ entityid: '7', label: '康熙', closeness: 'adjacent', afterEra: true });
  });
  it('finds untagged dates and resolves relative years', () => {
    expect(findDateCandidates(doc).map((c) => [c.term, c.era?.entityid, fmt(c.attrs)])).toEqual([
      ['是年', '9', 'year=18'],
      ['元年', '7', 'year=1'],
    ]);
  });
  it('uses an untagged dictionary era right before the date', () => {
    const d = toDoc(P(`${era('9', '順治')}${date('9', '十八年', { year: 18 })}，乾隆三年`));
    const dict: DictEntry[] = [{ id: 'a', surface: '乾隆', variants: [], entityid: '5', type: 'era', extra: {}, source: 'manual' }];
    expect(findDateCandidates(d, new Map([['a', dict[0]]]).values()).map((c) => [c.term, c.era?.entityid, c.era?.closeness])).toEqual([['三年', '5', 'adjacent']]);
  });
});

describe('chronicle (本紀)', () => {
  const text = P(
    `${era('5', '乾隆')}四十一年春正月癸酉朔，克碉卡。甲戌，命綿恩承襲。蠲${era('5', '乾隆')}二十三年至三十五年逋賦。` +
      '己卯，阿桂進圍。命戊戌年八月舉行鄉試。是月，大雪。是日，祭。閏月丙午，免賦。二月己酉，賞。給貧民兩月糧。是歲，免。六十年乙卯正旦',
  );
  const cs = findDateCandidates(toDoc(text));
  const got = Object.fromEntries(cs.map((c) => [c.term, `${fmt(c.attrs)}${c.sure ? '' : ' ?'}`]));
  it('lone 干支、是月、是日 take year and month from the last date at a sentence start', () => {
    expect(got).toMatchObject({
      四十一年春正月癸酉: 'year=41 month=1 day=10',
      甲戌: 'year=41 month=1 day=11',
      己卯: 'year=41 month=1 day=16', // 二十三年 and 三十五年 are mentions: the timeline stays at 41/1
      是月: 'year=41 month=1',
      是日: 'year=41 month=1 day=16',
      閏月丙午: 'year=41 month=r1 day=43',
      二月己酉: 'year=41 month=2 day=46',
      是歲: 'year=41',
    });
  });
  it('mentions are not sure; spans of time are not dates; a 干支 after a year names the year', () => {
    expect(got['戊戌年八月']).toBe('year=g35 month=8'); // a 干支 year, not 41
    expect(got['兩月']).toBeUndefined();
    expect(got['六十年']).toBe('year=60 ?');
    expect(got['乙卯']).toBe('year=g52');
  });
  it('the lint agrees with the candidates once they are accepted', () => {
    const st = EditorState.create({ doc: toDoc(text) });
    let out = st;
    acceptDates(cs.filter((c) => c.attrs).map((c) => ({ c, entityid: c.era!.entityid })))(st, (tr) => (out = st.apply(tr)));
    expect(dateDiagnostics(out.doc)).toEqual([]);
    expect(serialize(out.doc)).toContain('。<entity day="11" entityid="5" month="1" type="date" year="41">甲戌</entity>，');
  });
});

describe('干支 years', () => {
  const run = (src: string, dict: DictEntry[] = []) => findDateCandidates(toDoc(P(src)), dict).map((c) => [c.term, `${fmt(c.attrs)}${c.sure ? '' : ' ?'}`]);
  const qianlong: DictEntry[] = [{ id: 'a', surface: '乾隆', variants: [], entityid: '5', type: 'era', extra: {}, source: 'manual' }];
  it('a 干支 year with 年, or before a month, is the year; later dates follow it', () => {
    expect(run(`${era('5', '乾隆')}戊戌年春正月甲子，命。二月，賞。明年，免。`)).toEqual([
      ['戊戌年春正月甲子', 'year=g35 month=1 day=1'],
      ['二月', 'year=g35 month=2'],
      ['明年', 'year=g36'],
    ]);
    expect(run(`${era('5', '乾隆')}乙卯三月丙午，命。`)).toEqual([['乙卯三月丙午', 'year=g52 month=3 day=43']]);
  });
  it('a lone 干支 right after an era names the year, tagged or from the dictionary', () => {
    expect(run(`${era('5', '乾隆')}戊戌，命。`)).toEqual([['戊戌', 'year=g35']]);
    expect(run('序於乾隆戊戌冬', qianlong)).toEqual([['戊戌', 'year=g35']]);
  });
  it('a lone 干支 day is still a day; 六十年乙卯 keeps 60 for the dates after it', () => {
    expect(run(`${era('5', '乾隆')}六十年乙卯。春正月甲子，命。`)).toEqual([
      ['六十年', 'year=60'],
      ['乙卯', 'year=g52'],
      ['春正月甲子', 'year=60 month=1 day=1'],
    ]);
  });
  it('the lint accepts 干支 years', () => {
    expect(dateDiagnostics(toDoc(P(`${era('5', '乾隆')}${date('5', '戊戌年八月', { year: 'g35', month: 8 })}。${date('5', '甲子', { year: 'g35', month: 8, day: 1 })}，命。`)))).toEqual([]);
  });
});

describe('lint', () => {
  const msgs = (src: string) => dateDiagnostics(toDoc(P(src))).map((d) => [d.severity, d.message]);
  it('accepts well-formed dates', () => {
    expect(msgs(`${era('9', '順治')}${date('9', '十八年二月', { year: 18, month: 2 })}，明年，${date('9', '明年', { year: 19 })}`)).toEqual([]);
    expect(msgs(`${date('9', '四十一年春正月癸酉', { year: 41, month: 1, day: 10 })}朔。${date('9', '甲戌', { year: 41, month: 1, day: 11 })}，命。`)).toEqual([]);
  });
  it('flags an era mismatch, wrong values and a missing year', () => {
    expect(msgs(`${era('9', '順治')}${date('8', '十八年', { year: 18 })}`)[0]).toEqual(['error', expect.stringContaining('與前面的 era「順治」')]);
    expect(msgs(`${era('9', '順治')}${date('9', '十八年二月', { year: 18 })}`)[0]).toEqual(['warning', expect.stringContaining('應為 year=18 month=2')]);
    expect(msgs(`${era('9', '順治')}<entity entityid="9" type="date">十八年</entity>`)[0]).toEqual(['warning', expect.stringContaining('沒有 year')]);
    // a lone 干支 inherits the year of the last full date, not of a year mentioned in between
    expect(msgs(`${date('9', '四十三年春正月壬戌', { year: 43, month: 1, day: 59 })}朔，免${date('9', '四十二年', { year: 42 })}逋賦。${date('9', '癸亥', { year: 42, month: 1, day: 60 })}，命。`)[0]).toEqual([
      'warning',
      expect.stringContaining('應為 year=43 month=1 day=60'),
    ]);
  });
});

it('new entity tags list attributes alphabetically, as cText does', () => {
  const st = EditorState.create({ doc: toDoc(P('甲')) });
  const mark = schema.marks.entity.create({ iid: 1, raw: null, entityid: '9', type: 'date', extra: { year: '41', month: '1', day: '10' } });
  let pos = -1;
  st.doc.descendants((n, p) => {
    if (pos < 0 && n.isText) pos = p;
    return pos < 0;
  });
  const next = st.apply(st.tr.addMark(pos, pos + 1, mark));
  expect(serialize(next.doc)).toContain('<entity day="10" entityid="9" month="1" type="date" year="41">甲</entity>');
});

describe.runIf(existsSync(resolve(SAMPLES, 'sea.txt')))('sea.txt dates', () => {
  it('every date parses to its attributes and lints clean', () => {
    const doc = toDoc(readFileSync(resolve(SAMPLES, 'sea.txt'), 'utf8'));
    const dates = entitySpans(doc).filter((s) => s.mark.attrs.type === 'date');
    expect(dates).toHaveLength(14);
    for (const s of dates) {
      const p = parseChineseDate(s.text)!;
      expect([s.text, p.year, p.month]).toEqual([s.text, Number(s.mark.attrs.extra.year), s.mark.attrs.extra.month ? Number(s.mark.attrs.extra.month) : undefined]);
    }
    expect(dateDiagnostics(doc)).toEqual([]);
  });
});

describe.runIf(existsSync(resolve(SAMPLES, 'ching.txt')))('ching.txt dates (清史稿 高宗本紀)', () => {
  let src = '';
  beforeAll(() => { src = readFileSync(resolve(SAMPLES, 'ching.txt'), 'utf8'); });
  it('lint finds only the known slip: 十一月戊子 after a mention of 四十二年 is in year 43', () => {
    expect(dateDiagnostics(toDoc(src)).map((d) => d.message)).toEqual([expect.stringMatching(/十一月戊子.*year=42.*應為 year=43 month=11 day=25/)]);
  });
  it('with the date tags removed, the candidates restore them', () => {
    const orig: { text: string; attrs: string }[] = [];
    const stripped = src.replace(/<entity ([^>]*type="date"[^>]*)>([^<]*)<\/entity>/g, (_m, a: string, t: string) => {
      const at: Record<string, string> = Object.fromEntries([...a.matchAll(/(\w+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
      orig.push({ text: t, attrs: fmt(at)! });
      return t;
    });
    const cs = findDateCandidates(toDoc(stripped));
    let ci = 0;
    const wrong: string[] = [];
    let missed = 0;
    for (const o of orig) {
      let j = ci;
      while (j < cs.length && cs[j].term !== o.text) j++;
      if (j >= cs.length || j - ci > 40) {
        missed++;
        continue;
      }
      ci = j + 1;
      if (fmt(cs[j].attrs) !== o.attrs) wrong.push(`${o.text} ${o.attrs}`);
    }
    expect(orig).toHaveLength(614);
    expect(missed).toBe(0);
    // the six dates after 十一月戊子 carry the same slip in the sample (year 42 for 43)
    expect(wrong).toEqual(['十一月戊子 year=42 month=11 day=25', '壬辰 year=42 month=11 day=29', '庚子 year=42 month=11 day=37', '十二月庚申 year=42 month=12 day=57', '丙寅 year=42 month=12 day=3', '甲戌 year=42 month=12 day=11']);
  });
});
