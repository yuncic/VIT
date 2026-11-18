import assert from 'node:assert/strict';
import test from 'node:test';
import { applyMarkdownCommand } from '../.test-output/markdown-commands.mjs';

function apply(source, from, to, command) {
  const result = applyMarkdownCommand(source, from, to, command);
  const { text, selectionFrom, selectionTo } = result;
  assert.ok(Number.isInteger(result.from) && result.from >= 0);
  assert.ok(result.to >= result.from && result.to <= source.length);
  const document = source.slice(0, result.from) + text + source.slice(result.to);
  assert.ok(selectionFrom >= 0 && selectionTo >= selectionFrom && selectionTo <= document.length,
    `invalid selection ${JSON.stringify(result)} in ${JSON.stringify(document)}`);
  // Every command must preserve all bytes outside the returned, original range.
  assert.equal(document.slice(0, result.from), source.slice(0, result.from));
  assert.equal(document.slice(result.from + text.length), source.slice(result.to));
  return { ...result, document, selected: document.slice(selectionFrom, selectionTo) };
}

for (const [type, open, close] of [
  ['bold', '**', '**'], ['italic', '*', '*'], ['strike', '~~', '~~'], ['underline', '<u>', '</u>'],
]) {
  test(`${type}: wrap only the selected midline text and keep it selected`, () => {
    const source = '앞 문장 선택 뒷 문장';
    const from = source.indexOf('선택');
    const result = apply(source, from, from + 2, { type });
    assert.equal(result.document, `앞 문장 ${open}선택${close} 뒷 문장`);
    assert.equal(result.selected, '선택');
    assert.equal(result.from, from);
    assert.equal(result.to, from + 2);
  });
  test(`${type}: unwrap markers inside and immediately around the selection`, () => {
    const source = `앞 ${open}선택${close} 뒤`;
    for (const [from, to] of [[2, source.length - 2], [2 + open.length, source.length - 2 - close.length]]) {
      const result = apply(source, from, to, { type });
      assert.equal(result.document, '앞 선택 뒤');
      assert.equal(result.selected, '선택');
      assert.equal(result.from, 2);
      assert.equal(result.to, source.length - 2);
    }
  });
  test(`${type}: empty selection inserts and selects a useful Korean placeholder`, () => {
    const result = apply('앞뒤', 1, 1, { type });
    assert.match(result.selected, /[가-힣]/);
    assert.equal(result.text, open + result.selected + close);
    assert.equal(result.document, '앞' + result.text + '뒤');
  });
}

test('bold does not mistake single italic delimiters for bold', () => {
  assert.equal(apply('*내용*', 1, 3, { type: 'bold' }).document, '***내용***');
  assert.equal(apply('*내용*', 0, 4, { type: 'bold' }).document, '***내용***');
  assert.equal(apply('***내용***', 3, 5, { type: 'bold' }).document, '*내용*');
  assert.equal(apply('***내용***', 0, 8, { type: 'bold' }).document, '*내용*');
});

test('italic does not unwrap bold; odd triple runs retain bold', () => {
  assert.equal(apply('**내용**', 2, 4, { type: 'italic' }).document, '***내용***');
  assert.equal(apply('**내용**', 0, 6, { type: 'italic' }).document, '***내용***');
  assert.equal(apply('***내용***', 3, 5, { type: 'italic' }).document, '**내용**');
});

test('underscore variants toggle, and escaped markers are not unwrapped', () => {
  assert.equal(apply('__내용__', 2, 4, { type: 'bold' }).document, '내용');
  assert.equal(apply('_내용_', 1, 3, { type: 'italic' }).document, '내용');
  assert.equal(apply('\\**내용**', 3, 5, { type: 'bold' }).document, '\\****내용****');
});

test('full and multiline inline selections keep selected contents', () => {
  for (const source of ['전체 문장', '첫째\n둘째', '👩‍💻 한글']) {
    const result = apply(source, 0, source.length, { type: 'bold' });
    assert.equal(result.text, `**${source}**`);
    assert.equal(result.selected, source);
  }
});

