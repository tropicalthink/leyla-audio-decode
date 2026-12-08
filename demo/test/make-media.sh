#!/usr/bin/env bash
# Test films for the demo: the package's DTS and TrueHD fixtures (a 1 kHz
# tone in 5.1, two seconds, played four times over) beside an eight-second
# H.264 picture, in Matroska and in MP4. The audio is copied, so the demo's
# first two seconds must be exactly what the package's own test decodes.
# Needs ffmpeg with libx264.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
fixtures="$here/../../test/fixtures"
out="$here/output"
mkdir -p "$out"
video=(-f lavfi -i "testsrc2=size=320x180:rate=24:duration=8")
enc=(-c:v libx264 -preset veryfast -g 24 -pix_fmt yuv420p -c:a copy -strict -2 -shortest)
for codec in dts thd; do
  name=$([ $codec = thd ] && echo truehd || echo dts)
  ffmpeg -v error -y "${video[@]}" -stream_loop 3 -i "$fixtures/tone-5.1.$codec" -map 0:v -map 1:a "${enc[@]}" "$out/$name.mkv"
  ffmpeg -v error -y "${video[@]}" -stream_loop 3 -i "$fixtures/tone-5.1.$codec" -map 0:v -map 1:a "${enc[@]}" "$out/$name.mp4"
done
ls -l "$out"
