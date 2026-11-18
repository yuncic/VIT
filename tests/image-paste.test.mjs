import test from 'node:test';
import assert from 'node:assert/strict';
import { createImagePasteController } from '../.test-output/image-paste.mjs';

const file = (name = 'photo.png', type = 'image/png', size = 3) => new File([new Uint8Array(size)], name, { type });
const response = (id = 'one') => ({ key: 'KEY/' + id, filename: id + '.png', url: 'https://cdn.example/' + id + '.png?token=abc&size=1' });
const macro = (id = 'one') => '[##_Image|kage@KEY/' + id + '/' + id + '.png|alignCenter|width="100%"|_##]';
const tick = () => new Promise((resolve) => setImmediate(resolve));

// UTF-16 offsets and non-inclusive range endpoints model the relevant CM5 marks.
class TrackedEditor {
  constructor(text = '', from = 0, to = from) {
    this.text = text; this.selection = [from, to]; this.marks = [];
    this.edits = []; this.generations = []; this.operations = 0;
  }
  getValue() { return this.text; }
  posFromIndex(n) {
    n = Math.min(this.text.length, Math.max(0, n));
    const before = this.text.slice(0, n).split('\n');
    return { line: before.length - 1, ch: before.at(-1).length };
  }
  indexFromPos(p) {
    const lines = this.text.split('\n');
    return lines.slice(0, p.line).reduce((n, l) => n + l.length + 1, 0) + p.ch;
  }
  getCursor(which) { return this.posFromIndex(this.selection[which === 'from' ? 0 : 1]); }
  getRange(from, to) { return this.text.slice(this.indexFromPos(from), this.indexFromPos(to)); }
  operation(fn) { this.operations++; fn(); }
  changeGeneration(close) { this.generations.push(close); return this.generations.length; }
  setBookmark(pos, options = {}) { return this.createMark(this.indexFromPos(pos), null, options); }
  markText(from, to, options = {}) { return this.createMark(this.indexFromPos(from), this.indexFromPos(to), options); }
  createMark(start, end, options) {
    const mark = { start, end, options, cleared: false };
    this.marks.push(mark);
    return {
      find: () => mark.cleared ? undefined : mark.end === null ? this.posFromIndex(mark.start) :
        { from: this.posFromIndex(mark.start), to: this.posFromIndex(mark.end) },
      clear: () => { mark.cleared = true; },
    };
  }
  replaceRange(text, from, to, origin) {
    const a = this.indexFromPos(from), b = this.indexFromPos(to);
    this.edits.push({ text, from: a, to: b, origin });
    const delta = text.length - (b - a);
    const map = (p, right) => p < a ? p : p > b ? p + delta :
      p === a && a === b ? p + (right ? text.length : 0) : a + (right ? text.length : 0);
    for (const mark of this.marks) {
      if (mark.cleared) continue;
      if (mark.end === null) { mark.start = map(mark.start, !!mark.options.insertLeft); continue; }
      if (b > a && a <= mark.start && b >= mark.end) { mark.cleared = true; continue; }
      const start = map(mark.start, !mark.options.inclusiveLeft);
      const end = map(mark.end, !!mark.options.inclusiveRight);
      mark.start = start; mark.end = end;
      if (start >= end && mark.options.clearWhenEmpty) mark.cleared = true;
    }
    this.selection = this.selection.map((p) => map(p, true));
    this.text = this.text.slice(0, a) + text + this.text.slice(b);
  }
  userEdit(a, b, text) { this.replaceRange(text, this.posFromIndex(a), this.posFromIndex(b), 'user'); }
  get liveMarks() { return this.marks.filter((m) => !m.cleared).length; }
}
function setup(cm = new TrackedEditor(), overrides = {}) {
  const calls = [], native = [], states = [], errors = [], uploaded = [], events = [];
  let current = cm;
  const settings = {
    upload_handler(f, success, error) { calls.push({ file: f, success, error }); events.push('hook'); },
    upload_callback({ status }) { native.push(status); events.push(status); },
    ...overrides.settings,
  };
  const controller = createImagePasteController({
    getEditor: () => current, getUploadSettings: () => settings,
    onUploadState: (n) => states.push(n), onError: (s) => errors.push(s),
    onUploaded: (m, u) => { uploaded.push({ macro: m, url: u }); events.push('uploaded'); },
    onChange: () => events.push('change'), timeoutMs: 40,
    ...overrides.options,
  });
  return { controller, cm, settings, calls, native, states, errors, uploaded, events,
    switchEditor: (editor) => { current = editor; } };
}

