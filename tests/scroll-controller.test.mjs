import assert from 'node:assert/strict';
import test from 'node:test';
import { createPreviewScrollSync } from '../.test-output/scroll-sync.mjs';

// Small browser-shaped fakes: no DOM implementation, timers, or extra packages.
class FakeEventTarget {
  listeners = new Map();
  addEventListener(type, listener, options = false) {
    const capture = typeof options === 'boolean' ? options : !!options.capture;
    const entries = this.listeners.get(type) ?? [];
    if (!entries.some(entry => entry.listener === listener && entry.capture === capture)) {
      entries.push({ listener, capture });
    }
    this.listeners.set(type, entries);
  }
  removeEventListener(type, listener, options = false) {
    const capture = typeof options === 'boolean' ? options : !!options.capture;
    this.listeners.set(type, (this.listeners.get(type) ?? [])
      .filter(entry => entry.listener !== listener || entry.capture !== capture));
  }
  emit(type, target = this) {
    const event = { type, target };
    for (const { listener } of [...(this.listeners.get(type) ?? [])]) {
      listener.call(this, event);
    }
  }
  listenerCount(type) {
    if (type !== undefined) return (this.listeners.get(type) ?? []).length;
    return [...this.listeners.values()].reduce((total, entries) => total + entries.length, 0);
  }
}

class FakeStyle {
  values = new Map();
  priorities = new Map();
  setProperty(name, value, priority = '') {
    this.values.set(name, value);
    this.priorities.set(name, priority);
  }
  getPropertyValue(name) { return this.values.get(name) ?? ''; }
  getPropertyPriority(name) { return this.priorities.get(name) ?? ''; }
}

class FakeElement extends FakeEventTarget {
  style = new FakeStyle();
  dataset = {};
  children = [];
  parentElement = null;
  id = '';
  top = 0;
  height = 0;
  visible = true;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  scroller = null;
  constructor(properties = {}) {
    super();
    Object.assign(this, properties);
  }
  closest(selector) {
    for (let element = this; element; element = element.parentElement) {
      if (selector === '#editorContainer' && element.id === 'editorContainer') return element;
    }
    return null;
  }
  querySelectorAll(selector) {
    assert.equal(selector, '[data-vit-source-line]');
    return this.children.filter(child => Object.hasOwn(child.dataset, 'vitSourceLine'));
  }
  getBoundingClientRect() {
    const top = this.top - (this.scroller?.scrollTop ?? 0);
    return { top, bottom: top + this.height, height: this.height };
  }
  getClientRects() {
    return this.visible ? [this.getBoundingClientRect()] : [];
  }
}

class FakeDocument extends FakeEventTarget {
  defaultView = new FakeEventTarget();
  elements = new Map();
  getElementById(id) { return this.elements.get(id) ?? null; }
}

