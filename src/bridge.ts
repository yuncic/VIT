import { installQuotePublicationAdapter } from './quote-publication';
import { readEditorPosition, editorTopForPosition, parseScrollPosition, type ScrollEditor } from './scroll-sync';
import { applyMarkdownCommand, type MarkdownCommand } from './markdown-commands';
import { applyRichCommand, type RichCommand } from './rich-commands';
import { createImagePasteController, type ImagePasteEditor, type Position } from './image-paste';
import { getNativeImageUploadSettings, rememberNativeImage, resolveNativeImages } from './tistory-media';
import { createImageDropController, type ImageDropEditor } from './image-drop';
import { hasFilePayload, immediateImageFiles } from './image-transfer';

type EditorCommand = MarkdownCommand | RichCommand | { type: 'undo' } | { type: 'redo' };
type CodeMirrorEditor = ImageDropEditor & Partial<ScrollEditor> & {
  getValue(): string;
  getCursor(which: 'from' | 'to'): Position;
  listSelections?(): { anchor: Position; head: Position }[];
  indexFromPos(position: Position): number;
  posFromIndex(index: number): Position;
  replaceRange(text: string, from: Position, to: Position, origin?: string): void;
  setSelection(from: Position, to: Position): void;
  operation(action: () => void): void;
  changeGeneration?(closeEvent: boolean): number;
  focus(): void;
  undo(): void;
  redo(): void;
  refresh?(): void;
  on(event: 'change' | 'scroll', listener: () => void): void;
  off(event: 'change' | 'scroll', listener: () => void): void;
};

const channel = 'tistory-live-preview';
let quotePublication: ReturnType<typeof installQuotePublicationAdapter> | null = null;
function preservePublishedQuotes(): void {
  if (!quotePublication) quotePublication = installQuotePublicationAdapter(window, () => {
    if (!/^\/manage\/(?:newpost|post\/\d+)(?:\/|$)/.test(location.pathname)) return false;
    return (document.getElementById('markdown-editor-container')?.getClientRects().length ?? 0) > 0;
  });
  else quotePublication.connectNativeEditor();
}
let editor: CodeMirrorEditor | null = null;
let captured: { source: string; from: number; to: number } | null = null;
let uploadingImages = 0;
let preparingDrops = 0;
let editorSizeObserver: ResizeObserver | null = null;
let editorLayoutFrame: number | undefined;
let sourceVersion = 0;
let publishedSource: string | undefined;
let editorScrollFrame: number | undefined;
let expectedEditorTop: number | null = null;
function scrollEditor(): (CodeMirrorEditor & ScrollEditor) | null {
  return editor && ['getScrollInfo', 'lineAtHeight', 'heightAtLine', 'lineCount', 'scrollTo'].every(key => typeof (editor as unknown as Record<string, unknown>)[key] === 'function') ? editor as CodeMirrorEditor & ScrollEditor : null;
}
function publishEditorPosition(reason: 'scroll' | 'layout' = 'scroll'): void {
  const cm = scrollEditor();
  if (!cm) return;
  if (reason === 'scroll' && expectedEditorTop !== null && Math.abs(cm.getScrollInfo().top - expectedEditorTop) <= 1) return;
  expectedEditorTop = null;
  window.postMessage({ channel, direction: 'from-page', type: 'editor-scroll', reason, position: readEditorPosition(cm, sourceVersion) }, location.origin);
}
function onEditorScroll(): void {
  if (editorScrollFrame !== undefined) return;
  editorScrollFrame = requestAnimationFrame(() => { editorScrollFrame = undefined; publishEditorPosition(); });
}
function publishImageUploadState(): void {
  window.postMessage({ channel, direction: 'from-page', type: 'image-upload-state', pending: uploadingImages + preparingDrops }, location.origin);
}
const imagePaste = createImagePasteController({
  getEditor: () => editor,
  getUploadSettings: getNativeImageUploadSettings,
  onUploadState(pending) { uploadingImages = pending; publishImageUploadState(); },
  onError: (message) => window.postMessage({ channel, direction: 'from-page', type: 'command-error', message }, location.origin),
  onUploaded(macro, url) {
    const images = rememberNativeImage(macro, url);
    window.postMessage({ channel, direction: 'from-page', type: 'images', images: { [macro]: images } }, location.origin);
  },
  onChange: publishSource,
});

