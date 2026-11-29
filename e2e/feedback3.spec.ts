import { expect, test, type Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route(/^https?:\/\/(?!localhost)/, (route) => route.abort());
});

async function create(page: Page, text: string) {
  await page.goto('/');
  await page.locator('#newText').fill(text);
  await page.click('#create');
  await expect(page.locator('.ProseMirror')).toBeVisible();
}
async function exportText(page: Page): Promise<string> {
  await page.click('#exportBtn');
  const t = await page.locator('#exportText').inputValue();
  await page.click('dialog.export [aria-label="關閉"]');
  await expect(page.locator('dialog.export')).toHaveCount(0);
  return t;
}
/** Put the cursor before (or after) the first occurrence of `ch`. */
async function cursorAt(page: Page, ch: string, after = false) {
  await page.evaluate(
    ([ch, after]) => {
      const v = (window as any).__ctView;
      let at = -1;
      v.state.doc.descendants((n: any, p: number) => {
        if (at >= 0 || !n.isText) return at < 0;
        const i = n.text.indexOf(ch);
        if (i >= 0) at = p + i + (after ? ch.length : 0);
        return false;
      });
      v.dispatch(v.state.tr.setSelection(v.state.selection.constructor.create(v.state.doc, at)));
      v.focus();
    },
    [ch, after] as const,
  );
}
/** Is the editor text `ch` inside the visible part of the editor pane? */
async function visibleInEditor(page: Page, ch: string) {
  return page.evaluate((ch) => {
    const host = document.querySelector('.pm-host')!.getBoundingClientRect();
    const walker = document.createTreeWalker(document.querySelector('.ProseMirror')!, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf(ch);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + ch.length);
      const b = r.getBoundingClientRect();
      return b.top >= host.top && b.bottom <= host.bottom;
    }
    return false;
  }, ch);
}

/** 30 pages, each several paragraphs tall, so the editor has to scroll. */
const LONG = Array.from({ length: 30 }, (_, i) => {
  const p = i + 1;
  const body = Array.from({ length: 6 }, (_, j) => `第${p}頁之${j}段文字文字文字`).join('\n\n');
  return `<scanbegin file="9" page="${p}" />${body}<scanend file="9" page="${p}" />`;
}).join('\n\n');

// ------------------------------------------------------------ jumping

test('find: typing a query scrolls the editor to the current match', async ({ page }) => {
  await create(page, LONG);
  await cursorAt(page, '第1頁');
  await page.keyboard.press('Control+f');
  await page.locator('#findInput').fill('第25頁之3段');
  await expect(page.locator('#findCount')).toHaveText('1 / 1');
  await expect.poll(() => visibleInEditor(page, '第25頁之3段')).toBe(true);
  // ↓ / Enter also scroll while focus stays in the find bar
  await page.locator('#findInput').fill('之5段');
  await page.locator('#findInput').press('Enter');
  await page.locator('#findInput').press('Shift+Enter');
  await page.locator('#findInput').press('Shift+Enter');
  await expect(page.locator('#findCount')).toHaveText('30 / 30');
  await expect(page.locator('.ct-find-cur')).toHaveText('之5段');
  const curVisible = () =>
    page.evaluate(() => {
      const host = document.querySelector('.pm-host')!.getBoundingClientRect();
      const b = document.querySelector('.ct-find-cur')!.getBoundingClientRect();
      return b.top >= host.top && b.bottom <= host.bottom && document.querySelector('.ct-find-cur')!.parentElement!.textContent!.includes('第30頁');
    });
  await expect.poll(curVisible).toBe(true);
});

test('page view: clicking a column scrolls the editor there', async ({ page }) => {
  await create(page, LONG);
  await page.locator('.pagelist .pagelink').nth(20).click();
  await expect(page.locator('.compare-head .pnum-big')).toHaveText('p.21');
  // scroll the editor away; the cursor stays on p.21
  await page.locator('.pm-host').evaluate((el) => (el.scrollTop = 0));
  expect(await visibleInEditor(page, '第21頁之0段')).toBe(false);
  await page.locator('.vpage span', { hasText: '第21頁之4段' }).first().click({ position: { x: 5, y: 5 } });
  await expect.poll(() => visibleInEditor(page, '第21頁之4段')).toBe(true);
});

// ------------------------------------------------------------ headings

test('headings *** and **** from the toolbar and the keyboard', async ({ page }) => {
  const SRC = '<scanbegin file="9" page="1" />甲甲\n\n乙乙\n\n***丙丙<scanend file="9" page="1" />';
  await create(page, SRC);
  await expect(page.locator('.ProseMirror h4')).toHaveText(/丙丙/);
  await cursorAt(page, '甲甲');
  await page.locator('#blockLevel').selectOption('3');
  await cursorAt(page, '乙乙');
  await page.keyboard.press('Control+Alt+4');
  await expect(page.locator('.ProseMirror h5')).toHaveText(/乙乙/);
  expect(await exportText(page)).toBe('<scanbegin file="9" page="1" />***甲甲\n\n****乙乙\n\n***丙丙<scanend file="9" page="1" />');
});

// ------------------------------------------------------------ spaces in notes, markers out of entities

