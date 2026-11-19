import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

test('소제목 뒤 Enter·Backspace 여섯 번이 매번 실제 미리보기 간격에 반영된다', async () => {
  const ext = resolve('dist'), profile = await mkdtemp(resolve(tmpdir(), 'vit-enter-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: process.env.CHROME_PATH ?? chromium.executablePath(), headless: true,
      ignoreDefaultArgs: ['--disable-extensions'], args: ['--disable-extensions-except=' + ext, '--load-extension=' + ext],
    });
    const page = await context.newPage();
    const html = await readFile(new URL('./fixtures/editor.html', import.meta.url), 'utf8');
    await page.route('https://draft.tistory.com/**', route => route.fulfill({ contentType: 'text/html', body: route.request().url().includes('/manage/') ? html : '<html></html>' }));
    await page.goto('https://draft.tistory.com/manage/newpost/');
    await page.addScriptTag({ path: resolve('node_modules/codemirror/lib/codemirror.js') });
    await page.addStyleTag({ path: resolve('node_modules/codemirror/lib/codemirror.css') });
    const source = '## 확인할 소제목\n\n아래 본문\n\n```js\nconsole.log(1)\n```';
    await page.evaluate(source => {
      const host = document.querySelector('.ReactCodemirror'); host.replaceChildren();
      window.qaCM = window.CodeMirror(host, { value: source });
    }, source);
    await page.getByRole('button', { name: 'VIT 켜기' }).click();
    await page.frameLocator('#tlp-panel iframe').getByText('아래 본문', {exact:true}).waitFor();
    await page.evaluate(() => { const cm = window.qaCM; cm.refresh(); cm.setCursor(0,cm.getLine(0).length); cm.focus(); });
    const preview = page.frameLocator('#tlp-panel iframe').locator('#tlp-content');
    const gap = () => preview.evaluate(root => root.querySelector('p').getBoundingClientRect().top - root.querySelector('h2').getBoundingClientRect().bottom);
    const initial = await gap(); let last = initial;
    for (const [key, rows] of [['Enter',[3,4,5,6,7,8]],['Backspace',[7,6,5,4,3,2]]]) {
      for (const row of rows) {
        await page.keyboard.press(key);
        await preview.locator(`p[data-vit-source-line="${row}"]`).waitFor();
        const now = await gap(); assert.ok(key === 'Enter' ? now > last + 1 : now < last - 1, `${key}: ${last} -> ${now}`); last = now;
      }
    }
    assert.equal(last, initial);
    assert.equal(await page.evaluate(() => window.qaCM.getValue()), source);
    assert.equal(await preview.locator('pre code').textContent(),'console.log(1)\n');
  } finally { await context?.close(); await rm(profile, { force:true, recursive:true }); }
});