function findEditor(): CodeMirrorEditor | null {
  const element = [...document.querySelectorAll<HTMLElement>('.CodeMirror.cm-s-tistory-markdown')]
    .find((candidate) => candidate.getClientRects().length > 0);
  return (element as (HTMLElement & { CodeMirror?: CodeMirrorEditor }) | undefined)?.CodeMirror ?? null;
}

function publishSource(): void {
  if (!editor) return;
  const value = editor.getValue();
  if (value !== publishedSource) { publishedSource = value; sourceVersion += 1; }
  window.postMessage({
    channel,
    direction: 'from-page',
    type: 'source',
    version: sourceVersion,
    source: value,
  }, location.origin);
}

function stop(): void {
  editorSizeObserver?.disconnect();
  editorSizeObserver = null;
  if (editorLayoutFrame !== undefined) cancelAnimationFrame(editorLayoutFrame);
  editorLayoutFrame = undefined;
  editor?.off('change', publishSource);
  editor?.off('scroll', onEditorScroll);
  if (editorScrollFrame !== undefined) cancelAnimationFrame(editorScrollFrame);
  editorScrollFrame = undefined;
  expectedEditorTop = null;
  editor = null;
  captured = null;
  imageDrop.leave();
}

function captureSelection() {
  if (!editor || typeof editor.getCursor !== 'function') return null;
  if ((editor.listSelections?.().length ?? 1) > 1) {
    throw new Error('여러 선택 영역에서는 한 영역씩 서식을 적용해 주세요.');
  }
  return {
    source: editor.getValue(),
    from: editor.indexFromPos(editor.getCursor('from')),
    to: editor.indexFromPos(editor.getCursor('to')),
  };
}

function parseCommand(value: unknown): EditorCommand {
  if (!value || typeof value !== 'object') throw new Error('지원하지 않는 편집 명령입니다.');
  const command = value as Record<string, unknown>;
  const simple = new Set([
    'bold', 'italic', 'strike', 'underline', 'inline-code', 'quote',
    'bullet-list', 'numbered-list', 'task-list', 'horizontal-rule', 'paragraph', 'undo', 'redo',
  ]);
  if (typeof command.type === 'string' && simple.has(command.type)) return { type: command.type } as EditorCommand;
  if (command.type === 'heading' && [1, 2, 3].includes(command.level as number)) {
    return { type: 'heading', level: command.level as 1 | 2 | 3 };
  }
  if ((command.type === 'link' || command.type === 'image') && typeof command.url === 'string' && command.url.length <= 4096 &&
    (command.label === undefined || (typeof command.label === 'string' && command.label.length <= 1000))) {
    return { type: command.type, url: command.url, ...(typeof command.label === 'string' ? { label: command.label } : {}) };
  }
  if (command.type === 'code-block' && (command.language === undefined ||
    (typeof command.language === 'string' && /^[a-z0-9_+-]{0,40}$/i.test(command.language)))) {
    return { type: 'code-block', ...(typeof command.language === 'string' ? { language: command.language } : {}) };
  }
  if (command.type === 'table' && Number.isInteger(command.rows) && Number.isInteger(command.columns) &&
    (command.rows as number) >= 1 && (command.rows as number) <= 10 && (command.columns as number) >= 2 && (command.columns as number) <= 6) {
    return { type: 'table', rows: command.rows as number, columns: command.columns as number };
  }
  if ((command.type === 'color' || command.type === 'highlight') && typeof command.value === 'string' && /^#[0-9a-f]{6}$/i.test(command.value)) {
    return { type: command.type, value: command.value };
  }
  if (command.type === 'font' && ['sans-serif', 'serif', 'monospace'].includes(command.value as string)) {
    return { type: 'font', value: command.value as 'sans-serif' | 'serif' | 'monospace' };
  }
  if (command.type === 'align' && ['left', 'center', 'right', 'justify'].includes(command.value as string)) {
    return { type: 'align', value: command.value as 'left' | 'center' | 'right' | 'justify' };
  }
  throw new Error('지원하지 않는 편집 명령이거나 입력값이 올바르지 않습니다.');
}

function isRichCommand(command: EditorCommand): command is RichCommand {
  return ['color', 'highlight', 'font', 'align'].includes(command.type);
}