test('a space added inside a note belongs to the note', async ({ page }) => {
  await create(page, '<scanbegin file="9" page="1" />甲{{乙丙}}丁<scanend file="9" page="1" />');
  // typed full-width space at the end of the note
  await cursorAt(page, '乙丙', true);
  await page.keyboard.type('　');
  // scanskip from the toolbar in the middle of the note
  await cursorAt(page, '丙');
  page.once('dialog', (d) => d.accept('1'));
  await page.click('button:has-text("␣ 空格")');
  expect(await exportText(page)).toBe('<scanbegin file="9" page="1" />甲{{乙<scanskip file="9" y="1" />丙　}}丁<scanend file="9" page="1" />');
});

test('a page marker moved out of an entity does not keep the entity', async ({ page }) => {
  await create(page, '<scanbegin file="9" page="1" />甲<entity entityid="1" type="place">乙<scanend file="9" page="1" /><scanbegin file="9" page="2" />丙</entity>丁戊<scanend file="9" page="2" />');
  await expect(page.locator('.ct-entity .ct-page')).toHaveCount(1);
  const b = (await page.locator('.ProseMirror .ct-page').nth(1).boundingBox())!;
  const to = await page.evaluate(() => {
    const walker = document.createTreeWalker(document.querySelector('.ProseMirror')!, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.textContent!.indexOf('戊');
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + 1);
      const rect = r.getBoundingClientRect();
      return { x: rect.left + 1, y: rect.top + rect.height / 2 };
    }
    throw new Error('not found');
  });
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('.ct-entity .ct-page')).toHaveCount(0);
  expect(await exportText(page)).toBe('<scanbegin file="9" page="1" />甲<entity entityid="1" type="place">乙丙</entity>丁<scanend file="9" page="1" /><scanbegin file="9" page="2" />戊<scanend file="9" page="2" />');
});

test('splitting a page inside an entity keeps the entity in one piece', async ({ page }) => {
  await create(page, '<scanbegin file="9" page="1" />甲<entity entityid="1" type="place">乙丙</entity>丁<scanend file="9" page="1" />');
  await cursorAt(page, '丙');
  await page.keyboard.press('Control+Enter');
  expect(await exportText(page)).toBe('<scanbegin file="9" page="1" />甲<entity entityid="1" type="place">乙<scanend file="9" page="1" /><scanbegin file="9" page="2" />丙</entity>丁<scanend file="9" page="2" />');
});

test('dictionary terms are edited as chips', async ({ page }) => {
  await create(page, '<scanbegin file="9" page="1" />英吉利英國英<scanend file="9" page="1" />');
  await page.click('.tabs button:has-text("標註")');
  await page.click('.annotate .seg button:has-text("字典")');
  await page.click('.annotate button:has-text("新增詞條")');
  const input = page.locator('.entry-form input[data-field="surface"]');
  await input.fill('英吉利、英國');
  await expect(page.locator('.entry-form .chip')).toHaveCount(1); // 英國 is still the draft
  await input.press('Enter');
  await input.pressSequentially('英');
  await input.press('Enter');
  await expect(page.locator('.entry-form .chip')).toHaveText(['★英吉利×', '☆英國×', '☆英×']);
  await page.click('.entry-form .chip[data-term="英"] .chip-x');
  await page.click('.entry-form .chip[data-term="英國"] .chip-star');
  await expect(page.locator('.entry-form .chip.main')).toContainText('英國');
  await input.press('Backspace'); // removes the last chip (英吉利)
  await expect(page.locator('.entry-form .chip')).toHaveCount(1);
  await input.fill('英吉利');
  await page.locator('.entry-form input[data-field="dict-entityid"]').fill('7');
  await page.click('.entry-form button:has-text("加入字典")'); // the unfinished draft is saved too
  await expect(page.locator('.dict-table')).toContainText('英國英吉利');
});

const DATES = '<scanbegin file="9" page="1" /><entity entityid="875738" type="era">順治</entity>十八年二月，明年，七十年之內<scanend file="9" page="1" />';

test('date candidates take the era from the context', async ({ page }) => {
  await create(page, DATES);
  await page.click('.tabs button:has-text("標註")');
  await page.click('.annotate .seg button:has-text("日期")');
  const first = page.locator('.date-cands li[data-term="十八年二月"]');
  await expect(first).toContainText('year=18');
  await expect(first).toContainText('month=2');
  await expect(first.locator('select')).toHaveValue('875738');
  await expect(page.locator('.date-cands li[data-term="明年"]')).toContainText('year=19'); // follows 十八年 before it is even accepted
  await page.click('.date-cands button:has-text("全部接受")');
  // 七十年 (a span of years) is left for a decision
  await page.click('.date-cands button:has-text("需確認")');
  await expect(page.locator('.date-cands li')).toHaveCount(1);
  await expect(page.locator('.date-cands li')).toHaveAttribute('data-term', '七十年');
  const out = await exportText(page);
  expect(out).toContain('<entity entityid="875738" type="era">順治</entity><entity entityid="875738" month="2" type="date" year="18">十八年二月</entity>');
  expect(out).toContain('<entity entityid="875738" type="date" year="19">明年</entity>');
  expect(out).not.toContain('>七十年<');
});

