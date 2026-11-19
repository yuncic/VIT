import { renderMarkdownWithSourceLines } from './render';
import { createPreviewScrollSync, parseScrollPosition } from './scroll-sync';
import type { PreviewImage } from './image-preview';
import { mountMarkdownToolbar, type ToolbarCommand } from './toolbar';

const channel = 'tistory-live-preview';
const buttonId = 'tlp-toggle';
const panelId = 'tlp-panel';
const editorPath = /^\/manage\/(?:newpost|post\/\d+)(?:\/|$)/;
type Mode = 'kakao' | 'markdown' | 'html';

let active = false;
let busy = false;
let initialMode: Mode | null = null;
let source = '';
let sourceVersion = 0;
let scrollSync: ReturnType<typeof createPreviewScrollSync> = null;
let updateTimer: number | undefined;
let titleInput: HTMLTextAreaElement | null = null;
let panel: HTMLElement | null = null;
let previewFrame: HTMLIFrameElement | null = null;
let markdownToolbar: ReturnType<typeof mountMarkdownToolbar> | null = null;
let toolbarHost: HTMLElement | null = null;
let editorReady = false;
let previewRatio = 0.5;
let footerObserver: ResizeObserver | null = null;
let footerHeight = 0;
let imageUploadCount = 0;
let previewImages: Record<string, PreviewImage[]> = Object.create(null);
const requestedImages = new Set<string>();
let publishScrollState: {element: HTMLElement; attributes: Record<string, string | null>} | null = null;
let toggleRow: HTMLElement | null = null;
function restorePublishScrollRegion(): void {
  if (!publishScrollState) return;
  for (const [name, value] of Object.entries(publishScrollState.attributes)) {
    if (value === null) publishScrollState.element.removeAttribute(name);
    else publishScrollState.element.setAttribute(name, value);
  }
  publishScrollState = null;
}
function syncPublishScrollRegion(): void {
  const region = active ? document.querySelector<HTMLElement>('.editor_layer:has(.publish_editor) .layer_body') : null;
  if (region === publishScrollState?.element) return;
  restorePublishScrollRegion();
  if (!region) return;
  publishScrollState = {element: region, attributes: Object.fromEntries(['tabindex', 'role', 'aria-label'].map(name => [name, region.getAttribute(name)]))};
  region.setAttribute('tabindex', '0');
  region.setAttribute('role', 'region');
  region.setAttribute('aria-label', '발행 설정');
}


function isVisible(element: Element | null): element is HTMLElement {
  return element instanceof HTMLElement &&
    element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility !== 'hidden';
}

function removeToggleRow(): void {
  toggleRow?.remove();
  toggleRow = null;
}

function mountInactiveToggle(button: HTMLButtonElement, category: HTMLElement): void {
  // Keep React's native category subtree untouched. The sibling row shares its
  // scrolling/clipping ancestors, even when the editor, not the window, scrolls.
  if (!toggleRow) {
    toggleRow = document.createElement('div');
    toggleRow.id = 'tlp-toggle-row';
  }
  if (toggleRow.nextElementSibling !== category) category.before(toggleRow);
  if (button.parentElement !== toggleRow) toggleRow.append(button);
  const control = category.querySelector<HTMLElement>('.mce-btn, button');
  const target = isVisible(control) ? control : category;
  const editor = category.closest<HTMLElement>('#editorContainer')!;
  const needed = button.offsetHeight + 8;
  // Reuse the native space above the category (46px on the desktop editor).
  // Only reserve missing space for an in-flow category, not for a floating one.
  const naturalTop = target.getBoundingClientRect().top - editor.getBoundingClientRect().top
    + editor.scrollTop - toggleRow.offsetHeight;
  const reserve = getComputedStyle(category).position === 'absolute' ? 0 : Math.max(0, Math.ceil(needed - naturalTop));
  toggleRow.style.height = reserve + 'px';
  const row = toggleRow.getBoundingClientRect();
  const anchor = target.getBoundingClientRect();
  button.style.left = (anchor.left - row.left) + 'px';
  button.style.top = (anchor.top - row.top - needed) + 'px';
}

function editorContainer(mode: Mode): HTMLElement | null {
  return document.getElementById(mode + '-editor-container');
}

function readMode(): Mode | null {
  for (const mode of ['markdown', 'html', 'kakao'] as const) {
    if (isVisible(editorContainer(mode))) return mode;
  }
  return null;
}

