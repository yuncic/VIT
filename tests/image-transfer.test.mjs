import test from 'node:test';
import assert from 'node:assert/strict';
import { hasFilePayload, immediateImageFiles, readDroppedImageFiles } from '../.test-output/image-transfer.mjs';

const pngBytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 42, 99, 0, 255]);
const make = (name = 'screenshot.png', type = 'image/png', bytes = pngBytes) =>
  new File([bytes], name, { type, lastModified: 12345 });
const fileItem = file => ({ kind: 'file', type: file?.type ?? '', getAsFile: () => file });
const handleItem = promise => ({ kind: 'file', getAsFile: () => null, getAsFileSystemHandle: () => promise });
const handle = file => Promise.resolve({ kind: 'file', getFile: async () => file });
const arrayLike = values => Object.assign({ length: values.length }, values);
const never = () => new Promise(() => {});
const deferred = () => {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
};

test('normalizes PNG with empty and octet-stream MIME, preserving bytes and metadata', async () => {
  for (const type of ['', 'application/octet-stream']) {
    const original = make('Screenshot.PNG', type);
    const [image] = immediateImageFiles({ files: arrayLike([original]) });
    assert.notEqual(image, original);
    assert.equal(image.type, 'image/png');
    assert.equal(image.name, original.name);
    assert.equal(image.lastModified, original.lastModified);
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), pngBytes);
    assert.equal(original.type, type);
    assert.deepEqual(await readDroppedImageFiles({ files: [original] }).then(x => x.map(f => f.type)), ['image/png']);
  }
});

test('normalizes every supported raster filename extension', () => {
  const types = { png: 'png', jpg: 'jpeg', jpeg: 'jpeg', gif: 'gif', webp: 'webp',
    avif: 'avif', bmp: 'bmp', ico: 'x-icon', heic: 'heic', heif: 'heif', tiff: 'tiff' };
  for (const [ext, type] of Object.entries(types)) {
    assert.equal(immediateImageFiles({ files: [make(`image.${ext}`, '')] })[0].type, `image/${type}`);
  }
});

test('already typed raster Files are not copied', async () => {
  const image = make();
  assert.equal(immediateImageFiles({ files: [image] })[0], image);
  assert.equal((await readDroppedImageFiles({ files: [image] }))[0], image);
});

test('blocks nonimage MIME, SVG and SVGZ regardless of filename or MIME', async () => {
  const files = [make('bad.png', 'text/plain'), make('bad.jpg', 'application/pdf'),
    make('bad.svg', 'image/png'), make('bad.SVGZ', ''), make('bad.svgz', 'image/jpeg'),
    make('bad.png', 'image/svg+xml'), make('bad', 'image/svg+xml; charset=utf-8'),
    make('bad.bin', ''), make('bad', 'text/plain')];
  assert.deepEqual(immediateImageFiles({ files }), []);
  assert.deepEqual(await readDroppedImageFiles({ files }), []);
});

test('prefers a nonempty FileList without touching item getAsFile or duplicating it', async () => {
  const image = make();
  const data = { files: arrayLike([image]), items: [{ kind: 'file', getAsFile() { assert.fail('item file read'); } }] };
  assert.deepEqual(immediateImageFiles(data), [image]);
  assert.deepEqual(await readDroppedImageFiles(data), [image]);
});

test('preserves intentionally duplicated supplied FileList entries', async () => {
  const image = make();
  const data = { files: [image, image], items: [fileItem(image), fileItem(image)] };
  assert.deepEqual(immediateImageFiles(data), [image, image]);
  assert.deepEqual(await readDroppedImageFiles(data), [image, image]);
});

test('falls back from an empty or absent FileList to synchronous item files', async () => {
  const image = make();
  for (const files of [undefined, [], arrayLike([])]) {
    const data = { files, items: arrayLike([{ kind: 'string', getAsFile() { assert.fail('string read'); } }, fileItem(image)]) };
    assert.deepEqual(immediateImageFiles(data), [image]);
    assert.deepEqual(await readDroppedImageFiles(data), [image]);
  }
});