test('selecting a date prefills the date inspector', async ({ page }) => {
  await create(page, DATES);
  await page.evaluate(() => {
    const v = (window as any).__ctView;
    let from = -1;
    v.state.doc.descendants((n: any, p: number) => {
      if (from < 0 && n.isText && n.text.includes('十八年二月')) from = p + n.text.indexOf('十八年二月');
      return from < 0;
    });
    const Sel = v.state.selection.constructor;
    v.dispatch(v.state.tr.setSelection(Sel.create(v.state.doc, from, from + 5)));
  });
  // the row shows the guess, ready to apply; the card has the fields
  await expect(page.locator('.inspector')).toContainText('順治');
  await expect(page.locator('.inspector')).toContainText('18年');
  await expect(page.locator('.inspector')).toContainText('2月');
  await page.click('.inspector button:has-text("編輯")');
  await expect(page.locator('.entity-card input[data-field="type"]')).toHaveValue('date');
  await expect(page.locator('.entity-card select[data-field="era"]')).toHaveValue('875738');
  await expect(page.locator('.entity-card input[data-field="year"]')).toHaveValue('18');
  await expect(page.locator('.entity-card input[data-field="month"]')).toHaveValue('2');
  await page.click('.inspector button:has-text("套用")');
  expect(await exportText(page)).toContain('<entity entityid="875738" month="2" type="date" year="18">十八年二月</entity>');
});

test('IME composition with spaces is not split into chips', async ({ page }) => {
  await create(page, '<scanbegin file="9" page="1" />英吉利<scanend file="9" page="1" />');
  await page.click('.tabs button:has-text("標註")');
  await page.click('.annotate .seg button:has-text("字典")');
  await page.click('.annotate button:has-text("新增詞條")');
  const input = page.locator('.entry-form input[data-field="surface"]');
  await input.click();
  const cdp = await page.context().newCDPSession(page);
  for (const t of ['ying', 'ying j', 'ying ji']) await cdp.send('Input.imeSetComposition', { text: t, selectionStart: t.length, selectionEnd: t.length });
  await expect(input).toHaveValue('ying ji'); // pinyin preedit stays intact
  await expect(page.locator('.entry-form .chip')).toHaveCount(0);
  await cdp.send('Input.insertText', { text: '英吉利、英國' });
  await expect(page.locator('.entry-form .chip')).toHaveText(['★英吉利×']);
  await expect(input).toHaveValue('英國');
  await expect(input).toBeFocused();
});

test('a chronicle without an era: the era chosen once carries through', async ({ page }) => {
  await create(page, '<scanbegin file="9" page="1" />四十一年春正月癸酉朔，克碉卡。甲戌，命綿恩承襲。蠲二十三年逋賦。二月己酉，賞。<scanend file="9" page="1" />');
  await page.click('.tabs button:has-text("標註")');
  await page.click('.annotate .seg button:has-text("日期")');
  const rows = page.locator('.date-cands li');
  await expect(rows).toHaveCount(3); // 二十三年 (a mention) is under 需確認, collapsed
  await expect(rows.nth(1)).toContainText('day=11（甲戌）');
  await expect(rows.nth(2)).toContainText('month=2');
  page.once('dialog', (d) => d.accept('901967'));
  await rows.nth(1).locator('select').selectOption('\u0000other');
  for (let i = 0; i < 3; i++) await expect(rows.nth(i).locator('select')).toHaveValue('901967');
  await page.click('.date-cands button:has-text("全部接受")');
  const out = await exportText(page);
  expect(out).toContain('<entity day="10" entityid="901967" month="1" type="date" year="41">四十一年春正月癸酉</entity>朔');
  expect(out).toContain('。<entity day="11" entityid="901967" month="1" type="date" year="41">甲戌</entity>，');
  expect(out).toContain('。<entity day="46" entityid="901967" month="2" type="date" year="41">二月己酉</entity>，');
  expect(out).toContain('蠲二十三年逋賦');
});

test('page view: notes sit in the middle of the column; one small character per cell on request', async ({ page }) => {
  await create(page, '<scanbegin file="9" page="1" />甲乙{{丙丁戊己}}庚<scanend file="9" page="1" />');
  const note = page.locator('.vpage .v-note');
  const box = async () =>
    note.evaluate((e) => {
      const r = e.getBoundingClientRect();
      const c = e.closest('.vcol')!.getBoundingClientRect();
      return { right: c.right - r.right, left: r.left - c.left, h: r.height };
    });
  const half = await box();
  expect(Math.abs(half.right - half.left)).toBeLessThanOrEqual(3);
  await page.check('#noteFull');
  const full = await box();
  expect(full.h).toBeCloseTo(half.h * 2, 0);
  // the setting is saved with the project
  await page.waitForTimeout(800);
  await page.reload();
  await expect(page.locator('#noteFull')).toBeChecked();
});

test('the home page shows the version', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.home-head .app-version')).toHaveText(/^[\w.-]+(・\d{4}-\d{2}-\d{2})?$/);
});
