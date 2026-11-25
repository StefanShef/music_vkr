/** Нормализация для сравнения ответов в игре
 *  (копия normTitle из lib/downloader.mjs). */
export function normGuess(s: string | null | undefined): string {
  return (s || "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
