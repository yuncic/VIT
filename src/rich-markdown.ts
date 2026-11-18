import type MarkdownIt from 'markdown-it';

const alignment = /^<div style="text-align:(left|center|right|justify)">$/i;
const closingAlignment = /^<\/div>$/i;

// Do not enable markdown-it's raw HTML mode. Only the exact formatting emitted by
// VIT is recognized, with generated attributes and no event handlers, URLs or CSS functions.
export function richFormatting(markdown: MarkdownIt): void {
  const inlineTags = new WeakMap<object, string[]>();
  markdown.inline.ruler.before('html_inline', 'vit_safe_formatting', (state, silent) => {
    const remaining = state.src.slice(state.pos);
    let html = '';
    let tag = '';
    let closing = false;
    let style: string | undefined;
    const underline = remaining.match(/^<(\/?)u>/i);
    if (underline) {
      html = underline[0]; tag = 'u'; closing = !!underline[1];
    } else {
      const end = remaining.match(/^<\/span>/i);
      const span = remaining.match(/^<span style="((?:color|background-color):#[0-9a-f]{6}|font-family:(?:sans-serif|serif|monospace))">/i);
      if (end) { html = end[0]; tag = 'span'; closing = true; }
      else if (span) { html = span[0]; tag = 'span'; style = span[1].toLowerCase(); }
      else return false;
    }
    const tags = inlineTags.get(state) ?? [];
    if (closing && tags[tags.length - 1] !== tag) return false;
    if (!silent) {
      if (closing) tags.pop(); else tags.push(tag);
      inlineTags.set(state, tags);
      // Raw-HTML tokens are created only after the strict whitelist above. Their
      // canonical content has no user-controlled attribute names or arbitrary CSS.
      const token = state.push('html_inline', '', 0);
      token.content = closing ? `</${tag}>` : `<${tag}${style ? ` style="${style}"` : ''}>`;
    }
    state.pos += html.length;
    return true;
  });

  markdown.block.ruler.before('fence', 'vit_safe_alignment', (state, startLine, endLine, silent) => {
    if (state.sCount[startLine] - state.blkIndent >= 4) return false;
    const line = (index: number) => state.src.slice(state.bMarks[index] + state.tShift[index], state.eMarks[index]);
    const open = alignment.exec(line(startLine));
    if (!open) return false;
    let depth = 1;
    let nextLine = startLine + 1;
    let fence: { character: string; length: number } | null = null;
    for (; nextLine < endLine; nextLine += 1) {
      const text = line(nextLine);
      if (fence) {
        if (new RegExp('^' + (fence.character === '`' ? '`' : '~') + '{' + fence.length + ',}\\s*$').test(text)) fence = null;
        continue;
      }
      const marker = text.match(/^(`{3,}|~{3,})/);
      if (marker) { fence = { character: marker[1][0], length: marker[1].length }; continue; }
      if (state.sCount[nextLine] - state.blkIndent >= 4) continue;
      if (alignment.test(text)) depth += 1;
      else if (closingAlignment.test(text)) {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (depth !== 0) return false;
    if (silent) return true;
    const opening = state.push('vit_alignment_open', 'div', 1);
    opening.block = true;
    opening.map = [startLine, nextLine + 1];
    opening.attrSet('style', 'text-align:' + open[1].toLowerCase());
    const previousParent = state.parentType;
    const previousMax = state.lineMax;
    state.parentType = 'root';
    state.lineMax = nextLine;
    state.md.block.tokenize(state, startLine + 1, nextLine);
    state.parentType = previousParent;
    state.lineMax = previousMax;
    const ending = state.push('vit_alignment_close', 'div', -1);
    ending.block = true;
    state.line = nextLine + 1;
    return true;
  }, { alt: ['paragraph', 'reference', 'blockquote', 'list'] });
}
