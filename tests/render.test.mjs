import assert from 'node:assert/strict';
import test from 'node:test';
import { renderMarkdown } from '../.test-output/render.mjs';

// 목록의 구조와 코드 언어가 미리보기 HTML에 남는지 확인한다.
test('순서 있는 목록, 중첩 목록, 체크박스를 렌더링한다', () => {
  const html = renderMarkdown('1. 첫째\n   - 하위\n2. 둘째\n\n- [x] 완료\n- [ ] 진행');
  assert.match(html, /<ol>/);
  assert.match(html, /<ul>/);
  assert.match(html, /<input[^>]*checked[^>]*type="checkbox"/);
  assert.match(html, /<input[^>]*disabled[^>]*type="checkbox"/);
});

// 코드 원문은 HTML로 실행하지 않고 선택한 언어로 강조한다.
test('TypeScript 코드 블록을 강조하고 HTML 입력을 이스케이프한다', () => {
  const html = renderMarkdown('~~~ts\nconst value: string = "<script>";\n~~~\n\n<script>alert(1)</script>');
  assert.match(html, /class="language-ts"/);
  assert.match(html, /class="hljs-keyword"/);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
});

// 인용문은 원문 기호를 노출하지 않고 기본 세로선 스타일을 적용할 수 있는 구조로 남긴다.
test('인용문과 여러 문단을 blockquote로 렌더링한다', () => {
  const html = renderMarkdown('> 첫 번째 문단\n>\n> **두 번째 문단**');
  assert.equal((html.match(/<blockquote>/g) ?? []).length, 1);
  assert.equal((html.match(/<p>/g) ?? []).length, 2);
  assert.match(html, /<strong>두 번째 문단<\/strong>/);
});

test('중첩 인용문을 각각의 blockquote로 렌더링한다', () => {
  const html = renderMarkdown('> 바깥 인용문\n>\n> > 안쪽 인용문');
  assert.equal((html.match(/<blockquote>/g) ?? []).length, 2);
  assert.match(html, /안쪽 인용문/);
});

test('코드 안의 인용 기호는 인용문으로 바꾸지 않는다', () => {
  const html = renderMarkdown('`> 인용 아님`\n\n~~~text\n> 코드 내용\n~~~');
  assert.doesNotMatch(html, /<blockquote>/);
  assert.match(html, /&gt; 인용 아님/);
  assert.match(html, /&gt; 코드 내용/);
});

test('밑줄과 제한된 글자 서식만 안전하게 렌더링한다', () => {
  const html = renderMarkdown('<u>밑줄 **강조**</u> <span style="color:#e03131">빨강</span> <span style="background-color:#fff3bf">배경</span> <span style="font-family:serif">명조</span>');
  assert.match(html, /<u>밑줄 <strong>강조<\/strong><\/u>/);
  assert.match(html, /<span style="color:#e03131">빨강<\/span>/);
  assert.match(html, /<span style="background-color:#fff3bf">배경<\/span>/);
  assert.match(html, /<span style="font-family:serif">명조<\/span>/);
});

test('정렬 블록 안에서도 마크다운 제목·목록·인용문을 렌더링한다', () => {
  const html = renderMarkdown('<div style="text-align:center">\n\n## 가운데 제목\n\n- 목록\n\n> 인용문\n\n</div>\n\n일반 본문');
  assert.match(html, /<div style="text-align:center">/);
  assert.match(html, /<h2>가운데 제목<\/h2>/);
  assert.match(html, /<ul>/);
  assert.match(html, /<blockquote>/);
  assert.ok(html.endsWith('</div>\n<p class="vit-blank-lines" aria-hidden="true" style="height:1lh;margin:0;padding:0;border:0"></p>\n<p>일반 본문</p>\n'));
});

test('정렬 블록은 코드 펜스 안의 닫는 태그를 닫힘으로 취급하지 않는다', () => {
  const html = renderMarkdown('<div style="text-align:right">\n\n~~~text\n</div>\n~~~\n\n**여전히 안쪽**\n\n</div>');
  assert.match(html, /&lt;\/div&gt;/);
  assert.match(html, /<strong>여전히 안쪽<\/strong>/);
  assert.equal((html.match(/<div style=/g) ?? []).length, 1);
});

test('허용한 서식을 추가해도 이벤트·스크립트·임의 CSS는 실행하지 않는다', () => {
  const html = renderMarkdown('<script>alert(1)</script>\n\n<u onclick="alert(1)">위험</u>\n\n<span style="color:red;position:fixed">위험</span>\n\n<span style="background-image:url(https://evil.test/track)">위험</span>\n\n<div style="text-align:center" onmouseover="alert(1)">위험</div>\n\n<iframe src="https://evil.test"></iframe>');
  assert.doesNotMatch(html, /<script|<iframe|<u onclick|<span style=|<div style=/);
  assert.match(html, /&lt;script&gt;/);
});

test('코드 안의 허용 서식도 실제 태그로 렌더링하지 않는다', () => {
  const html = renderMarkdown('`<u>코드</u>`\n\n~~~html\n<span style="color:#e03131">코드</span>\n~~~');
  assert.doesNotMatch(html, /<u>|<span style="color:#e03131">/);
  assert.match(html, /&lt;u&gt;/);
});