function runCommand(command: EditorCommand): void {
  const cm = editor;
  if (!cm) throw new Error('마크다운 입력창에 연결되지 않았습니다.');
  if (command.type === 'undo' || command.type === 'redo') {
    cm[command.type]();
    captured = null;
    cm.focus();
    publishSource();
    return;
  }
  const range = captured?.source === cm.getValue() ? captured : captureSelection();
  if (!range) throw new Error('선택한 편집 영역을 확인하지 못했습니다.');
  const edit = isRichCommand(command)
    ? applyRichCommand(cm.getValue(), range.from, range.to, command)
    : applyMarkdownCommand(cm.getValue(), range.from, range.to, command);
  cm.changeGeneration?.(true);
  cm.operation(() => {
    // Tistory intentionally ignores the 'setValue' origin in its React wrapper.
    // A normal incremental input edit updates both CodeMirror and Tistory's content state.
    cm.replaceRange(edit.text, cm.posFromIndex(edit.from), cm.posFromIndex(edit.to), '+input');
    cm.setSelection(cm.posFromIndex(edit.selectionFrom), cm.posFromIndex(edit.selectionTo));
  });
  cm.changeGeneration?.(true);
  captured = captureSelection();
  cm.focus();
  publishSource();
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window || event.origin !== location.origin) return;
  const message = event.data;
  if (message?.channel !== channel || message.direction !== 'to-page') return;
  if (message.type === 'stop') { stop(); return; }
  if (message.type === 'start') {
    stop();
    editor = findEditor();
    if (!editor) {
      window.postMessage({ channel, direction: 'from-page', type: 'editor-missing' }, location.origin);
      return;
    }
    preservePublishedQuotes();
    editor.on('change', publishSource);
    editor.on('scroll', onEditorScroll);
    editor.refresh?.();
    const host = [...document.querySelectorAll<HTMLElement>('.CodeMirror.cm-s-tistory-markdown')].find(el => el.getClientRects().length > 0);
    if (host) {
      const current = editor;
      editorSizeObserver = new ResizeObserver(() => {
        if (editorLayoutFrame !== undefined) cancelAnimationFrame(editorLayoutFrame);
        editorLayoutFrame = requestAnimationFrame(() => {
          editorLayoutFrame = undefined;
          if (editor === current) { current.refresh?.(); publishEditorPosition('layout'); }
        });
      });
      editorSizeObserver.observe(host);
    }
    publishSource();
    return;
  }
  if (!editor) return;
  try {
    if (message.type === 'request-editor-scroll') { publishEditorPosition('layout'); return; }
    if (message.type === 'scroll-editor') {
      const position = parseScrollPosition(message.position);
      const cm = scrollEditor();
      if (position && position.version === sourceVersion && position.scrollable && cm) {
        // CodeMirror virtualizes wrapped line heights. Measure the destination
        // viewport before converting its source line to an exact pixel offset.
        const targetLine = position.progress === 1 ? cm.lineCount() - 1 : Math.min(cm.lineCount() - 1, Math.floor(position.line));
        cm.scrollIntoView?.({ line: Math.max(0, targetLine), ch: 0 }, 0);
        expectedEditorTop = editorTopForPosition(cm, position);
        cm.scrollTo(null, expectedEditorTop);
        expectedEditorTop = cm.getScrollInfo().top;
      }
      return;
    }
    if (message.type === 'resolve-images' && Array.isArray(message.images)) {
      const macros = message.images.filter((value: unknown): value is string => typeof value === 'string');
      window.postMessage({ channel, direction: 'from-page', type: 'images', images: resolveNativeImages(macros) }, location.origin);
    } else if (message.type === 'capture-selection') captured = captureSelection();
    else if (message.type === 'focus') editor.focus();
    else if (message.type === 'command') runCommand(parseCommand(message.command));
  } catch (error) {
    window.postMessage({
      channel, direction: 'from-page', type: 'command-error',
      message: error instanceof Error ? error.message : '서식을 적용하지 못했습니다.',
    }, location.origin);
  }
});


function clipboardImageUrl(value: string): string | undefined {
  if (!/^https?:\/\//i.test(value) || /[\u0000-\u001f\u007f-\u009f\\<>"`]/.test(value)) return;
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    return url.href;
  } catch { return; }
}

