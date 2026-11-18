import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown, renderMarkdownWithSourceLines } from '../.test-output/render.mjs';

const withoutSourceLines = html => html.replace(/ data-vit-source-(?:line|end)="\d+"/g, '');

test('일반 문단의 Enter와 CRLF를 미리보기 줄바꿈으로 렌더링한다', () => {
  assert.equal(
    renderMarkdown('첫 줄\r\n둘째 줄\r\n\r\n셋째 문단'),
    '<p>첫 줄<br>\n둘째 줄</p>\n<p>셋째 문단</p>\n',
  );
});

test('목록·인용문·중첩 블록 안의 Enter도 줄바꿈으로 렌더링한다', () => {
  const source = [
    '- 목록 첫 줄',
    '  목록 둘째 줄',
    '  > 인용 첫 줄',
    '  > 인용 둘째 줄',
    '  - 중첩 첫 줄',
    '    중첩 둘째 줄',
  ].join('\n');
  const html = renderMarkdown(source);

  assert.match(html, /목록 첫 줄<br>\n목록 둘째 줄/);
  assert.match(html, /인용 첫 줄<br>\n인용 둘째 줄/);
  assert.match(html, /중첩 첫 줄<br>\n중첩 둘째 줄/);
});

test('인라인·펜스·들여쓴 코드의 줄바꿈은 br로 바꾸지 않는다', () => {
  const inline = renderMarkdown('`인라인\n코드`');
  const fenced = renderMarkdown('~~~text\n펜스 첫 줄\n펜스 둘째 줄\n~~~');
  const indented = renderMarkdown('    들여쓴 첫 줄\n    들여쓴 둘째 줄');

  assert.doesNotMatch(inline, /<br>/);
  assert.match(inline, /<code>인라인 코드<\/code>/);
  assert.doesNotMatch(fenced, /<br>/);
  assert.match(fenced, /<code[^>]*>펜스 첫 줄\n펜스 둘째 줄\n<\/code>/);
  assert.doesNotMatch(indented, /<br>/);
  assert.match(indented, /<code[^>]*>들여쓴 첫 줄\n들여쓴 둘째 줄\n<\/code>/);
});

test('소스 행 표식 렌더링에서도 줄바꿈과 원본 행 범위를 보존한다', () => {
  const source = [
    '문단 첫 줄',
    '문단 둘째 줄',
    '',
    '- 목록 첫 줄',
    '  목록 둘째 줄',
    '',
    '> 인용 첫 줄',
    '> 인용 둘째 줄',
  ].join('\r\n');
  const html = renderMarkdownWithSourceLines(source);

  assert.equal(withoutSourceLines(html), renderMarkdown(source));
  assert.match(html, /<p data-vit-source-line="0" data-vit-source-end="2">문단 첫 줄<br>\n문단 둘째 줄<\/p>/);
  assert.match(html, /<ul data-vit-source-line="3" data-vit-source-end="6">/);
  assert.match(html, /<li data-vit-source-line="3" data-vit-source-end="6">목록 첫 줄<br>\n목록 둘째 줄<\/li>/);
  assert.match(html, /<blockquote data-vit-source-line="6" data-vit-source-end="8">\n<p data-vit-source-line="6" data-vit-source-end="8">인용 첫 줄<br>\n인용 둘째 줄<\/p>/);
});
