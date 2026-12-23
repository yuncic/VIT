import assert from 'node:assert/strict';
import test from 'node:test';
import { loadPreviewSkinStyles } from '../.test-output/preview-skin.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const preview = () => {
  const nodes = [];
  return { nodes, doc: { createElement: tag => ({ tag }), head: { append: node => nodes.push(node) } },
    status: { textContent: '블로그 스킨 CSS 불러오는 중' } };
};

function setup(t) {
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, options) => {
    const result = deferred();
    // Intentionally ignore abort: queued work must still be harmless after teardown.
    requests.push({ ...result, url, options });
    return result.promise;
  });
  const original = Object.getOwnPropertyDescriptor(globalThis, 'DOMParser');
  Object.defineProperty(globalThis, 'DOMParser', { configurable: true, value: class {
    parseFromString(css) {
      return { querySelectorAll: selector => selector === 'style' ? [{ textContent: css }] : [
        { getAttribute: () => '/skin/style.css' },
        { getAttribute: () => 'http://insecure.test/style.css' },
      ] };
    }
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'DOMParser', original);
    else delete globalThis.DOMParser;
  });
  const respond = (index, css) => requests[index].resolve({ ok: true,
    url: 'https://blog.test/', text: async () => css });
  return { requests, respond };
}

test('the current preview receives HTTPS styles and its success status', async t => {
  const h = setup(t), current = preview();
  const stop = loadPreviewSkinStyles(current.doc, current.status, 'https://blog.test/');
  assert.equal(h.requests[0].url, 'https://blog.test/');
  assert.equal(h.requests[0].options.credentials, 'omit');
  h.respond(0, 'current CSS');
  await tick();
  assert.deepEqual(current.nodes, [
    { tag: 'link', rel: 'stylesheet', href: 'https://blog.test/skin/style.css' },
    { tag: 'style', textContent: 'current CSS' },
  ]);
  assert.equal(current.status.textContent, '블로그 스킨 CSS 적용');
  stop();
});

test('a late old response cannot change either preview after reactivation', async t => {
  const h = setup(t), old = preview(), current = preview();
  const stopOld = loadPreviewSkinStyles(old.doc, old.status, 'https://blog.test/');
  stopOld();
  assert.equal(h.requests[0].options.signal.aborted, true);
  const stopCurrent = loadPreviewSkinStyles(current.doc, current.status, 'https://blog.test/');
  h.respond(1, 'current CSS');
  await tick();
  h.respond(0, 'old CSS');
  await tick();
  assert.deepEqual(old.nodes, []);
  assert.equal(old.status.textContent, '블로그 스킨 CSS 불러오는 중');
  assert.equal(current.nodes.length, 2);
  assert.equal(current.nodes[1].textContent, 'current CSS');
  assert.equal(current.status.textContent, '블로그 스킨 CSS 적용');
  stopCurrent();
});

test('teardown during response-body reading ignores the late body', async t => {
  const h = setup(t), current = preview(), body = deferred();
  const stop = loadPreviewSkinStyles(current.doc, current.status, 'https://blog.test/');
  h.requests[0].resolve({ ok: true, text: () => body.promise });
  await tick();
  stop();
  body.resolve('late CSS');
  await tick();
  assert.deepEqual(current.nodes, []);
  assert.equal(current.status.textContent, '블로그 스킨 CSS 불러오는 중');
});

test('a late failure from a stopped preview does not replace either status', async t => {
  const h = setup(t), old = preview(), current = preview();
  const stop = loadPreviewSkinStyles(old.doc, old.status, 'https://blog.test/');
  stop();
  const stopCurrent = loadPreviewSkinStyles(current.doc, current.status, 'https://blog.test/');
  h.requests[0].reject(new Error('late failure'));
  await tick();
  assert.equal(old.status.textContent, '블로그 스킨 CSS 불러오는 중');
  assert.equal(current.status.textContent, '블로그 스킨 CSS 불러오는 중');
  h.respond(1, 'current CSS');
  await tick();
  assert.equal(current.status.textContent, '블로그 스킨 CSS 적용');
  stopCurrent();
});

for (const failure of ['network', 'HTTP']) test(`current ${failure} failure shows the fallback status`, async t => {
  const h = setup(t), current = preview();
  const stop = loadPreviewSkinStyles(current.doc, current.status, 'https://blog.test/');
  if (failure === 'network') h.requests[0].reject(new Error('offline'));
  else h.requests[0].resolve({ ok: false });
  await tick();
  assert.deepEqual(current.nodes, []);
  assert.equal(current.status.textContent, '스킨 CSS를 불러오지 못해 기본 스타일로 표시 중');
  stop();
});
