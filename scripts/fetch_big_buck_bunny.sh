#!/usr/bin/env bash
set -euo pipefail

out="${1:-samples}"
base="https://archive.org/download/BigBuckBunny_124/Content"
mkdir -p "$out"

fetch() {
  local name="$1" remote="$2"
  if [ -s "$out/$name" ]; then
    echo "exists: $out/$name"
    return
  fi
  echo "downloading $name"
  curl -L --retry 3 --progress-bar -o "$out/$name" "$base/$remote"
}

fetch "Big Buck Bunny (2008).mp4" big_buck_bunny_720p_surround.mp4
fetch "Big Buck Bunny (2008).ogv" big_buck_bunny_720p_surround.ogv
fetch "Big Buck Bunny (2008) [Cinepack].avi" big_buck_bunny_720p_surround.avi
