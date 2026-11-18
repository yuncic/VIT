export type RichCommand =
  | { type: 'color' | 'highlight'; value: string }
  | { type: 'font'; value: 'sans-serif' | 'serif' | 'monospace' }
  | { type: 'align'; value: 'left' | 'center' | 'right' | 'justify' };
export type RichEdit = { from: number; to: number; text: string; selectionFrom: number; selectionTo: number };

export function applyRichCommand(source: string, from: number, to: number, command: RichCommand): RichEdit {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to > source.length) {
    throw new Error('선택 영역이 올바르지 않습니다.');
  }
  if (command.type === 'align') {
    if (!['left', 'center', 'right', 'justify'].includes(command.value)) throw new Error('정렬 값이 올바르지 않습니다.');
    let start = source.lastIndexOf('\n', from - 1) + 1;
    if (from === 0) start = 0;
    const lastSelected = to > from && source[to - 1] === '\n' ? to - 1 : to;
    const nextBreak = source.indexOf('\n', lastSelected);
    let end = nextBreak < 0 ? source.length : nextBreak;
    let content = source.slice(start, end) || '문단';
    const before = source.slice(0, start).match(/<div style="text-align:(?:left|center|right|justify)">\n\n?$/);
    const after = source.slice(end).match(/^\n\n?<\/div>/);
    if (before && after) { start -= before[0].length; end += after[0].length; }
    else {
      const existing = content.match(/^<div style="text-align:(?:left|center|right|justify)">\n\n([\s\S]*?)\n\n<\/div>$/);
      if (existing) content = existing[1];
    }
    const open = `<div style="text-align:${command.value}">\n\n`;
    const close = '\n\n</div>';
    return { from: start, to: end, text: open + content + close, selectionFrom: start + open.length, selectionTo: start + open.length + content.length };
  }
  let property: string;
  if (command.type === 'font') {
    if (!['sans-serif', 'serif', 'monospace'].includes(command.value)) throw new Error('글꼴 값이 올바르지 않습니다.');
    property = 'font-family';
  } else {
    if (!/^#[0-9a-f]{6}$/i.test(command.value)) throw new Error('색상은 여섯 자리 HEX 값으로 입력해 주세요.');
    property = command.type === 'color' ? 'color' : 'background-color';
  }
  let content = source.slice(from, to) || '텍스트';
  let start = from;
  let end = to;
  const styleValue = property === 'font-family' ? '(?:sans-serif|serif|monospace)' : '#[0-9a-fA-F]{6}';
  const whole = new RegExp(`^<span style="${property}:${styleValue}">([\\s\\S]*)<\\/span>$`).exec(content);
  if (whole) content = whole[1];
  else {
    const before = new RegExp(`<span style="${property}:${styleValue}">$`).exec(source.slice(0, from));
    if (before && source.slice(to).startsWith('</span>')) { start -= before[0].length; end += 7; }
  }
  const separated = new RegExp(`</span>(\\r?\\n(?:[ \\t]*\\r?\\n)+)<span style="${property}:${styleValue}">`, 'g');
  content = content.replace(separated, '$1');
  if (!content.trim()) content = '텍스트';
  const open = `<span style="${property}:${command.value.toLowerCase()}">`;
  const text = content.split(/(\r?\n(?:[ \t]*\r?\n)+)/).map((part, index) =>
    index % 2 || !part ? part : open + part + '</span>').join('');
  return { from: start, to: end, text, selectionFrom: start + text.indexOf(open) + open.length, selectionTo: start + text.lastIndexOf('</span>') };
}
