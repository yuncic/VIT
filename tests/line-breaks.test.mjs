import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown, renderMarkdownWithSourceLines } from '../.test-output/render.mjs';

const withoutSourceLines = html => html.replace(/ data-vit-source-(?:line|end)="\d+"/g, '');

// Source ranges are zero-based, with exclusive ends. A spacer is not a text paragraph.
const spacer = (height, start, end) => '<p' + (start === undefined ? '' : ' data-vit-source-line="' + start + '" data-vit-source-end="' + end + '"')
  + ' class="vit-blank-lines" aria-hidden="true" style="height:' + height + 'lh;margin:0;padding:0;border:0"></p>\n';

test('일반 문단의 Enter와 CRLF를 미리보기 줄바꿈으로 렌더링한다', () => {
  assert.equal(
    renderMarkdown('첫 줄\r\n둘째 줄\r\n\r\n셋째 문단'),
    '<p>첫 줄<br>\n둘째 줄</p>\n' + spacer(1) + '<p>셋째 문단</p>\n',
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

// Absolute editor states, not just deltas: a first empty row is already one line high.
// [Enter count, expected spacer height, next text line, next block's exclusive end].
const states = [
  [1, 0, 1, 2], [2, 1, 2, 3], [3, 2, 3, 4], [4, 3, 4, 5],
  [3, 2, 3, 4], [2, 1, 2, 3], [1, 0, 1, 2],
  [8, 7, 8, 9], // Long paste / repeated Enter still yields one contiguous spacer.
];
for (const [name, first, tag] of [['일반 문장', '먼저 나오는 문장.', 'p'], ['제목', heading, 'h2']]) {
  test(name + ' 뒤 Enter 추가·삭제: 원본 행, spacer 높이 및 다음 본문 위치가 절대값과 같다', () => {
    const firstText = tag === 'h2' ? first.slice(3) : first;
    for (const [enters, height, nextLine, nextEnd] of states) {
      const source = first + '\n'.repeat(enters) + paragraph;
      const html = renderMarkdownWithSourceLines(source);
      const expected = tag === 'p' && enters === 1
        ? '<p data-vit-source-line="0" data-vit-source-end="2">' + firstText + '<br>\n' + paragraph + '</p>\n'
        : '<' + tag + ' data-vit-source-line="0" data-vit-source-end="1">' + firstText + '</' + tag + '>\n'
          + (height ? spacer(height, 1, nextLine) : '')
          + '<p data-vit-source-line="' + nextLine + '" data-vit-source-end="' + nextEnd + '">' + paragraph + '</p>\n';
      assert.equal(html, expected, name + ' / Enter ' + enters);
      assert.equal(renderMarkdown(source), withoutSourceLines(expected));
    }
  });
}

test('스페이스·탭만 있는 빈 줄과 CRLF를 원본 행 좌표로 세고 일반 Enter는 그대로 둔다', () => {
  const source = '첫째\r\n둘째\r\n \t\r\n\t\r\n \r\n셋째';
  const html = renderMarkdownWithSourceLines(source);
  assert.deepEqual(gapHeights(html), [3]);
  assert.match(html, /첫째<br>\n둘째/);
  assert.match(html, /<p data-vit-source-line="2" data-vit-source-end="5" class="vit-blank-lines"/);
  assert.match(html, /<p data-vit-source-line="5" data-vit-source-end="6">셋째/);
});

test('코드·목록·이미지 내부를 재작성하지 않고 블록 사이 빈 줄만 표시한다', () => {
  const source = ['```text', '코드', '', '', '', '끝', '```', '', '', '- [x] 하나', '', '', '- 둘', '', '', '', '![사진](https://example.com/a.png)'].join('\n');
  const html = renderMarkdownWithSourceLines(source);
  assert.deepEqual(gapHeights(html), [2, 3]);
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
  assert.deepEqual(gapHeights(renderMarkdown('앞\n\n[id]: /url\n\n[뒤][id]')), []);
});

test('문서 양쪽 끝의 빈 행도 첫 줄부터 포함하며, 한쪽 끝만 한 줄 비어도 표시한다', () => {
  for (const [source, expected] of [
    ['\n본문', spacer(1, 0, 1) + '<p data-vit-source-line="1" data-vit-source-end="2">본문</p>\n'],
    ['본문\n', '<p data-vit-source-line="0" data-vit-source-end="1">본문</p>\n' + spacer(1, 1, 2)],
    ['\n\n\n본문\n\n\n', spacer(3, 0, 3) + '<p data-vit-source-line="3" data-vit-source-end="4">본문</p>\n' + spacer(3, 4, 7)],
  ]) {
    assert.equal(renderMarkdownWithSourceLines(source), expected);
    assert.equal(renderMarkdown(source), withoutSourceLines(expected));
  }
});

test('닫힌 코드 펜스 뒤 EOF의 빈 행은 코드 밖에 표시하고, 코드 안의 빈 행은 보존한다', () => {
  const source = ['~~~text', '시작', '', '끝', '~~~', ''].join('\n');
  const html = renderMarkdownWithSourceLines(source);
  assert.ok(html.endsWith('시작\n\n끝\n</code></pre>\n' + spacer(1, 5, 6)));
  assert.equal(withoutSourceLines(html), renderMarkdown(source));
  const indented = renderMarkdown('    시작\n\n    끝');
  assert.match(indented, /<code>시작\n\n끝\n<\/code>/);
  assert.deepEqual(gapHeights(indented), []);
});
