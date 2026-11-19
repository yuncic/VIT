import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';

// Match the native editor: a fixed 72px header/toolbar above an independently
// scrolling editor. Window scrolling alone does not reproduce the regression.
const fixture = (await readFile(new URL('./fixtures/editor.html', import.meta.url), 'utf8'))
  .replace('</style>', `
    body {min-height:100vh}
    #kakaoHead {z-index:1;background:white}
    #editorContainer {height:calc(100vh - 138px);overflow:auto}
    .kakao-editor {min-height:1800px;padding:46px 0 0}
    .btn-category {position:relative;inset:auto;width:min(860px,90%);margin:0 auto}
    #fixture-category-toggle {height:30px;width:171px;display:block}
    .mce-top-part {z-index:1;width:min(880px,94%);background:white}
    #editor-mode-layer-btn-open {width:170px;height:72px}
  </style>`);

async function verifyToggle(page) {
  const toggle = page.getByRole('button', { name: 'VIT 켜기' });
  const category = page.locator('#fixture-category-toggle');
  const geometry = () => page.evaluate(() => {
    const box = s => document.querySelector(s).getBoundingClientRect().toJSON();
    return { toggle: box('#tlp-toggle'), category: box('#fixture-category-toggle') };
  });
  const scrollEditor = async y => {
    await page.locator('#editorContainer').evaluate((el, v) => { el.scrollTop = v; }, y);
    // Let native scrolling, the compositor and any legacy scroll handler settle.
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  };
  const initial = await geometry();
  assert.equal(initial.category.top, 118, 'do not displace the native category when 46px are already available');
  assert.equal(initial.toggle.bottom + 8, initial.category.top);
  assert.equal(initial.toggle.left, initial.category.left);
  await category.click();
  assert.ok(await page.locator('#fixture-category-layer').isVisible());
  await category.click();

  // A point inside both bounding boxes must paint/hit the toolbar, not VIT.
  await scrollEditor(32);
  const partial = await geometry();
  assert.equal(partial.toggle.top, initial.toggle.top - 32);
  const point = { x: partial.toggle.left + 20, y: partial.toggle.top + 12 };
  const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('button')?.id, point);
  assert.equal(hit, 'editor-mode-layer-btn-open', 'native toolbar must win paint and hit testing over the inactive VIT switch');
  await page.mouse.click(point.x, point.y);
  assert.ok(await page.locator('#basic-layer').isVisible(), 'native mode menu receives the physical click');
  assert.equal(await toggle.count(), 1);
  await scrollEditor(240);
  const far = await geometry();
  assert.equal(far.toggle.top, initial.toggle.top - 240, 'do not pin the switch at the viewport edge');
  assert.equal(far.category.top - far.toggle.bottom, 8);
  await scrollEditor(0);
  await page.locator('.btn-category').evaluate(el => {
    const parent = el.parentElement;
    el.remove();
    setTimeout(() => parent.prepend(el), 0);
  });
  await page.waitForFunction(() => document.querySelector('#tlp-toggle-row')?.nextElementSibling?.matches('.btn-category'));
  assert.equal(await toggle.count(), 1);
  const back = await geometry();
  assert.deepEqual(back, initial);
}

test('비활성 VIT가 편집기 내부와 함께 스크롤되고 고정 네이티브 툴바 클릭을 가로채지 않는다', async () => {
  const dist = resolve(process.env.VIT_TEST_DIST ?? 'dist');
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? chromium.executablePath() });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.route('https://draft.tistory.com/manage/newpost/', route => route.fulfill({contentType:'text/html', body: fixture}));
    await page.goto('https://draft.tistory.com/manage/newpost/');
    await page.addStyleTag({ path: resolve(dist, 'content.css') });
    await page.addScriptTag({ path: resolve(dist, 'content.js') });
    await verifyToggle(page);
  } finally { await browser.close(); }
});