test('recognizes Files advertised while the data store is protected', () => {
  assert.equal(hasFilePayload(null), false);
  assert.equal(hasFilePayload({}), false);
  assert.equal(hasFilePayload({ types: arrayLike(['text/plain', 'Files']) }), true);
  assert.equal(hasFilePayload({ items: [{ kind: 'file', type: '' }] }), true);
  assert.equal(hasFilePayload({ files: [make()] }), true);
  assert.equal(hasFilePayload({ types: ['text/plain'], items: [{ kind: 'string' }] }), false);
});

test('captures handles, entries, and source lists synchronously before the caller protects them', async () => {
  const later = deferred();
  const image = make();
  let protectedStore = false;
  const calls = [];
  const items = [{ kind: 'file', getAsFile: () => null,
    getAsFileSystemHandle() { assert.equal(protectedStore, false); calls.push('handle'); return later.promise; },
    webkitGetAsEntry() { assert.equal(protectedStore, false); calls.push('entry'); return { isFile: true,
      file() { assert.equal(protectedStore, false); calls.push('entry.file'); } }; } }];
  const result = readDroppedImageFiles({ items });
  assert.deepEqual(calls, ['handle', 'entry', 'entry.file']);
  protectedStore = true;
  items.length = 0;
  later.resolve({ kind: 'file', getFile: async () => image });
  assert.deepEqual(await result, [image]);
});

test('uses an entry callback when a handle rejects', async () => {
  const image = make('entry.png', '');
  let callback;
  const result = readDroppedImageFiles({ items: [{ kind: 'file',
    getAsFileSystemHandle: () => Promise.reject(new Error('not supported')),
    webkitGetAsEntry: () => ({ isFile: true, file(ok) { callback = ok; } }) }] });
  assert.equal(typeof callback, 'function');
  callback(image);
  const files = await result;
  assert.equal(files[0].type, 'image/png');
  assert.equal(files[0].name, 'entry.png');
});

test('uses the first ready native image without duplicating its other access path', async () => {
  const primary = make('handle.png');
  const fallback = make('entry.png');
  const result = await readDroppedImageFiles({ items: [{ ...handleItem(handle(primary)),
    webkitGetAsEntry: () => ({ isFile: true, file: ok => ok(fallback) }) }] });
  assert.deepEqual(result, [fallback]);
});

test('falls back to an entry after a handle getFile rejection or nonimage', async () => {
  const image = make();
  for (const getFile of [() => Promise.reject(new Error('unavailable')), async () => make('bad.png', 'text/plain')]) {
    const result = await readDroppedImageFiles({ items: [{ kind: 'file',
      getAsFileSystemHandle: async () => ({ kind: 'file', getFile }),
      webkitGetAsEntry: () => ({ isFile: true, file: ok => ok(image) }) }] });
    assert.deepEqual(result, [image]);
  }
});

test('bounds unresolved handles and entry callbacks, keeping images already ready', async () => {
  const image = make('ready.png');
  const start = Date.now();
  const files = await readDroppedImageFiles({ items: [handleItem(never()), fileItem(image),
    { kind: 'file', webkitGetAsEntry: () => ({ isFile: true, file() {} }) }] }, 25);
  assert.deepEqual(files, [image]);
  assert.ok(Date.now() - start < 1000);
});

test('returns an already resolved entry at the deadline if the preferred handle hangs', async () => {
  const image = make();
  const result = await readDroppedImageFiles({ items: [{ ...handleItem(never()),
    webkitGetAsEntry: () => ({ isFile: true, file: ok => ok(image) }) }] }, 20);
  assert.deepEqual(result, [image]);
});

test('does not wait for a hanging entry once a valid handle is ready', async () => {
  const image = make();
  const result = await Promise.race([
    readDroppedImageFiles({ items: [{ ...handleItem(handle(image)),
      webkitGetAsEntry: () => ({ isFile: true, file() {} }) }] }, 500),
    new Promise((_, reject) => { const id = setTimeout(() => reject(new Error('hung')), 100); id.unref(); }),
  ]);
  assert.deepEqual(result, [image]);
});

