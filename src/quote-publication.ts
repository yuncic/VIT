/** Only Tistory's generated Markdown quote wrapper is changed, never raw HTML quotes. */
const nativeQuote = /^<blockquote\s+data-ke-style=(["'])style1\1\s*>$/i;
const nativePrefix = /^\s*<p\s+data-ke-size=(["'])size16\1\s*>\s*<span\s+style="font-family:\s*'Noto Serif KR';?"\s*>/i;
const quoteTag = '<blockquote data-ke-style="style2" style="border:0;border-left:4px solid #d1d5db;padding:0.15em 0 0.15em 1em;margin:1.2em 0;background:none;color:inherit;text-align:left">';
const rawTags = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'pre', 'code']);
function tagEnd(source: string, start: number): number {
  let quote = '';
  for (let i = start + 1; i < source.length; i += 1) {
    const c = source[i];
    if (quote) { if (c === quote) quote = ''; }
    else if (c === '"' || c === "'") quote = c;
    else if (c === '>') return i + 1;
  }
  return source.length;
}
export function normalizeNativeMarkdownQuotes(source: string): string {
  if (!/\bdata-ke-style\s*=\s*["']style1["']/i.test(source)) return source;
  let result = '', previous = 0, cursor = 0;
  while (cursor < source.length) {
    const start = source.indexOf('<', cursor);
    if (start < 0) break;
    if (source.startsWith('<!--', start)) {
      const end = source.indexOf('-->', start + 4);
      cursor = end < 0 ? source.length : end + 3; continue;
    }
    if (source.startsWith('<![CDATA[', start)) {
      const end = source.indexOf(']]>', start + 9);
      cursor = end < 0 ? source.length : end + 3; continue;
    }
    const end = tagEnd(source, start);
    const tag = source.slice(start, end);
    const name = /^<([a-z][a-z0-9:-]*)\b/i.exec(tag)?.[1].toLowerCase();
    if (name && rawTags.has(name)) {
      const closing = new RegExp('</' + name + '\\s*>', 'ig');
      closing.lastIndex = end;
      const match = closing.exec(source);
      cursor = match ? closing.lastIndex : source.length; continue;
    }
    if (name === 'plaintext') break;
    if (nativeQuote.test(tag) && nativePrefix.test(source.slice(end, end + 220))) {
      result += source.slice(previous, start) + quoteTag;
      previous = end;
    }
    cursor = Math.max(end, start + 1);
  }
  return previous ? result + source.slice(previous) : source;
}

const writePath = /^\/manage\/(?:post\.json|post\/\d+\.json|autosave|drafts(?:\/\d+)?)\/?$/;
export function isPublicationWrite(url: string, method: string, origin: string): boolean {
  if (!['POST', 'PUT'].includes(method.toUpperCase())) return false;
  try {
    const target = new URL(url, origin);
    return target.origin === origin && (writePath.test(target.pathname) || /^\/(?:m\/)?preview\/editor$/.test(target.pathname));
  } catch { return false; }
}
export function normalizePublicationBody(url: string, method: string, body: unknown, origin: string): unknown {
  if (typeof body !== 'string' || !isPublicationWrite(url, method, origin)) return body;
  try {
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return body;
    const record = parsed as Record<string, unknown>;
    if (typeof record.content !== 'string') return body;
    const content = normalizeNativeMarkdownQuotes(record.content);
    return content === record.content ? body : JSON.stringify({ ...record, content });
  } catch { return body; }
}

interface NativeQuoteEditor {
  id: string;
  on(name: string, listener: (event: {content: string}) => void): void;
  off?(name: string, listener: (event: {content: string}) => void): void;
}
/** A tab-local adapter. Native save handlers, Markdown, selection and undo are untouched. */
export function installQuotePublicationAdapter(target: Window & typeof globalThis, isMarkdown: () => boolean) {
  const origin = target.location.origin;
  const prototype = target.XMLHttpRequest.prototype;
  const originalOpen = prototype.open, originalSend = prototype.send;
  const originalFetch = target.fetch;
  const requests = new WeakMap<XMLHttpRequest, {url: string; method: string}>();
  const open: typeof prototype.open = function(this: XMLHttpRequest, method: string, url: string | URL, ...rest: unknown[]) {
    requests.set(this, { url: String(url), method });
    Reflect.apply(originalOpen, this, [method, url, ...rest]);
  };
  const send: typeof prototype.send = function(this: XMLHttpRequest, body?: Document | XMLHttpRequestBodyInit | null) {
    const request = requests.get(this);
    const next = request && isMarkdown() ? normalizePublicationBody(request.url, request.method, body, origin) : body;
    Reflect.apply(originalSend, this, [next]);
  };
  const fetch: typeof target.fetch = function(input: RequestInfo | URL, init?: RequestInit) {
    const method = init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');
    const url = typeof input === 'object' && 'url' in input ? input.url : String(input);
    if (isMarkdown() && typeof init?.body === 'string') {
      const body = normalizePublicationBody(url, method, init.body, origin) as string;
      if (body !== init.body) return Reflect.apply(originalFetch, target, [input, { ...init, body }]);
    }
    return Reflect.apply(originalFetch, target, [input, init]);
  };
  prototype.open = open;
  prototype.send = send;
  target.fetch = fetch;
  let native: NativeQuoteEditor | undefined;
  function beforeSet(event: {content: string}) {
    if (typeof event.content === 'string') event.content = normalizeNativeMarkdownQuotes(event.content);
  }
  function connectNativeEditor() {
    const tiny = (target as unknown as {tinymce?: {editors?: NativeQuoteEditor[]}}).tinymce;
    const next = tiny?.editors?.find(editor => editor.id === 'editor-tistory' && typeof editor.on === 'function');
    if (next === native) return;
    native?.off?.('BeforeSetContent', beforeSet);
    native = next;
    native?.on('BeforeSetContent', beforeSet);
  }
  connectNativeEditor();
  return {
    connectNativeEditor,
    destroy() {
      native?.off?.('BeforeSetContent', beforeSet);
      if (prototype.open === open) prototype.open = originalOpen;
      if (prototype.send === send) prototype.send = originalSend;
      if (target.fetch === fetch) target.fetch = originalFetch;
    },
  };
}
