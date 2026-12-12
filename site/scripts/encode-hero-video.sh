#!/bin/bash
# Encodes the hero voice promo for the web: site/public/media/hero-voice-{zh,en}.mp4 plus a frame-0 poster (.webp).
# Usage: site/scripts/encode-hero-video.sh <voice-zh-3x4.mp4> <voice-en-3x4.mp4>
# Needs ffmpeg (libx264) and cwebp. H.264 720 px wide, CRF 27 (capped so each file stays under 12 MB), AAC 96k, faststart for progressive playback.
set -euo pipefail
if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <zh source mp4> <en source mp4>" >&2
  exit 2
fi
out="$(cd "$(dirname "$0")/../public/media" && pwd)"
encode() {
  local lang=$1 src=$2
  ffmpeg -hide_banner -loglevel error -y -i "$src" \
    -vf "scale=720:-2:flags=lanczos" -c:v libx264 -preset slow -crf 27 -maxrate 900k -bufsize 1800k \
    -profile:v high -pix_fmt yuv420p -c:a aac -b:a 96k -ac 2 -movflags +faststart \
    "$out/hero-voice-$lang.mp4"
  # Poster: frame 0 of the same source, so the swap from poster to video is seamless (needs cwebp).
  local frame
  frame=$(mktemp -t hero-poster).png
  ffmpeg -hide_banner -loglevel error -y -i "$src" -frames:v 1 -vf "scale=720:-2:flags=lanczos" "$frame"
  cwebp -quiet -q 82 "$frame" -o "$out/hero-voice-$lang.webp"
  rm -f "$frame"
  local size
  size=$(stat -f %z "$out/hero-voice-$lang.mp4" 2>/dev/null || stat -c %s "$out/hero-voice-$lang.mp4")
  echo "hero-voice-$lang.mp4: $((size / 1024)) KB"
  if (( size >= 12 * 1024 * 1024 )); then
    echo "hero-voice-$lang.mp4 is over 12 MB" >&2
    exit 1
  fi
}
encode zh "$1"
encode en "$2"
