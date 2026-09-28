"""
Поиск трека в YouTube Music и скачивание в MP3.

Использование:
    python download_mp3.py "Название трека и исполнитель"
"""

import sys
from pathlib import Path

from ytmusicapi import YTMusic
import yt_dlp

MEDIA_DIR = Path("media")


def search_song(query: str) -> dict | None:
    """Ищет строго песни (filter='songs') и возвращает самый релевантный результат."""
    ytmusic = YTMusic()
    results = ytmusic.search(query, filter="songs")
    return results[0] if results else None


def sanitize_filename(name: str) -> str:
    """Убирает символы, недопустимые в именах файлов."""
    return "".join(c for c in name if c not in '/\\:*?"<>|').strip() or "track"


def download_as_mp3(video_id: str, title: str) -> Path:
    """Скачивает лучшую аудиодорожку и конвертирует в MP3 192 kbps."""
    url = f"https://www.youtube.com/watch?v={video_id}"
    MEDIA_DIR.mkdir(exist_ok=True)
    filename = sanitize_filename(title)
    outtmpl = str(MEDIA_DIR / f"{filename}.%(ext)s")

    ydl_opts = {
        "format": "bestaudio/best",
        "postprocessors": [
            {
                "key": "FFmpegExtractAudio",
                "preferredcodec": "mp3",
                "preferredquality": "192",
            }
        ],
        "outtmpl": outtmpl,
    }

    with yt_dlp.YoutubeDL(ydl_opts) as ydl:
        ydl.download([url])

    return MEDIA_DIR / f"{filename}.mp3"


def main() -> None:
    query = " ".join(sys.argv[1:]) or "Daft Punk Get Lucky"
    print(f"Поиск: {query}")

    track = search_song(query)
    if not track:
        print("Ничего не найдено.")
        sys.exit(1)

    artists = ", ".join(a["name"] for a in track.get("artists", []))
    print(f"Найдено: {track['title']} — {artists} (videoId: {track['videoId']})")

    mp3_path = download_as_mp3(track["videoId"], track["title"])
    print(f"Готово: {mp3_path}")


if __name__ == "__main__":
    main()
