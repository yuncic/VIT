/** Pure UTF-16-offset transforms. The caller applies exactly one localized edit. */
export type MarkdownCommand =
  | { type: 'bold' | 'italic' | 'strike' | 'underline' | 'inline-code' | 'quote' | 'bullet-list' | 'numbered-list' | 'task-list' | 'horizontal-rule' | 'paragraph' }
  | { type: 'heading'; level: 1 | 2 | 3 }
  | { type: 'code-block'; language?: string }
  | { type: 'link' | 'image'; url: string; label?: string }
  | { type: 'table'; rows: number; columns: number };

export interface MarkdownEdit {
  from: number;
  to: number;
  text: string;
  selectionFrom: number;
  selectionTo: number;
}

type PrefixChange = { start: number; end: number; text: string };
const placeholders = {
  bold: '굵은 글씨', italic: '기울임 글씨', strike: '취소선', underline: '밑줄',
  'inline-code': '코드', quote: '인용문', 'bullet-list': '목록 항목',
  'numbered-list': '목록 항목', 'task-list': '할 일', heading: '제목', paragraph: '문단',
};

function edit(from: number, to: number, text: string, selectionFrom: number, selectionTo = selectionFrom): MarkdownEdit {
  return { from, to, text, selectionFrom, selectionTo };
}

function escapedAt(source: string, offset: number): boolean {
  let slashes = 0;
  while (offset > 0 && source[--offset] === '\\') slashes++;
  return slashes % 2 === 1;
}

function runBefore(source: string, offset: number, character: string): number {
  let start = offset;
  while (start > 0 && source[start - 1] === character) start--;
  return escapedAt(source, start) ? 0 : offset - start;
}

function runAfter(source: string, offset: number, character: string): number {
  let end = offset;
  while (source[end] === character) end++;
  return escapedAt(source, offset) ? 0 : end - offset;
}

/** Keep inline HTML inside each paragraph, including whitespace-only blank lines. */
function underline(source: string, from: number, to: number): MarkdownEdit {
  const open = '<u>';
  const close = '</u>';
  const transform = (value: string, originalStart: number, unwrap: boolean) => {
    // Capture separators verbatim, including CRLF, tabs and multiple blank lines.
    const parts = value.split(/(\r?\n[ \t]*\r?\n(?:[ \t]*\r?\n)*)/);
    let text = '';
    let originalOffset = 0;
    let first: number | undefined;
    let last = 0;
    for (const part of parts) {
      if (!part.trim()) {
        text += part;
      } else if (unwrap) {
        if (!part.startsWith(open) || !part.endsWith(close) || part.length < open.length + close.length ||
            escapedAt(source, originalStart + originalOffset) ||
            escapedAt(source, originalStart + originalOffset + part.length - close.length)) return null;
        const body = part.slice(open.length, -close.length);
        first ??= text.length;
        text += body;
        last = text.length;
      } else {
        first ??= text.length + open.length;
        text += open + part;
        last = text.length;
        text += close;
      }
      originalOffset += part.length;
    }
    if (unwrap && first === undefined) return null;
    return { text, first: first ?? 0, last: first === undefined ? text.length : last };
  };
  const selected = source.slice(from, to);
  // Full serialized paragraphs: <u>one</u> + blank lines + <u>two</u>.
  const inside = transform(selected, from, true);
  if (inside) return edit(from, to, inside.text, from + inside.first, from + inside.last);
  // Our returned aggregate selection excludes only the very first/last tags.
  // Its intermediate close/open tags are removed together in the same edit.
  if (from >= open.length && source.slice(from - open.length, from) === open && source.slice(to, to + close.length) === close) {
    const start = from - open.length;
    const end = to + close.length;
    const around = transform(source.slice(start, end), start, true);
    if (around) return edit(start, end, around.text, start + around.first, start + around.last);
  }
  const wrapped = transform(selected || placeholders.underline, from, false)!;
  return edit(from, to, wrapped.text, from + wrapped.first, from + wrapped.last);
}

