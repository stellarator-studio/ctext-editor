import { useEffect, useState } from 'preact/hooks';
import { NodeSelection, type Command } from 'prosemirror-state';
import { undo, redo } from 'prosemirror-history';
import type { Node as PMNode } from 'prosemirror-model';
import { breakMode, dictionary, editorTick, findBar, getView, pages, sideTab, showSeq } from '../app/state';
import { pageIndexAt } from '../core/pageIndex';
import { Menu } from './Menu';
import { selectionSeed } from './FindBar';
import { EntryForm, entryForEntity } from './AnnotationPanel';
import { termsOf, withTerms, type DictEntry } from '../core/annotate';
import { dateAttrs, describeAttr, eraContextAt, eraNames, parseChineseDate } from '../core/dates';
import {
  applyEntity,
  blockLevel,
  clearFormat,
  mergeWithPrevious,
  setBlockLevel,
  entityAt,
  insertScanBreak,
  insertScanSkip,
  joinNotes,
  padNote,
  removeEntity,
  setNodeAttrs,
  toggleSpanMark,
  updateEntity,
  type SpanMark,
} from '../editor/commands';
import { splitPage } from '../editor/pageCommands';
import { notePartAt } from '../core/notes';

function run(cmd: Command) {
  const v = getView();
  if (!v) return;
  cmd(v.state, v.dispatch);
  v.focus();
}

const OTHER_SPANS: [SpanMark, string, string][] = [
  ['big', '大字', '{ } 註釋本中的正文'],
  ['margin', '邊注', '{{{ }}} 正文以外的註釋'],
  ['inverted', '反白', '【 】'],
  ['circled', '畫圈', '〖 〗'],
];

const LEVELS = [
  ['0', '內文'],
  ['1', '標題 *'],
  ['2', '標題 **'],
  ['3', '標題 ***'],
  ['4', '標題 ****'],
] as const;