test('inline code uses longer delimiters and padding for literal backticks', () => {
  const source = '앞 `a``b 뒤';
  const result = apply(source, 2, source.length - 2, { type: 'inline-code' });
  assert.equal(result.text, '``` `a``b ```');
  assert.equal(result.selected, '`a``b');
  assert.equal(apply(result.document, result.selectionFrom, result.selectionTo, { type: 'inline-code' }).document, source);
  assert.equal(apply('`` a`b ``', 0, 9, { type: 'inline-code' }).document, 'a`b');
});

test('inline code preserves edge spaces using CommonMark padding', () => {
  const result = apply(' 내용 ', 0, 4, { type: 'inline-code' });
  assert.equal(result.text, '`  내용  `');
  assert.equal(result.selected, ' 내용 ');
  assert.equal(apply(result.document, 0, result.document.length, { type: 'inline-code' }).document, ' 내용 ');
  assert.equal(apply('', 0, 0, { type: 'inline-code' }).selected, '코드');
});

test('invalid, reversed and out-of-bounds offsets throw, never silently clamp', () => {
  for (const [from, to] of [[-1, 1], [0, 4], [2, 1], [NaN, 1], [0, Infinity], [0.5, 1], ['0', 1]]) {
    assert.throws(() => applyMarkdownCommand('abc', from, to, { type: 'bold' }), RangeError);
  }
  assert.throws(() => applyMarkdownCommand(null, 0, 0, { type: 'bold' }), TypeError);
  assert.throws(() => applyMarkdownCommand('', 0, 0, null), TypeError);
  assert.throws(() => applyMarkdownCommand('', 0, 0, { type: 'unknown' }), TypeError);
});

test('heading expands midline selections, replaces ATX markers and preserves other lines', () => {
  const source = '유지\n### 제목 내용\n나머지';
  const from = source.indexOf('내용');
  const result = apply(source, from, from + 2, { type: 'heading', level: 2 });
  assert.equal(result.document, '유지\n## 제목 내용\n나머지');
  assert.equal(result.from, 3);
  assert.equal(result.to, source.indexOf('\n나머지'));
  assert.equal(result.selected, '내용');
  assert.equal(apply(result.document, result.selectionFrom, result.selectionTo, { type: 'paragraph' }).document, '유지\n제목 내용\n나머지');
});

test('heading and paragraph preserve quote/list containers and Markdown lookalikes', () => {
  const source = '> - ### 제목\n  ## 하위\n#해시태그';
  assert.equal(apply(source, 0, source.length, { type: 'paragraph' }).document, '> - 제목\n  하위\n#해시태그');
  assert.equal(apply('> - # 제목', 0, 8, { type: 'heading', level: 3 }).document, '> - ### 제목');
  assert.throws(() => applyMarkdownCommand('a', 0, 1, { type: 'heading', level: 4 }), RangeError);
});

test('a selection ending at the following line start excludes that line', () => {
  for (const type of ['quote', 'bullet-list', 'numbered-list', 'task-list', 'heading', 'paragraph', 'code-block']) {
    const source = '첫째\n둘째\n셋째';
    const command = type === 'heading' ? { type, level: 2 } : { type };
    const result = apply(source, 1, source.indexOf('둘째'), command);
    assert.equal(result.from, 0);
    assert.equal(result.to, 2);
    assert.ok(result.document.endsWith('\n둘째\n셋째'));
  }
});

test('empty cursor at line start affects that line, not the preceding line', () => {
  const result = apply('첫째\n둘째', 3, 3, { type: 'quote' });
  assert.equal(result.document, '첫째\n> 둘째');
  assert.equal(result.selectionFrom, 5);
  assert.equal(result.selectionTo, 5);
});

test('line commands insert and select Korean placeholders on blank lines', () => {
  for (const type of ['quote', 'bullet-list', 'numbered-list', 'task-list', 'paragraph', 'heading']) {
    const command = type === 'heading' ? { type, level: 1 } : { type };
    const result = apply('앞\n\n뒤', 2, 2, command);
    assert.match(result.selected, /[가-힣]/);
    assert.ok(result.document.startsWith('앞\n'));
    assert.ok(result.document.endsWith('\n뒤'));
  }
});

