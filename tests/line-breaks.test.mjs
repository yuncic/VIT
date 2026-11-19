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

const heading = '## 주소는 한 번에 받고, 상품은 한 행씩';
const paragraph = '상품 하나를 기준으로 보면 주소 하나를 입력받는 것으로 충분하다.';
const gapHeights = html => [...html.matchAll(/class="vit-blank-lines"[^>]*height:(\d+)lh/g)].map(m => Number(m[1]));

test('녹화 재현: 제목 뒤 추가 Enter마다 다음 본문이 한 줄씩 더 내려간다', () => {
  for (const enters of [2, 3, 4, 8, 3, 2]) {
    const source = heading + '\n'.repeat(enters) + paragraph;
    const html = renderMarkdownWithSourceLines(source);
    assert.deepEqual(gapHeights(html), enters === 2 ? [] : [enters - 2]);
    assert.equal(withoutSourceLines(html), renderMarkdown(source));
    assert.ok(html.includes(`<p data-vit-source-line="${enters}" data-vit-source-end="${enters + 1}">${paragraph}</p>`));
    if (enters > 2) assert.match(html, new RegExp(`<div data-vit-source-line="2" data-vit-source-end="${enters}"`));
  }
});

test('스페이스·탭만 있는 빈 줄과 CRLF를 원본 행 좌표로 세고 일반 Enter는 그대로 둔다', () => {
  const source = '첫째\r\n둘째\r\n \t\r\n\t\r\n \r\n셋째';
  const html = renderMarkdownWithSourceLines(source);
  assert.deepEqual(gapHeights(html), [2]);
  assert.match(html, /첫째<br>\n둘째/);
  assert.match(html, /<div data-vit-source-line="3" data-vit-source-end="5"/);
  assert.match(html, /<p data-vit-source-line="5" data-vit-source-end="6">셋째/);
});

test('코드·목록·이미지 내부를 재작성하지 않고 블록 사이 여분의 빈 줄만 표시한다', () => {
  const source = ['```text', '코드', '', '', '', '끝', '```', '', '', '- [x] 하나', '', '', '- 둘', '', '', '', '![사진](https://example.com/a.png)'].join('\n');
  const html = renderMarkdownWithSourceLines(source);
  assert.deepEqual(gapHeights(html), [1, 2]);
  assert.match(html, /코드\n\n\n\n끝\n<\/code><\/pre>/);
  assert.match(html, /<ul[^>]*>[\s\S]*?type="checkbox"[\s\S]*?<\/ul>/);
  assert.doesNotMatch(/<ul[^>]*>[\s\S]*?<\/ul>/.exec(html)[0], /vit-blank-lines/);
  assert.match(html, /<p data-vit-source-line="16" data-vit-source-end="17"><img/);
  assert.equal(withoutSourceLines(html), renderMarkdown(source));
});

test('빈 문서·보이지 않는 참조 정의·닫히지 않은 코드의 공백을 가짜 블록으로 만들지 않는다', () => {
  for (const source of ['\n\n\n', '   \n \n', '[id]: /url\n\n\n', '~~~\n코드\n\n\n', '- ```\n  code\n\n\n']) {
    assert.deepEqual(gapHeights(renderMarkdown(source)), []);
  }
  assert.deepEqual(gapHeights(renderMarkdown('\n\n\n본문\n\n\n')), [2, 2]);
});