function createHarness(t) {
  const names = ['Element', 'ResizeObserver', 'requestAnimationFrame', 'cancelAnimationFrame'];
  const originals = new Map(names.map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)]));
  const pending = new Map();
  const cancelled = [];
  const observers = [];
  let nextFrame = 1;
  class FakeResizeObserver {
    observed = new Set();
    disconnected = false;
    disconnectCalls = 0;
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe(target) { this.observed.add(target); }
    disconnect() { this.disconnectCalls += 1; this.disconnected = true; this.observed.clear(); }
    fire() { if (!this.disconnected) this.callback([], this); }
  }
  const stubs = {
    Element: FakeElement,
    ResizeObserver: FakeResizeObserver,
    requestAnimationFrame(callback) {
      const id = nextFrame++;
      pending.set(id, callback);
      return id;
    },
    cancelAnimationFrame(id) { cancelled.push(id); pending.delete(id); },
  };
  for (const name of names) {
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: stubs[name] });
  }

  const parentDoc = new FakeDocument();
  const doc = new FakeDocument();
  const scroller = new FakeElement({ scrollHeight: 1200, clientHeight: 200 });
  doc.documentElement = scroller;
  doc.scrollingElement = scroller;
  doc.body = new FakeElement({ height: 1200, scroller });
  const content = new FakeElement({ id: 'tlp-content', height: 1200, scroller });
  const anchors = [[0, 0], [5, 200], [10, 600], [15, 900]].map(([line, top]) =>
    new FakeElement({ dataset: { vitSourceLine: String(line) }, top, height: 20, scroller }));
  content.children = anchors;
  doc.elements.set(content.id, content);
  const frame = new FakeElement({ contentDocument: doc, ownerDocument: parentDoc });
  const editorContainer = new FakeElement({ id: 'editorContainer' });
  const editorChild = new FakeElement({ parentElement: editorContainer });
  const outsideEditor = new FakeElement();
  const calls = { requests: 0, positions: [] };
  const callbacks = {
    requestEditorPosition() { calls.requests += 1; },
    scrollEditor(position) { calls.positions.push({ ...position }); },
  };
  const controller = createPreviewScrollSync(frame, callbacks);
  assert.ok(controller);
  let disposed = false;
  function destroy() {
    if (!disposed) { disposed = true; controller.destroy(); }
  }
  t.after(() => {
    destroy();
    for (const name of names) {
      const descriptor = originals.get(name);
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    }
  });
  function flushFrames() {
    let count = 0;
    while (pending.size) {
      assert.ok(count++ < 20, 'animation frames must settle');
      const batch = [...pending.values()];
      pending.clear();
      for (const callback of batch) callback(0);
    }
  }
  function seed(position = { line: 7.5, progress: 0.4, scrollable: true, version: 1 }) {
    controller.setSource(position.version, 20);
    flushFrames();
    controller.onEditorPosition(position, 'scroll');
    return position;
  }
  function previewScroll(top, intent = 'wheel') {
    scroller.scrollTop = top;
    doc.emit(intent);
    doc.emit('scroll');
    flushFrames();
  }
  function relayout(tops = [0, 300, 750, 1100], height = 1500) {
    anchors.forEach((anchor, index) => { anchor.top = tops[index]; });
    content.height = height;
    doc.body.height = height;
    scroller.scrollHeight = height;
  }
  return {
    controller, callbacks, doc, parentDoc, scroller, content, frame, anchors,
    editorChild, outsideEditor, calls, pending, cancelled, observers,
    flushFrames, seed, previewScroll, relayout, destroy,
  };
}

const position = (line, progress, version = 1) => ({ line, progress, scrollable: true, version });

test('requires a usable preview document and installs scoped listeners, styles and resize observation', t => {
  const h = createHarness(t);
  assert.equal(createPreviewScrollSync({ contentDocument: null }, h.callbacks), null);
  assert.equal(createPreviewScrollSync({ contentDocument: { defaultView: null } }, h.callbacks), null);
  assert.equal(createPreviewScrollSync({ contentDocument: {
    defaultView: {}, scrollingElement: {}, getElementById() { return null; },
  } }, h.callbacks), null);
  for (const element of [h.doc.documentElement, h.doc.body]) {
    assert.equal(element.style.getPropertyValue('scroll-behavior'), 'auto');
    assert.equal(element.style.getPropertyPriority('scroll-behavior'), 'important');
    assert.equal(element.style.getPropertyValue('overflow-anchor'), 'none');
    assert.equal(element.style.getPropertyPriority('overflow-anchor'), 'important');
  }
  assert.equal(h.observers.length, 1);
  assert.deepEqual([...h.observers[0].observed], [h.doc.body, h.content, h.frame]);
  assert.equal(h.parentDoc.listenerCount(), 4);
  assert.equal(h.doc.listenerCount(), 6);
  assert.equal(h.parentDoc.defaultView.listenerCount('resize'), 1);
  assert.equal(h.doc.defaultView.listenerCount('resize'), 1);
  h.doc.emit('scroll');
  h.flushFrames();
  assert.deepEqual(h.calls, { requests: 0, positions: [] }, 'uninitialized scrolls are ignored');
});

