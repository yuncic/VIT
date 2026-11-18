import type MarkdownIt from 'markdown-it';
import type Token from 'markdown-it/lib/token.mjs';

export interface PreviewImage {
  src: string;
  alt?: string;
  title?: string;
  width?: number;
  height?: number;
  caption?: string;
}

export interface ImagePreviewEnvironment {
  tistoryImages?: Record<string, PreviewImage[]>;
  onMissingTistoryImage?: (macro: string) => void;
}

const unavailable = '이미지 미리보기 주소를 확인하지 못했습니다.';
const maximumDimension = 10_000;
const macroStart = /^\[##_(?:Image|ImageGrid|ImageSlide)\|/;
const imageExtension = /\.(?:png|jpe?g|gif|webp|avif|bmp|ico)$/i;
const htmlSpace = /[\t\n\f\r ]/;

// Preserve signed queries. Never guess hosts or rewrite native Tistory sources.
function safeSource(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)
    || /[\u0000-\u0020\u007f-\u009f\\<>"`]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !url.hostname
      || url.username || url.password) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

function dimension(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value)
    && value > 0 && value <= maximumDimension ? value : undefined;
}

function safeImage(value: unknown): PreviewImage | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const supplied = value as Record<string, unknown>;
  const src = safeSource(supplied.src);
  if (!src) return undefined;
  return {
    src,
    alt: typeof supplied.alt === 'string' ? supplied.alt : '',
    title: typeof supplied.title === 'string' ? supplied.title : undefined,
    caption: typeof supplied.caption === 'string' ? supplied.caption : undefined,
    width: dimension(supplied.width),
    height: dimension(supplied.height),
  };
}

function configureImage(token: Token, image: PreviewImage): void {
  token.attrs = [['src', image.src], ['alt', image.alt ?? '']];
  if (image.title !== undefined) token.attrSet('title', image.title);
  if (image.width !== undefined) token.attrSet('width', String(image.width));
  if (image.height !== undefined) token.attrSet('height', String(image.height));
  token.meta = { caption: image.caption };
}

// Delimiters inside JSON strings are content, not the end of the macro.
function macroEnd(source: string, start: number, limit: number): number {
  let quote = '';
  for (let index = start; index < limit; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === '\\') index += 1;
      else if (character === quote) quote = '';
    } else if (source.startsWith('_##]', index)) {
      return index + 4;
    } else if (character === '"' || character === "'") {
      quote = character;
    }
  }
  return -1;
}

function htmlTagEnd(source: string, start: number, limit: number): number {
  let quote = '';
  for (let index = start + 4; index < limit; index += 1) {
    const character = source[index];
    if (quote) {
      if (character === quote) quote = '';
    } else if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '>') {
      return index + 1;
    }
  }
  return limit;
}

