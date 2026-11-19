import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown, renderMarkdownWithSourceLines } from '../.test-output/render.mjs';

const withoutSourceLines = html => html.replace(/ data-vit-source-(?:line|end)="\d+"/g, '');
const blocks = html => [...html.matchAll(/<([A-Za-z][A-Za-z0-9:-]*)\b([^>]*)>/g)]
  .filter(([, , attrs]) => attrs.includes('data-vit-source-line='))
  .map(([, tag, attrs]) => {
    const start = / data-vit-source-line="(\d+)"/.exec(attrs);
    const end = / data-vit-source-end="(\d+)"/.exec(attrs);
    assert.ok(start && end, 'source attributes must be paired numeric values');
    return [attrs.includes(' class="vit-blank-lines"') ? tag + '.vit-blank-lines' : tag, Number(start[1]), Number(end[1])];
  });
const gap = (start, end) => ['p.vit-blank-lines', start, end];
const macro = '[##_Image|kage@KEY/photo.png|CDM|1.3|{"caption":"사진"}_##]';
const grid = '[##_ImageGrid|kage@KEY/one.png,kage@KEY/two.png|CDM|1.3|{}_##]';

function assertAdditive(source, environment = {}) {
  const original = renderMarkdown(source, environment);
  const annotated = renderMarkdownWithSourceLines(source, environment);
  assert.equal(withoutSourceLines(annotated), original);
  assert.equal(renderMarkdown(source, environment), original);
  assert.doesNotMatch(original, /data-vit-source-(?:line|end)=/);
  return annotated;
}

test('default rendering remains byte-for-byte unchanged before and after annotated rendering', () => {
  const source = '# 제목\n\n일반 **강조**와 \x60코드\x60\n\n---';
  const spacer = '<p class="vit-blank-lines" aria-hidden="true" style="height:1lh;margin:0;padding:0;border:0"></p>\n';
  const expected = '<h1>제목</h1>\n' + spacer + '<p>일반 <strong>강조</strong>와 <code>코드</code></p>\n' + spacer + '<hr>\n';
  assert.equal(renderMarkdown(source), expected);
  for (let index = 0; index < 3; index += 1) {
    assert.equal(withoutSourceLines(renderMarkdownWithSourceLines(source)), expected);
    assert.equal(renderMarkdown(source), expected);
  }
});

test('maps headings, multiline paragraphs, setext headings, rules and indented code with exclusive ends', () => {
  const source = ['', '# Title', '', 'paragraph', 'continued', '', 'Setext', '------', '', '---', '', '    <tag>', '    body'].join('\n');
  const html = assertAdditive(source);
  assert.deepEqual(blocks(html), [
    gap(0, 1), ['h1', 1, 2], gap(2, 3), ['p', 3, 5], gap(5, 6), ['h2', 6, 8], gap(8, 9), ['hr', 9, 10], gap(10, 11), ['pre', 11, 13],
  ]);
  assert.match(html, /&lt;tag&gt;/);
});

test('normalizes CRLF line positions and handles empty or reference-only input', () => {
  assert.deepEqual(blocks(assertAdditive('\r\n# title\r\n\r\nbody\r\n')), [gap(0, 1), ['h1', 1, 2], gap(2, 3), ['p', 3, 4], gap(4, 5)]);
  for (const source of ['', ' \n\n', '[reference]: https://example.test']) {
    assert.equal(renderMarkdownWithSourceLines(source), '');
  }
  assert.deepEqual(blocks(assertAdditive('[ref]: https://example.test\n\n[link][ref]')), [['p', 2, 3]]);
});

