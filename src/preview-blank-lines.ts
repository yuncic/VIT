import type MarkdownIt from 'markdown-it';

/** Markdown consumes blank separators. Render every authored blank row, without
 * feeding synthetic text into the block/inline parsers or changing source maps. */
export function previewBlankLines(md: MarkdownIt): void {
  md.core.ruler.push('vit_blank_lines', state => {
    if (!state.tokens.length || !state.src.includes('\n')) return;
    const lines = state.src.split('\n'); // markdown-it already normalizes CRLF and CR.
    const blank = (line: number) => /^[\t ]*$/.test(lines[line]);
    const result: typeof state.tokens = [];
    function appendGap(start: number, end: number) {
      if (end <= start) return;
      for (let line = start; line < end; ++line) if (!blank(line)) return; // e.g. hidden references
      const gap = new state.Token('vit_blank_lines', 'p', 0);
      gap.block = true;
      gap.map = [start, end];
      result.push(gap);
    }
    // Keep containers intact. In particular, never put a spacer between <li>s,
    // inside a table, or inside literal code. Lists may claim blank lines after
    // their last item; use the last nonblank line or nested code end instead.
    let end = 0;
    for (const token of state.tokens) {
      if (token.map && token.level === 0 && token.block && token.nesting >= 0) {
        appendGap(end, token.map[0]);
        end = token.map[1];
        if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
          while (end > token.map[0] + 1 && blank(end - 1)) --end;
        }
      } else if (token.map && (token.type === 'fence' || token.type === 'code_block')) {
        end = Math.max(end, token.map[1]);
      }
      result.push(token);
    }
    // For an unclosed fence the final newline belongs to literal code, not a layout row.
    const openFenceAtEOF = state.tokens.some(t => t.type === 'fence' && t.map &&
      t.map[1] === lines.length - 1 && t.map[1] - t.map[0] === 1 + (t.content.match(/\n/g) ?? []).length);
    if (!openFenceAtEOF) appendGap(end, lines.length);
    state.tokens = result;
  });
  md.renderer.rules.vit_blank_lines = (tokens, index) => {
    const [first, afterLast] = tokens[index].map!;
    return `<p class="vit-blank-lines" aria-hidden="true" style="height:${afterLast - first}lh;margin:0;padding:0;border:0"></p>\n`;
  };
}
