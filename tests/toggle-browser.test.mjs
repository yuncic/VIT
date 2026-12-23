import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';

const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;

async function controls(page) {
  return page.evaluate(() => {
    const rect = element => element.getBoundingClientRect().toJSON();
    const toggle = document.querySelector('#tlp-toggle');
    const category = document.querySelector('.btn-category');
    const button = document.querySelector('#fixture-category-toggle');
    const hit = element => {
      const box = element.getBoundingClientRect();
      const target = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return target === element || element.contains(target);
    };
    return { toggle: rect(toggle), category: rect(category), button: rect(button),
      toggleClickable: hit(toggle), categoryClickable: hit(button),
      scrollTop: document.querySelector('.markdown-editor').scrollTop };
  });
}

function assertControls(layout, width, height) {
  const evidence = JSON.stringify(layout);
  assert.equal(overlaps(layout.toggle, layout.category), false, evidence);
  assert.equal(layout.toggleClickable, true, evidence);
  assert.equal(layout.categoryClickable, true, evidence);
  for (const box of [layout.toggle, layout.button]) {
    assert.ok(box.left >= 0 && box.right <= width && box.top >= 0 && box.bottom <= height, evidence);
  }
}

test('활성 스위치와 카테고리는 분할, 낮은 창 스크롤과 재활성화에서도 겹치지 않는다', async t => {
  const browser = await chromium.launch({ headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    page.setDefaultTimeout(5_000);
    const fixture = await readFile(new URL('./fixtures/editor.html', import.meta.url), 'utf8');
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html',
      body: route.request().url().endsWith('/manage/newpost/') ? fixture : '<html></html>' }));
    await page.goto('https://draft.tistory.com/manage/newpost/');
    await page.addStyleTag({ path: resolve('dist/content.css') });
    await page.addScriptTag({ path: resolve('dist/bridge.js') });
    await page.addScriptTag({ path: resolve('dist/content.js') });
    await page.locator('#fixture-category-toggle').click();
    await page.getByRole('button', { name: 'VIT 켜기', exact: true }).click();
    await page.frameLocator('#tlp-panel iframe').locator('#tlp-content h1').waitFor();
    if (process.env.VIT_TOGGLE_SCREENSHOT) await page.screenshot({ path: process.env.VIT_TOGGLE_SCREENSHOT });
    assertControls(await controls(page), 1280, 900);
    await page.locator('#fixture-category-toggle').click();
    assert.equal(await page.locator('#fixture-category-layer').isVisible(), false);

    for (const width of [640, 1000, 1920]) for (const height of [480, 900]) for (const ratio of [.2, .5, .8]) {
      await t.test(`${width}x${height}, preview ${ratio * 100}%`, async () => {
        await page.setViewportSize({ width, height });
        await page.evaluate(ratio => {
          document.documentElement.style.setProperty('--tlp-width', `${ratio * 100}vw`);
          document.querySelector('.markdown-editor').scrollTop = 0;
        }, ratio);
        assertControls(await controls(page), width, height);
        await page.locator('#fixture-category-toggle').click();
        assert.equal(await page.locator('#fixture-category-layer').isVisible(), true);
        assertControls(await controls(page), width, height);
        await page.locator('#fixture-category-toggle').click();
        await page.evaluate(() => {
          const editor = document.querySelector('.markdown-editor');
          editor.scrollTop = editor.scrollHeight;
        });
        const scrolled = await controls(page);
        if (height === 480) assert.ok(scrolled.scrollTop > 0, 'exercise an actually scrolled editor');
        assertControls(scrolled, width, height);
        // Use the pointer without locator auto-scrolling to prove the sticky
        // category remains clickable at the user's current scroll position.
        await page.mouse.click(scrolled.button.x + scrolled.button.width / 2, scrolled.button.y + scrolled.button.height / 2);
        assert.equal(await page.locator('#fixture-category-layer').isVisible(), true);
        await page.mouse.click(scrolled.button.x + scrolled.button.width / 2, scrolled.button.y + scrolled.button.height / 2);
      });
    }

    await page.setViewportSize({ width: 1280, height: 900 });
    await page.getByRole('button', { name: 'VIT 끄기', exact: true }).click();
    const inactive = await page.locator('#tlp-toggle').evaluate(button => ({
      position: getComputedStyle(button).position, rect: button.getBoundingClientRect().toJSON(),
      category: document.querySelector('.btn-category').getBoundingClientRect().toJSON(),
    }));
    assert.equal(inactive.position, 'absolute');
    assert.equal(overlaps(inactive.rect, inactive.category), false);
    await page.getByRole('button', { name: 'VIT 켜기', exact: true }).click();
    await page.frameLocator('#tlp-panel iframe').locator('#tlp-content h1').waitFor();
    assertControls(await controls(page), 1280, 900);
  } finally {
    await browser.close();
  }
});
