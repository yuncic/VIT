import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright-core';

const extension = resolve('dist');
const chrome = process.env.CHROME_PATH ?? chromium.executablePath();
const intersects = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
const assertActiveToggle = (layout, width, height) => {
  assert.equal(layout.togglePosition, 'fixed');
  assert.equal(layout.toggle.top, 8);
  assert.equal(layout.toggle.left, 16);
  assert.equal(layout.toggle.height, 32);
  assert.ok(layout.toggle.left >= 0 && layout.toggle.top >= 0);
  assert.ok(layout.toggle.right <= Math.min(width, layout.editorRight));
  assert.ok(layout.toggle.bottom <= height);
  assert.equal(intersects(layout.toggle, layout.category), false, 'active toggle must not overlap category');
  assert.equal(intersects(layout.toggle, layout.activeToolbar), false, 'active toggle must not overlap native toolbar');
};

// 실제 티스토리 계정 없이 모드 전환과 CodeMirror 연결을 브라우저 경계에서 확인한다.
test('기본 모드에서 분할 미리보기를 켜고 원문을 갱신한 뒤 끈다', async () => {
  const profile = await mkdtemp(resolve(tmpdir(), 'tlp-chrome-'));
  let context;
  try {
    context = await chromium.launchPersistentContext(profile, {
      executablePath: chrome,
      headless: true,
      ignoreDefaultArgs: ['--disable-extensions'],
      args: [
        '--disable-extensions-except=' + extension,
        '--load-extension=' + extension,
      ],
    });
    const page = await context.newPage();
    const fixture = await readFile(new URL('./fixtures/editor.html', import.meta.url), 'utf8');
    await page.route('https://draft.tistory.com/manage/newpost/', (route) => route.fulfill({
      contentType: 'text/html',
      body: fixture,
    }));
    const imageBytes = await readFile(resolve('public/icons/icon-128.png'));
    await page.route('https://draft.tistory.com/fixture-image.png*', (route) => route.fulfill({ contentType: 'image/png', body: imageBytes }));
    await page.route((url) => url.origin === 'https://draft.tistory.com' && (url.pathname === '/' || /^\/skin(?:\/|$)/.test(url.pathname)), (route) => route.fulfill({
      contentType: 'text/html', body: '<!doctype html><html><head></head><body></body></html>',
    }));
    await page.goto('https://draft.tistory.com/manage/newpost/');
    const toggle = page.getByRole('button', { name: 'VIT 켜기' });
    await toggle.waitFor({ timeout: 5000 });
    assert.equal(await toggle.locator('.tlp-toggle-brand').textContent(), 'VIT');
    assert.equal(await toggle.locator('xpath=..').evaluate((element) => element.tagName), 'BODY');
    const originalViewport = page.viewportSize();
    const checkOffToggle = async (width, height) => {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(() => {
        const button = document.querySelector('#tlp-toggle').getBoundingClientRect();
        const category = document.querySelector('.btn-category').getBoundingClientRect();
        return Math.abs(button.left - category.left) < 1 && Math.abs(category.top - button.bottom - 8) < 1;
      });
      const result = await toggle.evaluate((element) => ({
        toggle: element.getBoundingClientRect().toJSON(),
        category: document.querySelector('.btn-category').getBoundingClientRect().toJSON(),
        categoryLayer: document.querySelector('#fixture-category-layer').getBoundingClientRect().toJSON(),
        position: getComputedStyle(element).position,
      }));
      assert.equal(result.position, 'absolute');
      assert.equal(result.toggle.left, result.category.left);
      assert.equal(result.toggle.bottom, result.category.top - 8);
      assert.equal(intersects(result.toggle, result.category), false, 'off toggle must not overlap category');
      assert.equal(intersects(result.toggle, result.categoryLayer), false, 'off toggle must not overlap category layer');
      assert.ok(result.toggle.left >= 0 && result.toggle.top >= 0);
      assert.ok(result.toggle.right <= width && result.toggle.bottom <= height);
    };
    for (const width of [640, 800, 1000, 1200, 1920]) await checkOffToggle(width, 800);
    await page.locator('#fixture-category-toggle').click();
    await page.waitForFunction(() => !document.querySelector('#fixture-category-layer').hidden);
    await checkOffToggle(1920, 800);
    const beforeScroll = await page.evaluate(() => ({
      toggle: document.querySelector('#tlp-toggle').getBoundingClientRect().toJSON(),
      category: document.querySelector('.btn-category').getBoundingClientRect().toJSON(),
    }));
    await page.evaluate(() => window.scrollTo(0, 120));
    await page.waitForFunction(() => window.scrollY === 120);
    const afterScroll = await page.evaluate(() => ({
      toggle: document.querySelector('#tlp-toggle').getBoundingClientRect().toJSON(),
      category: document.querySelector('.btn-category').getBoundingClientRect().toJSON(),
    }));
    assert.equal(afterScroll.toggle.top - afterScroll.category.top, beforeScroll.toggle.top - beforeScroll.category.top);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.setViewportSize(originalViewport);
    const offColor = await toggle.locator('.tlp-toggle-track').evaluate((element) => getComputedStyle(element).backgroundColor);
    await toggle.click();
    const preview = page.frameLocator('#tlp-panel iframe');
    await preview.locator('#tlp-content h1').getByText('안녕').waitFor();
    assert.equal(await page.locator('#markdown-editor-container').isVisible(), true);
    assert.equal(await page.locator('#tlp-toggle').isVisible(), true);
    const activeToggle = page.getByRole('button', { name: 'VIT 끄기' });
    assert.equal(await activeToggle.getAttribute('aria-pressed'), 'true');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#tlp-toggle .tlp-toggle-track')).backgroundColor === 'rgb(239, 105, 34)');
    const onColor = await activeToggle.locator('.tlp-toggle-track').evaluate((element) => getComputedStyle(element).backgroundColor);
    assert.notEqual(offColor, onColor);
    const layout = await page.evaluate(() => {
      const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
      return {
        viewport: [innerWidth, innerHeight],
        panel: rect('#tlp-panel').toJSON(),
        footer: rect('.content-aside').toJSON(),
        title: rect('.post-title').top,
        titleHeight: rect('#post-title-inp').height,
        tags: rect('.editor_tag').top,
        toolbar: rect('#markdown-editor-container .mce-top-part').top,
        toolbarLeft: rect('#markdown-editor-container .mce-top-part').left,
        editor: rect('.mce-edit-area').top,
        inputHeight: rect('#markdown-editor-container .CodeMirror').height,
        toggle: rect('#tlp-toggle').toJSON(),
        activeToolbar: rect('#markdown-editor-container .mce-top-part').toJSON(),
        category: rect('.btn-category').toJSON(),
        editorRight: rect('#editorContainer').right,
        togglePosition: getComputedStyle(document.querySelector('#tlp-toggle')).position,
      };
    });
    assert.equal(layout.panel.x, layout.viewport[0] / 2);
    assert.equal(layout.panel.y, 0);
    assert.equal(layout.panel.height, layout.viewport[1]);
    assert.equal(layout.footer.width, layout.viewport[0] / 2);
    assert.ok(layout.title < layout.tags && layout.tags < layout.toolbar && layout.toolbar < layout.editor);
    assert.ok(layout.titleHeight >= 58);
    assert.ok(layout.title >= 80);
    assert.ok(layout.toolbarLeft >= 0 && layout.inputHeight > 100);
    assertActiveToggle(layout, layout.viewport[0], layout.viewport[1]);
    assert.equal(await activeToggle.locator('xpath=..').evaluate((element) => element.tagName), 'BODY');
    assert.equal(onColor, 'rgb(239, 105, 34)');
    assert.equal(await page.locator('#tlp-exit').isVisible(), true);

    const checkResponsiveLayout = async (width, height, ratio) => {
      await page.setViewportSize({ width, height });
      await page.waitForFunction(() => Math.abs(
        document.querySelector('#editorContainer').getBoundingClientRect().bottom -
        document.querySelector('.content-aside').getBoundingClientRect().top
      ) < 1);
      const result = await page.evaluate(() => {
        const panel = document.querySelector('#tlp-panel').getBoundingClientRect();
        const editor = document.querySelector('#editorContainer').getBoundingClientRect();
        const footer = document.querySelector('.content-aside').getBoundingClientRect();
        return {
          ratio: panel.width / innerWidth, editorRight: editor.right, panelLeft: panel.left,
          footerRight: footer.right,
          toggle: document.querySelector('#tlp-toggle').getBoundingClientRect().toJSON(),
          togglePosition: getComputedStyle(document.querySelector('#tlp-toggle')).position,
          category: document.querySelector('.btn-category').getBoundingClientRect().toJSON(),
          activeToolbar: document.querySelector('#markdown-editor-container .mce-top-part').getBoundingClientRect().toJSON(),
          buttons: ['.content-aside .action', '#publish-layer-btn', '#tlp-exit'].map((selector) => {
            const element = document.querySelector(selector), r = element.getBoundingClientRect();
            const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
            return { left: r.left, right: r.right, bottom: r.bottom, clickable: hit === element || element.contains(hit) };
          }),
        };
      });
      assertActiveToggle(result, width, height);
      assert.ok(Math.abs(result.ratio - ratio) < .002);
      assert.ok(Math.abs(result.editorRight - result.panelLeft) < 1);
      assert.ok(result.footerRight <= result.panelLeft + 1);
      for (const button of result.buttons) {
        assert.ok(button.left >= 0 && button.right <= result.panelLeft + 1 && button.bottom <= height);
        assert.equal(button.clickable, true);
      }
    };
    for (const width of [1920, 1440, 1200, 1000, 800, 640]) await checkResponsiveLayout(width, 800, .5);
    await page.setViewportSize({ width: layout.viewport[0], height: layout.viewport[1] });

    const divider = await page.locator('.tlp-resizer').boundingBox();
    await page.mouse.move(divider.x + divider.width / 2, divider.y + 100);
    await page.mouse.down();
    await page.mouse.move(divider.x + divider.width / 2 + 80, divider.y + 100);
    await page.mouse.up();
    const resizedPanel = await page.locator('#tlp-panel').boundingBox();
    const resizedFooter = await page.locator('.content-aside').boundingBox();
    assert.ok(resizedPanel.x > layout.panel.x + 50);
    assert.equal(resizedPanel.x, resizedFooter.width);
    const resizedRatio = resizedPanel.width / layout.viewport[0];
    for (const width of [1600, 1200, 960, 800, 640]) await checkResponsiveLayout(width, 800, resizedRatio);
    await page.setViewportSize({ width: layout.viewport[0], height: layout.viewport[1] });
    await page.locator('.tlp-resizer').press('Home');
    await checkResponsiveLayout(layout.viewport[0], layout.viewport[1], .5);

    await page.evaluate(() => window.fakeSet('1. 첫째\n2. 둘째'));
    await preview.locator('#tlp-content ol li').getByText('둘째').waitFor();

    // The Markdown quote style must survive CSS loaded from a blog skin afterwards.
    await page.evaluate(() => window.fakeSet('> 기본 인용문\n>\n> **두 번째 문단**\n>\n> > 중첩 인용문'));
    const quote = preview.locator('#tlp-content > blockquote');
    await quote.locator('strong').getByText('두 번째 문단').waitFor();
    const quoteStyles = async () => quote.evaluate((element) => {
      const style = getComputedStyle(element);
      const inner = getComputedStyle(element.querySelector('blockquote'));
      return {
        border: style.borderLeftWidth,
        borderStyle: style.borderLeftStyle,
        color: style.borderLeftColor,
        background: style.backgroundImage,
        align: style.textAlign,
        before: getComputedStyle(element, '::before').content,
        after: getComputedStyle(element, '::after').content,
        nestedBorder: inner.borderLeftWidth,
      };
    });
    const expectedQuoteStyles = {
      border: '4px', borderStyle: 'solid', color: 'rgb(209, 213, 219)',
      background: 'none', align: 'left', before: 'none', after: 'none', nestedBorder: '4px',
    };
    assert.deepEqual(await quoteStyles(), expectedQuoteStyles);
    await quote.evaluate((element) => {
      const skin = element.ownerDocument.createElement('style');
      skin.textContent = '.contents_style blockquote{border:0!important;background:linear-gradient(red,red)!important;text-align:center!important;font-style:italic!important}' +
        '.contents_style blockquote::before,.contents_style blockquote::after{content:"quotation decoration"!important;display:block!important}';
      element.ownerDocument.head.append(skin);
    });
    assert.deepEqual(await quoteStyles(), expectedQuoteStyles);

    // Native macro expansion must use Tistory's scratch conversion event and
    // must never replace the user's CodeMirror source.
    const fixtureUrl = 'https://draft.tistory.com/fixture-image.png?keep=1&q=2';
    const nativeMacros = [
      '[##_Image|kage@KEY/FILENAME|alignCenter|width="100%"|_##]',
      '[##_Image|kage@KEY/FILENAME|CDM|1.3|{"originWidth":640,"originHeight":480,"style":"alignCenter"}_##]',
    ];
    const waitForLoadedImage = async (expectedUrl, expectedAlt) => {
      if (expectedAlt !== undefined) await preview.getByAltText(expectedAlt, { exact: true }).waitFor();
      const image = preview.locator('#tlp-content img');
      await image.waitFor();
      await image.evaluate((element) => element.decode());
      assert.equal(await image.count(), 1);
      assert.equal(await image.getAttribute('src'), expectedUrl);
      assert.equal(await image.evaluate((element) => element.complete && element.naturalWidth > 0), true);
      return image;
    };
    for (const macro of nativeMacros) {
      await page.evaluate((source) => window.fakeSet(source), macro);
      await page.waitForFunction((source) => window.nativeImageConversions.includes(source), macro);
      const image = await waitForLoadedImage(fixtureUrl, 'native image');
      assert.equal(await image.getAttribute('alt'), 'native image');
      assert.equal(await preview.locator('.vit-image-caption').textContent(), '티스토리 이미지');
      assert.equal(await page.evaluate(() => window.fakeGet()), macro);
      assert.equal(await page.evaluate((source) => window.nativeImageConversions.includes(source), macro), true);
      assert.doesNotMatch(await preview.locator('#tlp-content').textContent(), /\[##_|kage@/);
    }
    // A literal HTML-looking native caption must stay text, not become markup.
    await page.evaluate(() => {
      const native = window.tinymce.editors[0];
      const originalFire = native.fire;
      native.fire = function(name, event) {
        const converted = originalFire.call(this, name, event);
        return { ...converted, content: converted.content.replace('<figcaption>티스토리 이미지</figcaption>', '<figcaption>티스토리 이미지 &lt;img src=x onerror=alert(1)&gt; &amp; 설명</figcaption>') };
      };
    });
    const captionMacro = '[##_Image|kage@CAPTION/FILENAME|CDM|1.3|{"caption":"literal HTML"}_##]';
    await page.evaluate((source) => window.fakeSet(source), captionMacro);
    await preview.getByText('티스토리 이미지 <img src=x onerror=alert(1)> & 설명', { exact: true }).waitFor();
    await waitForLoadedImage(fixtureUrl, 'native image');
    const caption = preview.locator('.vit-image-caption');
    assert.equal(await caption.textContent(), '티스토리 이미지 <img src=x onerror=alert(1)> & 설명');
    assert.equal(await caption.locator('img').count(), 0);
    assert.match(await caption.innerHTML(), /&lt;img src=x onerror=alert\(1\)&gt; &amp; 설명/);
    assert.equal(await page.evaluate(() => window.fakeGet()), captionMacro);

    const inlineImage = '<img src="https://draft.tistory.com/fixture-image.png?keep=1&amp;q=2" alt="HTML &lt;image&gt;" onerror="alert(1)" style="position:fixed">';
    await page.evaluate((source) => window.fakeSet(source), inlineImage);
    const htmlImage = await waitForLoadedImage(fixtureUrl, 'HTML <image>');
    assert.equal(await htmlImage.getAttribute('alt'), 'HTML <image>');
    assert.equal(await htmlImage.getAttribute('onerror'), null);
    assert.equal(await htmlImage.getAttribute('style'), null);
    assert.equal(await page.evaluate(() => window.fakeGet()), inlineImage);

    await page.evaluate((source) => window.fakeSet(source), fixtureUrl);
    await waitForLoadedImage(fixtureUrl, '');
    assert.equal(await page.evaluate(() => window.fakeGet()), fixtureUrl);

    const codeOnly = '\x60' + nativeMacros[0] + '\x60\n\n\x60<img src="' + fixtureUrl + '">\x60\n\n~~~text\n' + nativeMacros[1] + '\n' + fixtureUrl + '\n<img src="' + fixtureUrl + '">\n~~~';
    const conversionsBeforeCode = await page.evaluate(() => window.nativeImageConversions.length);
    await page.evaluate((source) => window.fakeSet(source), codeOnly);
    await preview.locator('#tlp-content pre code').waitFor();
    assert.equal(await preview.locator('#tlp-content img').count(), 0);
    assert.equal(await preview.locator('.vit-image-caption').count(), 0);
    assert.equal(await page.evaluate(() => window.nativeImageConversions.length), conversionsBeforeCode);
    assert.equal(await page.evaluate(() => window.fakeGet()), codeOnly);

    await activeToggle.click();
    await page.locator('#tlp-panel').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#tlp-exit').count(), 0);
    assert.equal(await page.locator('#kakao-editor-container').isVisible(), true);
    assert.equal(await page.locator('#tlp-toggle').isVisible(), true);
    for (const width of [640, 800, 1000, 1200, 1920]) await checkOffToggle(width, 800);
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('미리보기를 다시 켜면 이전 스킨 응답과 실패가 새 화면을 바꾸지 않는다', async () => {
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(5_000);
    const [fixture, bridge, content] = await Promise.all([
      readFile(new URL('./fixtures/editor.html', import.meta.url), 'utf8'),
      readFile(resolve('dist/bridge.js'), 'utf8'),
      readFile(resolve('dist/content.js'), 'utf8'),
    ]);
    await page.route('**/*', route => route.request().url() === 'https://draft.tistory.com/manage/newpost/'
      ? route.fulfill({ contentType: 'text/html', body: fixture }) : route.abort());
    await page.goto('https://draft.tistory.com/manage/newpost/');
    await page.addStyleTag({ path: resolve('dist/content.css') });
    // Load the production bundles into the fixture so fetch can deliberately
    // ignore abort, modeling work already queued before the preview closes.
    await page.evaluate(() => {
      window.skinRequests = [];
      window.fetch = (url, options) => new Promise((resolve, reject) => {
        window.skinRequests.push({ options, reject, resolve(css) {
          resolve({ ok: true, url: String(url), text: async () => '<style>' + css + '</style>' });
        } });
      });
    });
    await page.addScriptTag({ content: bridge });
    await page.addScriptTag({ content });
    const enable = page.getByRole('button', { name: 'VIT 켜기', exact: true });
    const disable = page.getByRole('button', { name: 'VIT 끄기', exact: true });
    const status = page.locator('.tlp-status');
    await enable.click();
    await page.waitForFunction(() => window.skinRequests.length === 1);
    await disable.click();
    assert.equal(await page.evaluate(() => window.skinRequests[0].options.signal.aborted), true);
    await enable.click();
    await page.waitForFunction(() => window.skinRequests.length === 2);
    await page.evaluate(() => {
      window.skinRequests[1].resolve('body { --vit-skin: second; }');
    });
    await status.getByText('블로그 스킨 CSS 적용', { exact: true }).waitFor();
    await page.evaluate(() => window.skinRequests[0].resolve('body { --vit-skin: stale; }'));
    const skinValue = () => page.frameLocator('#tlp-panel iframe').locator('body')
      .evaluate(body => getComputedStyle(body).getPropertyValue('--vit-skin').trim());
    assert.equal(await skinValue(), 'second');
    await disable.click();
    await enable.click();
    await page.waitForFunction(() => window.skinRequests.length === 3);
    await page.evaluate(() => window.skinRequests[2].reject(new Error('fixture network failure')));
    await status.getByText('스킨 CSS를 불러오지 못해 기본 스타일로 표시 중', { exact: true }).waitFor();
    await disable.click();
    await enable.click();
    await page.waitForFunction(() => window.skinRequests.length === 4);
    await disable.click();
    await enable.click();
    await page.waitForFunction(() => window.skinRequests.length === 5);
    await page.evaluate(() => {
      window.skinRequests[3].reject(new Error('late old failure'));
      window.skinRequests[4].resolve('body { --vit-skin: latest; }');
    });
    await status.getByText('블로그 스킨 CSS 적용', { exact: true }).waitFor();
    assert.equal(await skinValue(), 'latest');
  } finally {
    await browser.close();
  }
});