test('source leader survives parent/frame resize, load and observer reflow using the original source line', t => {
  const h = createHarness(t);
  const original = h.seed();
  assert.equal(h.scroller.scrollTop, 400);
  h.relayout();
  h.parentDoc.defaultView.emit('resize');
  h.doc.defaultView.emit('resize');
  h.doc.emit('load');
  h.observers[0].fire();
  assert.equal(h.pending.size, 1, 'layout notifications share one RAF');
  h.controller.onEditorPosition(position(1.5, 0.02), 'layout');
  h.flushFrames();
  assert.equal(h.scroller.scrollTop, 525, 'line 7.5 uses the new anchors, not a height ratio');
  assert.deepEqual(h.calls.positions, [original]);
  assert.equal(h.calls.requests, 1, 'a known source position does not require another request');
});

test('preview leader survives reflow and browser-generated scroll events without losing its source position', t => {
  const h = createHarness(t);
  h.seed();
  h.previewScroll(600);
  const original = { ...h.calls.positions.at(-1) };
  assert.deepEqual(original, position(10, 0.6));
  h.relayout();
  h.observers[0].fire();
  h.scroller.scrollTop = 640;
  h.doc.emit('scroll');
  h.flushFrames();
  assert.equal(h.scroller.scrollTop, 750);
  assert.equal(h.calls.positions.length, 2, 'reflow restores once and its programmatic echo is ignored');
  assert.deepEqual(h.calls.positions.at(-1), original);
  assert.equal(h.calls.requests, 1);
});

test('layout-driven editor scroll and layout messages cannot steal the active preview leader', t => {
  const h = createHarness(t);
  h.seed();
  h.previewScroll(600);
  for (const reason of ['scroll', 'layout']) {
    const previousCalls = h.calls.positions.length;
    h.controller.onEditorPosition(position(2, 0.05), reason);
    assert.equal(h.scroller.scrollTop, 600);
    assert.equal(h.pending.size, 1);
    h.flushFrames();
    assert.equal(h.scroller.scrollTop, 600);
    assert.equal(h.calls.positions.length, previousCalls + 1);
    assert.deepEqual(h.calls.positions.at(-1), position(10, 0.6));
  }
});

test('only genuine source intent switches leadership back, then preview intent can switch it again', t => {
  const h = createHarness(t);
  h.seed();
  h.previewScroll(600);
  h.parentDoc.emit('wheel', h.outsideEditor);
  h.controller.onEditorPosition(position(2, 0.05), 'scroll');
  h.flushFrames();
  assert.equal(h.scroller.scrollTop, 600, 'input outside the editor does not claim source leadership');

  // Exercise every registered source-intent path, including an editor descendant.
  for (const intent of ['wheel', 'touchstart', 'pointerdown', 'keydown']) {
    h.parentDoc.emit(intent, h.editorChild);
    const previousCalls = h.calls.positions.length;
    h.controller.onEditorPosition(position(5, 0.2), 'scroll');
    assert.equal(h.scroller.scrollTop, 200, intent + ' enables source-to-preview sync');
    h.doc.emit('scroll');
    h.flushFrames();
    assert.equal(h.calls.positions.length, previousCalls, 'source-applied scroll must not echo');
    h.previewScroll(900, intent);
    assert.deepEqual(h.calls.positions.at(-1), position(15, 0.9));
  }
});

test('stale or future editor versions cannot move either active leader or enqueue layout work', t => {
  const h = createHarness(t);
  h.seed();
  for (const version of [0, 2]) h.controller.onEditorPosition(position(1, 0.01, version), 'scroll');
  assert.equal(h.scroller.scrollTop, 400);
  assert.equal(h.pending.size, 0);
  assert.deepEqual(h.calls.positions, []);
  h.previewScroll(600);
  const previousCalls = h.calls.positions.length;
  for (const version of [0, 2]) h.controller.onEditorPosition(position(1, 0.01, version), 'layout');
  assert.equal(h.scroller.scrollTop, 600);
  assert.equal(h.pending.size, 0);
  assert.equal(h.calls.positions.length, previousCalls);
  assert.equal(h.calls.requests, 1);
});