export function Toolbar() {
  void editorTick.value; // re-render on editor changes
  const v = getView();
  const hasSel = !!v && !v.state.selection.empty;
  const level = v ? blockLevel(v.state) : 0;
  const inNote = !!v && !!notePartAt(v.state.doc, v.state.selection.from);
  return (
    <div class="toolbar-wrap">
      <div class="toolbar" role="toolbar" aria-label="編輯工具">
        <button onClick={() => run(undo)} title="復原 (Ctrl+Z)">↶</button>
        <button onClick={() => run(redo)} title="重做 (Ctrl+Y)">↷</button>
        <span class="sep" />
        <select
          id="blockLevel"
          aria-label="段落樣式"
          title="設定標題：行首 * / ** / *** / ****（Ctrl+Alt+1～4；內文 Ctrl+Alt+0）。選取段落中的一段文字時，會把它獨立成一段。"
          value={String(level)}
          onChange={(e) => run(setBlockLevel(Number((e.target as HTMLSelectElement).value)))}
        >
          {LEVELS.map(([v, label]) => (
            <option key={v} value={v}>
              {label}
            </option>
          ))}
        </select>
        <button disabled={!hasSel} onClick={() => run(toggleSpanMark('note'))} title="{{ }} 夾注：底本中的註釋，小字（選取文字後套用／取消）">
          夾注
        </button>
        <Menu label="夾注排版" title="夾注內的空格與分段">
          <button disabled={!inNote} onClick={() => run(padNote)} title="依夾注字數 N 在後面補 N−1 個全形空格，讓文字只排在雙行夾注的第一行：{{ABCD}} → {{ABCD　　　}}。夾注跨列時只處理游標所在的那一列。">
            排成單行（補空格）
          </button>
          <button onClick={() => run(joinNotes())} title="把緊鄰的兩段夾注合併成一段：{{AB}}{{　}} → {{AB　}}">
            合併緊鄰的夾注
          </button>
        </Menu>
        <button disabled={!hasSel} onClick={() => run(clearFormat)} title="清除選取範圍的夾注、大字、邊注、反白、畫圈，變回一般文字（Ctrl+\）。entity 標註保留。">
          清除格式
        </button>
        <Menu label="其他標記" title="大字、邊注、反白、畫圈">
          {OTHER_SPANS.map(([m, label, title]) => (
            <button key={m} disabled={!hasSel} onClick={() => run(toggleSpanMark(m))} title={`${title}（選取文字後套用／取消）`}>
              {label} <span class="muted small">{title.split(' ')[0]}</span>
            </button>
          ))}
        </Menu>
        <span class="sep" />
        <button onClick={() => run(insertScanBreak)} title="插入換行 scanbreak (Shift+Enter)">⏎ 換行</button>
        <button
          onClick={() => {
            const n = Number(prompt('空幾個字格？', '1'));
            if (n > 0) run(insertScanSkip(n));
          }}
          title="插入列內空白 scanskip"
        >
          ␣ 空格
        </button>
        <button
          aria-pressed={breakMode.value}
          onClick={() => {
            breakMode.value = !breakMode.value;
            getView()?.focus();
          }}
          title="點擊斷行模式：在字間點一下插入換行（Shift+點擊＝分頁）。對照圖片逐列斷行用。"
        >
          ✎ 點擊斷行
        </button>
        <Menu label="頁面" title="分頁、合併頁面（頁碼調整在「原典對照」的「頁碼」選單）">
          <button onClick={() => run(splitPage)} title="插入 scanend + scanbegin，新頁頁碼＝本頁＋1">
            ✂ 在游標處分頁 <span class="muted small">Ctrl+Enter</span>
          </button>
          <button onClick={() => run(mergeCurrentPage)} title="刪除本頁開頭的頁界">
            本頁併入上一頁
          </button>
        </Menu>
        <span class="sep" />
        <button onClick={() => (findBar.value = { replace: false, seed: selectionSeed() })} title="搜尋與取代 (Ctrl+F / Ctrl+H)">
          搜尋
        </button>
        <label class="check" title="顯示 seq 句子錨點（翻譯對齊用，可拖曳、不可刪除）">
          <input type="checkbox" checked={showSeq.value} onChange={(e) => (showSeq.value = (e.target as HTMLInputElement).checked)} /> seq
        </label>
      </div>
      <Inspector />
    </div>
  );
}

/** Merge the page under the cursor into the previous one. */
const mergeCurrentPage: Command = (state, dispatch) => {
  const ps = pages.value;
  return mergeWithPrevious(ps, pageIndexAt(ps, state.selection.from))(state, dispatch);
};

// ------------------------------------------------------------------ inspector

type Field = { key: string; label: string; type?: 'number' | 'select'; options?: string[]; readOnly?: boolean };

const FIELDS: Record<string, { title: string; fields: Field[] }> = {
  pageStart: { title: '頁開始 scanbegin', fields: [{ key: 'file', label: 'file' }, { key: 'page', label: '頁碼' }, { key: 'y', label: 'y（首列空格）', type: 'number' }] },
  pageBoundary: {
    title: '頁界 scanend + scanbegin',
    fields: [{ key: 'beginFile', label: '下一頁 file' }, { key: 'beginPage', label: '下一頁頁碼' }, { key: 'y', label: 'y（首列空格）', type: 'number' }],
  },
  pageEnd: { title: '頁結束 scanend', fields: [{ key: 'page', label: '頁碼', readOnly: true }] },
  scanBreak: { title: '換行 scanbreak', fields: [{ key: 'y', label: 'y（下一列空格）', type: 'number' }, { key: 'file', label: 'file' }] },
  scanSkip: { title: '列內空白 scanskip', fields: [{ key: 'y', label: '空格數', type: 'number' }] },
  seq: { title: '句子錨點 seq（不可修改，可拖曳）', fields: [{ key: 'sid', label: 'sid', readOnly: true }] },
  collation: {
    title: '校勘',
    fields: [
      { key: 'kind', label: '類型', type: 'select', options: ['fix', 'del', 'add'] },
      { key: 'orig', label: '底本（ ）' },
      { key: 'corr', label: '改為［ ］' },
      { key: 'note', label: '說明＝ ＝' },
    ],
  },
  missing: { title: '缺字 ●', fields: [{ key: 'desc', label: '結構說明' }] },
  tag: { title: '其他標籤（原樣保留）', fields: [{ key: 'raw', label: '原文', readOnly: true }] },
};

