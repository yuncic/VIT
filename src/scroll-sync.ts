/** Source positions, not document-height ratios, keep images and wrapped lines aligned. */
export interface ScrollPosition {
  line: number;
  progress: number;
  scrollable: boolean;
  version: number;
}
export interface LineAnchor { line: number; top: number }
export interface ScrollEditor {
  getScrollInfo(): { top: number; height: number; clientHeight: number };
  lineAtHeight(height: number, mode: 'local'): number;
  heightAtLine(line: number, mode: 'local'): number;
  lineCount(): number;
  scrollTo(left: number | null, top: number): void;
  scrollIntoView?(position: { line: number; ch: number }, margin?: number): void;
}
const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(high, n));
export const scrollProgress = (top: number, max: number): number => max <= 1 || top <= 1 ? 0 : max - top <= 1 ? 1 : clamp(top / max, 0, 1);
export function parseScrollPosition(value: unknown): ScrollPosition | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as ScrollPosition;
  return Number.isFinite(v.line) && v.line >= 0 && Number.isFinite(v.progress) && v.progress >= 0 && v.progress <= 1 &&
    typeof v.scrollable === 'boolean' && Number.isSafeInteger(v.version) && v.version >= 0 ? v : null;
}
export function readEditorPosition(editor: ScrollEditor, version: number): ScrollPosition {
  const info = editor.getScrollInfo();
  const max = Math.max(0, info.height - info.clientHeight);
  const top = clamp(info.top, 0, max);
  const count = Math.max(1, editor.lineCount());
  const line = clamp(editor.lineAtHeight(top, 'local'), 0, count - 1);
  const start = editor.heightAtLine(line, 'local');
  const end = editor.heightAtLine(line + 1, 'local');
  return { line: line + clamp((top - start) / Math.max(1, end - start), 0, 1), progress: scrollProgress(top, max), scrollable: max > 1, version };
}
export function editorTopForPosition(editor: ScrollEditor, position: ScrollPosition): number {
  const info = editor.getScrollInfo();
  const max = Math.max(0, info.height - info.clientHeight);
  if (max <= 1 || position.progress === 0) return 0;
  if (position.progress === 1) return max;
  const line = clamp(Math.floor(position.line), 0, Math.max(0, editor.lineCount() - 1));
  const start = editor.heightAtLine(line, 'local');
  const end = editor.heightAtLine(line + 1, 'local');
  return clamp(start + (end - start) * clamp(position.line - line, 0, 1), 0, max);
}
/** Ignore duplicate/hidden/backwards skin anchors and make interpolation monotone. */
export function normalizeAnchors(raw: LineAnchor[], lineCount: number, bottom: number): LineAnchor[] {
  const count = Math.max(1, lineCount);
  const end = Math.max(0, bottom);
  const result: LineAnchor[] = [{ line: 0, top: 0 }];
  for (const item of [...raw].sort((a, b) => a.line - b.line)) {
    const last = result[result.length - 1];
    if (!Number.isFinite(item.line) || !Number.isFinite(item.top) || item.line <= last.line || item.line >= count || item.top < last.top || item.top > end) continue;
    result.push({ line: item.line, top: item.top });
  }
  result.push({ line: count, top: Math.max(end, result[result.length - 1].top) });
  return result;
}
export function interpolateAnchor(anchors: LineAnchor[], value: number, from: 'line' | 'top'): number {
  const to = from === 'line' ? 'top' : 'line';
  if (!anchors.length || !Number.isFinite(value)) return 0;
  if (value <= anchors[0][from]) return anchors[0][to];
  const last = anchors[anchors.length - 1];
  if (value >= last[from]) return last[to];
  let lo = 0, hi = anchors.length - 1;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (anchors[mid][from] <= value) lo = mid; else hi = mid;
  }
  const a = anchors[lo], b = anchors[hi];
  const amount = (value - a[from]) / Math.max(Number.EPSILON, b[from] - a[from]);
  return a[to] + amount * (b[to] - a[to]);
}