function modeOpener(): HTMLElement | null {
  const mode = readMode();
  if (mode === 'kakao') {
    const opener = document.getElementById('editor-mode-layer-btn-open');
    return isVisible(opener) ? opener : null;
  }
  if (!mode) return null;
  const label = mode === 'markdown' ? '마크다운' : 'HTML';
  return [...(editorContainer(mode)?.querySelectorAll<HTMLElement>('button') ?? [])]
    .find((button) => isVisible(button) && button.querySelector('.mce-txt')?.textContent?.trim() === label) ?? null;
}

function modeOption(from: Mode, to: Mode): HTMLElement | null {
  if (from === 'kakao') return document.getElementById('editor-mode-' + to);
  return editorContainer(from)?.querySelector<HTMLElement>('#editor-mode-' + to + '-tistory') ?? null;
}

async function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('티스토리 편집 모드 전환을 확인하지 못했습니다.');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

async function switchMode(mode: Mode): Promise<void> {
  const current = readMode();
  if (current === mode) return;
  if (!current) throw new Error('현재 티스토리 편집 모드를 확인하지 못했습니다.');
  const opener = modeOpener();
  if (!opener) throw new Error('티스토리의 편집 모드 버튼을 찾지 못했습니다.');
  opener.click();
  await waitFor(() => isVisible(modeOption(current, mode)));
  const option = modeOption(current, mode);
  if (!option) throw new Error('티스토리의 편집 모드 선택지를 찾지 못했습니다.');
  option.click();
  await waitFor(() => readMode() === mode && (
    mode !== 'markdown' || isVisible(document.querySelector('.CodeMirror.cm-s-tistory-markdown'))
  ));
}

function sendToPage(type: 'start' | 'stop' | 'capture-selection' | 'focus' | 'command' | 'resolve-images' | 'request-editor-scroll', command?: ToolbarCommand, images?: string[]): void {
  window.postMessage({ channel, direction: 'to-page', type, ...(command ? { command } : {}), ...(images ? { images } : {}) }, location.origin);
}

function unmountToolbar(): void {
  markdownToolbar?.destroy();
  markdownToolbar = null;
  toolbarHost = null;
}

function ensureToolbar(): void {
  if (!active || busy) return;
  const host = editorContainer('markdown')?.querySelector<HTMLElement>('.mce-top-part');
  if (!host || (host === toolbarHost && host.querySelector('#tlp-toolbar'))) return;
  unmountToolbar();
  toolbarHost = host;
  markdownToolbar = mountMarkdownToolbar(host, {
    onCapture: () => sendToPage('capture-selection'),
    onCommand: (command) => sendToPage('command', command),
    onFocus: () => sendToPage('focus'),
  });
  markdownToolbar.setEnabled(editorReady);
}

function showError(message: string): void {
  let notice = document.getElementById('tlp-notice');
  if (!notice) {
    notice = document.createElement('div');
    notice.id = 'tlp-notice';
    notice.setAttribute('role', 'alert');
    document.body.append(notice);
  }
  notice.textContent = message;
  window.setTimeout(() => notice?.remove(), 5000);
}

function updateButton(): void {
  const button = document.getElementById(buttonId) as HTMLButtonElement | null;
  if (!button) return;
  button.disabled = busy || imageUploadCount > 0;
  button.setAttribute('aria-label', active ? 'VIT 끄기' : 'VIT 켜기');
  button.title = imageUploadCount > 0 ? '이미지 업로드를 마친 뒤 전환할 수 있습니다.' : active ? 'Velog in Tistory 끄기' : 'Velog in Tistory 켜기';
  button.setAttribute('aria-pressed', String(active));
}

function renderPreview(): void {
  const doc = previewFrame?.contentDocument;
  if (!doc) return;
  const body = doc.getElementById('tlp-content');
  const title = doc.getElementById('tlp-title');
  if (body) {
    const missing: string[] = [];
    body.innerHTML = renderMarkdownWithSourceLines(source, { tistoryImages: previewImages, onMissingTistoryImage(macro) {
      if (!requestedImages.has(macro)) { requestedImages.add(macro); missing.push(macro); }
    } });
    if (missing.length) sendToPage('resolve-images', undefined, missing);
  }
  if (title) title.textContent = titleInput?.value ?? '';
  scrollSync?.setSource(sourceVersion, source.split(/\r\n|\r|\n/).length);
}

function schedulePreview(): void {
  window.clearTimeout(updateTimer);
  updateTimer = window.setTimeout(renderPreview, 80);
}