function AtomInspector({ node, pos }: { node: PMNode; pos: number }) {
  const spec = FIELDS[node.type.name];
  if (!spec) return null;
  const set = (key: string, value: string) => {
    const v = getView()!;
    const val = key === 'y' && value.trim() === '' ? null : value;
    const tr = setNodeAttrs(v.state.tr, pos, { [key]: val });
    // setNodeMarkup replaces the atom; keep it selected so the inspector stays open
    if (tr.docChanged) tr.setSelection(NodeSelection.create(tr.doc, pos));
    v.dispatch(tr);
  };
  return (
    <div class="inspector" aria-label="屬性">
      <strong>{spec.title}</strong>
      {spec.fields.map((f) => (
        <label key={f.key} class="ifield">
          <span>{f.label}</span>
          {f.type === 'select' ? (
            <select value={node.attrs[f.key]} onChange={(e) => set(f.key, (e.target as HTMLSelectElement).value)}>
              {f.options!.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          ) : (
            <input
              data-field={f.key}
              {...(f.type === 'number' ? { type: 'number' as const, min: 0 } : { type: 'text' as const })}
              readOnly={f.readOnly}
              value={node.attrs[f.key] ?? ''}
              onChange={(e) => set(f.key, (e.target as HTMLInputElement).value)}
            />
          )}
        </label>
      ))}
    </div>
  );
}

const ENTITY_TYPES = ['place', 'person', 'date', 'era', 'work', 'office'];

function parseExtra(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w-]+)\s*=\s*"?([^\s"]*)"?/g)) out[m[1]] = m[2];
  return out;
}
const formatExtra = (e: Record<string, string>) =>
  Object.entries(e)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');

/** Form values for adding `term` to the dictionary: the entity's existing entry gets the term added. */
function dictInitial(term: string, e: Pick<DictEntry, 'entityid' | 'type' | 'extra'>): Partial<DictEntry> {
  const existing = entryForEntity(e);
  return existing ? withTerms(existing, [...termsOf(existing), term]) : { ...e, surface: term, variants: [] };
}

const CLOSENESS = { adjacent: '緊接', block: '同段', far: '前文' } as const;

/** year=18 → 18年, month=r6 → 閏6月, day=10 → 癸酉; other attributes as k=v */
function short(k: string, v: string): string {
  const d = describeAttr(k, v);
  if (d) return d;
  if (k === 'year' && /^\d+$/.test(v)) return `${v}年`;
  if (k === 'month' && /^\d+$/.test(v)) return `${v}月`;
  return `${k}=${v}`;
}

