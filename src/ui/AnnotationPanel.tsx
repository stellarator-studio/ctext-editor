/**
 * Global annotation management (design §5.4):
 * - 候選: occurrences of dictionary terms not yet tagged; accept / reject one by
 *   one or per term. Rejections are remembered per project.
 * - 字典: global term → entity table; add manually, harvest from the text,
 *   edit, import/export.
 */
import { useMemo, useRef, useState } from 'preact/hooks';
import { entityKey, findCandidates, harvestEntities, termsOf, withTerms, type Candidate, type DictEntry } from '../core/annotate';
import { dictionary, editorTick, getView, loadDictionary, project, selectRange, updateProject } from '../app/state';
import { acceptCandidates, acceptDates } from '../editor/annotateCommands';
import { describeAttr, eraNames, findDateCandidates, type DateCandidate } from '../core/dates';
import { deleteEntry, dictionaryFromFile, dictionaryToFile, download, mergeIntoDictionary, saveEntry } from '../store/projects';

const TYPES = ['place', 'person', 'era', 'date', 'work', 'office'];

function parseExtra(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of s.matchAll(/([\w-]+)\s*=\s*"?([^\s"]*)"?/g)) out[m[1]] = m[2];
  return out;
}
const formatExtra = (e: Record<string, string>) =>
  Object.entries(e)
    .map(([k, v]) => `${k}=${v}`)
    .join(' ');