// shortcut: 공개 홈의 CSS를 재사용하므로 스킨의 글 본문 구조가 다르면 표시가 달라질 수 있다.
async function loadSkinStyles(): Promise<void> {
  const status = panel?.querySelector<HTMLElement>('.tlp-status');
  try {
    const response = await fetch(location.origin + '/', { credentials: 'omit' });
    if (!response.ok) throw new Error('스킨 응답 오류');
    const skin = new DOMParser().parseFromString(await response.text(), 'text/html');
    const doc = previewFrame?.contentDocument;
    if (!active || !doc) return;

    for (const link of skin.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]')) {
      const href = link.getAttribute('href');
      if (!href) continue;
      const url = new URL(href, response.url);
      if (url.protocol !== 'https:') continue;
      const copy = doc.createElement('link');
      copy.rel = 'stylesheet';
      copy.href = url.href;
      doc.head.append(copy);
    }
    for (const style of skin.querySelectorAll<HTMLStyleElement>('style')) {
      const copy = doc.createElement('style');
      copy.textContent = style.textContent;
      doc.head.append(copy);
    }
    if (status) status.textContent = '블로그 스킨 CSS 적용';
  } catch {
    if (status) status.textContent = '스킨 CSS를 불러오지 못해 기본 스타일로 표시 중';
  }
}

function applyPreviewRatio(ratio: number): void {
  previewRatio = Math.max(0.2, Math.min(0.8, Number.isFinite(ratio) ? ratio : 0.5));
  // Store a viewport-relative ratio, never the current pixel width. Both panes
  // then resize together without having to reconstruct a ratio on window resize.
  document.documentElement.style.setProperty('--tlp-width', `${previewRatio * 100}vw`);
  const divider = panel?.querySelector<HTMLElement>('.tlp-resizer');
  divider?.setAttribute('aria-valuemin', '20');
  divider?.setAttribute('aria-valuemax', '80');
  divider?.setAttribute('aria-valuenow', String(Math.round(previewRatio * 100)));
  divider?.setAttribute('aria-valuetext', `편집기 ${Math.round((1 - previewRatio) * 100)}%, 미리보기 ${Math.round(previewRatio * 100)}%`);
}

function syncFooterHeight(): void {
  if (!panel) return;
  const height = Math.ceil(document.querySelector('.content-aside')?.getBoundingClientRect().height ?? 66);
  if (height === footerHeight) return;
  footerHeight = height;
  document.documentElement.style.setProperty('--tlp-footer-height', `${height}px`);
}