document.addEventListener('paste', (event: ClipboardEvent) => {
  const cm = editor;
  if (!cm || !(event.target instanceof Element) || !event.target.closest('.CodeMirror.cm-s-tistory-markdown')) return;
  const clipboard = event.clipboardData;
  if (!clipboard) return;
  const files = immediateImageFiles(clipboard);
  if (files.length) {
    event.preventDefault(); event.stopPropagation(); captured = null;
    imagePaste.enqueue(files, cm);
    return;
  }
  let urls: { url: string; label: string }[] = [];
  const html = clipboard.getData('text/html');
  if (html && /<img[\s/>]/i.test(html)) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    if (!doc.body.textContent?.trim()) for (const img of doc.images) {
      const url = clipboardImageUrl(img.getAttribute('src') ?? '');
      if (url) urls.push({ url, label: img.alt.slice(0, 1000) || '이미지' });
    }
  }
  if (!urls.length) {
    const url = clipboardImageUrl(clipboard.getData('text/plain').trim());
    if (url && /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i.test(new URL(url).pathname)) urls = [{ url, label: '이미지' }];
  }
  if (!urls.length) return;
  event.preventDefault(); event.stopPropagation();
  try {
    if (urls.length > 10) throw new Error('이미지는 한 번에 10개까지 붙여넣어 주세요.');
    const range = captureSelection();
    if (!range) return;
    const value = cm.getValue();
    const body = urls.map(({ url, label }) => applyMarkdownCommand('', 0, 0, { type: 'image', url, label }).text).join('\n\n');
    const before = value.slice(0, range.from), after = value.slice(range.to);
    const text = (before && !before.endsWith('\n\n') ? '\n\n' : '') + body + (after && !after.startsWith('\n\n') ? '\n\n' : '');
    cm.changeGeneration?.(true);
    cm.operation(() => {
      cm.replaceRange(text, cm.posFromIndex(range.from), cm.posFromIndex(range.to), '+input');
      const end = cm.posFromIndex(range.from + text.length);
      cm.setSelection(end, end);
    });
    cm.changeGeneration?.(true);
    captured = null;
    publishSource();
  } catch (error) {
    window.postMessage({ channel, direction: 'from-page', type: 'command-error', message: error instanceof Error ? error.message : '이미지를 붙여넣지 못했습니다.' }, location.origin);
  }
}, true);


function imageDropTarget(target: EventTarget | null): HTMLElement | null {
  return target instanceof Element ? target.closest<HTMLElement>('.CodeMirror.cm-s-tistory-markdown') : null;
}
const imageDrop = createImageDropController({
  getEditor: () => editor,
  enqueue: (files, cm, range) => { captured = null; return imagePaste.enqueue(files, cm, range); },
  beginRead() {
    const native = getNativeImageUploadSettings();
    preparingDrops += 1;
    try { native?.upload_callback?.({status: 'start'}); } catch { /* Native UI only. */ }
    publishImageUploadState();
    let finished = false;
    return () => {
      if (finished) return;
      finished = true;
      try { native?.upload_callback?.({status: 'end'}); } catch { /* Always release VIT's status. */ }
      preparingDrops = Math.max(0, preparingDrops - 1);
      // The uploader may start in this same turn. Avoid an intermediate enabled
      // VIT switch while handing a resolved native file promise to the uploader.
      queueMicrotask(publishImageUploadState);
    };
  },
  onHighlight(active) {
    document.querySelectorAll('.CodeMirror.cm-s-tistory-markdown').forEach((element) => element.classList.toggle('tlp-image-drop-target', active && element.getClientRects().length > 0));
  },
  onError: (message) => window.postMessage({channel, direction: 'from-page', type: 'command-error', message}, location.origin),
});
document.addEventListener('dragover', (event) => {
  if (!imageDropTarget(event.target)) return;
  if (imageDrop.dragOver(event) && event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
}, true);
document.addEventListener('drop', (event) => {
  if (!editor || !hasFilePayload(event.dataTransfer)) return;
  if (!imageDropTarget(event.target)) {
    event.preventDefault(); event.stopPropagation(); imageDrop.leave();
    window.postMessage({channel, direction: 'from-page', type: 'command-error', message: '이미지는 왼쪽 마크다운 입력창 안에 끌어다 놓아 주세요.'}, location.origin);
    return;
  }
  void imageDrop.drop(event);
}, true);
document.addEventListener('dragleave', (event) => {
  const host = imageDropTarget(event.target);
  if (host && event.relatedTarget instanceof Node && host.contains(event.relatedTarget)) return;
  imageDrop.leave();
}, true);
document.addEventListener('dragend', () => imageDrop.leave(), true);
window.addEventListener('blur', () => imageDrop.leave());
