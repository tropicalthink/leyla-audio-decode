#!/usr/bin/env bash
# Makes the test clips: two seconds of a 1 kHz tone in 5.1, as raw DTS and
# raw TrueHD, with FFmpeg's own (experimental) encoders.
set -euo pipefail
cd "$(dirname "$0")/fixtures"
src=(-f lavfi -i "sine=frequency=1000:sample_rate=48000:duration=2" -af "pan=5.1(side)|FL=c0|FR=c0|FC=c0|LFE=c0|SL=c0|SR=c0")
ffmpeg -v error -y "${src[@]}" -c:a dca -strict -2 -b:a 768k tone-5.1.dts
ffmpeg -v error -y "${src[@]}" -c:a truehd -strict -2 tone-5.1.thd
