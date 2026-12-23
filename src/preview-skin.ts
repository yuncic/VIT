/** Each preview owns its document and request, including late responses after abort. */
export function loadPreviewSkinStyles(doc: Document, status: HTMLElement | null, url: string): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  void load();
  return () => controller.abort();

  async function load(): Promise<void> {
    try {
      const response = await fetch(url, { credentials: 'omit', signal });
      if (!response.ok) throw new Error('스킨 응답 오류');
      const html = await response.text();
      if (signal.aborted) return;
      // Public-home CSS may differ from the skin's individual post structure.
      const skin = new DOMParser().parseFromString(html, 'text/html');
      for (const link of skin.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]')) {
        const href = link.getAttribute('href');
        if (!href) continue;
        const source = new URL(href, response.url);
        if (source.protocol !== 'https:') continue;
        const copy = doc.createElement('link');
        copy.rel = 'stylesheet';
        copy.href = source.href;
        doc.head.append(copy);
      }
      for (const style of skin.querySelectorAll<HTMLStyleElement>('style')) {
        const copy = doc.createElement('style');
        copy.textContent = style.textContent;
        doc.head.append(copy);
      }
      if (status) status.textContent = '블로그 스킨 CSS 적용';
    } catch {
      if (!signal.aborted && status) status.textContent = '스킨 CSS를 불러오지 못해 기본 스타일로 표시 중';
    }
  }
}