test('line zero may itself be blank without selecting the next line', () => {
  const result = apply('\n다음', 0, 0, { type: 'heading', level: 1 });
  assert.equal(result.document, '# 제목\n다음');
  assert.equal(result.selected, '제목');
});

test('quote toggles one outer level without damaging list prefixes or nesting', () => {
  const source = '- 상위\n  - 하위\n> 기존';
  const quoted = apply(source, 0, source.length, { type: 'quote' });
  assert.equal(quoted.document, '> - 상위\n  > - 하위\n> 기존');
  const unquoted = apply(quoted.document, 0, quoted.document.length, { type: 'quote' });
  assert.equal(unquoted.document, '- 상위\n  - 하위\n기존');
  assert.equal(apply('> > 중첩', 0, 6, { type: 'quote' }).document, '> 중첩');
});

test('bullet list toggles and converts numbered/task lists without duplicated prefixes', () => {
  const source = '1. 첫째\n  - [x] 하위\n> 7) 인용';
  assert.equal(apply(source, 0, source.length, { type: 'bullet-list' }).document, '- 첫째\n  - 하위\n> - 인용');
  const bullets = '- 첫째\n  + 하위\n> * 인용';
  assert.equal(apply(bullets, 0, bullets.length, { type: 'bullet-list' }).document, '첫째\n  하위\n> 인용');
});

test('numbered lists renumber per nested group and retain indentation and quotes', () => {
  const source = '- 부모\n  - 자식\n  - 자식2\n- 부모2\n  - 새 자식\n> - 인용';
  const result = apply(source, 0, source.length, { type: 'numbered-list' });
  assert.equal(result.document, '1. 부모\n   1. 자식\n   2. 자식2\n2. 부모2\n   1. 새 자식\n> 1. 인용');
  assert.equal(apply(result.document, 0, result.document.length, { type: 'numbered-list' }).document, '부모\n   자식\n   자식2\n부모2\n   새 자식\n> 인용');
});

test('task lists retain checked states in mixed selections and toggle cleanly', () => {
  const source = '- [x] 완료\n- 진행\n  3. 하위';
  const result = apply(source, 0, source.length, { type: 'task-list' });
  assert.equal(result.document, '- [x] 완료\n- [ ] 진행\n  - [ ] 하위');
  assert.equal(apply(result.document, 0, result.document.length, { type: 'task-list' }).document, '완료\n진행\n  하위');
});

test('multiline selections and blank separator lines are preserved sensibly', () => {
  const source = '앞\n첫째\n\n둘째\n뒤';
  const result = apply(source, 2, source.indexOf('\n뒤'), { type: 'bullet-list' });
  assert.equal(result.document, '앞\n- 첫째\n\n- 둘째\n뒤');
  assert.equal(result.selected, '첫째\n\n- 둘째');
});

test('CRLF line endings, trailing newline exclusion, and untouched suffix remain intact', () => {
  const source = '유지\r\n첫째\r\n둘째\r\n뒤';
  const result = apply(source, source.indexOf('첫째'), source.indexOf('뒤'), { type: 'heading', level: 2 });
  assert.equal(result.document, '유지\r\n## 첫째\r\n## 둘째\r\n뒤');
  assert.equal(result.selected, '첫째\r\n## 둘째\r\n');
});

test('links and images use supplied labels or selected text and keep labels selected', () => {
  assert.equal(apply('앞선택뒤', 1, 3, { type: 'link', url: 'https://example.com/a' }).document, '앞[선택](https://example.com/a)뒤');
  const image = apply('', 0, 0, { type: 'image', url: '/image.png', label: '사진' });
  assert.equal(image.text, '![사진](/image.png)');
  assert.equal(image.selected, '사진');
  assert.equal(apply('', 0, 0, { type: 'link', url: '#section' }).selected, '링크 텍스트');
  assert.equal(apply('', 0, 0, { type: 'image', url: './image.png' }).selected, '이미지 설명');
});

