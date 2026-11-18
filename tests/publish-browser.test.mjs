import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';

// Run from the project root after building:
// CHROME_PATH=/path/to/chrome node --test tests/publish-browser.test.mjs
// This is CSS-only QA: no persistent profile, extension, app, account or network.
const widths = [640, 800, 1000, 1440, 1920];
const heights = [480, 600, 900];
const ratios = [.2, .5, .65, .8];
const cssPath = resolve(process.cwd(), 'dist/content.css');
const fixturePath = new URL('./fixtures/publish.html', import.meta.url);
const near = (actual, expected, message, tolerance = 1) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: expected ${expected}, got ${actual}`);
};
const inside = (inner, outer, message) => {
  assert.ok(inner.width > 0 && inner.height > 0, `${message}: positive size`);
  assert.ok(inner.left >= outer.left - 1 && inner.right <= outer.right + 1, `${message}: horizontal bounds`);
  assert.ok(inner.top >= outer.top - 1 && inner.bottom <= outer.bottom + 1, `${message}: vertical bounds`);
};
const settle = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

async function createCase(browser, fixture, css, { width, height, ratio, extraRows = 8 }) {
  const context = await browser.newContext({
    viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: 'block', reducedMotion: 'reduce',
  });
  try {
    const requests = [];
    const errors = [];
    await context.route('**/*', (route) => {
      requests.push(route.request().url());
      return route.abort();
    });
    await context.setOffline(true);
    const page = await context.newPage();
    page.setDefaultTimeout(5_000);
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setContent(fixture);
    await page.addStyleTag({ content: css });
    await page.evaluate(({ ratio, extraRows }) => {
      document.documentElement.style.setProperty('--tlp-width', `${ratio * 100}vw`);
      window.fixturePublish.setExtraRows(extraRows);
      document.querySelector('#fixture-preview-scroll').scrollTop = 97;
      document.querySelector('#fixture-editor-scroll').scrollTop = 61;
    }, { ratio, extraRows });
    return { context, page, requests, errors };
  } catch (error) {
    await context.close();
    throw error;
  }
}

async function readLayout(page) {
  return page.evaluate(() => {
    const find = (selector) => document.querySelector(selector);
    const rect = (selector) => find(selector).getBoundingClientRect().toJSON();
    const style = (selector) => getComputedStyle(find(selector));
    const body = find('.layer_body');
    const sourceStyle = style('.content-aside');
    const contentLeft = body.getBoundingClientRect().left + body.clientLeft;
    return {
      overlay: rect('.ReactModal__Overlay'), dialog: rect('[role="dialog"].editor_layer'),
      inner: rect('.inner_editor_layer'), form: rect('#publish-form'), fieldset: rect('#publish-form > fieldset'),
      head: rect('.layer_head'), body: rect('.layer_body'), foot: rect('.layer_foot'),
      panel: rect('#tlp-panel'), editor: rect('#editorContainer'),
      overlayZ: Number(style('.ReactModal__Overlay').zIndex), panelZ: Number(style('#tlp-panel').zIndex),
      overlayPosition: style('.ReactModal__Overlay').position,
      bodyOverflow: [getComputedStyle(body).overflowX, getComputedStyle(body).overflowY],
      bodyWidth: body.clientWidth, bodyScrollWidth: body.scrollWidth,
      bodyHeight: body.clientHeight, bodyScrollHeight: body.scrollHeight,
      sourceVisibility: sourceStyle.visibility, sourcePointerEvents: sourceStyle.pointerEvents,
      contentLeft, contentRight: contentLeft + body.clientWidth,
      // Catch clipped overflow too, not merely a hidden horizontal scrollbar.
      contents: [...body.querySelectorAll('.publish_editor, .tit_publish, .info_editor, dt, dd, input, select, .box_thumb, .inner_box')].map((element) => ({
        name: element.id || element.className || element.tagName,
        ...element.getBoundingClientRect().toJSON(),
      })),
      buttons: [...find('.layer_foot').querySelectorAll('button')].map((element) => {
        const bounds = element.getBoundingClientRect();
        const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
        return { name: element.textContent.trim(), ...bounds.toJSON(), hit: hit === element || element.contains(hit) };
      }),
    };
  });
}

async function backgroundState(page) {
  return page.evaluate(() => {
    const editor = document.querySelector('#fixture-editor-scroll');
    const preview = document.querySelector('#fixture-preview-scroll');
    return {
      window: [scrollX, scrollY],
      document: [document.scrollingElement.scrollLeft, document.scrollingElement.scrollTop],
      body: [document.body.scrollLeft, document.body.scrollTop],
      editor: [editor.scrollLeft, editor.scrollTop],
      preview: [preview.scrollLeft, preview.scrollTop],
      editorBounds: document.querySelector('#editorContainer').getBoundingClientRect().toJSON(),
      previewBounds: document.querySelector('#tlp-panel').getBoundingClientRect().toJSON(),
    };
  });
}

function assertLayout(layout, width, height, ratio) {
  const leftWidth = width * (1 - ratio);
  const pane = { left: 0, right: leftWidth, top: 0, bottom: height };
  near(layout.panel.left, leftWidth, 'preview starts at divider');
  near(layout.panel.width, width * ratio, 'preview uses requested ratio');
  near(layout.editor.right, leftWidth, 'editor ends at divider');
  near(layout.overlay.left, 0, 'overlay left');
  near(layout.overlay.top, 0, 'overlay top');
  near(layout.overlay.width, leftWidth, 'overlay is confined to editor pane');
  near(layout.overlay.height, height, 'overlay fills viewport height');
  assert.equal(layout.overlayPosition, 'fixed');
  assert.ok(layout.overlayZ > layout.panelZ, 'native modal is above preview stacking context');
  inside(layout.dialog, pane, 'dialog');
  near(layout.dialog.left, 12, 'overlay left padding');
  near(layout.dialog.top, 12, 'overlay top padding');
  near(layout.dialog.right, leftWidth - 12, 'overlay right padding');
  near(layout.dialog.bottom, height - 12, 'overlay bottom padding');
  for (const key of ['inner', 'form', 'fieldset', 'head', 'body', 'foot']) inside(layout[key], layout.dialog, key);
  assert.ok(layout.body.top >= layout.head.bottom - 1, 'header is outside the scroller');
  assert.ok(layout.body.bottom <= layout.foot.top + 1, 'footer is outside the scroller');
  assert.ok(layout.bodyHeight > 24, 'body retains a usable visible scrollport');
  assert.ok(layout.bodyScrollHeight > layout.bodyHeight + 100, 'optional native rows force genuine vertical overflow');
  assert.deepEqual(layout.bodyOverflow, ['hidden', 'auto']);
  assert.ok(layout.bodyScrollWidth <= layout.bodyWidth + 1, `no horizontal overflow: ${layout.bodyScrollWidth} > ${layout.bodyWidth}`);
  for (const element of layout.contents) {
    assert.ok(element.left >= layout.contentLeft - 1 && element.right <= layout.contentRight + 1, `${element.name} fits horizontally inside body scrollport`);
  }
  assert.equal(layout.sourceVisibility, 'hidden', 'native source footer must be hidden while publishing');
  assert.equal(layout.sourcePointerEvents, 'none', 'hidden source controls cannot intercept clicks');
  assert.equal(layout.buttons.length, 2);
  for (const button of layout.buttons) {
    inside(button, layout.foot, `${button.name} footer button`);
    assert.ok(button.width >= 40 && button.height >= 32, `${button.name} has a usable hit area`);
    assert.equal(button.hit, true, `${button.name} center is the real hit target`);
  }
}

async function assertRealBodyScroll(page, initialLayout) {
  const body = page.locator('.layer_body');
  const before = await backgroundState(page);
  assert.deepEqual(before.preview, [0, 97], 'preview is independently scrollable and starts away from zero');
  assert.deepEqual(before.editor, [0, 61], 'editor is independently scrollable and starts away from zero');
  await body.evaluate((element) => { element.scrollTop = 123; });
  assert.ok(await body.evaluate((element) => element.scrollTop) > 0, 'programmatic body scrolling works');
  assert.deepEqual(await backgroundState(page), before, 'programmatic scrolling does not move document, editor or preview');
  await body.evaluate((element) => { element.scrollTop = 0; });
  const bounds = await body.boundingBox();
  // Real wheel input, not a dispatched DOM event or an accessibility/tabindex shim.
  // The left edge avoids the native select/date controls in the value column.
  await page.mouse.move(bounds.x + 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 360);
  await page.waitForFunction(() => document.querySelector('.layer_body').scrollTop > 0, undefined, { timeout: 3_000 });
  await settle(page);
  assert.deepEqual(await backgroundState(page), before, 'wheel scrolling does not move document, editor or preview');
  await body.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  const atBottom = await body.evaluate((element) => ({ top: element.scrollTop, max: element.scrollHeight - element.clientHeight }));
  near(atBottom.top, atBottom.max, 'body reaches its last form rows');
  const after = await readLayout(page);
  for (const edge of ['left', 'right', 'top', 'bottom']) near(after.foot[edge], initialLayout.foot[edge], `footer stays fixed after body scrolling (${edge})`);
  for (const button of after.buttons) assert.equal(button.hit, true, `${button.name} remains hit-testable at scroll end`);
  assert.deepEqual(await backgroundState(page), before, 'scrolling to the end leaves the background untouched');
}

async function assertNativeRestored(page, width, height) {
  // Leave the modal mounted and change ONLY the active class. This checks CSS
  // scoping, not a fixture helper replacing native geometry with another layout.
  await page.evaluate(() => document.documentElement.classList.remove('tlp-active'));
  const native = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect().toJSON();
    const css = (selector) => getComputedStyle(document.querySelector(selector));
    const firstRows = [...document.querySelectorAll('.publish_editor > .info_editor')].slice(0, 2);
    return {
      overlay: rect('.ReactModal__Overlay'), dialog: rect('.editor_layer'), inner: rect('.inner_editor_layer'),
      dialogPosition: css('.editor_layer').position, minWidth: css('.editor_layer').minWidth,
      overlayZ: css('.ReactModal__Overlay').zIndex, dialogZ: css('.editor_layer').zIndex,
      padding: [css('.inner_editor_layer').paddingTop, css('.inner_editor_layer').paddingBottom],
      rowMargins: firstRows.map((row) => getComputedStyle(row).marginRight),
      dtFloat: css('.info_editor > dt').float, dtWidth: css('.info_editor > dt').width,
      thumbPosition: css('.box_thumb').position, thumb: rect('.box_thumb'),
      cancel: rect('.btn_cancel'), publish: rect('.btn_publish'),
      fieldsetDisplay: css('#publish-form > fieldset').display,
      sourceVisibility: css('.content-aside').visibility,
    };
  });
  near(native.overlay.left, 0, 'native overlay left');
  near(native.overlay.top, 0, 'native overlay top');
  near(native.overlay.width, width, 'native overlay spans full viewport');
  near(native.overlay.height, height, 'native overlay spans full height');
  near(native.dialog.left, 0, 'native fullscreen dialog left');
  near(native.dialog.width, Math.max(944, width), 'native full-width / 944px minimum restored');
  near(native.dialog.bottom, height, 'native dialog is bottom anchored');
  assert.equal(native.dialogPosition, 'fixed');
  assert.equal(native.minWidth, '944px');
  assert.equal(native.overlayZ, '1');
  assert.equal(native.dialogZ, '110');
  near(native.inner.width, 860, 'native inner width restored');
  assert.deepEqual(native.padding, ['35px', '42px']);
  assert.deepEqual(native.rowMargins, ['232px', '232px']);
  assert.equal(native.dtFloat, 'left');
  assert.equal(native.dtWidth, '70px');
  assert.equal(native.thumbPosition, 'absolute');
  near(native.thumb.width, 170, 'native thumbnail width');
  near(native.thumb.height, 170, 'native thumbnail height');
  near(native.cancel.width, 88, 'native cancel button width');
  near(native.publish.width, 150, 'native publish button width');
  assert.notEqual(native.fieldsetDisplay, 'flex');
  assert.equal(native.sourceVisibility, 'visible');
}

test('native publishing stays usable in the split editor without app/auth/network', { timeout: 240_000 }, async (t) => {
  const [fixture, css] = await Promise.all([readFile(fixturePath, 'utf8'), readFile(cssPath, 'utf8')]);
  assert.match(css, /publish_editor/, 'Build dist/content.css from the project root before running this suite');
  const browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}),
  });
  try {
    for (const width of widths) for (const height of heights) for (const ratio of ratios) {
      await t.test(`${width}x${height}, preview ${ratio * 100}%`, async () => {
        const current = await createCase(browser, fixture, css, { width, height, ratio });
        const { page, context, requests, errors } = current;
        try {
          await page.locator('#publish-layer-btn').click();
          const layout = await readLayout(page);
          assertLayout(layout, width, height, ratio);
          await assertRealBodyScroll(page, layout);
          await page.locator('.layer_foot .btn_cancel').click();
          assert.equal(await page.locator('.ReactModalPortal > .ReactModal__Overlay').count(), 0, 'cancel unmounts native modal');
          assert.equal(await page.evaluate(() => window.fakePublishCount), 0, 'cancel never publishes');
          assert.equal(await page.evaluate(() => window.fakeCancelCount), 1);
          const restored = await page.locator('.content-aside').evaluate((element) => ({
            visibility: getComputedStyle(element).visibility, pointerEvents: getComputedStyle(element).pointerEvents,
          }));
          assert.equal(restored.visibility, 'visible', 'cancel restores source footer');
          assert.equal(restored.pointerEvents, 'auto', 'cancel restores source footer interaction');
          // Clicking the restored native Done control proves it is hit-testable.
          await page.locator('#publish-layer-btn').click();
          assert.equal(await page.locator('[role="dialog"].editor_layer').count(), 1);
          await assertNativeRestored(page, width, height);
          assert.deepEqual(requests, [], 'fixture must never attempt any network request');
          assert.deepEqual(errors, [], 'fixture has no script errors');
        } finally {
          await context.close();
        }
      });
    }
    await t.test('native fields and the preventDefault-only publish callback survive CSS injection', async () => {
      const { context, page, requests, errors } = await createCase(browser, fixture, css, {
        width: 1440, height: 600, ratio: .5, extraRows: 0,
      });
      try {
        await page.locator('#publish-layer-btn').click();
        const form = page.locator('#publish-form');
        assert.equal(await form.locator('.publish_editor > dl.info_editor.info_editor_type2').count(), 4);
        await form.locator('input[name="visibility"][value="private"]').check();
        await form.locator('select[name="comments"]').selectOption('deny');
        await form.locator('select[name="topic"]').selectOption('development');
        await form.locator('input[name="timing"][value="scheduled"]').check();
        await form.locator('input[name="publishDate"]').fill('2026-12-01T09:15');
        await form.locator('#urlPublish').fill('preserved-native-form');
        const expected = {
          visibility: 'private', comments: 'deny', topic: 'development',
          timing: 'scheduled', publishDate: '2026-12-01T09:15', slug: 'preserved-native-form',
        };
        const values = () => form.evaluate((element) => Object.fromEntries(new FormData(element)));
        assert.deepEqual(await values(), expected);
        const originalURL = page.url();
        await form.locator('.btn_publish').click();
        assert.equal(await page.evaluate(() => window.fakePublishCount), 1, 'one native submit reaches the stub exactly once');
        assert.deepEqual(await values(), expected, 'CSS and submit do not replace/reset form controls');
        assert.equal(page.url(), originalURL, 'preventDefault prevents navigation/post');
        assert.equal(await form.count(), 1, 'stub leaves the native form mounted');
        await form.locator('.btn_cancel').click();
        assert.equal(await page.evaluate(() => window.fakePublishCount), 1, 'cancel does not call the submit handler');
        await page.locator('#publish-layer-btn').click();
        await page.locator('.layer_foot .btn_publish').click();
        assert.equal(await page.evaluate(() => window.fakePublishCount), 2, 'remount does not duplicate submit listeners');
        assert.deepEqual(requests, []);
        assert.deepEqual(errors, []);
      } finally {
        await context.close();
      }
    });
  } finally {
    await browser.close();
  }
});
