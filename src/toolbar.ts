import type { MarkdownCommand } from './markdown-commands';
import type { RichCommand } from './rich-commands';

export type ToolbarCommand = MarkdownCommand | RichCommand | { type: 'undo' } | { type: 'redo' };
type ToolbarOptions = {
  onCapture(): void;
  onCommand(command: ToolbarCommand): void;
  onFocus(): void;
};
type Field = {
  name: string;
  label: string;
  type?: 'text' | 'url' | 'number' | 'color';
  required?: boolean;
  placeholder?: string;
  value?: string;
  min?: string;
  max?: string;
  pattern?: string;
};

export function mountMarkdownToolbar(host: HTMLElement, options: ToolbarOptions) {
  const root = document.createElement('div');
  root.id = 'tlp-toolbar';
  root.setAttribute('role', 'toolbar');
  root.setAttribute('aria-label', 'VIT 마크다운 도구');
  let enabled = false;
  let dialog: HTMLDialogElement | null = null;

  // Keep the CodeMirror selection when a pointer is used. Keyboard activation also
  // captures the editor's retained selection before running a command or opening a form.
  root.addEventListener('mousedown', (event) => {
    options.onCapture();
    if ((event.target as Element).closest('button')) event.preventDefault();
  });
  const run = (command: ToolbarCommand) => {
    if (!enabled) return;
    options.onCapture();
    options.onCommand(command);
  };
  const group = (label: string) => {
    const element = document.createElement('div');
    element.className = 'tlp-tools-group';
    element.setAttribute('role', 'group');
    element.setAttribute('aria-label', label);
    root.append(element);
    return element;
  };
  const button = (parent: HTMLElement, label: string, text: string, action: () => void, className = '') => {
    const element = document.createElement('button');
    element.type = 'button';
    element.className = 'tlp-tool ' + className;
    element.textContent = text;
    element.setAttribute('aria-label', label);
    element.title = label;
    element.disabled = true;
    element.addEventListener('click', action);
    parent.append(element);
    return element;
  };
  const form = (title: string, fields: Field[], onSubmit: (values: Record<string, string>) => void) => {
    if (!enabled || dialog) return;
    options.onCapture();
    const modal = document.createElement('dialog');
    modal.className = 'tlp-tool-dialog';
    modal.setAttribute('aria-label', title);
    const content = document.createElement('form');
    const heading = document.createElement('h2');
    heading.textContent = title;
    content.append(heading);
    const inputs: HTMLInputElement[] = [];
    for (const field of fields) {
      const label = document.createElement('label');
      label.textContent = field.label;
      const input = document.createElement('input');
      input.name = field.name;
      input.type = field.type ?? 'text';
      input.required = !!field.required;
      input.placeholder = field.placeholder ?? '';
      input.value = field.value ?? '';
      input.maxLength = field.type === 'url' ? 4096 : 1000;
      if (field.min) input.min = field.min;
      if (field.max) input.max = field.max;
      if (field.pattern) input.pattern = field.pattern;
      label.append(input);
      content.append(label);
      inputs.push(input);
    }
    const actions = document.createElement('div');
    actions.className = 'tlp-dialog-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = '취소';
    cancel.addEventListener('click', () => modal.close());
    const submit = document.createElement('button');
    submit.type = 'submit';
    submit.textContent = '삽입';
    actions.append(cancel, submit);
    content.append(actions);
    content.addEventListener('submit', (event) => {
      event.preventDefault();
      if (!content.reportValidity()) return;
      onSubmit(Object.fromEntries(inputs.map((input) => [input.name, input.value])));
      modal.close();
    });
    modal.addEventListener('close', () => {
      if (dialog === modal) dialog = null;
      modal.remove();
      options.onFocus();
    }, { once: true });
    modal.append(content);
    document.body.append(modal);
    dialog = modal;
    modal.showModal();
    inputs[0]?.focus();
  };

  const inline = group('글자 서식');
  const format = document.createElement('select');
  format.className = 'tlp-tool';
  format.setAttribute('aria-label', '문단 모양');
  format.title = '본문과 제목';
  format.disabled = true;
  for (const [value, label] of [['', '문단'], ['paragraph', '본문'], ['1', '제목 1'], ['2', '제목 2'], ['3', '제목 3']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    if (!value) option.disabled = true;
    format.append(option);
  }
  format.value = '';
  format.addEventListener('change', () => {
    const value = format.value;
    if (value === 'paragraph') run({ type: 'paragraph' });
    else if (['1', '2', '3'].includes(value)) run({ type: 'heading', level: Number(value) as 1 | 2 | 3 });
    format.value = '';
  });
  inline.append(format);
  button(inline, '굵게', 'B', () => run({ type: 'bold' }), 'tlp-tool-bold');
  button(inline, '기울임꼴', 'I', () => run({ type: 'italic' }), 'tlp-tool-italic');
  button(inline, '밑줄', 'U', () => run({ type: 'underline' }), 'tlp-tool-underline');
  button(inline, '취소선', 'S', () => run({ type: 'strike' }), 'tlp-tool-strike');
  button(inline, '인라인 코드', '</>', () => run({ type: 'inline-code' }));

  const appearance = group('글꼴과 색상');
  const font = document.createElement('select');
  font.className = 'tlp-tool';
  font.setAttribute('aria-label', '글꼴');
  font.disabled = true;
  for (const [value, label] of [['', '글꼴'], ['sans-serif', '고딕'], ['serif', '명조'], ['monospace', '고정폭']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    if (!value) option.disabled = true;
    font.append(option);
  }
  font.value = '';
  font.addEventListener('change', () => { run({ type: 'font', value: font.value as 'sans-serif' | 'serif' | 'monospace' }); font.value = ''; });
  appearance.append(font);
  button(appearance, '글자색', 'A', () => form('글자색', [
    { name: 'value', label: '글자 색상', type: 'color', required: true, value: '#333333' },
  ], (values) => options.onCommand({ type: 'color', value: values.value })), 'tlp-tool-color');
  button(appearance, '배경색', 'A', () => form('배경색', [
    { name: 'value', label: '배경 색상', type: 'color', required: true, value: '#fff3bf' },
  ], (values) => options.onCommand({ type: 'highlight', value: values.value })), 'tlp-tool-highlight');

  const blocks = group('문단 서식');
  const align = document.createElement('select');
  align.className = 'tlp-tool';
  align.setAttribute('aria-label', '문단 정렬');
  align.disabled = true;
  for (const [value, label] of [['', '정렬'], ['left', '왼쪽'], ['center', '가운데'], ['right', '오른쪽'], ['justify', '양쪽']]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    if (!value) option.disabled = true;
    align.append(option);
  }
  align.value = '';
  align.addEventListener('change', () => { run({ type: 'align', value: align.value as 'left' | 'center' | 'right' | 'justify' }); align.value = ''; });
  blocks.append(align);
  button(blocks, '인용문', '인용', () => run({ type: 'quote' }));
  button(blocks, '글머리 기호 목록', '목록', () => run({ type: 'bullet-list' }));
  button(blocks, '번호 목록', '1. 목록', () => run({ type: 'numbered-list' }));
  button(blocks, '체크리스트', '체크', () => run({ type: 'task-list' }));
  button(blocks, '구분선', '─', () => run({ type: 'horizontal-rule' }));

  const insert = group('삽입');
  button(insert, '링크 삽입', '링크', () => form('링크 삽입', [
    { name: 'url', label: '링크 주소', type: 'url', required: true, placeholder: 'https://example.com' },
    { name: 'label', label: '링크 텍스트 (선택)', placeholder: '비워 두면 선택한 글을 사용합니다' },
  ], (values) => options.onCommand({ type: 'link', url: values.url, ...(values.label ? { label: values.label } : {}) })));
  button(insert, '이미지 URL 삽입', '이미지', () => form('이미지 URL 삽입', [
    { name: 'url', label: '이미지 주소', type: 'url', required: true, placeholder: 'https://example.com/image.png' },
    { name: 'label', label: '이미지 설명 (선택)', placeholder: '이미지를 설명하는 글' },
  ], (values) => options.onCommand({ type: 'image', url: values.url, ...(values.label ? { label: values.label } : {}) })));
  button(insert, '표 삽입', '표', () => form('표 삽입', [
    { name: 'columns', label: '열 수 (2~6)', type: 'number', required: true, min: '2', max: '6', value: '2' },
    { name: 'rows', label: '본문 행 수 (1~10)', type: 'number', required: true, min: '1', max: '10', value: '2' },
  ], (values) => options.onCommand({ type: 'table', rows: Number(values.rows), columns: Number(values.columns) })));
  button(insert, '코드 블록 삽입', '코드', () => form('코드 블록 삽입', [
    { name: 'language', label: '코드 언어 (선택)', placeholder: '예: ts, js, python', pattern: '[A-Za-z0-9_+\\-]*' },
  ], (values) => options.onCommand({ type: 'code-block', language: values.language })));

  const history = group('실행 기록');
  const undo = button(history, '실행 취소', '', () => run({ type: 'undo' }));
  const redo = button(history, '다시 실행', '', () => run({ type: 'redo' }));
  for (const [control, path] of [
    [undo, 'M19 12H5m7-7-7 7 7 7'],
    [redo, 'M5 12h14m-7-7 7 7-7 7'],
  ] as const) {
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('width', '16');
    icon.setAttribute('height', '16');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '1.8');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    line.setAttribute('d', path);
    icon.append(line);
    control.append(icon);
  }

  const note = document.createElement('small');
  note.className = 'tlp-tools-note';
  note.textContent = '이미지는 붙여넣거나 입력창에 드래그 · 기타 파일·동영상·장소는 티스토리 기본모드에서 첨부해 주세요.';
  root.append(note);
  host.classList.add('tlp-toolbar-ready');
  host.append(root);

  return {
    setEnabled(value: boolean) {
      enabled = value;
      root.querySelectorAll<HTMLButtonElement | HTMLSelectElement>('button,select').forEach((control) => { control.disabled = !value; });
      root.setAttribute('aria-busy', String(!value));
    },
    destroy() {
      dialog?.remove();
      dialog = null;
      root.remove();
      host.classList.remove('tlp-toolbar-ready');
    },
  };
}
