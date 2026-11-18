export interface Position { line: number; ch: number }
export interface ImagePasteEditor {
  getValue(): string;
  getCursor(which: 'from' | 'to'): Position;
  indexFromPos(p: Position): number;
  posFromIndex(n: number): Position;
  getRange(from: Position, to: Position): string;
  replaceRange(text: string, from: Position, to: Position, origin?: string): void;
  operation(fn: () => void): void;
  changeGeneration?(close: boolean): number;
  setBookmark(pos: Position, options?: object): { find(): Position | undefined; clear(): void };
  markText(from: Position, to: Position, options?: object): {
    find(): { from: Position; to: Position } | undefined; clear(): void;
  };
}
export interface NativeImageUploadSettings {
  upload_handler(file: File, success: (data: unknown) => void, error: (reason: unknown) => void): unknown;
  upload_callback?: (event: { status: 'start' | 'end' }) => void;
  max_size?: number;
}
interface Options {
  getEditor(): ImagePasteEditor | null;
  getUploadSettings(): NativeImageUploadSettings | null;
  onUploadState(pending: number): void;
  onError(message: string): void;
  onUploaded(macro: string, url: string): void;
  onChange(): void;
  timeoutMs?: number;
}
type Uploaded = { macro: string; url: string };
type Target = { range(): { from: Position; to: Position } | undefined; clear(): void; move(position: Position): void; original: string };
type Batch = { files: File[]; cm: ImagePasteEditor; settings: NativeImageUploadSettings; target: Target };
const defaultMaxSize = 20 * 1024 * 1024;
// These characters can escape the native macro grammar or introduce HTML.
const unsafeToken = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\[\]|#&<>"'`\\]/;
function token(value: unknown): value is string {
  if (typeof value !== 'string' || !value.trim() || value.length > 1024 || unsafeToken.test(value)) return false;
  // Also disallow escaped grammar/control characters, without changing native filenames.
  let decoded = value;
  for (let i = 0; i < 3; i++) {
    try {
      const next = decodeURIComponent(decoded);
      if (unsafeToken.test(next)) return false;
      if (next === decoded) break;
      decoded = next;
    } catch { break; }
  }
  return true;
}
function uploaded(data: unknown): Uploaded {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid native image response.');
  const { key, filename, url } = data as Record<string, unknown>;
  if (!token(key) || !token(filename) || typeof url !== 'string' || url.length > 8192 ||
      !/^https?:\/\//i.test(url) || /[\s\u0000-\u001f\u007f-\u009f<>"'`\\]/.test(url)) throw new Error('Unsafe native image response.');
  const parsed = new URL(url);
  if (!['http:', 'https:'].includes(parsed.protocol) || !parsed.hostname || parsed.username || parsed.password) throw new Error('Invalid image URL.');
  return { macro: '[##_Image|kage@' + key + '/' + filename + '|alignCenter|width="100%"|_##]', url };
}
function separated(source: string, start: number, end: number, macros: string[]): string {
  const left = source.slice(0, start);
  const right = source.slice(end);
  // Count existing blank lines, including whitespace-only lines and CRLF.
  const before = left.match(/(?:\r?\n[ \t]*)+$/)?.[0] ?? '';
  const after = right.match(/^(?:[ \t]*\r?\n)+/)?.[0] ?? '';
  const count = (s: string) => (s.match(/\n/g) ?? []).length;
  const prefix = /\S/.test(left) ? '\n'.repeat(Math.max(0, 2 - count(before))) : '';
  const suffix = /\S/.test(right) ? '\n'.repeat(Math.max(0, 2 - count(after))) : '';
  return prefix + macros.join('\n\n') + suffix;
}
/** No listeners or transport: the caller supplies Tistory's authenticated upload hook. */
export function createImagePasteController(options: Options): {
  enqueue(files: File[], cm: ImagePasteEditor, range?: {from: Position; to: Position}): boolean;
  whenIdle(): Promise<void>;
  dispose(): void;
} {
  let disposed = false;
  let running = false;
  let pending = 0;
  let active: Batch | undefined;
  let cancelUpload: (() => void) | undefined;
  const queue: Batch[] = [];
  const idle: Array<() => void> = [];
  // Consumer UI callbacks must not break cleanup or leave a rejected worker behind.
  const notify = (fn: () => void) => { try { fn(); } catch { /* isolated consumer */ } };
  const error = (message: string) => notify(() => options.onError(message));
  const state = () => notify(() => options.onUploadState(pending));
  const clear = (target: Target) => notify(() => target.clear());
  const timeout = typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
    ? options.timeoutMs : 60_000;

  function upload(file: File, settings: NativeImageUploadSettings): Promise<Uploaded | null> {
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (result: Uploaded | null, message?: string) => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        cancelUpload = undefined;
        notify(() => settings.upload_callback?.({ status: 'end' }));
        pending = Math.max(0, pending - 1);
        state();
        if (message && !disposed) error(message);
        resolve(result);
      };
      const fail = (_reason: unknown) => finish(null, '이미지를 업로드하지 못했습니다: ' + file.name);
      cancelUpload = () => finish(null);
      timer = setTimeout(() => finish(null, '이미지 업로드 시간이 초과되었습니다: ' + file.name + '. 중복 업로드를 막기 위해 자동으로 재시도하지 않았습니다.'), timeout);
      notify(() => settings.upload_callback?.({ status: 'start' }));
      if (disposed) { finish(null); return; }
      try {
        const returned = settings.upload_handler(file, (data) => {
          if (settled) return;
          try { finish(uploaded(data)); }
          catch { finish(null, '티스토리의 이미지 업로드 응답을 확인하지 못했습니다: ' + file.name); }
        }, fail);
        // Native returns undefined. If a different hook returns a promise, consume
        // rejection only; fulfillment is NOT the native success callback.
        if (returned && typeof (returned as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(returned).catch(fail);
        }
      } catch (reason) { fail(reason); }
    });
  }
  function apply(batch: Batch, results: Uploaded[]) {
    if (disposed || !results.length || options.getEditor() !== batch.cm) return;
    const range = batch.target.range();
    if (!range || batch.cm.getRange(range.from, range.to) !== batch.target.original) { error('업로드 중 붙여넣을 영역이 변경되어 이미지를 삽입하지 않았습니다.'); return; }
    const from = batch.cm.indexFromPos(range.from);
    const to = batch.cm.indexFromPos(range.to);
    if (from > to || (batch.target.original.length > 0 && from === to)) return;
    const text = separated(batch.cm.getValue(), from, to, results.map((r) => r.macro));
    // Separate paste events queued at the same point must follow one another.
    // CM5 insertLeft:false correctly keeps a bookmark before text the user types,
    // so rebase only other pending pastes sharing this exact original target.
    const following = queue.filter((next) => {
      if (next.cm !== batch.cm || next.target.original !== batch.target.original) return false;
      const target = next.target.range();
      return target && batch.cm.indexFromPos(target.from) === from && batch.cm.indexFromPos(target.to) === to;
    }).map((next) => next.target);
    batch.cm.changeGeneration?.(true);
    try {
      batch.cm.operation(() => {
        batch.cm.replaceRange(text, range.from, range.to, '+input');
        const end = batch.cm.posFromIndex(from + text.length);
        for (const target of following) target.move(end);
      });
    } finally { batch.cm.changeGeneration?.(true); }
    notify(() => options.onChange());
  }
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (!disposed && queue.length) {
        const batch = queue.shift()!;
        active = batch;
        const results: Uploaded[] = [];
        try {
          for (const file of batch.files) {
            if (disposed) break;
            const result = await upload(file, batch.settings);
            if (result && !disposed) {
              results.push(result);
              notify(() => options.onUploaded(result.macro, result.url));
            }
          }
          apply(batch, results);
        } catch { if (!disposed) error('업로드한 이미지를 입력창에 삽입하지 못했습니다.'); }
        finally { clear(batch.target); active = undefined; }
      }
    } finally {
      running = false;
      if (!queue.length && pending === 0) idle.splice(0).forEach((resolve) => resolve());
    }
  }
  return {
    enqueue(files, cm, range) {
      if (disposed) return false;
      if (!files.length || files.length > 10) { error('이미지는 한 번에 1개부터 10개까지 붙여넣을 수 있습니다.'); return false; }
      let settings: NativeImageUploadSettings | null;
      try { settings = options.getUploadSettings(); }
      catch { settings = null; }
      if (!settings || typeof settings.upload_handler !== 'function') { error('티스토리 이미지 업로더에 연결하지 못했습니다. 잠시 후 다시 시도해 주세요.'); return false; }
      const max = typeof settings.max_size === 'number' && Number.isFinite(settings.max_size) && settings.max_size > 0
        ? settings.max_size : defaultMaxSize;
      for (const file of files) {
        if (!/^image\/[a-z0-9.+-]+$/i.test(file.type) || /svg/i.test(file.type) || /\.svgz?$/i.test(file.name)) {
          error('SVG를 제외한 이미지 파일만 붙여넣을 수 있습니다: ' + file.name); return false;
        }
        if (file.size > max) { error('이미지가 업로드 제한(' + Math.round(max / 1024 / 1024) + 'MB)을 초과합니다: ' + file.name); return false; }
      }
      let target: Target;
      try {
        const from = range?.from ?? cm.getCursor('from');
        const to = range?.to ?? cm.getCursor('to');
        const original = cm.getRange(from, to);
        let locate: () => { from: Position; to: Position } | undefined;
        let release: () => void;
        const bookmarkAt = (position: Position) => {
          const bookmark = cm.setBookmark(position, { insertLeft: false });
          locate = () => { const p = bookmark.find(); return p ? { from: p, to: p } : undefined; };
          release = () => bookmark.clear();
        };
        if (cm.indexFromPos(from) === cm.indexFromPos(to)) bookmarkAt(from);
        else {
          const mark = cm.markText(from, to, { inclusiveLeft: false, inclusiveRight: false, clearWhenEmpty: true });
          locate = () => mark.find(); release = () => mark.clear();
        }
        target = { original, range: () => locate(), clear: () => release(), move(position) {
          release(); bookmarkAt(position); target.original = '';
        } };
      } catch { error('이미지를 붙여넣을 위치를 확인하지 못했습니다.'); return false; }
      queue.push({ files: [...files], cm, settings, target });
      pending += files.length;
      state();
      // drain catches all work failures; callback errors cannot reject it.
      void drain();
      return true;
    },
    whenIdle() {
      if (!running && !queue.length && pending === 0) return Promise.resolve();
      return new Promise<void>((resolve) => idle.push(resolve));
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const batch of queue.splice(0)) clear(batch.target);
      if (active) clear(active.target);
      cancelUpload?.();
      pending = 0;
      state();
      if (!running) idle.splice(0).forEach((resolve) => resolve());
    },
  };
}
