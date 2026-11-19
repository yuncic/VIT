import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';

test('Enter와 Backspace 후 두 문장 사이의 실제 빈 줄 수가 절대 기댓값과 일치한다', async () => {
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
    const source = '위 문장\n아래 문장\n\n```js\nconsole.log(1)\n```';
    await page.evaluate(source => {
      const host = document.querySelector('.ReactCodemirror'); host.replaceChildren();
      window.qaCM = window.CodeMirror(host, { value: source });
    }, source);
    await page.getByRole('button', { name: 'VIT 켜기' }).click();
    await page.frameLocator('#tlp-panel iframe').getByText('위 문장', {exact:false}).waitFor();
    await page.evaluate(() => { const cm = window.qaCM; cm.refresh(); cm.setCursor(0,cm.getLine(0).length); cm.focus(); });
    const preview = page.frameLocator('#tlp-panel iframe').locator('#tlp-content');
    // Measure text, not spacer count or the difference from the previous frame.
    for (const margin of [0, 12]) {
      await preview.evaluate((root, margin) => {
        const doc = root.ownerDocument, style = doc.createElement('style');
        style.textContent = '#tlp-content p{font:16px/28px sans-serif;margin:'+margin+'px 0}';
        doc.head.append(style);
      }, margin);
      for (const [key, breaks, expected] of [[null,1,0],['Enter',2,1],['Enter',3,2],['Backspace',2,1],['Backspace',1,0]]) {
        if (key) await page.keyboard.press(key);
        await page.waitForFunction(n => {
          const root = document.querySelector('#tlp-panel iframe').contentDocument.querySelector('#tlp-content');
          return n === 1 ? !!root.querySelector('p br') : !!root.querySelector('p:not(.vit-blank-lines)[data-vit-source-line="'+n+'"]');
        }, breaks);
        const actual = await preview.evaluate(root => {
          const nodes = [...root.querySelectorAll('p:not(.vit-blank-lines)')].flatMap(p => [...p.childNodes]).filter(n => n.nodeType === 3);
          const top = text => {const r=root.ownerDocument.createRange();r.selectNodeContents(nodes.find(t=>t.textContent.includes(text)));return r.getBoundingClientRect().top};
          const line = parseFloat(root.ownerDocument.defaultView.getComputedStyle(nodes[0].parentElement).lineHeight);
          return (top('아래 문장') - top('위 문장')) / line - 1;
        });
        assert.ok(Math.abs(actual - expected) < 0.03, 'Enter '+breaks+'회: 기대 '+expected+'줄, 실제 '+actual+'줄');
      }
    }
    assert.equal(await page.evaluate(() => window.qaCM.getValue()), source);
    assert.equal(await preview.locator('pre code').textContent(),'console.log(1)\n');
  } finally { await context?.close(); await rm(profile, { force:true, recursive:true }); }
});