test('native undefined return succeeds only through callback; durable macro and query preserved', async () => {
  const h = setup();
  assert.equal(h.controller.enqueue([file()], h.cm), true);
  assert.equal(h.cm.text, '');
  assert.deepEqual(h.events, ['start', 'hook']);
  h.calls[0].success(response());
  await h.controller.whenIdle();
  assert.equal(h.cm.text, macro());
  assert.deepEqual(h.uploaded, [{ macro: macro(), url: response().url }]);
  assert.ok(h.events.indexOf('uploaded') < h.events.indexOf('change'));
  assert.deepEqual(h.native, ['start', 'end']);
  assert.deepEqual(h.states, [1, 0]);
  assert.equal(h.cm.liveMarks, 0);
  assert.equal(h.errors.length, 0);
});

test('multiple images upload sequentially in order and apply one localized undoable edit', async () => {
  const h = setup(new TrackedEditor('beforeSELECTafter', 6, 12));
  h.controller.enqueue([file('a.png'), file('b.png'), file('c.png')], h.cm);
  assert.equal(h.calls.length, 1);
  h.calls[0].success(response('a')); await tick();
  assert.equal(h.calls.length, 2); assert.equal(h.cm.edits.length, 0);
  h.calls[1].success(response('b')); await tick();
  h.calls[2].success(response('c')); await h.controller.whenIdle();
  assert.equal(h.cm.text, 'before\n\n' + [macro('a'), macro('b'), macro('c')].join('\n\n') + '\n\nafter');
  assert.equal(h.cm.edits.length, 1); assert.equal(h.cm.operations, 1);
  assert.deepEqual(h.cm.generations, [true, true]);
  assert.equal(h.cm.edits[0].origin, '+input');
  assert.deepEqual([h.cm.edits[0].from, h.cm.edits[0].to], [6, 12]);
  assert.deepEqual(h.states, [3, 2, 1, 0]);
  assert.deepEqual(h.native, ['start', 'end', 'start', 'end', 'start', 'end']);
});

test('partial failure retains successful order and remaining pending count', async () => {
  const h = setup(); h.controller.enqueue([file('a.png'), file('b.png'), file('c.png')], h.cm);
  h.calls[0].success(response('a')); await tick();
  h.calls[1].error(new Error('native')); await tick();
  h.calls[2].success(response('c')); await h.controller.whenIdle();
  assert.equal(h.cm.text, macro('a') + '\n\n' + macro('c'));
  assert.equal(h.errors.length, 1); assert.deepEqual(h.states, [3, 2, 1, 0]);
});

test('duplicate callbacks and a post-success throw balance once', async () => {
  const h = setup(undefined, { settings: { upload_handler(f, success, error) {
    success(response()); error('late'); success(response('late')); throw new Error('late throw');
  } } });
  h.controller.enqueue([file()], h.cm); await h.controller.whenIdle();
  assert.deepEqual(h.native, ['start', 'end']); assert.deepEqual(h.states, [1, 0]);
  assert.equal(h.uploaded.length, 1); assert.equal(h.errors.length, 0);
});

test('sync throw, callback error, rejected promise each settle without insertion', async (t) => {
  for (const mode of ['throw', 'error', 'rejection']) await t.test(mode, async () => {
    const h = setup(undefined, { settings: { upload_handler(f, success, error) {
      if (mode === 'throw') throw new Error('failure');
      if (mode === 'error') return error('failure');
      return Promise.reject(new Error('failure'));
    } } });
    h.controller.enqueue([file()], h.cm); await h.controller.whenIdle();
    assert.equal(h.cm.text, ''); assert.equal(h.errors.length, 1);
    assert.deepEqual(h.native, ['start', 'end']); assert.equal(h.states.at(-1), 0);
  });
});

test('watchdog times out once without retry; late callbacks cannot insert', async () => {
  const h = setup(undefined, { options: { timeoutMs: 8 } });
  h.controller.enqueue([file()], h.cm); await h.controller.whenIdle();
  h.calls[0].success(response()); h.calls[0].error('late'); await tick();
  assert.equal(h.calls.length, 1); assert.equal(h.cm.text, '');
  assert.equal(h.errors.length, 1); assert.match(h.errors[0], /시간이 초과.*자동으로 재시도하지/);
  assert.deepEqual(h.native, ['start', 'end']);
});

test('resolved return data is not mistaken for native callback success', async () => {
  const h = setup(undefined, { settings: { upload_handler: () => Promise.resolve(response()) }, options: { timeoutMs: 8 } });
  h.controller.enqueue([file()], h.cm); await h.controller.whenIdle();
  assert.equal(h.cm.text, ''); assert.match(h.errors[0], /시간이 초과/);
});

