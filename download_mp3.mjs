/**
 * Поиск трека в YouTube Music и скачивание в MP3.
 * Node.js-версия download_mp3.py.
 *
 * Использование:
 *     node download_mp3.mjs "Название трека и исполнитель"
 */

import { searchSong, downloadAsMp3 } from "./lib/downloader.mjs";

async function main() {
  const query = process.argv.slice(2).join(" ") || "Daft Punk Get Lucky";
  console.log(`Поиск: ${query}`);

  const track = await searchSong(query);
  if (!track) {
    console.log("Ничего не найдено.");
    process.exit(1);
  }

  console.log(`Найдено: ${track.name} — ${track.artist.name} (videoId: ${track.videoId})`);

  const mp3Path = await downloadAsMp3(track.videoId, track.name);
  console.log(`Готово: ${mp3Path}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
