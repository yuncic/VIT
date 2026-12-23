export interface TransferItem {
  kind: string;
  type?: string;
  getAsFile?(): File | null;
  getAsFileSystemHandle?(): Promise<{ kind: string; getFile?(): Promise<File> } | null>;
  webkitGetAsEntry?(): {
    isFile: boolean;
    file?(ok: (f: File) => void, error: (e: unknown) => void): void;
  } | null;
}

export interface ImageTransfer {
  files?: ArrayLike<File>;
  items?: ArrayLike<TransferItem>;
  types?: ArrayLike<string>;
}

const rasterTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', avif: 'image/avif', bmp: 'image/bmp', ico: 'image/x-icon',
  heic: 'image/heic', heif: 'image/heif', tiff: 'image/tiff',
};

function safely<T>(read: () => T): T | undefined {
  try { return read(); } catch { return undefined; }
}

function list<T>(read: () => ArrayLike<T> | undefined): T[] {
  return safely(() => Array.from(read() ?? [])) ?? [];
}

export function hasFilePayload(data: ImageTransfer | null): boolean {
  return !!data && (list(() => data.files).length > 0 ||
    list(() => data.items).some(item => item.kind === 'file') ||
    list(() => data.types).some(type => type.toLowerCase() === 'files'));
}

function mime(file: File): string {
  return file.type.toLowerCase().split(';', 1)[0].trim();
}

function extension(file: File): string {
  return /\.([^./\\]+)$/.exec(file.name)?.[1].toLowerCase() ?? '';
}

function generic(type: string): boolean {
  return type === '' || type === 'application/octet-stream';
}

function withType(file: File, type: string): File {
  return new File([file], file.name, { type, lastModified: file.lastModified });
}

function imageFile(file: File): File | null {
  if (!Number.isFinite(file.size) || file.size <= 0) return null;
  const type = mime(file);
  const ext = extension(file);
  if (ext === 'svg' || ext === 'svgz' || type.includes('svg')) return null;
  if (type.startsWith('image/')) return file;
  const inferred = generic(type) && Object.hasOwn(rasterTypes, ext) ? rasterTypes[ext] : undefined;
  return inferred ? withType(file, inferred) : null;
}

export function immediateImageFiles(data: ImageTransfer): File[] {
  const files = list(() => data.files);
  const candidates = files.length ? files : list(() => data.items)
    .filter(item => item.kind === 'file')
    .map(item => safely(() => item.getAsFile?.()) ?? null);
  return candidates.flatMap(file => file ? (safely(() => imageFile(file)) ?? []) : []);
}

// Only extensionless, untyped native files need sniffing. Read no more than 32 bytes.
async function identify(file: File | null): Promise<File | null> {
  if (!file) return null;
  try {
    const immediate = imageFile(file);
    if (immediate || !generic(mime(file)) || extension(file)) return immediate;
    const bytes = new Uint8Array(await file.slice(0, 32).arrayBuffer());
    const text = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
    let type = '';
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((b, i) => bytes[i] === b)) type = 'image/png';
    else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) type = 'image/jpeg';
    else if (['GIF87a', 'GIF89a'].includes(text(0, 6))) type = 'image/gif';
    else if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') type = 'image/webp';
    else if (text(0, 2) === 'BM') type = 'image/bmp';
    else if (text(4, 8) === 'ftyp' && [8, 16, 20, 24, 28]
      .some(offset => ['avif', 'avis'].includes(text(offset, offset + 4)))) type = 'image/avif';
    return type ? withType(file, type) : null;
  } catch { return null; }
}

interface CapturedFile {
  file?: File;
  handle?: Promise<File | null>;
  entry?: Promise<File | null>;
}

function nativeFile(item: TransferItem): CapturedFile {
  // Both access paths must be initiated while the drop data store is readable.
  const handle = safely(() => Promise.resolve(item.getAsFileSystemHandle?.() ?? null)
    .then(value => value?.kind === 'file' ? value.getFile?.() ?? null : null)
    .catch(() => null)) ?? Promise.resolve(null);
  const entry = new Promise<File | null>(resolve => {
    try {
      const value = item.webkitGetAsEntry?.();
      if (value?.isFile && value.file) value.file(resolve, () => resolve(null));
      else resolve(null);
    } catch { resolve(null); }
  });
  return { handle, entry };
}

export async function readDroppedImageFiles(data: ImageTransfer, timeoutMs = 10_000): Promise<File[]> {
  const supplied = list(() => data.files);
  const items = list(() => data.items).filter(item => item.kind === 'file');
  const sources: CapturedFile[] = supplied.map(file => ({ file }));
  if (!supplied.length) {
    for (const item of items) {
      const file = safely(() => item.getAsFile?.());
      // A zero-byte File can be a native promise placeholder, not a readable image.
      sources.push(file && file.size > 0 ? { file } : nativeFile(item));
    }
  } else if (supplied.length < items.length || supplied.some(file => file.size <= 0)) {
    // A partial FileList can coexist with native promises. Deduplicate only fallbacks.
    sources.push(...items.map(nativeFile));
  }
  if (!sources.length) return [];

  const results: (File | null)[] = sources.map(() => null);
  const entries: (File | null)[] = sources.map(() => null);
  const pending = sources.map(async (source, i) => {
    if (source.file) { results[i] = await identify(source.file); return; }
    const entry = (source.entry ?? Promise.resolve(null)).then(identify)
      .then(file => (entries[i] = file));
    // Native providers can leave one access path pending even when the other
    // already yielded a usable image. Take the first successful path, not null.
    const handle = (source.handle ?? Promise.resolve(null)).then(identify);
    results[i] = await Promise.any([handle, entry].map(promise => promise.then(file => {
      if (!file) throw new Error('No image in this native access path.');
      return file;
    }))).catch(() => null);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = Number.isFinite(timeoutMs) ? Math.max(0, timeoutMs) : 10_000;
  try {
    await Promise.race([
      Promise.all(pending),
      new Promise<void>(resolve => { timer = setTimeout(resolve, timeout); }),
    ]);
  } finally { clearTimeout(timer); }

  const keyOf = (file: File) => JSON.stringify([file.name, file.size, file.lastModified]);
  // A fallback may precede its immediate representation in the original item order.
  const seen = new Set(sources.flatMap((source, i) =>
    source.file && results[i] ? [keyOf(results[i])] : []));
  return sources.flatMap((source, i) => {
    const file = results[i] ?? entries[i];
    if (!file) return [];
    const key = keyOf(file);
    if (!source.file && seen.has(key)) return [];
    seen.add(key);
    return [file];
  });
}