test('unsafe and malformed upload responses never become document content', async (t) => {
  const bad = [null, {}, [], { ...response(), key: '' }, { ...response(), key: 'x|evil' },
    { ...response(), key: 'x[##_Image' }, { ...response(), key: 'x\nline' },
    { ...response(), filename: '<img src=x>' }, { ...response(), filename: 'x"y.png' },
    { ...response(), filename: '%7Cbad.png' }, { ...response(), filename: 'x'.repeat(1025) },
    { ...response(), url: 'blob:https://example/id' }, { ...response(), url: 'data:image/png;base64,a' },
    { ...response(), url: 'javascript:alert(1)' }, { ...response(), url: '/relative.png' },
    { ...response(), url: 'https://cdn.example/a\nb' }, { ...response(), url: 'https://cdn.example/"x' },
    { ...response(), url: 'https://cdn.example/' + 'x'.repeat(8192) }];
  for (const [index, data] of bad.entries()) await t.test('response ' + index, async () => {
    const h = setup(); h.controller.enqueue([file()], h.cm); h.calls[0].success(data);
    await h.controller.whenIdle(); assert.equal(h.cm.text, ''); assert.equal(h.uploaded.length, 0);
    assert.equal(h.errors.length, 1); assert.deepEqual(h.native, ['start', 'end']);
  });
});

test('http URLs, nested native keys and Unicode filenames are accepted unchanged', async () => {
  const h = setup(); const data = { key: 'abc/def', filename: '사진.png', url: 'http://cdn.example/a.png?x=%20&y=2' };
  h.controller.enqueue([file()], h.cm); h.calls[0].success(data); await h.controller.whenIdle();
  assert.equal(h.uploaded[0].url, data.url); assert.ok(h.cm.text.includes('abc/def/사진.png'));
});

test('reject empty, excess, SVG, nonimage, and oversized batches before native hooks', async (t) => {
  const cases = [[], Array.from({ length: 11 }, () => file()), [file('x.svg', 'image/svg+xml')],
    [file('x.svg', 'image/png')], [file('x.txt', 'text/plain')], [file('x', '')],
    [file('large.png', 'image/png', 21 * 1024 * 1024)]];
  for (const [index, files] of cases.entries()) await t.test('batch ' + index, async () => {
    const h = setup(); assert.equal(h.controller.enqueue(files, h.cm), false); await h.controller.whenIdle();
    assert.equal(h.errors.length, 1); assert.equal(h.calls.length, 0); assert.equal(h.cm.liveMarks, 0);
  });
});

test('native byte size limit is inclusive and invalid limits fall back to 20 MiB', async () => {
  const h = setup(undefined, { settings: { max_size: 3 } });
  assert.equal(h.controller.enqueue([file('big.png', 'image/png', 4)], h.cm), false);
  assert.equal(h.controller.enqueue([file()], h.cm), true);
  h.calls[0].success(response()); await h.controller.whenIdle();
  const fallback = setup(undefined, { settings: { max_size: NaN } });
  assert.equal(fallback.controller.enqueue([file()], fallback.cm), true);
  fallback.calls[0].error('done'); await fallback.controller.whenIdle();
});

test('unavailable upload settings fail readably with no native work', async () => {
  const h = setup(undefined, { options: { getUploadSettings: () => null } });
  assert.equal(h.controller.enqueue([file()], h.cm), false);
  await h.controller.whenIdle(); assert.match(h.errors[0], /업로더에 연결하지/);
});

test('bookmark follows edits before the original insertion point, not the current caret', async () => {
  const h = setup(new TrackedEditor('leftRIGHT', 4));
  h.controller.enqueue([file()], h.cm);
  h.cm.userEdit(0, 0, 'new '); h.cm.selection = [0, 0];
  h.calls[0].success(response()); await h.controller.whenIdle();
  assert.equal(h.cm.text, 'new left\n\n' + macro() + '\n\nRIGHT');
  assert.deepEqual(h.cm.selection, [0, 0]); assert.equal(h.cm.edits.at(-1).from, 8);
});

test('selected text follows outside edits and does not overwrite added boundary text', async () => {
  const h = setup(new TrackedEditor('AselectedZ', 1, 9));
  h.controller.enqueue([file()], h.cm);
  h.cm.userEdit(1, 1, 'LEFT'); h.cm.userEdit(13, 13, 'RIGHT');
  h.cm.selection = [1, 1]; h.calls[0].success(response()); await h.controller.whenIdle();
  assert.equal(h.cm.text, 'ALEFT\n\n' + macro() + '\n\nRIGHTZ');
  assert.deepEqual(h.cm.selection, [1, 1]); assert.equal(h.cm.liveMarks, 0);
});