test('safe absolute, anchor and relative URLs are supported', () => {
  for (const url of ['https://example.com', 'HTTP://example.com/path?q=1&x=2', '#제목', '/a/b', '../docs/readme', './a', 'docs/a', '?page=2']) {
    assert.doesNotThrow(() => apply('', 0, 0, { type: 'link', url }));
  }
});

test('URL validation rejects active schemes, controls, malformed and obfuscated destinations', () => {
  for (const url of ['', 'javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'vbscript:foo', 'data:image/png;base64,aaa',
    'file:///etc/passwd', 'mailto:user@example.com', ' javaScript:alert(1)', 'https://example.com\n)[evil](x)',
    'https://example.com\rtest', 'https://example.com\0test', 'java\tscript:alert(1)', '//example.com',
    '\\javascript:foo', 'https:\\evil.com', 'https:evil.com', 'https://', 'javascript&colon;alert(1)', 'javascript&#58;alert(1)']) {
    assert.throws(() => applyMarkdownCommand('', 0, 0, { type: 'link', url }), undefined, url);
    assert.throws(() => applyMarkdownCommand('', 0, 0, { type: 'image', url }), undefined, url);
  }
});

test('labels and URL punctuation cannot break out into links, HTML, or titles', () => {
  const result = apply('앞뒤', 1, 1, { type: 'link', label: 'x](javascript:bad) <img onerror=x>\n![y]', url: 'https://example.com/a(b)[c]?q="value"' });
  assert.equal(result.text, '[x\\]\\(javascript:bad\\) &lt;img onerror=x&gt; \\!\\[y\\]](https://example.com/a%28b%29%5Bc%5D?q=%22value%22)');
  assert.equal(result.selected, result.text.slice(1, result.text.indexOf('](https')));
  assert.throws(() => applyMarkdownCommand('', 0, 0, { type: 'link', url: '/safe', label: '\0bad' }), TypeError);
});

test('fenced blocks expand only selected lines and use a longer fence than any literal run', () => {
  const source = '유지\nconst x = `a`;\n````\n끝';
  const from = source.indexOf('x');
  const to = source.indexOf('\n끝');
  const result = apply(source, from, to, { type: 'code-block', language: 'ts' });
  assert.equal(result.document, '유지\n`````ts\nconst x = `a`;\n````\n`````\n끝');
  assert.equal(result.selected, source.slice(from, to));
  assert.equal(result.from, source.indexOf('const'));
  assert.equal(result.to, to);
});

test('empty code blocks select placeholder; language is validated; CRLF is respected', () => {
  const result = apply('', 0, 0, { type: 'code-block', language: 'c++' });
  assert.equal(result.text, '```c++\n코드를 입력하세요\n```');
  assert.equal(result.selected, '코드를 입력하세요');
  assert.equal(apply('a\r\nb', 0, 1, { type: 'code-block' }).text, '```\r\na\r\n```');
  for (const language of ['js\n```\n<script>', '`', 'bad language', 'x'.repeat(41)]) {
    assert.throws(() => applyMarkdownCommand('', 0, 0, { type: 'code-block', language }), TypeError);
  }
});

test('tables use Korean placeholders, bounded body rows and columns, and select first header', () => {
  const result = apply('', 0, 0, { type: 'table', rows: 2, columns: 3 });
  assert.equal(result.text, '| 제목 1 | 제목 2 | 제목 3 |\n| --- | --- | --- |\n| 내용 1-1 | 내용 1-2 | 내용 1-3 |\n| 내용 2-1 | 내용 2-2 | 내용 2-3 |');
  assert.equal(result.selected, '제목 1');
  assert.equal(apply('', 0, 0, { type: 'table', rows: 10, columns: 6 }).text.split('\n').length, 12);
  assert.equal(apply('', 0, 0, { type: 'table', rows: 1, columns: 2 }).text.split('\n').length, 3);
  for (const [rows, columns] of [[0, 2], [11, 2], [1, 1], [1, 7], [1.5, 2], [1, NaN], [Infinity, 2]]) {
    assert.throws(() => applyMarkdownCommand('', 0, 0, { type: 'table', rows, columns }), RangeError);
  }
});