function mountPanel(): void {
  previewImages = Object.create(null);
  requestedImages.clear();
  const element = document.createElement('aside');
  element.id = panelId;
  element.setAttribute('aria-label', '티스토리 글 미리보기');
  element.innerHTML =
    '<div class="tlp-resizer" role="separator" aria-label="미리보기 너비 조절" aria-orientation="vertical" tabindex="0"></div>' +
    '<span class="tlp-status" role="status">블로그 스킨 CSS 불러오는 중</span>' +
    '<iframe class="tlp-frame" title="발행 본문 미리보기" sandbox="allow-same-origin"></iframe>';
  document.body.append(element);
  const exit = document.createElement('a');
  exit.id = 'tlp-exit';
  exit.href = '/manage/posts/';
  exit.textContent = '← 나가기';
  // Let the exit link and Tistory's own buttons share a wrapping footer. Do not
  // clone or replace native buttons: their handlers and save flow stay intact.
  const footer = document.querySelector<HTMLElement>('.content-aside');
  (footer ?? document.body).append(exit);
  panel = element;
  previewFrame = element.querySelector('iframe');
  titleInput = document.getElementById('post-title-inp') as HTMLTextAreaElement | null;
  titleInput?.addEventListener('input', schedulePreview);
  document.documentElement.classList.add('tlp-active');
  applyPreviewRatio(0.5);
  footerHeight = 0;
  syncFooterHeight();
  if (footer) {
    footerObserver = new ResizeObserver(syncFooterHeight);
    footerObserver.observe(footer);
  }

  const resizer = element.querySelector<HTMLElement>('.tlp-resizer');
  resizer?.addEventListener('pointerdown', (event) => {
    resizer.setPointerCapture(event.pointerId);
  });
  resizer?.addEventListener('pointermove', (event) => {
    if (!resizer.hasPointerCapture(event.pointerId)) return;
    applyPreviewRatio(1 - event.clientX / window.innerWidth);
  });
  resizer?.addEventListener('keydown', (event) => {
    if (event.key === 'Home') {
      event.preventDefault();
      applyPreviewRatio(0.5);
      return;
    }
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const step = (event.key === 'ArrowLeft' ? 24 : -24) / window.innerWidth;
    applyPreviewRatio(previewRatio + step);
  });
  resizer?.addEventListener('dblclick', () => applyPreviewRatio(0.5));

  if (previewFrame) {
    previewFrame.addEventListener('load', () => {
      if (previewFrame) scrollSync = createPreviewScrollSync(previewFrame, {
        requestEditorPosition: () => sendToPage('request-editor-scroll'),
        scrollEditor: (position) => window.postMessage({ channel, direction: 'to-page', type: 'scroll-editor', position }, location.origin),
      });
      renderPreview();
      previewFrame?.contentDocument?.addEventListener('click', (event) => {
        if ((event.target as Element).closest('a')) event.preventDefault();
      });
      void loadSkinStyles();
    }, { once: true });
    previewFrame.srcdoc =
      '<!doctype html><html lang="ko"><head><meta charset="utf-8">' +
      '<style>html{overscroll-behavior-y:contain;scrollbar-gutter:stable}body{margin:0;padding:44px 48px;color:#222;font:16px/1.7 sans-serif}' +
      // Blank rows own the whole gap; do not also count the skin's paragraph margins.
      '#tlp-content > :has(+ .vit-blank-lines){margin-bottom:0!important}#tlp-content > .vit-blank-lines + *{margin-top:0!important}#tlp-content > p.vit-blank-lines{display:block!important;margin:0!important;padding:0!important;border:0!important;min-height:0!important;max-height:none!important}' +
      '#tlp-content img{display:block;max-width:100%!important;height:auto!important;object-fit:contain;margin:1em 0}' +
      '.vit-image-caption{display:block;color:#667085;font:14px/1.6 sans-serif;text-align:center;margin:.25em 0 1em;overflow-wrap:anywhere}' +
      'pre{overflow:auto;padding:16px;background:#f6f8fa}' +
      'table{border-collapse:collapse}td,th{border:1px solid #ddd;padding:6px}' +
      // Keep Markdown quotes readable even when the loaded skin replaces them with decorations.
      '#tlp-content blockquote{display:block!important;position:relative!important;' +
      'box-sizing:border-box;width:auto!important;max-width:100%!important;' +
      'margin:1.2em 0!important;padding:.15em 0 .15em 1em!important;' +
      'border:0!important;border-left:4px solid #d1d5db!important;border-radius:0!important;' +
      'background:none!important;box-shadow:none!important;color:inherit!important;' +
      'font:inherit!important;text-align:left!important;text-indent:0!important;quotes:none!important}' +
      '#tlp-content blockquote::before,#tlp-content blockquote::after{content:none!important;display:none!important}' +
      '#tlp-content blockquote p{color:inherit!important;font:inherit!important;text-align:inherit!important}' +
      '#tlp-content blockquote>:first-child{margin-top:0!important}' +
      '#tlp-content blockquote>:last-child{margin-bottom:0!important}' +
      '.hljs-keyword,.hljs-selector-tag{color:#a626a4}.hljs-string,.hljs-attr{color:#50a14f}' +
      '.hljs-number,.hljs-literal{color:#986801}.hljs-comment{color:#a0a1a7}' +
      '</style></head><body><article class="entry-content article_view">' +
      '<div class="tt_article_useless_p_margin contents_style"><h1 id="tlp-title"></h1>' +
      '<div id="tlp-content"></div></div></article></body></html>';
  }
}

function unmountPanel(): void {
  scrollSync?.destroy();
  scrollSync = null;
  sourceVersion = 0;
  restorePublishScrollRegion();
  footerObserver?.disconnect();
  footerObserver = null;
  footerHeight = 0;
  unmountToolbar();
  editorReady = false;
  sendToPage('stop');
  titleInput?.removeEventListener('input', schedulePreview);
  titleInput = null;
  window.clearTimeout(updateTimer);
  panel?.remove();
  document.getElementById('tlp-exit')?.remove();
  document.getElementById('tlp-upload-status')?.remove();
  panel = null;
  previewFrame = null;
  document.documentElement.classList.remove('tlp-active');
  document.documentElement.style.removeProperty('--tlp-width');
  document.documentElement.style.removeProperty('--tlp-footer-height');
}

async function toggle(): Promise<void> {
  if (busy || imageUploadCount > 0) return;
  busy = true;
  updateButton();
  try {
    if (active) {
      // Restore the native mode selector before asking Tistory to switch back.
      unmountToolbar();
      if (initialMode && initialMode !== 'markdown') await switchMode(initialMode);
      unmountPanel();
      active = false;
      initialMode = null;
    } else {
      const mode = readMode();
      if (!mode) throw new Error('현재 티스토리 편집 모드를 확인하지 못했습니다.');
      initialMode = mode;
      await switchMode('markdown');
      mountPanel();
      active = true;
      editorReady = false;
      ensureToolbar();
      sendToPage('start');
    }
  } catch (error) {
    showError(error instanceof Error ? error.message : '분할 미리보기를 시작하지 못했습니다.');
  } finally {
    busy = false;
    updateButton();
    ensureButton();
  }
}