test('user edited or deleted original selection is never replaced', async (t) => {
  for (const mode of ['edit', 'delete', 'replace']) await t.test(mode, async () => {
    const h = setup(new TrackedEditor('AselectedZ', 1, 9));
    h.controller.enqueue([file()], h.cm);
    if (mode === 'edit') h.cm.userEdit(3, 4, 'CHANGED');
    else h.cm.userEdit(1, 9, mode === 'delete' ? '' : 'new text');
    const value = h.cm.text; h.calls[0].success(response()); await h.controller.whenIdle();
    assert.equal(h.cm.text, value); assert.equal(h.cm.edits.filter((e) => e.origin === '+input').length, 0);
    assert.equal(h.uploaded.length, 1); assert.equal(h.cm.liveMarks, 0);
  });
});

test('cleared bookmark skips rather than guessing a stale offset', async () => {
  const h = setup(new TrackedEditor('text', 2)); h.controller.enqueue([file()], h.cm);
  h.cm.marks[0].cleared = true; h.calls[0].success(response()); await h.controller.whenIdle();
  assert.equal(h.cm.text, 'text'); assert.equal(h.cm.edits.length, 0);
});

test('editor switch skips insertion and clears tracked marks', async () => {
  const h = setup(); h.controller.enqueue([file()], h.cm); h.switchEditor(new TrackedEditor());
  h.calls[0].success(response()); await h.controller.whenIdle();
  assert.equal(h.cm.text, ''); assert.equal(h.cm.liveMarks, 0);
  assert.equal(h.events.includes('change'), false);
});

test('dispose cancels active watchdog, drops queued work, balances started hooks and resolves idle', async () => {
  const h = setup(); h.controller.enqueue([file('a.png'), file('b.png')], h.cm);
  h.controller.enqueue([file('c.png')], h.cm);
  const idle1 = h.controller.whenIdle(), idle2 = h.controller.whenIdle();
  h.controller.dispose(); h.controller.dispose(); await Promise.all([idle1, idle2]);
  h.calls[0].success(response()); await tick();
  assert.equal(h.calls.length, 1); assert.deepEqual(h.native, ['start', 'end']);
  assert.equal(h.states.at(-1), 0); assert.equal(h.cm.liveMarks, 0); assert.equal(h.cm.text, '');
  assert.equal(h.controller.enqueue([file()], h.cm), false);
  await h.controller.whenIdle();
});

test('queued batches capture their own positions and idle waits for the full queue', async () => {
  const h = setup(new TrackedEditor('LR', 1));
  h.controller.enqueue([file('a.png')], h.cm);
  h.controller.enqueue([file('b.png')], h.cm);
  let idle = false; const wait = h.controller.whenIdle().then(() => { idle = true; });
  h.calls[0].success(response('a')); await tick();
  assert.equal(idle, false); assert.equal(h.calls.length, 2);
  h.calls[1].success(response('b')); await wait;
  assert.equal(h.cm.text, 'L\n\n' + macro('a') + '\n\n' + macro('b') + '\n\nR');
  assert.equal(h.cm.edits.length, 2); assert.deepEqual(h.states, [1, 2, 1, 0]);
  await h.controller.whenIdle();
});

test('blank-line separation adds only missing newlines and preserves outside text', async (t) => {
  for (const [left, right] of [['', ''], ['before', 'after'], ['before\n', '\nafter'],
    ['before\n\n', '\n\nafter'], ['before\n \n', '\n\n\nafter']]) {
    await t.test(JSON.stringify([left, right]), async () => {
      const h = setup(new TrackedEditor(left + right, left.length)); h.controller.enqueue([file()], h.cm);
      h.calls[0].success(response()); await h.controller.whenIdle();
      const edit = h.cm.edits[0]; assert.equal(edit.from, left.length); assert.equal(edit.to, left.length);
      assert.ok(h.cm.text.startsWith(left)); assert.ok(h.cm.text.endsWith(right));
      if (left.endsWith('\n\n')) assert.ok(edit.text.startsWith(macro()));
      if (right.startsWith('\n\n')) assert.ok(edit.text.endsWith(macro()));
    });
  }
});

test('consumer callback exceptions cannot strand pending work or produce rejection', async () => {
  const h = setup(undefined, { settings: { upload_callback() { throw new Error('UI'); } }, options: {
    onUploadState() { throw new Error('UI'); }, onUploaded() { throw new Error('UI'); },
    onChange() { throw new Error('UI'); }, onError() { throw new Error('UI'); },
  } });
  h.controller.enqueue([file()], h.cm); h.calls[0].success(response()); await h.controller.whenIdle();
  assert.equal(h.cm.text, macro()); assert.equal(h.cm.liveMarks, 0);
});

