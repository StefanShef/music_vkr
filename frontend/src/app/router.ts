/**
 * Роутер «страниц» внутри <main>: прячем все вьюхи, показываем одну.
 * Вьюхи регистрируются один раз в app/main.ts по id из index.html.
 */

const views = new Map<string, HTMLElement>();

export function registerView(id: string, el: HTMLElement): void {
  views.set(id, el);
}

export function showView(id: string): void {
  for (const [viewId, el] of views) {
    el.classList.toggle("hidden", viewId !== id);
  }
  window.scrollTo(0, 0);
}

export function isViewVisible(id: string): boolean {
  const el = views.get(id);
  return el != null && !el.classList.contains("hidden");
}