// A small HTML attribute grammar, never a raw HTML token. Malformed input
// remains escaped text; srcset, arbitrary styles and event attrs are discarded.
function parseHtmlImage(tag: string, md: MarkdownIt): PreviewImage | undefined {
  const attrs = new Map<string, string>();
  let position = 4;
  while (position < tag.length) {
    const beforeSpace = position;
    while (htmlSpace.test(tag[position] ?? '')) position += 1;
    if (tag.slice(position) === '>' || tag.slice(position) === '/>') {
      const decode = (value: string) => value.replace(
        /&(?:#[xX][0-9a-fA-F]+|#[0-9]+|[A-Za-z][A-Za-z0-9]+);/g,
        (entity) => md.utils.unescapeAll(entity),
      );
      const parsedDimension = (value: string | undefined) => value !== undefined
        && /^\d+$/.test(decode(value)) ? dimension(Number(decode(value))) : undefined;
      return safeImage({
        src: decode(attrs.get('src') ?? ''),
        alt: decode(attrs.get('alt') ?? ''),
        title: attrs.has('title') ? decode(attrs.get('title')!) : undefined,
        width: parsedDimension(attrs.get('width')),
        height: parsedDimension(attrs.get('height')),
      });
    }
    if (position === beforeSpace) return undefined;
    const nameMatch = /^[A-Za-z_:][A-Za-z0-9_.:-]*/.exec(tag.slice(position));
    if (!nameMatch) return undefined;
    const name = nameMatch[0].toLowerCase();
    if (attrs.has(name)) return undefined;
    position += nameMatch[0].length;
    let equals = position;
    while (htmlSpace.test(tag[equals] ?? '')) equals += 1;
    let value = '';
    if (tag[equals] === '=') {
      position = equals + 1;
      while (htmlSpace.test(tag[position] ?? '')) position += 1;
      const quote = tag[position];
      if (quote === '"' || quote === "'") {
        const end = tag.indexOf(quote, position + 1);
        if (end < 0) return undefined;
        value = tag.slice(position + 1, end);
        position = end + 1;
      } else {
        const match = /^[^\t\n\f\r "'`=<>]+/.exec(tag.slice(position));
        if (!match) return undefined;
        value = match[0];
        position += value.length;
      }
    } else if (['src', 'alt', 'title', 'width', 'height'].includes(name)) {
      return undefined;
    }
    attrs.set(name, value);
  }
  return undefined;
}

export function imagePreview(md: MarkdownIt): void {
  // Leave md.options.html unchanged (normally false).
  md.renderer.rules.vit_preview_image = (tokens, index, options, _env, renderer) => {
    const caption: unknown = tokens[index].meta?.caption;
    return renderer.renderToken(tokens, index, options)
      + (typeof caption === 'string' && caption
        ? '<span class="vit-image-caption">' + md.utils.escapeHtml(caption) + '</span>' : '');
  };

  md.inline.ruler.before('link', 'vit_tistory_image', (state, silent) => {
    if (state.src[state.pos] !== '[') return false;
    const start = macroStart.exec(state.src.slice(state.pos, state.posMax));
    if (!start) return false;
    const end = macroEnd(state.src, state.pos + start[0].length, state.posMax);
    if (end < 0) return false;
    if (!silent) {
      const macro = state.src.slice(state.pos, end);
      const images: unknown = (state.env as ImagePreviewEnvironment | undefined)?.tistoryImages;
      const resolved: unknown = images && typeof images === 'object'
        && Object.prototype.hasOwnProperty.call(images, macro)
        ? (images as Record<string, unknown>)[macro] : undefined;
      if (resolved === undefined) (state.env as ImagePreviewEnvironment | undefined)?.onMissingTistoryImage?.(macro);
      const entries: unknown[] = Array.isArray(resolved) && resolved.length ? resolved : [null];
      for (const entry of entries) {
        const image = safeImage(entry);
        if (image) configureImage(state.push('vit_preview_image', 'img', 0), image);
        else state.push('text', '', 0).content = unavailable;
      }
    }
    state.pos = end;
    return true;
  });

  md.inline.ruler.before('html_inline', 'vit_html_image', (state, silent) => {
    if (!/^<img(?=[\t\n\f\r />])/i.test(state.src.slice(state.pos, state.posMax))) return false;
    const end = htmlTagEnd(state.src, state.pos, state.posMax);
    if (!silent) {
      const tag = state.src.slice(state.pos, end);
      const image = parseHtmlImage(tag, md);
      if (image) configureImage(state.push('vit_preview_image', 'img', 0), image);
      else state.push('text', '', 0).content = tag;
    }
    state.pos = end;
    return true;
  });

  md.core.ruler.after('inline', 'vit_bare_image_url', (state) => {
    for (let index = 1; index + 1 < state.tokens.length; index += 1) {
      const token = state.tokens[index];
      if (token.type !== 'inline' || state.tokens[index - 1].type !== 'paragraph_open'
        || state.tokens[index + 1].type !== 'paragraph_close') continue;
      const src = safeSource(token.content.trim());
      if (!src || !imageExtension.test(new URL(src).pathname)) continue;
      const image = new state.Token('vit_preview_image', 'img', 0);
      configureImage(image, { src });
      token.children = [image];
    }
  });
}