export function createPreviewScrollSync(frame: HTMLIFrameElement, callbacks: {
  requestEditorPosition(): void;
  scrollEditor(position: ScrollPosition): void;
}) {
  const doc = frame.contentDocument;
  const win = doc?.defaultView;
  if (!doc || !win) return null;
  const scroller = doc.scrollingElement as HTMLElement | null;
  const body = doc.getElementById('tlp-content');
  if (!scroller || !body) return null;
  // Skin smooth-scrolling and browser anchoring must not fight the sync controller.
  for (const element of [doc.documentElement, doc.body]) {
    element.style.setProperty('scroll-behavior', 'auto', 'important');
    element.style.setProperty('overflow-anchor', 'none', 'important');
  }
  let version = -1, lines = 1;
  let anchors: LineAnchor[] = [];
  let dirty = true, destroyed = false, layoutPending = false;
  let leader: 'editor' | 'preview' = 'editor';
  let expectedTop: number | null = null;
  let lastEditor: ScrollPosition | null = null, lastPreview: ScrollPosition | null = null;
  let scrollFrame: number | undefined, layoutFrame: number | undefined;
  function maxTop() { return Math.max(0, scroller!.scrollHeight - scroller!.clientHeight); }
  function getAnchors() {
    if (dirty) {
      const top = scroller!.scrollTop;
      const raw = [...body!.querySelectorAll<HTMLElement>('[data-vit-source-line]')].filter(el => el.getClientRects().length > 0).map(el => ({
        line: Number(el.dataset.vitSourceLine), top: el.getBoundingClientRect().top + top,
      }));
      anchors = normalizeAnchors(raw, lines, Math.max(0, body!.getBoundingClientRect().bottom + top));
      dirty = false;
    }
    return anchors;
  }
  function applyPreview(position: ScrollPosition) {
    const max = maxTop();
    const top = position.progress === 0 ? 0 : position.progress === 1 ? max : clamp(interpolateAnchor(getAnchors(), position.line, 'line'), 0, max);
    expectedTop = top;
    if (Math.abs(scroller!.scrollTop - top) > .5) scroller!.scrollTop = top;
    // scrollTop may be rounded by the browser.
    expectedTop = scroller!.scrollTop;
    layoutPending = false;
  }
  function onScroll() {
    if (scrollFrame !== undefined) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = undefined;
      if (destroyed || version < 0 || layoutPending) return;
      const top = scroller!.scrollTop;
      if (expectedTop !== null && Math.abs(top - expectedTop) <= 1) return;
      expectedTop = null;
      const max = maxTop();
      if (max <= 1) return;
      leader = 'preview';
      lastPreview = { line: interpolateAnchor(getAnchors(), top, 'top'), progress: scrollProgress(top, max), scrollable: true, version };
      callbacks.scrollEditor(lastPreview);
    });
  }
  function onIntent() {
    expectedTop = null; layoutPending = false; leader = 'preview';
    const max = maxTop();
    if (version >= 0 && max > 1) lastPreview = { line: interpolateAnchor(getAnchors(), scroller!.scrollTop, 'top'), progress: scrollProgress(scroller!.scrollTop, max), scrollable: true, version };
  }
  function onSourceIntent(event: Event) {
    if (!(event.target instanceof Element) || !event.target.closest('#editorContainer')) return;
    leader = 'editor'; layoutPending = false; lastPreview = null; lastEditor = null;
  }
  function layoutChanged() {
    dirty = true;
    layoutPending = true;
    if (layoutFrame !== undefined) return;
    layoutFrame = requestAnimationFrame(() => {
      layoutFrame = undefined;
      if (destroyed || version < 0) return;
      if (leader === 'preview' && lastPreview?.version === version) {
        applyPreview(lastPreview);
        callbacks.scrollEditor(lastPreview);
      } else if (lastEditor?.version === version) {
        applyPreview(lastEditor);
        callbacks.scrollEditor(lastEditor);
      } else callbacks.requestEditorPosition();
    });
  }
  const parentDoc = frame.ownerDocument;
  const parentWindow = parentDoc.defaultView;
  parentWindow?.addEventListener('resize', layoutChanged);
  win.addEventListener('resize', layoutChanged);
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) parentDoc.addEventListener(event, onSourceIntent, { capture: true, passive: true });
  doc.addEventListener('scroll', onScroll, { passive: true });
  doc.addEventListener('wheel', onIntent, { passive: true, capture: true });
  doc.addEventListener('touchstart', onIntent, { passive: true, capture: true });
  doc.addEventListener('pointerdown', onIntent, true);
  doc.addEventListener('keydown', onIntent, true);
  doc.addEventListener('load', layoutChanged, true);
  const observer = new ResizeObserver(layoutChanged);
  observer.observe(doc.body);
  observer.observe(body);
  observer.observe(frame);
  return {
    setSource(nextVersion: number, lineCount: number) {
      if (nextVersion !== version) { leader = 'editor'; lastPreview = null; lastEditor = null; }
      version = nextVersion; lines = Math.max(1, lineCount); layoutChanged();
    },
    onEditorPosition(position: ScrollPosition, reason: 'scroll' | 'layout') {
      if (destroyed || position.version !== version) return;
      if ((leader === 'preview' && lastPreview?.version === version) ||
        (lastEditor?.version === version && (reason === 'layout' || layoutPending))) {
        layoutChanged(); return;
      }
      leader = 'editor';
      lastPreview = null;
      lastEditor = position;
      applyPreview(position);
    },
    destroy() {
      destroyed = true;
      observer.disconnect();
      parentWindow?.removeEventListener('resize', layoutChanged);
      win.removeEventListener('resize', layoutChanged);
      for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown']) parentDoc.removeEventListener(event, onSourceIntent, true);
      if (scrollFrame !== undefined) cancelAnimationFrame(scrollFrame);
      if (layoutFrame !== undefined) cancelAnimationFrame(layoutFrame);
      doc.removeEventListener('scroll', onScroll);
      doc.removeEventListener('wheel', onIntent, true);
      doc.removeEventListener('touchstart', onIntent, true);
      doc.removeEventListener('pointerdown', onIntent, true);
      doc.removeEventListener('keydown', onIntent, true);
      doc.removeEventListener('load', layoutChanged, true);
    },
  };
}
