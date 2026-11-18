import assert from 'node:assert/strict';
import test from 'node:test';
import MarkdownIt from 'markdown-it';
import { imagePreview } from '../.test-output/image-preview.mjs';

const simple = '[##_Image|kage@KEY/FILENAME|alignCenter|width="100%"|_##]';
const rich = '[##_Image|kage@abc/img.png?credential=SIGNED&expires=123|CDM|1.3|{"originWidth":1920,"originHeight":1080,"style":"alignCenter","caption":"설명"}_##]';
const grid = '[##_ImageGrid|kage@a/one.png,kage@b/two.jpg|CDM|1.3|{"style":"width:100%"}_##]';
const slide = '[##_ImageSlide|kage@a/one.png,kage@b/two.jpg|CDM|1.3|{"images":[{},{}]}_##]';
const message = '이미지 미리보기 주소를 확인하지 못했습니다.';
const create = () => new MarkdownIt({ html: false, linkify: true }).use(imagePreview);
const render = (source, env) => create().render(source, env);
const envFor = (macro, images) => ({ tistoryImages: { [macro]: images } });
const countImages = html => (html.match(/<img\b/g) ?? []).length;

for (const [name, macro] of [['simple', simple], ['rich JSON', rich], ['grid', grid], ['slide', slide]]) {
  test(`resolves the exact native ${name} macro with supplied descriptors`, () => {
    const src = 'https://images.example.test/photo.png?credential=abc%2Bdef&expires=123#original';
    const html = render(macro, envFor(macro, [{ src, alt: '사진', width: 640, height: 480 }]));
    assert.equal(html, '<p><img src="https://images.example.test/photo.png?credential=abc%2Bdef&amp;expires=123#original" alt="사진" width="640" height="480"></p>\n');
    assert.doesNotMatch(html, /kage@|\[##_|CDM/);
  });
}

test('renders multiple images in descriptor order and supports adjacent macros', () => {
  const env = { tistoryImages: {
    [grid]: [{ src: 'https://example.test/1.png' }, { src: 'http://example.test/2.jpg' }],
    [simple]: [{ src: 'https://example.test/3.webp' }],
  } };
  const html = render(grid + simple, env);
  assert.equal(countImages(html), 3);
  assert.ok(html.indexOf('/1.png') < html.indexOf('/2.jpg'));
  assert.ok(html.indexOf('/2.jpg') < html.indexOf('/3.webp'));
});

test('does not end macros at a delimiter inside JSON strings', () => {
  const macro = '[##_Image|kage@KEY/image.png|CDM|1.3|{"caption":"before _##] after \\"quote\\""}_##]';
  const html = render(macro, envFor(macro, [{ src: 'https://example.test/a.png' }]));
  assert.equal(countImages(html), 1);
  assert.doesNotMatch(html, /before|after|\[##_/);
});

for (const env of [undefined, {}, envFor(simple, []), envFor(simple, null), envFor(simple, {}), envFor(simple + ' ', [{ src: 'https://example.test/x.png' }])]) {
  test(`unresolved macros use readable text only (${JSON.stringify(env)})`, () => {
    assert.equal(render(simple, env), `<p>${message}</p>\n`);
  });
}

test('does not resolve inherited environment map entries', () => {
  const images = Object.create({ [simple]: [{ src: 'https://example.test/hidden.png' }] });
  assert.equal(render(simple, { tistoryImages: images }), `<p>${message}</p>\n`);
});

for (const src of [
  'javascript:alert(1)', 'java&#x73;cript:alert(1)', '&#106;avascript:alert(1)',
  'data:image/png;base64,AAAA', 'data:image/svg+xml,<svg onload=alert(1)>',
  '//example.test/x.png', '/x.png', 'file:///tmp/x.png', 'blob:https://example.test/x',
  'https://', 'https://[bad/x.png', 'https://example.test/\nx.png',
  'https://example.test/" onerror="alert(1)', 'https:\\example.test/x.png',
  'https://user:secret@example.test/x.png',
]) {
  test(`rejects hostile or unsupported environment src ${JSON.stringify(src)}`, () => {
    assert.equal(render(simple, envFor(simple, [{ src }])), `<p>${message}</p>\n`);
  });
}

test('escapes descriptor text and ignores arbitrary attrs, styles, HTML, and events', () => {
  const html = render(simple, envFor(simple, [{
    src: 'https://example.test/safe.png?a=1&b=2',
    alt: '" onerror="alert(1)<svg>', title: '<script>alert(2)</script>',
    caption: '</span><img src=x onerror=alert(3)> & **not markdown**',
    width: 200, height: 100, onerror: 'alert(4)', style: 'position:fixed',
    attrs: { src: 'javascript:alert(5)' }, html: '<script>alert(6)</script>',
  }]));
  assert.equal(countImages(html), 1);
  assert.match(html, /alt="&quot; onerror=&quot;alert\(1\)&lt;svg&gt;"/);
  assert.match(html, /title="&lt;script&gt;alert\(2\)&lt;\/script&gt;"/);
  assert.match(html, /<span class="vit-image-caption">&lt;\/span&gt;&lt;img src=x onerror=alert\(3\)&gt; &amp; \*\*not markdown\*\*<\/span>/);
  assert.doesNotMatch(html, /<script|<svg| style=| attrs=| html=| onerror="/);
});

test('invalid descriptors do not prevent valid siblings from rendering', () => {
  const html = render(grid, envFor(grid, [null, { src: 'https://example.test/a.png' }, { src: 'javascript:evil' }]));
  assert.equal(countImages(html), 1);
  assert.equal((html.match(new RegExp(message, 'g')) ?? []).length, 2);
});

for (const value of [0, -1, 10001, Infinity, NaN, 1.5, '100', '100%', '1" onload="evil']) {
  test(`omits invalid descriptor dimensions ${String(value)}`, () => {
    const html = render(simple, envFor(simple, [{ src: 'https://example.test/x.png', width: value, height: value }]));
    assert.equal(countImages(html), 1);
    assert.doesNotMatch(html, / width=| height=/);
  });
}

test('keeps positive bounded dimensions and ignores invalid text types', () => {
  const html = render(simple, envFor(simple, [{ src: 'https://example.test/x.png', width: 1, height: 10000, alt: {}, title: [], caption: 123 }]));
  assert.equal(html, '<p><img src="https://example.test/x.png" alt="" width="1" height="10000"></p>\n');
});

test('canonicalizes valid inline HTML images and drops non-whitelisted attributes', () => {
  const html = render('before <IMG SRC="https://example.test/a.png?x=1&amp;y=2" ALT="&lt;b&gt; &quot;hi&quot;" TITLE=hello width="320" height=240 onerror="alert(1)" style="color:red" srcset="https://evil.test/a 2x" loading=lazy /> after');
  assert.equal(html, '<p>before <img src="https://example.test/a.png?x=1&amp;y=2" alt="&lt;b&gt; &quot;hi&quot;" title="hello" width="320" height="240"> after</p>\n');
});

test('handles single quotes, multiline attributes, quoted greater-than, and self-closing tags', () => {
  const html = render("<img\n src='https://example.test/x.png' alt='a > b'/> <img src=https://example.test/y.jpg>");
  assert.equal(countImages(html), 2);
  assert.match(html, /alt="a &gt; b"/);
});

test('valid HTML image with invalid dimensions still emits a safe image', () => {
  const html = render('<img src="https://example.test/x.png" width="100%" height="999999999">');
  assert.equal(html, '<p><img src="https://example.test/x.png" alt=""></p>\n');
});

for (const source of [
  '<img src="https://example.test/x.png"alt="no-space">',
  '<img src="https://example.test/x.png" src="https://evil.test/y.png">',
  '<img src="https://example.test/x.png" alt="unterminated>',
  '<img src="https://example.test/x.png"', '<img src=>', '<img src>',
  '<img src="https://example.test/x.png" ="bad">',
  '<img src="https://example.test/x.png" / bad>',
]) {
  test(`escapes malformed HTML image ${source}`, () => {
    const html = render(source);
    assert.equal(countImages(html), 0);
    assert.match(html, /&lt;img/);
  });
}

for (const src of ['javascript:alert(1)', 'jav&#x61;script:alert(1)', 'java&#x09;script:alert(1)', 'data:image/png;base64,AAAA', '//example.test/x.png', 'https://example.test/&#34; onerror=alert(1)']) {
  test(`HTML source validation rejects ${src}`, () => {
    assert.equal(countImages(render(`<img src="${src}">`)), 0);
  });
}

test('standard Markdown images, alt formatting, titles, and queries continue working', () => {
  const html = render('![**설명** & text](https://example.test/x.png?a=1&b=2 "제목")');
  assert.equal(html, '<p><img src="https://example.test/x.png?a=1&amp;b=2" alt="설명 &amp; text" title="제목"></p>\n');
});

for (const extension of ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'ico', 'PNG']) {
  test(`standalone bare .${extension} URL becomes an image without rewriting queries`, () => {
    const html = render(`https://example.test/photo.${extension}?token=a%2Bb&expires=1#v2`);
    assert.equal(html, `<p><img src="https://example.test/photo.${extension}?token=a%2Bb&amp;expires=1#v2" alt=""></p>\n`);
  });
}

for (const source of [
  'https://example.test/article', 'https://example.test/?file=x.png',
  'https://example.test/file.svg', 'https://example.test/x.png/next',
  'see https://example.test/x.png', 'https://example.test/x.png then text',
  '[image link](https://example.test/x.png)', '<https://example.test/x.png>',
  'https://example.test/x.png\nhttps://example.test/y.png',
]) {
  test(`does not convert ordinary links or inline URLs: ${source}`, () => {
    assert.equal(countImages(render(source)), 0);
  });
}

test('fenced code, indented code, and inline code never become images', () => {
  const contents = [simple, rich, '<img src="https://example.test/x.png">', 'https://example.test/x.png'].join('\n');
  const env = envFor(simple, [{ src: 'https://example.test/resolved.png' }]);
  for (const source of ['```html\n' + contents + '\n```', '~~~\n' + contents + '\n~~~', contents.split('\n').map(line => '    ' + line).join('\n')]) {
    const html = render(source, env);
    assert.equal(countImages(html), 0);
    assert.match(html, /<pre><code/);
    assert.match(html, /\[##_Image/);
  }
  for (const source of contents.split('\n')) {
    assert.equal(countImages(render('`' + source + '`', env)), 0);
  }
});

test('does not enable arbitrary HTML or require DOM/network APIs', () => {
  const md = create();
  assert.equal(md.options.html, false);
  const html = md.render('<script>alert(1)</script>\n\n<iframe src="https://evil.test"></iframe>\n\n<img src="https://example.test/x.png">');
  assert.equal(countImages(html), 1);
  assert.doesNotMatch(html, /<script|<iframe/);
  assert.match(html, /&lt;script&gt;/);
  assert.equal(typeof globalThis.DOMParser, 'undefined');
});

test('native image resolution requests only actual image tokens, never code examples', () => {
  const missing = [];
  render('\x60' + simple + '\x60\n\n' + '\x60\x60\x60\n' + simple + '\n\x60\x60\x60\n\n' + simple, { onMissingTistoryImage: macro => missing.push(macro) });
  assert.deepEqual(missing, [simple]);
});
test('resolved or explicitly unavailable native images do not loop RPC requests', () => {
  for (const images of [[], [{ src: 'https://example.test/saved.png' }]]) {
    let calls = 0;
    render(simple, { tistoryImages: { [simple]: images }, onMissingTistoryImage: () => calls++ });
    assert.equal(calls, 0);
  }
});