function inline(source: string, from: number, to: number, type: 'bold' | 'italic' | 'strike' | 'underline'): MarkdownEdit {
  const selected = source.slice(from, to);
  const pairs = type === 'bold' ? [['**', '**'], ['__', '__']] :
    type === 'italic' ? [['*', '*'], ['_', '_']] :
      type === 'strike' ? [['~~', '~~']] : [['<u>', '</u>']];
  for (const [open, close] of pairs) {
    const character = open[0];
    const validRun = (left: number, right: number) => type === 'italic'
      ? left % 2 === 1 && right % 2 === 1
      : left >= open.length && right >= close.length;
    // Both selected delimiters and delimiters just outside the selection toggle off.
    if (selected.length >= open.length + close.length && selected.startsWith(open) && selected.endsWith(close) &&
        !escapedAt(source, from) && !escapedAt(source, to - close.length) &&
        (type === 'underline' || validRun(runAfter(selected, 0, character), runBefore(selected, selected.length, character)))) {
      const body = selected.slice(open.length, selected.length - close.length);
      return edit(from, to, body, from, from + body.length);
    }
    if (source.slice(from - open.length, from) === open && source.slice(to, to + close.length) === close &&
        !escapedAt(source, from - open.length) && !escapedAt(source, to) &&
        (type === 'underline' || validRun(runBefore(source, from, character), runAfter(source, to, character)))) {
      return edit(from - open.length, to + close.length, selected, from - open.length, to - open.length);
    }
  }
  const [open, close] = pairs[0];
  const body = selected || placeholders[type];
  return edit(from, to, open + body + close, from + open.length, from + open.length + body.length);
}