function EntityInspector() {
  void editorTick.value; // signals skip re-render on equal props; subscribe directly
  const v = getView()!;
  const sel = v.state.selection;
  const hasSel = !sel.empty;
  // a selection right after an entity (日期 after 年號) is new text, not that entity
  const at = entityAt(v.state);
  const current = at && (!hasSel || (at.from <= sel.from && sel.to <= at.to)) ? at : null;
  const [id, setId] = useState('');
  const [type, setType] = useState('place');
  const [extra, setExtra] = useState('');
  const [year, setYear] = useState('');
  const [month, setMonth] = useState('');
  const [day, setDay] = useState('');
  const [adding, setAdding] = useState(false);
  /** the full form, as a card over the text (the inspector row has a fixed height) */
  const [open, setOpen] = useState(false);
  const range = current ?? (hasSel ? { from: sel.from, to: sel.to } : null);
  const text = range ? v.state.doc.textBetween(range.from, range.to, '', '') : '';
  const ctx = range ? eraContextAt(v.state.doc, range.from) : null;
  // a new selection is prefilled again; an existing entity keeps its values while edited
  const key = current ? String(current.mark.attrs.iid) : `new:${sel.from}:${sel.to}`;
  /** year/month guessed from the text and the era context */
  const guess = () => {
    const d = parseChineseDate(text);
    return d ? dateAttrs(d, ctx) : null;
  };
  useEffect(() => {
    if (current) {
      const { year: y = '', month: m = '', day: d = '', ...rest } = current.mark.attrs.extra as Record<string, string>;
      setId(current.mark.attrs.entityid ?? '');
      setType(current.mark.attrs.type ?? 'place');
      const isDate = current.mark.attrs.type === 'date';
      setYear(isDate ? y : '');
      setMonth(isDate ? m : '');
      setDay(isDate ? d : '');
      setExtra(formatExtra(isDate ? rest : current.mark.attrs.extra));
    } else {
      const g = parseChineseDate(text) ? guess() : null;
      const isDate = !!parseChineseDate(text);
      setType(isDate ? 'date' : 'place');
      setId(isDate ? (ctx?.entityid ?? '') : '');
      setYear(g?.year ?? '');
      setMonth(g?.month ?? '');
      setDay(g?.day ?? '');
      setExtra('');
    }
    setOpen(false);
  }, [key]);

  if (!current && !hasSel) return <div class="inspector muted">選取文字可套用夾注、entity 等；點選標記（⏎、頁界、seq…）可編輯其屬性或拖曳移動。</div>;
  const isDate = type.trim() === 'date';
  const fullExtra = () => {
    const out = parseExtra(extra);
    if (isDate) for (const [k, v] of [['year', year], ['month', month], ['day', day]]) if (v.trim()) out[k] = v.trim();
    return out;
  };
  const apply = () => {
    run(current ? updateEntity({ entityid: id, type, extra: fullExtra() }) : applyEntity({ entityid: id, type, extra: fullExtra() }));
    setOpen(false);
  };
  const eras = eraNames(v.state.doc, dictionary.value.values());
  const onType = (t: string) => {
    setType(t);
    if (t === 'date' && !year) {
      const g = guess();
      if (g) {
        setYear(g.year ?? '');
        setMonth(g.month ?? '');
        setDay(g.day ?? '');
      }
      if (!id && ctx) setId(ctx.entityid);
    }
  };
  const canApply = !!id.trim() && !!type.trim() && (!isDate || !!year.trim());
  const addToDict = () => setAdding(true);

  /** type, era or id, and attributes as chips */
  const summary = (t: string, eid: string, attrs: Record<string, string>) => (
    <span class="ent-summary">
      <span class={`attr type-${t}`}>{t || '?'}</span>
      {t === 'date' || t === 'era' ? <span class="ent-era">{eras.get(eid) ?? ''}</span> : null}
      <span class="attr">#{eid || '?'}</span>
      {['year', 'month', 'day', ...Object.keys(attrs).filter((k) => !['year', 'month', 'day'].includes(k))]
        .filter((k) => attrs[k])
        .map((k) => (
          <span key={k} class="attr" title={`${k}="${attrs[k]}"`}>
            {short(k, attrs[k])}
          </span>
        ))}
    </span>
  );

  const row = current ? (
    <div class="inspector">
      {summary(current.mark.attrs.type, current.mark.attrs.entityid, current.mark.attrs.extra)}
      <span class="ent-actions">
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          編輯
        </button>
        <button onClick={() => run(removeEntity)}>移除</button>
        <button onClick={addToDict} title="把這個詞與 entity 加入全域字典，供其他地方搜尋候選">
          ＋字典
        </button>
      </span>
    </div>
  ) : isDate && year ? (
    // a selection that reads as a date: one click to tag it as guessed
    <div class="inspector">
      <span class="muted">標註為</span>
      {summary('date', id, fullExtra())}
      <span class="ent-actions">
        <button class="primary" onClick={apply} disabled={!canApply} title={canApply ? '' : '請先選 era'}>
          套用
        </button>
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          編輯…
        </button>
      </span>
    </div>
  ) : (
    <div class="inspector">
      <span class="ent-summary muted">選取「{text.length > 12 ? `${text.slice(0, 12)}…` : text}」</span>
      <span class="ent-actions">
        <button onClick={() => setOpen(!open)} aria-expanded={open}>
          標註 entity…
        </button>
      </span>
    </div>
  );

  return (
    <>
      {row}
      {open && (
        <div class="entity-card" role="dialog" aria-label="entity" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}>
          <header class="row spread tight">
            <strong>
              {current ? '編輯 entity' : '標註 entity'}
              <span class="muted">「{text.length > 16 ? `${text.slice(0, 16)}…` : text}」</span>
            </strong>
            <button class="link" onClick={() => setOpen(false)} aria-label="關閉">
              ×
            </button>
          </header>
          <div class="card-fields">
            <label class="ifield">
              <span>type</span>
              <input data-field="type" list="entity-types" value={type} onInput={(e) => onType((e.target as HTMLInputElement).value)} size={7} />
              <datalist id="entity-types">
                {ENTITY_TYPES.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </label>
            {isDate && (
              <label class="ifield" title={ctx ? `前文的 era：${CLOSENESS[ctx.closeness]}的「${ctx.label}」` : '前文沒有 era'}>
                <span>era</span>
                <select data-field="era" value={eras.has(id) ? id : ''} onChange={(e) => setId((e.target as HTMLSelectElement).value)}>
                  <option value="">{eras.has(id) || !id ? '（選擇）' : `#${id}`}</option>
                  {[...eras].map(([eid, name]) => (
                    <option key={eid} value={eid}>
                      {name}
                      {ctx?.entityid === eid ? `（${CLOSENESS[ctx.closeness]}）` : ''}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label class="ifield">
              <span>entityid</span>
              <input data-field="entityid" value={id} onInput={(e) => setId((e.target as HTMLInputElement).value)} size={8} />
            </label>
          </div>
          {isDate && (
            <div class="card-fields">
              <label class="ifield">
                <span>年</span>
                <input data-field="year" title="年號第幾年；干支年寫 g52" value={year} onInput={(e) => setYear((e.target as HTMLInputElement).value)} size={4} />
              </label>
              <label class="ifield" title="1–12；閏月寫 r6">
                <span>月</span>
                <input data-field="month" value={month} onInput={(e) => setMonth((e.target as HTMLInputElement).value)} size={3} />
              </label>
              <label class="ifield" title="干支序號（甲子＝1）">
                <span>日</span>
                <input data-field="day" inputMode="numeric" value={day} onInput={(e) => setDay((e.target as HTMLInputElement).value)} size={3} />
                <span class="muted">{describeAttr('day', day)}</span>
              </label>
            </div>
          )}
          <div class="card-fields">
            <label class="ifield grow">
              <span>其他屬性</span>
              <input class="grow" value={extra} onInput={(e) => setExtra((e.target as HTMLInputElement).value)} placeholder={isDate ? '' : 'year=28'} />
            </label>
          </div>
          <footer class="row tight">
            <button class="primary" onClick={apply} disabled={!canApply}>
              {current ? '更新' : '套用'}
            </button>
            <button onClick={addToDict} disabled={!id.trim()} title="把這個詞與 entity 加入全域字典，供其他地方搜尋候選">
              加入字典
            </button>
            <button onClick={() => setOpen(false)}>取消</button>
          </footer>
        </div>
      )}
      {adding && (
        <div class="popover">
          <EntryForm
            initial={dictInitial(text, { entityid: id.trim(), type: type.trim(), extra: fullExtra() })}
            onDone={() => {
              setAdding(false);
              sideTab.value = 'annotate';
            }}
          />
        </div>
      )}
    </>
  );
}

function Inspector() {
  void editorTick.value;
  const v = getView();
  if (!v) return null;
  const sel = v.state.selection;
  if (sel instanceof NodeSelection && sel.node.isInline) return <AtomInspector node={sel.node} pos={sel.from} />;
  return <EntityInspector />;
}
