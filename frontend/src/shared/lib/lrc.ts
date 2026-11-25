/** Парсинг LRC-разметки синхронного текста. */

export interface LyricLine {
  time: number; // секунды от начала трека
  text: string;
}

export function parseLrc(lrc: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of lrc.split("\n")) {
    const match = raw.match(/^\[(\d+):(\d+(?:\.\d+)?)\]\s*(.*)$/);
    if (match) {
      lines.push({
        time: Number(match[1]) * 60 + Number(match[2]),
        text: match[3] || "♪",
      });
    }
  }
  return lines.sort((a, b) => a.time - b.time);
}
