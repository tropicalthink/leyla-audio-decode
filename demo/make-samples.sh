#!/usr/bin/env bash
# The demo's two test films (dist/samples/): twelve seconds in which a beep
# goes round the six speakers of a 5.1 layout, one a second, while the
# picture names the speaker and flashes white on the frame the beep starts.
# Hear where each beep comes from, and see that sound and picture agree.
# DTS in Matroska and TrueHD in MP4, made with FFmpeg's own encoders.
# Needs ffmpeg with libx264 and drawtext.
set -euo pipefail
out="$(cd "$(dirname "$0")" && pwd)/dist/samples"
mkdir -p "$out"

names=("Front left" "Front right" "Centre" "LFE" "Surround left" "Surround right")
beep() { # channel index, tone in Hz
  echo "if(eq(mod(floor(t)\,6)\,$1)*lt(mod(t\,1)\,0.12)\, 0.5*sin(2*PI*$2*t)\, 0)"
}
audio="aevalsrc=$(beep 0 880)|$(beep 1 880)|$(beep 2 880)|$(beep 3 60)|$(beep 4 880)|$(beep 5 880):s=48000:d=12:c=5.1(side)"
video="color=c=0x17191b:s=640x360:r=25:d=12"
for i in "${!names[@]}"; do
  video+=",drawtext=text='${names[$i]}':fontcolor=white:fontsize=44:x=(w-tw)/2:y=(h-th)/2-16:enable='eq(mod(floor(t),6),$i)'"
done
video+=",drawtext=text='%{pts\:hms}':fontcolor=0x9a9a9a:fontsize=20:x=(w-tw)/2:y=h-56"
video+=",drawbox=x=0:y=0:w=iw:h=ih:color=white:t=fill:enable='lt(mod(t,1),0.04)'"

common=(-f lavfi -i "$video" -f lavfi -i "$audio" -c:v libx264 -preset veryfast -crf 30 -g 25 -pix_fmt yuv420p -strict -2 -shortest)
ffmpeg -v error -y "${common[@]}" -c:a dca -b:a 768k "$out/dts-5.1.mkv"
ffmpeg -v error -y "${common[@]}" -c:a truehd "$out/truehd-5.1.mp4"
ls -l "$out"
