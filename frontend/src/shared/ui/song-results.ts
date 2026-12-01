//frontend\src\shared\ui\song-results.ts
import type { SongResult } from "../api/types";

/**
 * Разбор прохождения по песням (стиль songtrivia): строка
 * «Исполнитель — название | бейдж | время». Угадано — зелёный бейдж
 * «Песня угадана» и время; мимо — красный «Мимо» и 0.
 */
export function renderSongResults(
  container: HTMLElement,
  details: SongResult[],
): void {
  container.classList.add("gr-table");
  const head = document.createElement("div");
  head.className = "gr-head";
  head.innerHTML = `<span>Песня</span><span>Результат</span><span>Время</span>`;
  container.appendChild(head);
  for (const d of details) {
    const row = document.createElement("div");
    const ok = d.ms != null;
    row.className = `gr-row ${ok ? "ok" : "miss"}`;
    row.innerHTML = `
      <div class="gr-track">
        <span class="gr-artist"></span>
        <span class="gr-title"></span>
      </div>
      <span class="gr-badge">${ok ? "Песня угадана" : "Мимо"}</span>
      <span class="gr-points">${ok ? `${(d.ms! / 1000).toFixed(1)} с` : "0"}</span>`;
    row.querySelector(".gr-artist")!.textContent = d.artist;
    row.querySelector(".gr-title")!.textContent = d.title;
    container.appendChild(row);
  }
}