function ensureButton(): void {
  syncPublishScrollRegion();
  const isEditorPage = editorPath.test(location.pathname);
  let existing = document.getElementById(buttonId) as HTMLButtonElement | null;
  if (!isEditorPage) {
    if (active) {
      unmountPanel();
      active = false;
      initialMode = null;
    }
    removeToggleRow();
    existing?.remove();
    return;
  }
  const mode = readMode();
  const toolbar = mode && editorContainer(mode)?.querySelector<HTMLElement>('.mce-top-part');
  const category = !active && [...document.querySelectorAll<HTMLElement>('#editorContainer .btn-category')].find(isVisible);
  if (!active && !category) {
    // During a React remount, do not flash a fallback control over the header.
    removeToggleRow();
    existing?.remove();
    return;
  }
  if (!toolbar && !existing) return;
  if (!existing) {
    existing = document.createElement('button');
    existing.id = buttonId;
    existing.type = 'button';
    existing.innerHTML = '<span class="tlp-toggle-brand">VIT</span><span class="tlp-toggle-track" aria-hidden="true"><span class="tlp-toggle-thumb"></span></span>';
    existing.addEventListener('click', () => void toggle());
  }
  if (category) {
    mountInactiveToggle(existing, category);
  } else {
    if (existing.parentElement !== document.body) document.body.append(existing);
    removeToggleRow();
    existing.style.removeProperty('top');
    existing.style.removeProperty('left');
  }
  updateButton();
  ensureToolbar();
}

window.addEventListener('resize', ensureButton);

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== location.origin || !active) return;
  const message = event.data;
  if (message?.channel !== channel || message.direction !== 'from-page') return;
  if (message.type === 'source' && typeof message.source === 'string') {
    source = message.source;
    if (Number.isSafeInteger(message.version) && message.version >= 0) sourceVersion = message.version;
    if (!editorReady) {
      editorReady = true;
      markdownToolbar?.setEnabled(true);
    }
    schedulePreview();
  } else if (message.type === 'editor-scroll') {
    const position = parseScrollPosition(message.position);
    if (position) scrollSync?.onEditorPosition(position, message.reason === 'layout' ? 'layout' : 'scroll');
  } else if (message.type === 'images' && message.images && typeof message.images === 'object') {
    for (const [macro, images] of Object.entries(message.images)) {
      if (Array.isArray(images)) previewImages[macro] = images;
    }
    schedulePreview();
  } else if (message.type === 'image-upload-state' && Number.isInteger(message.pending) && message.pending >= 0) {
    imageUploadCount = message.pending;
    updateButton();
    let status = document.getElementById('tlp-upload-status');
    if (imageUploadCount > 0) {
      if (!status) { status = document.createElement('div'); status.id = 'tlp-upload-status'; status.setAttribute('role', 'status'); document.body.append(status); }
      status.textContent = '이미지 ' + imageUploadCount + '개 업로드 중…';
    } else status?.remove();
  } else if (message.type === 'editor-missing') {
    editorReady = false;
    markdownToolbar?.setEnabled(false);
    showError('티스토리 마크다운 입력창에 연결하지 못했습니다.');
  } else if (message.type === 'command-error' && typeof message.message === 'string') {
    showError(message.message);
  }
});

document.addEventListener('keydown', (event) => {
  if (!active || !editorReady || busy || event.isComposing || event.altKey || !(event.metaKey || event.ctrlKey) ||
    !(event.target instanceof Element) || !event.target.closest('.CodeMirror.cm-s-tistory-markdown')) return;
  const key = event.key.toLowerCase();
  let command: ToolbarCommand | undefined;
  if (key === 'b' && !event.shiftKey) command = { type: 'bold' };
  else if (key === 'i' && !event.shiftKey) command = { type: 'italic' };
  else if (key === 'u' && !event.shiftKey) command = { type: 'underline' };
  else if (key === 'x' && event.shiftKey) command = { type: 'strike' };
  if (command) {
    event.preventDefault();
    event.stopPropagation();
    sendToPage('capture-selection');
    sendToPage('command', command);
  } else if (key === 'k' && !event.shiftKey) {
    event.preventDefault();
    event.stopPropagation();
    document.querySelector<HTMLButtonElement>('#tlp-toolbar button[aria-label="링크 삽입"]')?.click();
  }
}, true);

ensureButton();
new MutationObserver(ensureButton).observe(document.documentElement, { childList: true, subtree: true });
window.setInterval(ensureButton, 1000);
