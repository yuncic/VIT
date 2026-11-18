import assert from 'node:assert/strict';
import test from 'node:test';
import { applyRichCommand } from '../.test-output/rich-commands.mjs';

function apply(source, from, to, command) {
  const edit = applyRichCommand(source, from, to, command);
  const value = source.slice(0, edit.from) + edit.text + source.slice(edit.to);
  assert.ok(edit.selectionFrom >= 0 && edit.selectionTo <= value.length && edit.selectionFrom <= edit.selectionTo);
  return { value, edit, selected: value.slice(edit.selectionFrom, edit.selectionTo) };
}

test('선택한 글자만 색상으로 감싸고 주위 글과 선택 영역을 보존한다', () => {
  const result = apply('앞 글자 뒤', 2, 4, { type: 'color', value: '#E03131' });
  assert.equal(result.value, '앞 <span style="color:#e03131">글자</span> 뒤');
  assert.equal(result.selected, '글자');
});
test('빈 선택에는 선택된 텍스트 자리표시자를 넣는다', () => {
  const result = apply('', 0, 0, { type: 'highlight', value: '#fff3bf' });
  assert.equal(result.selected, '텍스트');
});
test('같은 색상 서식의 색을 바꿀 때 불필요하게 중첩하지 않는다', () => {
  const source = '<span style="color:#333333">글자</span>';
  const result = apply(source, source.indexOf('글자'), source.indexOf('글자') + 2, { type: 'color', value: '#e03131' });
  assert.equal(result.value, '<span style="color:#e03131">글자</span>');
  assert.equal(result.selected, '글자');
});
test('서식 태그 전체를 선택해도 한 겹으로 교체한다', () => {
  const source = '<span style="font-family:serif">내용</span>';
  assert.equal(apply(source, 0, source.length, { type: 'font', value: 'monospace' }).value, '<span style="font-family:monospace">내용</span>');
});
test('배경색과 글꼴은 서로의 서식을 지우지 않는다', () => {
  const first = apply('내용', 0, 2, { type: 'highlight', value: '#fff3bf' });
  const second = apply(first.value, first.edit.selectionFrom, first.edit.selectionTo, { type: 'font', value: 'serif' });
  assert.match(second.value, /background-color:#fff3bf/);
  assert.match(second.value, /font-family:serif/);
  assert.equal(second.selected, '내용');
});
test('잘못된 색상과 CSS 주입을 거부한다', () => {
  for (const value of ['red', '#fff', '#ffffff;position:fixed', 'url(https://evil.test)', '" onclick="alert(1)']) {
    assert.throws(() => applyRichCommand('내용', 0, 2, { type: 'color', value }));
  }
});
test('허용되지 않은 글꼴과 정렬 값을 거부한다', () => {
  assert.throws(() => applyRichCommand('내용', 0, 2, { type: 'font', value: 'evil;position:fixed' }));
  assert.throws(() => applyRichCommand('내용', 0, 2, { type: 'align', value: 'center;position:fixed' }));
});
test('정렬은 문단 전체를 감싸고 문단 앞뒤는 그대로 둔다', () => {
  const source = '앞 문단\n\n정렬할 문단\n\n뒤 문단';
  const from = source.indexOf('정렬할');
  const result = apply(source, from + 1, from + 2, { type: 'align', value: 'center' });
  assert.equal(result.value, '앞 문단\n\n<div style="text-align:center">\n\n정렬할 문단\n\n</div>\n\n뒤 문단');
  assert.equal(result.selected, '정렬할 문단');
});
test('다음 줄 시작에서 끝나는 선택은 그 다음 줄을 정렬하지 않는다', () => {
  const result = apply('첫째\n둘째\n셋째', 0, 3, { type: 'align', value: 'right' });
  assert.equal(result.selected, '첫째');
  assert.ok(result.value.endsWith('\n둘째\n셋째'));
});
test('정렬을 다시 고르면 기존 정렬을 교체한다', () => {
  const first = apply('내용', 0, 2, { type: 'align', value: 'center' });
  const second = apply(first.value, first.edit.selectionFrom, first.edit.selectionTo, { type: 'align', value: 'right' });
  assert.equal(second.value, '<div style="text-align:right">\n\n내용\n\n</div>');
  assert.equal((second.value.match(/<div/g) ?? []).length, 1);
});
test('빈 문단 정렬에도 편집 가능한 자리표시자를 선택한다', () => {
  assert.equal(apply('', 0, 0, { type: 'align', value: 'left' }).selected, '문단');
});
test('잘못된 선택 범위를 거부한다', () => {
  for (const [from, to] of [[-1, 1], [2, 1], [0, 10], [0.5, 1]]) {
    assert.throws(() => applyRichCommand('내용', from, to, { type: 'font', value: 'serif' }));
  }
});

test('여러 문단의 색상은 각 문단을 별도 span으로 감싼다', () => {
  const source = '첫 문단\n\n둘째 문단';
  const result = apply(source, 0, source.length, { type: 'color', value: '#e03131' });
  assert.equal(result.value, '<span style="color:#e03131">첫 문단</span>\n\n<span style="color:#e03131">둘째 문단</span>');
  const updated = apply(result.value, result.edit.selectionFrom, result.edit.selectionTo, { type: 'color', value: '#333333' });
  assert.equal(updated.value, '<span style="color:#333333">첫 문단</span>\n\n<span style="color:#333333">둘째 문단</span>');
});
test('빈 줄만 선택한 서식에도 유효한 자리표시자를 선택한다', () => {
  assert.equal(apply('\n\n', 0, 2, { type: 'color', value: '#333333' }).selected, '텍스트');
});