test('individual synchronous throws, rejected handles, and entry errors do not discard other images', async () => {
  const image = make();
  const items = [
    { kind: 'file', getAsFile() { throw new Error('protected'); }, getAsFileSystemHandle() { throw new Error('unsupported'); }, webkitGetAsEntry() { throw new Error('unsupported'); } },
    handleItem(Promise.reject(new Error('rejected'))),
    { kind: 'file', webkitGetAsEntry: () => ({ isFile: true, file(_ok, error) { error(new Error('failed')); } }) },
    fileItem(image),
  ];
  assert.deepEqual(await readDroppedImageFiles({ items }), [image]);
});

test('rejects directory handles and directory entries without reading them', async () => {
  const items = [{ kind: 'file',
    getAsFileSystemHandle: async () => ({ kind: 'directory', getFile() { assert.fail('directory handle read'); } }),
    webkitGetAsEntry: () => ({ isFile: false, file() { assert.fail('directory entry read'); } }) }];
  assert.deepEqual(await readDroppedImageFiles({ items }), []);
});

test('maintains item order even when native handles resolve out of order', async () => {
  const first = deferred();
  const second = deferred();
  const a = make('first.png'); const b = make('middle.png'); const c = make('last.png');
  const result = readDroppedImageFiles({ items: [handleItem(first.promise), fileItem(b), handleItem(second.promise)] });
  second.resolve({ kind: 'file', getFile: async () => c });
  first.resolve({ kind: 'file', getFile: async () => a });
  assert.deepEqual(await result, [a, b, c]);
});

test('deduplicates native fallback against a partial FileList without losing supplied duplicates', async () => {
  const a = make('existing.png'); const b = make('promised.png');
  const duplicate = make('existing.png', '');
  const items = [handleItem(handle(duplicate)), handleItem(handle(a)), handleItem(handle(b))];
  assert.deepEqual(await readDroppedImageFiles({ files: [a, a], items }), [a, a, b]);
});

test('deduplicates repeated fallback representations', async () => {
  const image = make();
  assert.deepEqual(await readDroppedImageFiles({ items: [handleItem(handle(image)), handleItem(handle(image))] }), [image]);
});

test('sniffs extensionless PNG/JPEG/GIF/WebP/BMP/AVIF files and preserves their bytes', async () => {
  const cases = [
    ['image/png', pngBytes],
    ['image/jpeg', Uint8Array.from([255, 216, 255, 225, 1])],
    ['image/gif', new TextEncoder().encode('GIF89a12345')],
    ['image/webp', new TextEncoder().encode('RIFFxxxxWEBPxxxx')],
    ['image/bmp', new TextEncoder().encode('BM1234')],
    ['image/avif', new TextEncoder().encode('0000ftypavif0000')],
  ];
  for (const [type, bytes] of cases) {
    const original = make('Screenshot', 'application/octet-stream', bytes);
    assert.deepEqual(immediateImageFiles({ files: [original] }), []);
    const [image] = await readDroppedImageFiles({ files: [original] });
    assert.equal(image.type, type);
    assert.equal(image.name, 'Screenshot');
    assert.equal(image.lastModified, original.lastModified);
    assert.deepEqual(new Uint8Array(await image.arrayBuffer()), bytes);
  }
});

test('ignores text-only transfer payloads and unsupported extensionless bytes', async () => {
  const data = { types: ['text/plain', 'text/html'], items: [{ kind: 'string', type: 'text/html',
    getAsFile() { assert.fail('text read'); }, getAsFileSystemHandle() { assert.fail('text handle'); } }] };
  assert.deepEqual(immediateImageFiles(data), []);
  assert.deepEqual(await readDroppedImageFiles(data), []);
  assert.deepEqual(await readDroppedImageFiles({ files: [make('Screenshot', '', new TextEncoder().encode('not image'))] }), []);
});

test('bounds a stalled extensionless file sniff and returns ready files', async () => {
  const stalled = make('Screenshot', '');
  Object.defineProperty(stalled, 'slice', { value: () => ({ arrayBuffer: never }) });
  const image = make();
  assert.deepEqual(await readDroppedImageFiles({ files: [stalled, image] }, 20), [image]);
});

