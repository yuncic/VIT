import MarkdownIt from 'markdown-it';
import Renderer from 'markdown-it/lib/renderer.mjs';
import taskLists from 'markdown-it-task-lists';
import hljs from 'highlight.js/lib/common';
import { richFormatting } from './rich-markdown';
import { imagePreview, type ImagePreviewEnvironment } from './image-preview';
import { previewBlankLines } from './preview-blank-lines';

function escapeHtml(text: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return text.replace(/[&<>"']/g, (character) => entities[character]);
}

const markdown = new MarkdownIt({
  breaks: true,
  html: false,
  linkify: true,
  highlight(code, language) {
    const safeLanguage = /^[a-z0-9_+-]+$/i.test(language) ? language : '';
    const highlighted = safeLanguage && hljs.getLanguage(safeLanguage)
      ? hljs.highlight(code, { language: safeLanguage }).value
      : escapeHtml(code);
    const className = safeLanguage ? ' class="language-' + safeLanguage + '"' : '';
    return '<pre class="hljs"><code' + className + '>' + highlighted + '</code></pre>';
  },
});

markdown.use(taskLists, { enabled: false, label: false });
markdown.use(richFormatting);
markdown.use(imagePreview);
markdown.use(previewBlankLines);

// shortcut: 티스토리의 내부 파서를 호출하지 않아 일부 문법의 발행 결과와 다를 수 있다.
export function renderMarkdown(source: string, environment: ImagePreviewEnvironment = {}): string {
  return markdown.render(source, environment);
}

// Keep source metadata local to this render: the shared parser and plugin rules
// must continue producing exactly the same HTML for renderMarkdown callers.
export function renderMarkdownWithSourceLines(source: string, environment: ImagePreviewEnvironment = {}): string {
  const tokens = markdown.parse(source, environment);
  const renderer = new Renderer();
  renderer.rules = { ...markdown.renderer.rules };
  const wrappedTypes = new Set<string>();

  for (const token of tokens) {
    if (!token.block || token.type === 'inline' || token.nesting < 0
      || token.hidden || !token.map || wrappedTypes.has(token.type)) continue;
    wrappedTypes.add(token.type);
    const originalRule = renderer.rules[token.type];
    renderer.rules[token.type] = (items, index, options, env, self) => {
      const html = originalRule
        ? originalRule(items, index, options, env, self)
        : self.renderToken(items, index, options);
      const current = items[index];
      if (!current.block || current.type === 'inline' || current.nesting < 0
        || current.hidden || !current.map) return html;
      // markdown-it maps are zero-based and their end line is exclusive.
      // Touch only the outer opening tag, not inline content or highlighted code.
      return html.replace(/^(\s*<[A-Za-z][A-Za-z0-9:-]*)(?=[\s/>])/, '$1'
        + ' data-vit-source-line="' + current.map[0] + '"'
        + ' data-vit-source-end="' + current.map[1] + '"');
    };
  }

  return renderer.render(tokens, markdown.options, environment);
}
