//frontend\src\shared\lib\coverflow.ts

/**
 * «Cover flow»-лента треков: видны три вертикальные карточки с округлыми
 * краями, центральная — заметно крупнее. Наведение на боковую карточку
 * плавно сдвигает её в центр, клик включает трек (обработчики клика
 * карточки уже навешаны рендерером списка — здесь мы только двигаем ленту).
 */

export function initCoverFlow(container: HTMLElement | null): void {
  if (!container) return;
  // Повторные вызовы (пересборка контейнера) — только пересборка карточек,
  // новые обсерверы и кнопки не создаём.
  if (container.dataset.coverflowInit === "1") return;
  container.dataset.coverflowInit = "1";
  container.classList.add("coverflow");

  let cards: HTMLElement[] = [];
  let active = 0;
  let animating = false;
  let animTimer: ReturnType<typeof setTimeout> | null = null;

  const layout = (): void => {
    const n = cards.length;
    for (let k = 0; k < n; k += 1) {
      // Круговое расстояние от активной карточки: -n/2 .. n/2.
      let rel = (((k - active) % n) + n) % n;
      if (rel > n / 2) rel -= n;
      const abs = Math.abs(rel);
      const card = cards[k];
      const scale = rel === 0 ? 1.14 : abs === 1 ? 0.92 : 0.78;
      card.style.transform = `translateX(calc(${rel} * var(--cf-step) - 50%)) translateY(-50%) scale(${scale})`;
      card.style.zIndex = String(abs === 0 ? 30 : abs === 1 ? 20 : 10);
      card.style.opacity = abs > 2 ? "0" : abs === 2 ? "0.45" : "1";
      card.style.pointerEvents = abs > 1 ? "none" : "auto";
      card.classList.toggle("is-center", rel === 0);
      card.classList.toggle("is-near", abs === 1);
      card.classList.toggle("is-far", abs > 1);
    }
  };

  const activate = (idx: number, fromHover = false): void => {
    const n = cards.length;
    if (n === 0) return;
    // Пока идёт анимация сдвига, наведения игнорируем — иначе карточки,
    // проезжающие под курсором, запускали бы бесконечный каскад.
    if (fromHover && animating) return;
    const next = ((idx % n) + n) % n;
    if (next === active) return;
    active = next;
    animating = true;
    if (animTimer) clearTimeout(animTimer);
    animTimer = setTimeout(() => {
      animating = false;
    }, 480);
    layout();
  };

  const readStep = (): void => {
    const styles = getComputedStyle(container);
    const w = parseFloat(styles.getPropertyValue("--cf-card-w")) || 240;
    const g = parseFloat(styles.getPropertyValue("--cf-gap")) || 26;
    container.style.setProperty("--cf-step", `${w + g}px`);
  };

  const collect = (): void => {
    cards = Array.from(
      container.querySelectorAll<HTMLElement>(":scope > .card"),
    );
    cards.forEach((card, k) => {
      // Чтобы пересборки (MutationObserver) не вешали обработчики повторно.
      if (card.dataset.cfBound === "1") return;
      card.dataset.cfBound = "1";
      card.addEventListener("mouseenter", () => activate(k, true));
      card.addEventListener("focusin", () => activate(k, true));
    });
    if (active >= cards.length) active = 0;
    layout();
  };

  const rebuild = (): void => {
    readStep();
    collect();
    // Контент мог перерендериться (innerHTML) — возвращаем стрелки на место.
    // Только если их реально нет: append существующих нод сам мутирует
    // childList и перезапускает собственный MutationObserver → вечный цикл.
    if (prevBtn.parentElement !== container || nextBtn.parentElement !== container) {
      container.append(prevBtn, nextBtn);
    }
  };

  // Стрелки ‹ › по бокам ленты.
  const ICON_CHEVRON_LEFT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`;
  const ICON_CHEVRON_RIGHT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>`;

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "cf-arrow cf-prev";
  prevBtn.setAttribute("aria-label", "Предыдущие");
  prevBtn.innerHTML = ICON_CHEVRON_LEFT;
  prevBtn.addEventListener("click", () => activate(active - 1));

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "cf-arrow cf-next";
  nextBtn.setAttribute("aria-label", "Следующие");
  nextBtn.innerHTML = ICON_CHEVRON_RIGHT;
  nextBtn.addEventListener("click", () => activate(active + 1));

  container.append(prevBtn, nextBtn);

  // Карточки подгружаются асинхронно и список может перерендериться.
  const observer = new MutationObserver(() => rebuild());
  observer.observe(container, { childList: true });
  window.addEventListener("resize", rebuild);

  rebuild();
}