test('annotates only the outer pre of fenced code and retains highlighting and language safety', () => {
  const source = ['lead', '', '~~~ts', 'const value: string = "<script>";', '~~~', '', '\x60\x60\x60unsafe" onmouseover="alert(1)', '<img src=x onerror=alert(1)>', '\x60\x60\x60'].join('\n');
  const html = assertAdditive(source);
  assert.deepEqual(blocks(html), [['p', 0, 1], gap(1, 2), ['pre', 2, 5], gap(5, 6), ['pre', 6, 9]]);
  assert.match(html, /class="hljs"/);
  assert.match(html, /class="language-ts"/);
  assert.match(html, /class="hljs-keyword"/);
  assert.doesNotMatch(html, /<(?:code|span)\b[^>]*data-vit-source-/);
  assert.doesNotMatch(html, /<script|<img| onmouseover="/);
  assert.match(html, /&lt;img/);
});

test('maps nested tight lists but skips their hidden paragraphs and all inline tags', () => {
  const html = assertAdditive('intro\n\n- **first**\n  - nested\n- second\n\noutro');
  assert.deepEqual(blocks(html), [
    ['p', 0, 1], gap(1, 2), ['ul', 2, 6], ['li', 2, 4], ['ul', 3, 4], ['li', 3, 4], ['li', 4, 6], gap(5, 6), ['p', 6, 7],
  ]);
  assert.equal((html.match(/<p\b(?![^>]* class="vit-blank-lines")/g) ?? []).length, 2);
  assert.match(html, /<strong>first<\/strong>/);
  assert.doesNotMatch(html, /<\/[^>]*data-vit-source-/);
});

test('preserves ordered list starts and disabled task checkboxes', () => {
  const html = assertAdditive('3. first\n   - nested\n4. second\n\n- [x] done\n- [ ] next');
  assert.deepEqual(blocks(html), [
    ['ol', 0, 4], ['li', 0, 2], ['ul', 1, 2], ['li', 1, 2], ['li', 2, 4], gap(3, 4), ['ul', 4, 6], ['li', 4, 5], ['li', 5, 6],
  ]);
  assert.match(html, /<ol\b[^>]* start="3"/);
  assert.match(html, /<input[^>]*checked[^>]*type="checkbox"/);
  assert.match(html, /<input[^>]*disabled[^>]*type="checkbox"/);
  assert.doesNotMatch(html, /<input\b[^>]*data-vit-source-/);
});

test('maps visible paragraphs in loose lists separately', () => {
  assert.deepEqual(blocks(assertAdditive('- first\n\n- second')), [
    ['ul', 0, 3], ['li', 0, 2], ['p', 0, 1], ['li', 2, 3], ['p', 2, 3],
  ]);
});

test('maps nested blockquotes and their paragraphs independently', () => {
  assert.deepEqual(blocks(assertAdditive('> outer\n>\n> > inner\n\noutside')), [
    ['blockquote', 0, 3], ['p', 0, 1], ['blockquote', 2, 3], ['p', 2, 3], gap(3, 4), ['p', 4, 5],
  ]);
});

test('maps table sections and rows without inventing maps for cells', () => {
  const html = assertAdditive('| left | right |\n| :--- | ---: |\n| a | b |\n| c | d |');
  assert.deepEqual(blocks(html), [
    ['table', 0, 4], ['thead', 0, 1], ['tr', 0, 1], ['tbody', 2, 4], ['tr', 2, 3], ['tr', 3, 4],
  ]);
  assert.match(html, /<th style="text-align:left">left<\/th>/);
  assert.match(html, /<td style="text-align:right">b<\/td>/);
  assert.doesNotMatch(html, /<(?:th|td)\b[^>]*data-vit-source-/);
});

test('keeps alignment maps in original source coordinates, including nested blocks and fences', () => {
  const source = ['before', '', '<div style="text-align:center">', '', '## Title', '', '<div style="text-align:right">', '> quote', '</div>', '', '~~~text', '</div>', '~~~', '', '</div>', '', 'after'].join('\n');
  const html = assertAdditive(source);
  assert.deepEqual(blocks(html), [
    ['p', 0, 1], gap(1, 2), ['div', 2, 15], ['h2', 4, 5], ['div', 6, 9], ['blockquote', 7, 8], ['p', 7, 8], ['pre', 10, 13], gap(15, 16), ['p', 16, 17],
  ]);
  assert.match(html, /style="text-align:center"/);
  assert.match(html, /style="text-align:right"/);
  assert.match(html, /&lt;\/div&gt;/);
});

test('annotates image paragraphs while preserving native macros, grid order, captions and inline images', () => {
  const environment = { tistoryImages: {
    [macro]: [{ src: 'https://example.test/one.png?x=1&y=2', alt: '사진', caption: '<caption>', width: 640 }],
    [grid]: [{ src: 'https://example.test/two.png' }, { src: 'https://example.test/three.png' }],
  } };
  const source = [macro, '', grid, '', '![**alt**](https://example.test/markdown.png "title")', '', '<img src="https://example.test/html.png" onerror="evil()">', '', 'https://example.test/bare.png'].join('\n');
  const html = assertAdditive(source, environment);
  assert.deepEqual(blocks(html), [['p', 0, 1], gap(1, 2), ['p', 2, 3], gap(3, 4), ['p', 4, 5], gap(5, 6), ['p', 6, 7], gap(7, 8), ['p', 8, 9]]);
  assert.equal((html.match(/<img\b/g) ?? []).length, 6);
  assert.ok(html.indexOf('/two.png') < html.indexOf('/three.png'));
  assert.match(html, /class="vit-image-caption">&lt;caption&gt;<\/span>/);
  assert.match(html, /one.png\?x=1&amp;y=2/);
  assert.doesNotMatch(html, /<(?:img|span)\b[^>]*data-vit-source-| onerror="/);
});

test('missing native image callbacks still fire once per parse and never for code', () => {
  const missing = [];
  const source = '\x60' + macro + '\x60\n\n~~~\n' + macro + '\n~~~\n\n' + macro;
  const html = renderMarkdownWithSourceLines(source, { onMissingTistoryImage: value => missing.push(value) });
  assert.deepEqual(missing, [macro]);
  assert.deepEqual(blocks(html), [['p', 0, 1], gap(1, 2), ['pre', 2, 5], gap(5, 6), ['p', 6, 7]]);
  assert.match(html, /이미지 미리보기 주소를 확인하지 못했습니다/);
  assert.equal(renderMarkdownWithSourceLines(macro, { tistoryImages: { [macro]: [{ src: 'https://example.test/x.png' }] } }).includes('<img'), true);
  assert.equal(renderMarkdownWithSourceLines(macro).includes('<img'), false);
});

test('source attributes do not enable raw HTML, unsafe CSS, links or hostile image descriptors', () => {
  const environment = { tistoryImages: { [macro]: [{ src: 'javascript:alert(1)' }] } };
  const source = ['<script>alert(1)</script>', '', '<u onclick="evil()">bad</u>', '', '<span style="background-image:url(https://evil.test)">bad</span>', '', '<div style="text-align:center" onmouseover="evil()">bad</div>', '', '<img src="javascript:alert(1)" onerror="evil()">', '', '[bad](javascript:alert(1))', '', macro, '', '<u>safe</u> <span style="color:#e03131">red</span>'].join('\n');
  const html = assertAdditive(source, environment);
  assert.doesNotMatch(html, /<(?:script|iframe|img)\b|<u onclick|<div style=|href="javascript:/);
  assert.doesNotMatch(html, /<[^>]+\s(?:onclick|onmouseover|onerror)="/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /이미지 미리보기 주소를 확인하지 못했습니다/);
  assert.match(html, /<u>safe<\/u> <span style="color:#e03131">red<\/span>/);
  assert.doesNotMatch(html, /<(?:u|span)\b[^>]*data-vit-source-/);
  for (const [tag, start, end] of blocks(html)) {
    assert.equal(tag, start % 2 === 0 ? 'p' : 'p.vit-blank-lines');
    assert.ok(Number.isInteger(start) && Number.isInteger(end) && end > start);
  }
});