test('tables replace exactly the selected text and preserve same-line prefix and suffix', () => {
  const source = '앞\n바꿀 문단\n뒤';
  const result = apply(source, 3, 4, { type: 'table', rows: 1, columns: 2 });
  const generated = apply('', 0, 0, { type: 'table', rows: 1, columns: 2 }).text;
  assert.equal(result.from, 3);
  assert.equal(result.to, 4);
  assert.equal(result.document, source.slice(0, 3) + '\n\n' + generated + '\n\n' + source.slice(4));
  assert.equal(result.selected, '제목 1');
  assert.equal(result.selectionFrom, 3 + 2 + 2);
  assert.equal(result.selectionTo, result.selectionFrom + '제목 1'.length);
});

test('horizontal rule is inserted below selected lines without deleting existing text', () => {
  const result = apply('앞\n선택\n뒤', 3, 4, { type: 'horizontal-rule' });
  assert.equal(result.document, '앞\n선택\n\n---\n\n뒤');
  assert.equal(result.selectionFrom, result.from + result.text.length);
  assert.equal(result.selectionFrom, result.selectionTo);
  const empty = apply('', 0, 0, { type: 'horizontal-rule' });
  assert.equal(empty.document, '---\n\n');
  assert.equal(empty.selectionFrom, 5);
});

// Broad invariant sweep: no command may rewrite unrelated preceding/following lines.
test('every command keeps unrelated document content outside a localized edit', () => {
  const commands = ['bold', 'italic', 'strike', 'underline', 'inline-code', 'quote', 'bullet-list', 'numbered-list', 'task-list', 'paragraph', 'horizontal-rule'].map((type) => ({ type }));
  commands.push({ type: 'heading', level: 3 }, { type: 'code-block', language: 'js' }, { type: 'link', url: '/safe' }, { type: 'image', url: '/safe.png' }, { type: 'table', rows: 1, columns: 2 });
  for (const command of commands) {
    const source = '절대 수정하지 않을 앞 문단\n대상 문장\n절대 수정하지 않을 뒤 문단';
    const start = source.indexOf('대상');
    const result = apply(source, start + 1, start + 3, command);
    assert.ok(result.from >= start, command.type);
    assert.ok(result.to <= source.indexOf('\n절대', start), command.type);
    assert.ok(result.document.startsWith('절대 수정하지 않을 앞 문단\n'), command.type);
    assert.ok(result.document.endsWith('\n절대 수정하지 않을 뒤 문단'), command.type);
  }
});


test('nested-list marker width changes are cumulative and reversible on conversion', () => {
  const source = '- 상위\n  - 하위\n    - 깊은 항목\n- 다음';
  const numbered = apply(source, 0, source.length, { type: 'numbered-list' });
  assert.equal(numbered.document, '1. 상위\n   1. 하위\n      1. 깊은 항목\n2. 다음');
  assert.equal(apply(numbered.document, 0, numbered.document.length, { type: 'bullet-list' }).document, source);
});

test('existing empty heading/list/quote syntax gets a selected placeholder', () => {
  for (const [source, command] of [['# ', { type: 'heading', level: 2 }], ['- ', { type: 'task-list' }], ['> ', { type: 'quote' }]]) {
    const result = apply(source, source.length, source.length, command);
    assert.match(result.selected, /[가-힣]/);
  }
});

test('underline wraps each nonblank paragraph, not each line, and preserves context', () => {
  const before = '앞 문맥: ';
  const body = '첫 문단\n같은 문단의 다음 줄\n\n두 번째 문단\n\n세 번째 문단';
  const after = ' :뒤 문맥\n그대로 둘 줄';
  const source = before + body + after;
  const result = apply(source, before.length, before.length + body.length, { type: 'underline' });
  const serialized = '<u>첫 문단\n같은 문단의 다음 줄</u>\n\n<u>두 번째 문단</u>\n\n<u>세 번째 문단</u>';
  assert.equal(result.text, serialized);
  assert.equal(result.document, before + serialized + after);
  assert.equal(result.from, before.length);
  assert.equal(result.to, before.length + body.length);
  assert.equal(result.selected, '첫 문단\n같은 문단의 다음 줄</u>\n\n<u>두 번째 문단</u>\n\n<u>세 번째 문단');
  assert.equal(result.selectionFrom, before.length + 3);
  assert.equal(result.selectionTo, before.length + serialized.length - 4);
});