test('does not duplicate a later materialized item through an earlier native fallback', async () => {
  const image = make();
  assert.deepEqual(await readDroppedImageFiles({ items: [handleItem(handle(image)), fileItem(image)] }), [image]);
});

test('unknown extensions cannot resolve to inherited object properties', async () => {
  const files = ['constructor', '__proto__', 'toString'].map(ext => make('bad.' + ext, ''));
  assert.deepEqual(immediateImageFiles({ files }), []);
  assert.deepEqual(await readDroppedImageFiles({ files }), []);
});

test('the default native promise deadline is exactly ten seconds', async context => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const result = readDroppedImageFiles({ items: [handleItem(never())] });
  let settled = false;
  void result.then(() => { settled = true; });
  context.mock.timers.tick(9999);
  await Promise.resolve();
  assert.equal(settled, false);
  context.mock.timers.tick(1);
  assert.deepEqual(await result, []);
});

test('zero-byte promised FileList falls back to materialized file handle', async () => {
  const empty = new File([], 'capture.png', {type:'image/png'});
  const ready = new File(['ready-image'], 'capture.png', {type:'image/png'});
  const data = {types:['Files'],files:[empty],items:[{kind:'file',getAsFile:()=>empty,getAsFileSystemHandle:async()=>({kind:'file',getFile:async()=>ready})}]};
  assert.equal(immediateImageFiles(data).length,0);
  const images = await readDroppedImageFiles(data,100);
  assert.equal(images.length,1);assert.equal(await images[0].text(),'ready-image');
});

test('zero-byte item files capture native paths synchronously without a FileList', async () => {
  for (const files of [undefined, []]) {
    const pending = deferred();
    const empty = new File([], 'capture.png', { type: 'image/png' });
    const ready = make('capture.png');
    const calls = [];
    const items = [{ kind: 'file', getAsFile: () => empty,
      getAsFileSystemHandle() { calls.push('handle'); return pending.promise; },
      webkitGetAsEntry() { calls.push('entry'); return { isFile: true, file() { calls.push('entry.file'); } }; },
    }];
    const result = readDroppedImageFiles({ files, items }, 100);
    const captured = [...calls];
    // The drop data store can disappear before the native file materializes.
    items.length = 0;
    pending.resolve({ kind: 'file', getFile: async () => ready });
    const images = await result;
    assert.deepEqual(captured, ['handle', 'entry', 'entry.file']);
    assert.deepEqual(images, [ready]);
  }
});

test('zero-byte item uses its entry when the native file handle rejects', async () => {
  const empty = new File([], 'capture.png', { type: 'image/png' });
  const ready = make('capture.png');
  const images = await readDroppedImageFiles({ items: [{ kind: 'file', getAsFile: () => empty,
    getAsFileSystemHandle: () => Promise.reject(new Error('handle unavailable')),
    webkitGetAsEntry: () => ({ isFile: true, file: ok => ok(ready) }),
  }] }, 100);
  assert.deepEqual(images, [ready]);
});

test('an unresolved zero-byte item keeps ready images at the read deadline', async () => {
  const ready = make('ready.png');
  const empty = new File([], 'capture.png', { type: 'image/png' });
  let captured = false;
  const images = await readDroppedImageFiles({ items: [fileItem(ready), {
    kind: 'file', getAsFile: () => empty,
    getAsFileSystemHandle() { captured = true; return never(); },
  }] }, 20);
  assert.equal(captured, true);
  assert.deepEqual(images, [ready]);
});

test('usable file entry wins immediately over a never-resolving handle', async () => {
  const ready = new File(['ready-image'], 'capture.png', {type:'image/png'});
  const data = {types:['Files'],items:[{kind:'file',getAsFile:()=>null,getAsFileSystemHandle:()=>new Promise(()=>{}),webkitGetAsEntry:()=>({isFile:true,file:ok=>ok(ready)})}]};
  const images = await Promise.race([readDroppedImageFiles(data,10000),new Promise((_,reject)=>setTimeout(()=>reject(new Error('entry blocked by pending handle')),200))]);
  assert.equal(images.length,1);
});
