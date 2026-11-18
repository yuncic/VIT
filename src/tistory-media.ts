import type { PreviewImage } from './image-preview';
import type { NativeImageUploadSettings } from './image-paste';

type NativeEditor = {
  id: string;
  settings?: { kImage?: NativeImageUploadSettings };
  fire(name: string, event: { content: string; format: string }): { content?: string };
};
const cache = new Map<string, PreviewImage[]>();
function nativeEditor(): NativeEditor | undefined {
  const tiny = (window as unknown as { tinymce?: { editors?: NativeEditor[] } }).tinymce;
  return tiny?.editors?.find((candidate) => candidate.id === 'editor-tistory');
}
export function getNativeImageUploadSettings(): NativeImageUploadSettings | null {
  const settings = nativeEditor()?.settings?.kImage;
  return typeof settings?.upload_handler === 'function' ? settings : null;
}
function imageUrl(value: string | null): string | undefined {
  if (!value || /[\u0000-\u001f\u007f-\u009f\\]/.test(value)) return;
  try {
    const url = new URL(value, location.href);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Ignore malformed native media sources. */ }
}
function remember(macro: string, images: PreviewImage[]): void {
  if (cache.size >= 1000 && !cache.has(macro)) cache.delete(cache.keys().next().value!);
  cache.set(macro, images);
}
export function rememberNativeImage(macro: string, url: string): PreviewImage[] {
  const src = imageUrl(url);
  const images: PreviewImage[] = src ? [{ src, alt: '붙여넣은 이미지' }] : [];
  remember(macro, images);
  return images;
}
// Tistory's own BeforeSetContent replacer expands Image/CDM/Grid/Slide sources.
// Dispatch a scratch conversion event, never setContent or mutate the hidden editor.
// This preserves the site's actual CDN host, signatures, caption and URL queries.
export function resolveNativeImages(macros: string[]): Record<string, PreviewImage[]> {
  const resolved: Record<string, PreviewImage[]> = Object.create(null);
  const native = nativeEditor();
  for (const macro of macros.slice(0, 500)) {
    if (!/^\[##_(?:Image|ImageGrid|ImageSlide)\|/.test(macro) || !macro.endsWith('_##]') || macro.length > 100000) continue;
    let images = cache.get(macro);
    if (!images) {
      images = [];
      try {
        const event = native?.fire('BeforeSetContent', { content: macro, format: 'raw' });
        if (typeof event?.content === 'string') {
          const html = new DOMParser().parseFromString(event.content, 'text/html');
          for (const img of html.querySelectorAll('img')) {
            const src = imageUrl(img.getAttribute('data-image-src') || img.getAttribute('src'));
            if (!src) continue;
            const number = (value: string | null) => value && /^\d+$/.test(value) && +value > 0 && +value <= 10000 ? +value : undefined;
            images.push({ src, alt: img.getAttribute('alt') ?? '', title: img.getAttribute('title') ?? undefined,
              width: number(img.getAttribute('width')), height: number(img.getAttribute('height')),
              caption: img.closest('figure')?.querySelector('figcaption')?.textContent ?? undefined });
          }
        }
      } catch { /* An unsupported native macro becomes an explicit preview placeholder. */ }
      if (images.length) remember(macro, images);
    }
    resolved[macro] = images;
  }
  return resolved;
}