test('underline toggles all paragraph wrappers from the returned aggregate inner selection', () => {
  const before = '보존할 앞 문맥\n\n';
  const body = '첫 문단\n같은 문단\n\n다음 문단\n\n마지막';
  const after = '\n\n보존할 뒤 문맥';
  const source = before + body + after;
  const wrapped = apply(source, before.length, before.length + body.length, { type: 'underline' });
  const toggled = apply(wrapped.document, wrapped.selectionFrom, wrapped.selectionTo, { type: 'underline' });
  assert.equal(toggled.document, source);
  assert.equal(toggled.text, body);
  assert.equal(toggled.selected, body);
  assert.equal(toggled.from, before.length);
  assert.equal(toggled.to, before.length + wrapped.text.length);
  assert.equal(toggled.selectionFrom, before.length);
  assert.equal(toggled.selectionTo, before.length + body.length);
});

test('underline toggles all paragraph wrappers when the full serialized sequence is selected', () => {
  const before = '앞 ';
  const body = '첫째\n\n둘째\n\n셋째';
  const after = ' 뒤';
  const wrapped = apply(before + body + after, before.length, before.length + body.length, { type: 'underline' });
  const toggled = apply(wrapped.document, wrapped.from, wrapped.from + wrapped.text.length, { type: 'underline' });
  assert.equal(toggled.document, before + body + after);
  assert.equal(toggled.text, body);
  assert.equal(toggled.selected, body);
  assert.doesNotMatch(toggled.text, /<\/?u>/);
});

test('paragraph underline preserves CRLF and whitespace-only blank separators exactly', () => {
  const before = '앞\r\n';
  const body = '첫 줄\r\n같은 문단\r\n \t\r\n\r\n둘째\r\n\t\r\n셋째';
  const after = '\r\n뒤';
  const source = before + body + after;
  const wrapped = apply(source, before.length, before.length + body.length, { type: 'underline' });
  assert.equal(wrapped.text, '<u>첫 줄\r\n같은 문단</u>\r\n \t\r\n\r\n<u>둘째</u>\r\n\t\r\n<u>셋째</u>');
  for (const [from, to] of [[wrapped.selectionFrom, wrapped.selectionTo], [wrapped.from, wrapped.from + wrapped.text.length]]) {
    const toggled = apply(wrapped.document, from, to, { type: 'underline' });
    assert.equal(toggled.document, source);
    assert.equal(toggled.selected, body);
  }
});

test('underline preserves leading/trailing blank lines without creating empty wrappers', () => {
  const body = '\n\n첫째\n\n둘째\n \n\n';
  const wrapped = apply(body, 0, body.length, { type: 'underline' });
  assert.equal(wrapped.text, '\n\n<u>첫째</u>\n\n<u>둘째</u>\n \n\n');
  assert.equal(wrapped.selected, '첫째</u>\n\n<u>둘째');
  const aggregate = apply(wrapped.document, wrapped.selectionFrom, wrapped.selectionTo, { type: 'underline' });
  assert.equal(aggregate.document, body);
  assert.equal(aggregate.selected, '첫째\n\n둘째');
  const full = apply(wrapped.document, 0, wrapped.document.length, { type: 'underline' });
  assert.equal(full.document, body);
  assert.equal(full.selected, '첫째\n\n둘째');
  const blanks = '\n \t\n\n';
  assert.equal(apply(blanks, 0, blanks.length, { type: 'underline' }).document, blanks);
});