test('URLs require explicit http(s) authority and disallow embedded credentials', async (t) => {
  for (const url of ['https:example.com/image.png', 'https:/example.com/image.png', 'https://user:secret@cdn.example/image.png', 'https://user@cdn.example/image.png']) {
    await t.test(url.replace('secret', 'redacted'), async () => {
      const h = setup(); h.controller.enqueue([file()], h.cm); h.calls[0].success({ ...response(), url });
      await h.controller.whenIdle(); assert.equal(h.cm.text, ''); assert.equal(h.errors.length, 1);
    });
  }
});

test('whitespace-only document edges need no extra blank line padding', async () => {
  const h = setup(new TrackedEditor('\n \n', 1)); h.controller.enqueue([file()], h.cm);
  h.calls[0].success(response()); await h.controller.whenIdle();
  assert.equal(h.cm.edits[0].text, macro());
  assert.equal(h.cm.text, '\n' + macro() + ' \n');
});

test('timeout in first file continues remaining files with balanced UI counts', async () => {
  const h = setup(undefined, { options: { timeoutMs: 8 } });
  h.controller.enqueue([file('a.png'), file('b.png')], h.cm);
  await new Promise((resolve) => setTimeout(resolve, 12));
  assert.equal(h.calls.length, 2); h.calls[1].success(response('b')); await h.controller.whenIdle();
  assert.equal(h.cm.text, macro('b')); assert.deepEqual(h.states, [2, 1, 0]);
  assert.deepEqual(h.native, ['start', 'end', 'start', 'end']);
});

test('dispose from native start still balances end and never invokes transport', async () => {
  let controller;
  const h = setup(undefined, { settings: { upload_callback({ status }) {
    if (status === 'start') controller.dispose();
  } } });
  controller = h.controller;
  assert.equal(controller.enqueue([file()], h.cm), true); await controller.whenIdle();
  assert.equal(h.calls.length, 0); assert.equal(h.states.at(-1), 0); assert.equal(h.cm.liveMarks, 0);
});

test('a batch enqueued by onChange is included in existing idle waiters', async () => {
  let controller, count = 0;
  const cm = new TrackedEditor();
  const h = setup(cm, { options: { onChange() {
    count++;
    if (count === 1) controller.enqueue([file('next.png')], cm);
  } } });
  controller = h.controller; controller.enqueue([file()], cm);
  let done = false; const idle = controller.whenIdle().then(() => { done = true; });
  h.calls[0].success(response()); await tick();
  assert.equal(done, false); assert.equal(h.calls.length, 2);
  h.calls[1].success(response('next')); await idle;
  assert.equal(count, 2); assert.equal(h.cm.liveMarks, 0);
});

// Verified against a real detached Tistory CM5 Doc: insertLeft:false stays
// before newly typed text; true moves after it (unlike generic span endpoints).
test('image remains before text typed at the paste point while uploading', async () => {
  const h = setup(new TrackedEditor('AB', 1)); h.controller.enqueue([file()], h.cm);
  h.cm.userEdit(1, 1, 'typed'); h.calls[0].success(response()); await h.controller.whenIdle();
  assert.equal(h.cm.text, 'A\n\n' + macro() + '\n\ntypedB');
  assert.equal(h.cm.selection[0], h.cm.text.indexOf('B'));
});
test('two queued pastes replace the same selected text only once in paste order', async () => {
  const h = setup(new TrackedEditor('AselectedZ', 1, 9));
  h.controller.enqueue([file('a.png')], h.cm); h.controller.enqueue([file('b.png')], h.cm);
  h.calls[0].success(response('a')); await tick(); h.calls[1].success(response('b')); await h.controller.whenIdle();
  assert.equal(h.cm.text, 'A\n\n' + macro('a') + '\n\n' + macro('b') + '\n\nZ');
  assert.equal(h.cm.liveMarks, 0);
});

test('explicit drop position does not replace unrelated selected text', async () => {
  const h = setup(new TrackedEditor('keepHERE', 0, 4));
  h.controller.enqueue([file()], h.cm, {from: {line:0,ch:4},to:{line:0,ch:4}});
  h.calls[0].success(response()); await h.controller.whenIdle();
  assert.equal(h.cm.text, 'keep\n\n' + macro() + '\n\nHERE');
  assert.equal(h.cm.edits[0].from, 4); assert.equal(h.cm.edits[0].to, 4);
});