const splitTerms = (s: string) => [
  ...new Set(
    s
      .split(/[\s,，、;；]+/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];

/** The dictionary entry for an entity (same id, type and attributes), if any. */
export function entryForEntity(e: Pick<DictEntry, 'entityid' | 'type' | 'extra'>): DictEntry | undefined {
  const k = entityKey(e);
  for (const x of dictionary.value.values()) if (entityKey(x) === k) return x;
  return undefined;
}

/** Text currently selected in the editor (plain, without markers). */
export function selectedText(): string {
  const v = getView();
  if (!v || v.state.selection.empty) return '';
  const { from, to } = v.state.selection;
  return v.state.doc.textBetween(from, to, '', '');
}

// ------------------------------------------------------------------ term chips

const SEP_RE = /[\s,，、;；]+/;

/**
 * The terms of an entity as a row of chips: the first is the main term (★).
 * Typing a separator (頓號、逗號、空白) or Enter turns the draft into a chip;
 * Backspace in an empty draft removes the last chip. The draft is kept by the
 * caller so that an unfinished term is still saved.
 */
export function TermChips({ terms, onChange, draft, onDraft }: { terms: string[]; onChange: (t: string[]) => void; draft: string; onDraft: (s: string) => void }) {
  const add = (xs: string[]) => onChange([...new Set([...terms, ...xs.map((x) => x.trim()).filter(Boolean)])]);
  // an IME's unfinished text (pinyin "ying ji") may contain spaces: split only once it is committed
  const composing = useRef(false);
  const onInput = (value: string) => {
    if (composing.current || !SEP_RE.test(value)) return onDraft(value);
    const parts = value.split(SEP_RE);
    const rest = parts.pop()!; // text after the last separator stays as the draft
    add(parts);
    onDraft(rest);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.isComposing) return;
    if (e.key === 'Enter' && draft.trim()) {
      e.preventDefault();
      add([draft]);
      onDraft('');
    } else if (e.key === 'Backspace' && !draft && terms.length) {
      e.preventDefault();
      onChange(terms.slice(0, -1));
    }
  };
  return (
    <div class="chips" onClick={(e) => (e.currentTarget.querySelector('input') as HTMLInputElement | null)?.focus()}>
      {terms.map((t, i) => (
        <span key={t} class={`chip${i === 0 ? ' main' : ''}`} data-term={t}>
          {i === 0 ? (
            <span class="chip-star" title="主要詞彙">★</span>
          ) : (
            <button class="chip-star" title="設為主要詞彙" aria-label={`把「${t}」設為主要詞彙`} onClick={() => onChange([t, ...terms.filter((x) => x !== t)])}>
              ☆
            </button>
          )}
          {t}
          <button class="chip-x" aria-label={`移除「${t}」`} title="移除" onClick={() => onChange(terms.filter((x) => x !== t))}>
            ×
          </button>
        </span>
      ))}
      <input
        data-field="surface"
        value={draft}
        onInput={(e) => onInput((e.target as HTMLInputElement).value)}
        onCompositionStart={() => (composing.current = true)}
        onCompositionEnd={(e) => {
          composing.current = false;
          onInput((e.target as HTMLInputElement).value);
        }}
        onKeyDown={onKey}
        onBlur={() => {
          if (draft.trim()) {
            add([draft]);
            onDraft('');
          }
        }}
        placeholder={terms.length ? '＋' : '英吉利、英國、英'}
        size={terms.length ? 4 : 12}
      />
    </div>
  );
}

/** Read-only chips for an entry's terms (the main term first) and attributes. */
export function TermList({ terms }: { terms: string[] }) {
  return (
    <span class="chips ro">
      {terms.map((t, i) => (
        <span key={t} class={`chip${i === 0 ? ' main' : ''}`}>
          {t}
        </span>
      ))}
    </span>
  );
}

export function AttrChips({ type, entityid, extra }: { type: string; entityid: string; extra?: Record<string, string> }) {
  return (
    <span class="attrs">
      <span class={`attr type-${type}`}>{type}</span>
      <span class="attr">#{entityid}</span>
      {Object.entries(extra ?? {}).map(([k, v]) => (
        <span key={k} class="attr">
          {k}={v}
        </span>
      ))}
    </span>
  );
}

// ------------------------------------------------------------------ entry form

export function EntryForm({ initial, onDone }: { initial?: Partial<DictEntry>; onDone: () => void }) {
  const [terms, setTerms] = useState<string[]>(initial?.surface ? termsOf({ surface: initial.surface, variants: initial.variants ?? [] }) : []);
  const [draft, setDraft] = useState('');
  const [entityid, setEntityid] = useState(initial?.entityid ?? '');
  const [type, setType] = useState(initial?.type ?? 'place');
  const [extra, setExtra] = useState(formatExtra(initial?.extra ?? {}));
  const [note, setNote] = useState(initial?.note ?? '');
  const list = [...new Set([...terms, ...splitTerms(draft)])];
  const save = async () => {
    const base = { entityid: entityid.trim(), type: type.trim(), extra: parseExtra(extra), ...(note.trim() ? { note: note.trim() } : {}) };
    if (initial?.id) {
      await saveEntry(withTerms({ ...base, id: initial.id, source: initial.source ?? 'manual', surface: '', variants: [] }, list));
      await mergeIntoDictionary([], 'manual'); // the edit may have made it the same entity as another entry
    } else {
      // an entry for this entity may already exist: the terms are added to it
      await mergeIntoDictionary([withTerms({ ...base, surface: '', variants: [] }, list)], 'manual');
    }
    await loadDictionary();
    onDone();
  };
  const addSelection = () => {
    const t = selectedText().trim();
    if (t && !terms.includes(t)) setTerms([...terms, t]);
  };
  return (
    <div class="entry-form">
      <div class="row tight">
        <div class="ifield grow" title="同一個 entity 的各種寫法，★ 為主要詞彙；輸入後按 Enter 或頓號、逗號、空白加入">
          <span>詞彙</span>
          <TermChips terms={terms} onChange={setTerms} draft={draft} onDraft={setDraft} />
        </div>
        <button class="small" onClick={addSelection} title="把編輯器中選取的文字加入詞彙">
          ＋選取
        </button>
      </div>
      <div class="row tight">
        <label class="ifield">
          <span>entityid</span>
          <input data-field="dict-entityid" value={entityid} onInput={(e) => setEntityid((e.target as HTMLInputElement).value)} size={8} />
        </label>
        <label class="ifield">
          <span>type</span>
          <input list="dict-types" value={type} onInput={(e) => setType((e.target as HTMLInputElement).value)} size={7} />
          <datalist id="dict-types">
            {TYPES.map((t) => (
              <option key={t} value={t} />
            ))}
          </datalist>
        </label>
        <label class="ifield">
          <span>其他屬性</span>
          <input value={extra} onInput={(e) => setExtra((e.target as HTMLInputElement).value)} placeholder="year=28" size={9} />
        </label>
      </div>
      <div class="row tight">
        <label class="ifield grow">
          <span>備註</span>
          <input value={note} onInput={(e) => setNote((e.target as HTMLInputElement).value)} />
        </label>
        <button class="primary" onClick={save} disabled={!list.length || !entityid.trim() || !type.trim()}>
          {initial?.id ? '儲存' : '加入字典'}
        </button>
        <button onClick={onDone}>取消</button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ candidates

function Candidates() {
  void editorTick.value;
  const v = getView();
  const doc = v?.state.doc;
  const entries = dictionary.value;
  const rejected = new Set(project.value?.rejected ?? []);
  const [showRejected, setShowRejected] = useState(false);
  const all = useMemo(() => (doc ? findCandidates(doc, [...entries.values()]) : []), [doc, entries]);
  const list = all.filter((c) => showRejected || !rejected.has(c.fingerprint));

  const groups = new Map<string, Candidate[]>();
  for (const c of list) groups.set(c.entryId, [...(groups.get(c.entryId) ?? []), c]);

  const accept = (cs: Candidate[]) => {
    const view = getView();
    if (view) acceptCandidates(cs, entries)(view.state, view.dispatch);
  };
  const reject = (cs: Candidate[], undo = false) => {
    const set = new Set(project.value?.rejected ?? []);
    for (const c of cs) undo ? set.delete(c.fingerprint) : set.add(c.fingerprint);
    updateProject({ rejected: [...set] });
  };

  if (!entries.size) return <p class="muted">字典是空的。請到「字典」新增詞條，或從文本中已有的 entity 收集。</p>;
  const hiddenCount = all.length - all.filter((c) => !rejected.has(c.fingerprint)).length;
  return (
    <div>
      <div class="row spread">
        <span class="muted small" id="candCount">
          {list.length} 個候選・{groups.size} 個詞{hiddenCount ? `・已拒絕 ${hiddenCount}` : ''}
        </span>
        {hiddenCount > 0 && (
          <label class="check small">
            <input type="checkbox" checked={showRejected} onChange={(e) => setShowRejected((e.target as HTMLInputElement).checked)} /> 顯示已拒絕
          </label>
        )}
      </div>
      {list.length === 0 && <p class="muted">沒有未標註的候選。</p>}
      {[...groups].map(([id, cs]) => {
        const e = entries.get(id)!;
        const pending = cs.filter((c) => !rejected.has(c.fingerprint));
        return (
          <section key={id} class="cand-group">
            <header class="row spread tight">
              <span>
                <TermList terms={termsOf(e)} /> <AttrChips type={e.type} entityid={e.entityid} extra={e.extra} />{' '}
                <span class="badge">{cs.length}</span>
              </span>
              <span class="row tight">
                <button onClick={() => accept(pending)} disabled={!pending.length} title="全部標註（重疊者只標第一個）">
                  全部接受
                </button>
                <button onClick={() => reject(pending)} disabled={!pending.length}>
                  全部拒絕
                </button>
              </span>
            </header>
            <ul class="cand-list">
              {cs.map((c) => {
                const isRejected = rejected.has(c.fingerprint);
                return (
                  <li key={`${c.start}:${c.end}:${c.entryId}`} class={isRejected ? 'rejected' : ''}>
                    <button class="link kwic" onClick={() => selectRange(c.from, c.to)} title="在編輯器中選取">
                      <span class="ctx">{c.before}</span>
                      <mark>{c.term}</mark>
                      <span class="ctx">{c.after}</span>
                    </button>
                    {isRejected ? (
                      <button onClick={() => reject([c], true)}>取消拒絕</button>
                    ) : (
                      <>
                        <button class="ok" onClick={() => accept([c])} aria-label="接受" title="接受">
                          ✓
                        </button>
                        <button onClick={() => reject([c])} aria-label="拒絕" title="拒絕">
                          ✗
                        </button>
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}

// ------------------------------------------------------------------ date candidates

const CLOSENESS = { adjacent: '緊接', block: '同段', far: '前文' } as const;
const OTHER = '\u0000other';

function DateRow({ c, eras, rejected, onReject, fallback, setFallback }: { c: DateCandidate; eras: Map<string, string>; rejected: boolean; onReject: (undo: boolean) => void; fallback: string; setFallback: (id: string) => void }) {
  // candidates without an era (none in the text before them) share the one chosen for any of them
  const own = c.era?.entityid ?? '';
  const [picked, setPicked] = useState('');
  const id = picked || own || fallback;
  const setId = (v: string) => (own ? setPicked(v) : setFallback(v));
  const accept = () => {
    const v = getView();
    if (v) acceptDates([{ c, entityid: id }])(v.state, v.dispatch);
  };
  return (
    <li class={rejected ? 'rejected' : ''} data-term={c.term}>
      <button class="link kwic" onClick={() => selectRange(c.from, c.to)} title="在編輯器中選取">
        <span class="ctx">{c.before}</span>
        <mark>{c.term}</mark>
        <span class="ctx">{c.after}</span>
      </button>
      <span class="date-attrs">
        <select
          value={id}
          onChange={(e) => {
            const v = (e.target as HTMLSelectElement).value;
            if (v !== OTHER) return setId(v);
            const typed = prompt('era 的 entityid')?.trim();
            if (typed) setId(typed);
            (e.target as HTMLSelectElement).value = id;
          }}
          aria-label="era"
          title={c.era?.label ? `era 取自${CLOSENESS[c.era.closeness]}的「${c.era.label}」` : '前文沒有 era，請選擇'}
        >
          {!id && <option value="">（選 era）</option>}
          {id && !eras.has(id) && <option value={id}>#{id}</option>}
          {[...eras].map(([eid, name]) => (
            <option key={eid} value={eid}>
              {name} #{eid}
            </option>
          ))}
          <option value={OTHER}>其他 id…</option>
        </select>
        {c.attrs ? (
          ['year', 'month', 'day']
            .filter((k) => c.attrs![k])
            .map((k) => (
              <span key={k} class="attr" title={describeAttr(k, c.attrs![k])}>
                {k}={c.attrs![k]}
                {describeAttr(k, c.attrs![k]) && <span class="muted">（{describeAttr(k, c.attrs![k])}）</span>}
              </span>
            ))
        ) : (
          <span class="attr warn" title="相對年份（是年、明年…）需要前文有已標注的日期">年份不明</span>
        )}
      </span>
      {rejected ? (
        <button onClick={() => onReject(true)}>取消拒絕</button>
      ) : (
        <>
          <button class="ok" onClick={accept} disabled={!c.attrs || !id} aria-label="接受" title="接受">
            ✓
          </button>
          <button onClick={() => onReject(false)} aria-label="拒絕" title="拒絕">
            ✗
          </button>
        </>
      )}
    </li>
  );
}

function DateCandidates() {
  void editorTick.value;
  const doc = getView()?.state.doc;
  const entries = dictionary.value;
  const rejected = new Set(project.value?.rejected ?? []);
  const [showRejected, setShowRejected] = useState(false);
  const [showOther, setShowOther] = useState(false);
  const [fallback, setFallback] = useState('');
  const rejectedKey = (project.value?.rejected ?? []).join('\n');
  const all = useMemo(() => (doc ? findDateCandidates(doc, entries.values(), rejected) : []), [doc, entries, rejectedKey]);
  const eras = useMemo(() => (doc ? eraNames(doc, entries.values()) : new Map<string, string>()), [doc, entries]);
  const list = all.filter((c) => showRejected || !rejected.has(c.fingerprint));
  const near = list.filter((c) => c.sure);
  const other = list.filter((c) => !c.sure);
  const reject = (cs: DateCandidate[], undo = false) => {
    const set = new Set(project.value?.rejected ?? []);
    for (const c of cs) undo ? set.delete(c.fingerprint) : set.add(c.fingerprint);
    updateProject({ rejected: [...set] });
  };
  const acceptAll = () => {
    const v = getView();
    const items = near.filter((c) => !rejected.has(c.fingerprint) && c.attrs && (c.era?.entityid || fallback)).map((c) => ({ c, entityid: c.era?.entityid || fallback }));
    if (v) acceptDates(items)(v.state, v.dispatch);
  };
  const hiddenCount = all.filter((c) => rejected.has(c.fingerprint)).length;
  const rows = (cs: DateCandidate[]) => (
    <ul class="cand-list">
      {cs.map((c) => (
        <DateRow key={`${c.start}:${c.end}:${c.era?.entityid ?? ''}`} c={c} eras={eras} rejected={rejected.has(c.fingerprint)} onReject={(u) => reject([c], u)} fallback={fallback} setFallback={setFallback} />
      ))}
    </ul>
  );
  return (
    <div class="date-cands">
      <div class="row spread">
        <span class="muted small" id="dateCount">
          {list.length} 個日期候選{hiddenCount ? `・已拒絕 ${hiddenCount}` : ''}
        </span>
        {hiddenCount > 0 && (
          <label class="check small">
            <input type="checkbox" checked={showRejected} onChange={(e) => setShowRejected((e.target as HTMLInputElement).checked)} /> 顯示已拒絕
          </label>
        )}
      </div>
      <p class="muted small">
        缺少的年、月沿用前文「句首」最近的日期（編年的 甲戌、是月、是日）；句中提到的年份不算。day 為干支序號（甲子＝1），閏月寫成 r6。前文沒有 era 時，在任一筆選定 era，其他同樣沒有 era 的候選會一起帶入。
      </p>
      <section class="cand-group">
        <header class="row spread tight">
          <strong>
            可直接接受 <span class="badge">{near.length}</span>
          </strong>
          <button onClick={acceptAll} disabled={!near.some((c) => !rejected.has(c.fingerprint) && c.attrs && (c.era?.entityid || fallback))} title="接受所有已有 era 的候選">
            全部接受
          </button>
        </header>
        {near.length ? rows(near) : <p class="muted small">沒有。</p>}
      </section>
      {other.length > 0 && (
        <section class="cand-group">
          <header class="row spread tight">
            <button class="link" onClick={() => setShowOther(!showOther)} aria-expanded={showOther}>
              {showOther ? '▾' : '▸'} 需確認 <span class="badge">{other.length}</span>
            </button>
            <span class="muted small">年數（七十年之內）、句中提到的日期等</span>
          </header>
          {showOther && rows(other)}
        </section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ dictionary

function Dictionary() {
  void editorTick.value;
  const entries = [...dictionary.value.values()];
  const [filter, setFilter] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [msg, setMsg] = useState('');
  const [skipDates, setSkipDates] = useState(true);

  const harvest = async () => {
    const doc = getView()?.state.doc;
    if (!doc) return;
    const found = harvestEntities(doc).filter((h) => !skipDates || h.type !== 'date');
    const r = await mergeIntoDictionary(found, 'harvest');
    await loadDictionary();
    setMsg(`從文本收集：新增 ${r.added} 個詞條${r.termsAdded ? `，${r.termsAdded} 個詞彙併入既有詞條` : ''}。`);
  };
  const fold = async () => {
    const r = await mergeIntoDictionary([], 'manual');
    await loadDictionary();
    setMsg(r.removed.length ? `合併了 ${r.removed.length} 個重複詞條。` : '沒有重複的 entity。');
  };

  const shown = entries.filter((e) => !filter || e.surface.includes(filter) || e.variants.some((x) => x.includes(filter)) || e.entityid.includes(filter));
  return (
    <div>
      <div class="row tight">
        <button class="primary" onClick={() => setAdding(true)} disabled={adding}>
          ＋ 新增詞條
        </button>
        <button onClick={harvest} title="把文本中已標註的 entity 加入字典">
          從文本收集
        </button>
        <label class="check small" title="date 類常帶 year 等屬性，同字不同值，預設不收集">
          <input type="checkbox" checked={skipDates} onChange={(e) => setSkipDates((e.target as HTMLInputElement).checked)} /> 略過 date
        </label>
        <button onClick={fold} title="同一個 entity（entityid、type、屬性相同）分在多個詞條時，合併成一筆">
          合併同 entity
        </button>
      </div>
      {adding && <EntryForm initial={{ surface: selectedText() }} onDone={() => setAdding(false)} />}
      {msg && <p class="muted small">{msg}</p>}
      <div class="row tight">
        <input class="grow" placeholder="篩選…" value={filter} onInput={(e) => setFilter((e.target as HTMLInputElement).value)} aria-label="篩選字典" />
        <span class="muted small">{entries.length} 筆</span>
      </div>
      <table class="ftable dict-table">
        <tbody>
          {shown.map((e) =>
            editing === e.id ? (
              <tr key={e.id}>
                <td colSpan={4}>
                  <EntryForm initial={e} onDone={() => setEditing(null)} />
                </td>
              </tr>
            ) : (
              <tr key={e.id}>
                <td>
                  <TermList terms={termsOf(e)} />
                </td>
                <td class="small">
                  <AttrChips type={e.type} entityid={e.entityid} extra={e.extra} />
                </td>
                <td class="small muted">{e.note}</td>
                <td class="nowrap">
                  <button onClick={() => setEditing(e.id)}>編輯</button>
                  <button
                    class="danger"
                    onClick={async () => {
                      if (!confirm(`從字典刪除「${e.surface}」？（不影響已標註的文字）`)) return;
                      await deleteEntry(e.id);
                      await loadDictionary();
                    }}
                  >
                    刪除
                  </button>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>
      <div class="row tight">
        <button onClick={() => download(dictionaryToFile(entries), 'ctext-dictionary.json')}>匯出字典</button>
        <label class="button">
          匯入字典…
          <input
            type="file"
            accept=".json,application/json"
            hidden
            onChange={async (ev) => {
              const f = (ev.target as HTMLInputElement).files?.[0];
              if (!f) return;
              try {
                const r = await mergeIntoDictionary(dictionaryFromFile(await f.text()), 'import');
                await loadDictionary();
                setMsg(`匯入：新增 ${r.added} 個詞條${r.termsAdded ? `，${r.termsAdded} 個詞彙併入既有詞條` : ''}。`);
              } catch (x) {
                setMsg(String((x as Error).message));
              }
            }}
          />
        </label>
      </div>
    </div>
  );
}

export function AnnotationPanel() {
  const [tab, setTab] = useState<'cands' | 'dates' | 'dict'>('cands');
  return (
    <div class="annotate pad">
      <div class="seg" role="group" aria-label="標註">
        <button aria-pressed={tab === 'cands'} onClick={() => setTab('cands')}>
          候選
        </button>
        <button aria-pressed={tab === 'dates'} onClick={() => setTab('dates')}>
          日期
        </button>
        <button aria-pressed={tab === 'dict'} onClick={() => setTab('dict')}>
          字典（{dictionary.value.size}）
        </button>
      </div>
      {tab === 'cands' ? <Candidates /> : tab === 'dates' ? <DateCandidates /> : <Dictionary />}
    </div>
  );
}