test('underline keeps a single paragraph multiline selection in one wrapper and round-trips it', () => {
  const source = '앞 첫 줄\n둘째 줄 뒤';
  const from = 2;
  const to = source.length - 2;
  const wrapped = apply(source, from, to, { type: 'underline' });
  assert.equal(wrapped.text, '<u>첫 줄\n둘째 줄</u>');
  assert.equal(wrapped.selected, '첫 줄\n둘째 줄');
  assert.equal(apply(wrapped.document, wrapped.selectionFrom, wrapped.selectionTo, { type: 'underline' }).document, source);
});

test('insert table at an empty cursor preserves every character of a nonempty paragraph', () => {
  const before = '문단 앞부분 ';
  const after = '문단 뒷부분';
  const source = before + after;
  const caret = before.length;
  const result = apply(source, caret, caret, { type: 'table', rows: 2, columns: 3 });
  const generated = apply('', 0, 0, { type: 'table', rows: 2, columns: 3 }).text;
  assert.equal(result.from, caret);
  assert.equal(result.to, caret);
  assert.equal(result.text, '\n\n' + generated + '\n\n');
  assert.equal(result.document, before + '\n\n' + generated + '\n\n' + after);
  assert.equal(result.selected, '제목 1');
  assert.equal(result.selectionFrom, caret + 4);
  assert.equal(result.selectionTo, caret + 4 + '제목 1'.length);
});

test('table insertion replaces only a multiline selection including exact boundary newlines', () => {
  const source = '앞 문장\n바꿀 첫째\n바꿀 둘째\n뒤 문장';
  const from = source.indexOf('첫째');
  const to = source.indexOf('뒤');
  const result = apply(source, from, to, { type: 'table', rows: 1, columns: 2 });
  const generated = apply('', 0, 0, { type: 'table', rows: 1, columns: 2 }).text;
  assert.equal(result.from, from);
  assert.equal(result.to, to);
  assert.equal(result.document, source.slice(0, from) + '\n\n' + generated + '\n\n' + source.slice(to));
  assert.equal(result.selected, '제목 1');
});

test('table insertion uses existing blank lines and adds only missing separation', () => {
  const generated = apply('', 0, 0, { type: 'table', rows: 1, columns: 2 }).text;
  for (const [prefix, suffix, before, after] of [
    ['앞\n', '\n뒤', '\n', '\n'],
    ['앞\n\n', '\n\n뒤', '', ''],
    ['앞\n \t\n', '\n\t \n뒤', '', ''],
    ['앞\n  ', '  \n뒤', '\n', '\n'],
    ['', '뒤', '', '\n\n'],
    ['앞', '', '\n\n', ''],
    ['\n', '\n', '', ''],
  ]) {
    const source = prefix + suffix;
    const result = apply(source, prefix.length, prefix.length, { type: 'table', rows: 1, columns: 2 });
    assert.equal(result.from, prefix.length);
    assert.equal(result.to, prefix.length);
    assert.equal(result.text, before + generated + after);
    assert.equal(result.document, prefix + before + generated + after + suffix);
    assert.equal(result.selectionFrom, prefix.length + before.length + 2);
    assert.equal(result.selected, '제목 1');
  }
});

test('table insertion preserves CRLF and computes absolute header selection after padding', () => {
  const prefix = '첫 문단\r\n앞 ';
  const removed = '교체할 부분';
  const suffix = ' 뒤\r\n마지막 문단';
  const source = prefix + removed + suffix;
  const result = apply(source, prefix.length, prefix.length + removed.length, { type: 'table', rows: 1, columns: 2 });
  assert.equal(result.from, prefix.length);
  assert.equal(result.to, prefix.length + removed.length);
  assert.ok(result.document.startsWith(prefix + '\r\n\r\n| 제목 1'));
  assert.ok(result.document.endsWith('|\r\n\r\n' + suffix));
  assert.doesNotMatch(result.document, /(?<!\r)\n/);
  assert.equal(result.selectionFrom, prefix.length + 4 + 2);
  assert.equal(result.selectionTo, result.selectionFrom + '제목 1'.length);
  assert.equal(result.selected, '제목 1');
});