test('changing source version discards old leaders and requests fresh editor state before applying new positions', t => {
  const h = createHarness(t);
  h.seed();
  h.previewScroll(600);
  const previousCalls = h.calls.positions.length;
  h.controller.setSource(2, 30);
  h.controller.onEditorPosition(position(1, 0.01, 1), 'scroll');
  h.flushFrames();
  assert.equal(h.calls.requests, 2, 'new source version needs its own editor position');
  assert.equal(h.scroller.scrollTop, 600, 'neither old editor nor old preview state is reapplied');
  assert.equal(h.calls.positions.length, previousCalls);
  const fresh = position(5, 0.25, 2);
  h.controller.onEditorPosition(fresh, 'scroll');
  assert.equal(h.scroller.scrollTop, 200);
  h.controller.setSource(2, 30);
  h.flushFrames();
  assert.equal(h.calls.requests, 2, 'same-version layout reuses the fresh editor state');
  assert.deepEqual(h.calls.positions.at(-1), fresh);
});

test('destroy removes capture and bubble listeners, disconnects observers and cancels both RAF queues', t => {
  const h = createHarness(t);
  h.seed();
  h.scroller.scrollTop = 550;
  h.doc.emit('scroll');
  h.observers[0].fire();
  assert.equal(h.pending.size, 2);
  const staleCallbacks = [...h.pending.values()];
  const previousCalls = { requests: h.calls.requests, positions: [...h.calls.positions] };
  h.destroy();
  assert.equal(h.observers[0].disconnectCalls, 1);
  assert.equal(h.observers[0].observed.size, 0);
  assert.equal(h.pending.size, 0);
  assert.equal(new Set(h.cancelled).size, 2);
  for (const target of [h.doc, h.parentDoc, h.doc.defaultView, h.parentDoc.defaultView]) {
    assert.equal(target.listenerCount(), 0);
  }
  for (const event of ['scroll', 'wheel', 'touchstart', 'pointerdown', 'keydown', 'load']) h.doc.emit(event);
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) h.parentDoc.emit(event, h.editorChild);
  h.doc.defaultView.emit('resize');
  h.parentDoc.defaultView.emit('resize');
  h.observers[0].fire();
  h.controller.onEditorPosition(position(3, 0.1), 'scroll');
  for (const callback of staleCallbacks) callback(0);
  assert.equal(h.pending.size, 0);
  assert.deepEqual(h.calls, previousCalls, 'late callbacks and detached event targets must be inert');
  assert.equal(h.scroller.scrollTop, 550);
});

test('coalesces scroll RAF work, suppresses programmatic echoes and ignores non-scrollable preview events', t => {
  const h = createHarness(t);
  h.seed();
  for (let index = 0; index < 3; index += 1) h.doc.emit('scroll');
  assert.equal(h.pending.size, 1);
  h.flushFrames();
  assert.deepEqual(h.calls.positions, [], 'expected source-applied scroll is not sent back');
  h.scroller.scrollTop = 500;
  h.doc.emit('wheel');
  for (let index = 0; index < 3; index += 1) h.doc.emit('scroll');
  assert.equal(h.pending.size, 1);
  h.flushFrames();
  assert.deepEqual(h.calls.positions, [position(8.75, 0.5)]);
  h.scroller.clientHeight = h.scroller.scrollHeight;
  h.scroller.scrollTop = 0;
  h.doc.emit('touchstart');
  h.doc.emit('scroll');
  h.flushFrames();
  assert.deepEqual(h.calls.positions, [position(8.75, 0.5)]);
});