function longestBackticks(value: string): number {
  let longest = 0;
  for (const match of value.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return longest;
}

function inlineCode(source: string, from: number, to: number): MarkdownEdit {
  const selected = source.slice(from, to);
  const leading = /^`+/.exec(selected)?.[0] ?? '';
  const trailing = /`+$/.exec(selected)?.[0] ?? '';
  if (leading && leading.length === trailing.length && selected.length >= leading.length * 2 && !escapedAt(source, from)) {
    let body = selected.slice(leading.length, -trailing.length);
    if (body.startsWith(' ') && body.endsWith(' ') && /\S/.test(body)) body = body.slice(1, -1);
    return edit(from, to, body, from, from + body.length);
  }
  // A padded code span is also removable when only its actual text is selected.
  for (const padding of [0, 1]) {
    if (padding && (source[from - 1] !== ' ' || source[to] !== ' ')) continue;
    const left = runBefore(source, from - padding, '`');
    const right = runAfter(source, to + padding, '`');
    if (left && left === right) {
      return edit(from - padding - left, to + padding + right, selected, from - padding - left, from - padding - left + selected.length);
    }
  }
  const body = selected || placeholders['inline-code'];
  const fence = '`'.repeat(Math.max(1, longestBackticks(body) + 1));
  const pad = /^`|`$/.test(body) || (/^ .* $/s.test(body) && /\S/.test(body)) ? ' ' : '';
  return edit(from, to, fence + pad + body + pad + fence, from + fence.length + pad.length, from + fence.length + pad.length + body.length);
}

/** URL policy intentionally excludes non-web schemes, protocol-relative URLs and backslashes. */
function safeDestination(url: string): string {
  if (typeof url !== 'string' || !url || url !== url.trim() || /[\u0000-\u0020\u007f-\u009f\u2028\u2029\\]/.test(url)) {
    throw new TypeError('URL에 공백, 제어 문자 또는 역슬래시를 사용할 수 없습니다.');
  }
  // Markdown decodes character references in destinations. Do not accept
  // entity-obfuscated schemes or encoded control characters from a URL field.
  if (/&(?:#(?:x[\da-f]+|\d+)|[a-z][a-z\d]+);/i.test(url) || /%(?:0[\da-f]|1[\da-f]|7f)/i.test(url)) {
    throw new TypeError('URL에 문자 참조 또는 인코딩된 제어 문자를 사용할 수 없습니다.');
  }
  const scheme = /^([a-z][a-z\d+.-]*):/i.exec(url);
  if (scheme) {
    if (!/^https?$/i.test(scheme[1])) throw new TypeError('http 또는 https URL만 사용할 수 있습니다.');
    const parsed = new URL(url);
    if (!/^https?:\/\//i.test(url) || !parsed.hostname) throw new TypeError('올바른 웹 URL이 필요합니다.');
  } else if (url.startsWith('//') || url.split(/[/?#]/, 1)[0].includes(':')) {
    throw new TypeError('안전한 상대 URL이 필요합니다.');
  }
  // Percent escapes keep destination punctuation from closing Markdown syntax.
  return url.replace(/[()[\]<>"'`]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

function safeLabel(value: string): string {
  if (typeof value !== 'string' || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/.test(value)) throw new TypeError('올바른 링크 설명이 필요합니다.');
  return value.replace(/[\r\n\u2028\u2029]+/g, ' ').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/[\\[\]()*_~!`]/g, '\\$&');
}

function link(source: string, from: number, to: number, command: Extract<MarkdownCommand, { type: 'link' | 'image' }>): MarkdownEdit {
  const destination = safeDestination(command.url);
  const raw = command.label ?? (source.slice(from, to) || (command.type === 'image' ? '이미지 설명' : '링크 텍스트'));
  const label = safeLabel(raw || (command.type === 'image' ? '이미지 설명' : '링크 텍스트'));
  const prefix = command.type === 'image' ? '![' : '[';
  return edit(from, to, `${prefix}${label}](${destination})`, from + prefix.length, from + prefix.length + label.length);
}

function lineRange(source: string, from: number, to: number): { start: number; end: number } {
  const start = from === 0 ? 0 : source.lastIndexOf('\n', from - 1) + 1;
  // A selection ending at the next line's column zero does not select that line.
  const last = to > from && source[to - 1] === '\n' ? to - 1 : to;
  let end = source.indexOf('\n', last);
  if (end < 0) end = source.length;
  if (end > start && source[end - 1] === '\r') end--;
  return { start, end };
}

function parsePrefix(line: string): { outer: string; list: string; kind: string; content: string } {
  const outer = /^[ \t]*(?:>[ \t]*)*/.exec(line)![0];
  const rest = line.slice(outer.length);
  const list = /^(?:[-+*][ \t]+(?:\[[ xX]\][ \t]+)?|\d{1,9}[.)][ \t]+)/.exec(rest)?.[0] ?? '';
  const kind = /\[[ xX]\]/.test(list) ? 'task-list' : /^\d/.test(list) ? 'numbered-list' : list ? 'bullet-list' : '';
  return { outer, list, kind, content: rest.slice(list.length) };
}

function mapPosition(position: number, changes: PrefixChange[]): number {
  let delta = 0;
  for (const change of changes) {
    if (position < change.start) break;
    if (position <= change.end) return change.start + delta + change.text.length;
    delta += change.text.length - (change.end - change.start);
  }
  return position + delta;
}

type LineCommand = Extract<MarkdownCommand, { type: 'heading' }> | { type: 'quote' | 'bullet-list' | 'numbered-list' | 'task-list' | 'paragraph' };
function lines(source: string, from: number, to: number, command: LineCommand): MarkdownEdit {
  const { start, end } = lineRange(source, from, to);
  const value = source.slice(start, end);
  const segments = value.split(/(\r?\n)/);
  const meaningful = segments.filter((_, i) => i % 2 === 0).filter((line) => line.trim());
  const listCommand = command.type === 'bullet-list' || command.type === 'numbered-list' || command.type === 'task-list';
  const remove = meaningful.length > 0 && (command.type === 'quote'
    ? meaningful.every((line) => /^[ \t]*>/.test(line))
    : listCommand && meaningful.every((line) => parsePrefix(line).kind === command.type));
  const changes: PrefixChange[] = [];
  const counters: { key: string; count: number }[] = [];
  const ancestors: { indent: number; contentIndent: number; quotes: number; delta: number }[] = [];
  let position = start;
  let placeholderSelection: { from: number; to: number } | undefined;
  let accumulatedDelta = 0;
  const text = segments.map((line, index) => {
    if (index % 2) { position += line.length; return line; }
    const lineStart = position;
    position += line.length;
    const parsed = parsePrefix(line);
    const activeCaret = from === to && from >= lineStart && from <= lineStart + line.length;
    if (!line.trim() && !activeCaret) return line;
    let oldPrefix = '';
    let newPrefix = '';
    if (command.type === 'quote') {
      const indentation = /^[ \t]*/.exec(line)![0];
      const quote = /^>[ \t]?/.exec(line.slice(indentation.length))?.[0] ?? '';
      oldPrefix = indentation + quote;
      newPrefix = indentation + (remove ? '' : quote || '> ');
    } else if (command.type === 'heading' || command.type === 'paragraph') {
      const heading = /^#{1,6}(?:[ \t]+|$)/.exec(parsed.content)?.[0] ?? '';
      oldPrefix = parsed.outer + parsed.list + heading;
      newPrefix = parsed.outer + parsed.list + (command.type === 'heading' ? '#'.repeat(command.level) + ' ' : '');
    } else {
      oldPrefix = parsed.outer + parsed.list;
      let marker = '';
      if (!remove) {
        if (command.type === 'bullet-list') marker = '- ';
        else if (command.type === 'task-list') marker = parsed.kind === 'task-list' ? parsed.list : '- [ ] ';
        else {
          const existing = counters.findIndex((counter) => counter.key === parsed.outer);
          if (existing >= 0) counters.splice(existing + 1);
          else counters.push({ key: parsed.outer, count: 0 });
          marker = `${++counters[counters.length - 1].count}. `;
        }
      }
      // Changing '- ' to '1. ' also changes the indentation required by
      // CommonMark for its children. Shift only genuine nested containers.
      const indent = parsed.outer.replace(/>/g, '').replace(/\t/g, '    ').length;
      const quotes = (parsed.outer.match(/>/g) ?? []).length;
      while (ancestors.length && (ancestors[ancestors.length - 1].quotes !== quotes ||
        indent < ancestors[ancestors.length - 1].contentIndent)) ancestors.pop();
      const shift = remove ? 0 : ancestors.reduce((sum, ancestor) => sum + ancestor.delta, 0);
      let outer = parsed.outer;
      if (shift > 0) outer += ' '.repeat(shift);
      else if (shift < 0) {
        const whitespace = /[ \t]*$/.exec(outer)![0];
        outer = outer.slice(0, outer.length - whitespace.length) + whitespace.replace(/\t/g, '    ').slice(0, Math.max(0, whitespace.replace(/\t/g, '    ').length + shift));
      }
      if (!remove && parsed.list) {
        const oldWidth = /^(?:[-+*][ \t]+|\d{1,9}[.)][ \t]+)/.exec(parsed.list)![0].replace(/\t/g, '    ').length;
        const newWidth = /^(?:[-+*][ \t]+|\d{1,9}[.)][ \t]+)/.exec(marker)![0].length;
        ancestors.push({ indent, contentIndent: indent + oldWidth, quotes, delta: newWidth - oldWidth });
      }
      newPrefix = outer + marker;
    }
    let body = line.slice(oldPrefix.length);
    const insertPlaceholder = activeCaret && !body.trim();
    if (insertPlaceholder) {
      // Consume blank content so the placeholder, not whitespace, is selected.
      oldPrefix = line;
      body = placeholders[command.type];
      const selectedStart = lineStart + accumulatedDelta + newPrefix.length;
      placeholderSelection = { from: selectedStart, to: selectedStart + body.length };
    }
    changes.push({ start: lineStart, end: lineStart + oldPrefix.length, text: newPrefix + (insertPlaceholder ? body : '') });
    accumulatedDelta += newPrefix.length + body.length - line.length;
    return newPrefix + body;
  }).join('');
  return edit(start, end, text, placeholderSelection?.from ?? mapPosition(from, changes), placeholderSelection?.to ?? mapPosition(to, changes));
}

function codeBlock(source: string, from: number, to: number, language = ''): MarkdownEdit {
  if (typeof language !== 'string' || !/^[a-z\d_+.#-]{0,40}$/i.test(language)) throw new TypeError('올바른 코드 언어가 필요합니다.');
  const { start, end } = lineRange(source, from, to);
  const original = source.slice(start, end);
  const body = original || '코드를 입력하세요';
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const fence = '`'.repeat(Math.max(3, longestBackticks(body) + 1));
  const opening = fence + language + newline;
  const selectionStart = start + opening.length + (original ? from - start : 0);
  const selectionEnd = original ? start + opening.length + Math.min(to - start, original.length) : selectionStart + body.length;
  return edit(start, end, opening + body + newline + fence, selectionStart, selectionEnd);
}

function table(source: string, from: number, to: number, rows: number, columns: number): MarkdownEdit {
  if (!Number.isInteger(rows) || rows < 1 || rows > 10 || !Number.isInteger(columns) || columns < 2 || columns > 6) {
    throw new RangeError('표는 본문 1~10행, 2~6열이어야 합니다.');
  }
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const row = (cells: string[]) => '| ' + cells.join(' | ') + ' |';
  const headers = Array.from({ length: columns }, (_, i) => `제목 ${i + 1}`);
  const generated = [row(headers), row(headers.map(() => '---')),
    ...Array.from({ length: rows }, (_, r) => row(headers.map((_, c) => `내용 ${r + 1}-${c + 1}`)))].join(newline);
  // An insert-table toolbar action must never consume unselected characters,
  // even when its caret or selection is in the middle of a paragraph.
  const prefix = source.slice(0, from);
  const suffix = source.slice(to);
  // Start/end on their own lines and leave a blank line beside existing text.
  // Existing whitespace-only lines count as separation and remain untouched.
  const before = !prefix ? '' : prefix.endsWith('\n')
    ? /(?:^|\n)[ \t]*\r?\n$/.test(prefix) ? '' : newline
    : /(?:^|\n)[ \t]*$/.test(prefix) ? newline : newline + newline;
  const after = !suffix ? '' : /^\r?\n/.test(suffix)
    ? /^\r?\n[ \t]*(?:\r?\n|$)/.test(suffix) ? '' : newline
    : /^[ \t]*(?:\r?\n|$)/.test(suffix) ? newline : newline + newline;
  const selection = from + before.length + 2;
  return edit(from, to, before + generated + after, selection, selection + headers[0].length);
}

export function applyMarkdownCommand(source: string, from: number, to: number, command: MarkdownCommand): MarkdownEdit {
  if (typeof source !== 'string') throw new TypeError('원문은 문자열이어야 합니다.');
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > source.length) {
    throw new RangeError('선택 범위는 원문 안의 정수 오프셋이어야 합니다.');
  }
  if (!command || typeof command !== 'object') throw new TypeError('Markdown 명령이 필요합니다.');
  switch (command.type) {
    case 'bold': case 'italic': case 'strike': return inline(source, from, to, command.type);
    case 'underline': return underline(source, from, to);
    case 'inline-code': return inlineCode(source, from, to);
    case 'link': case 'image': return link(source, from, to, command);
    case 'heading':
      if (![1, 2, 3].includes(command.level)) throw new RangeError('제목 단계는 1~3이어야 합니다.');
      return lines(source, from, to, command);
    case 'paragraph': case 'quote': case 'bullet-list': case 'numbered-list': case 'task-list':
      return lines(source, from, to, { type: command.type });
    case 'code-block': return codeBlock(source, from, to, command.language);
    case 'table': return table(source, from, to, command.rows, command.columns);
    case 'horizontal-rule': {
      const { start, end } = lineRange(source, from, to);
      const newline = source.includes('\r\n') ? '\r\n' : '\n';
      const body = source.slice(start, end);
      const trailing = end === source.length ? newline + newline : source.slice(end).startsWith(newline + newline) ? '' : newline;
      const text = body + (body ? newline + newline : '') + '---' + trailing;
      return edit(start, end, text, start + text.length + (trailing ? 0 : newline.length));
    }
    default: throw new TypeError('지원하지 않는 Markdown 명령입니다.');
  }
}
