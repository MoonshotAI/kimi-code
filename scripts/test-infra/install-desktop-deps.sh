#!/usr/bin/env bash
set -euo pipefail

has_workspace_glyph() {
  local families
  families=$(fc-list ':charset=6d4b' family 2>/dev/null) && [[ -n "$families" ]]
}

# A mirror can slow to a few kilobytes a second without ever failing, which
# Acquire::Retries does not catch. Start over instead: apt keeps what it already
# downloaded, and a new connection is usually fast again.
within_limit() {
  local attempt status
  for attempt in 1 2 3; do
    sudo timeout --kill-after=10 120 "$@" && return 0 || status=$?
    echo "Attempt $attempt of 3 ended with $status: $*" >&2
  done
  return "$status"
}

packages=(xvfb libgtk-3-0t64 libgbm1 libasound2t64)
# The font is the only package the runner image lacks. Noto CJK is 61 MB, more
# than a slow mirror delivers within the limit above; this one is 2 MB.
if ! has_workspace_glyph; then
  packages+=(fontconfig fonts-droid-fallback)
fi
for package in "${packages[@]}"; do
  if [[ $(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null) != installed ]]; then
    options=(
      -o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources
      -o Dir::Etc::sourceparts=-
      -o Acquire::Retries=3
    )
    within_limit apt-get "${options[@]}" --no-list-cleanup update
    within_limit apt-get "${options[@]}" install -y --no-upgrade --download-only "${packages[@]}"
    sudo apt-get "${options[@]}" install -y --no-upgrade "${packages[@]}"
    break
  fi
done

if ! has_workspace_glyph; then
  echo 'No installed font covers the Desktop workspace character 测 (U+6D4B).' >&2
  exit 1
fi
