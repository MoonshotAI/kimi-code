#!/usr/bin/env bash
set -euo pipefail

has_workspace_glyph() {
  local families
  families=$(fc-list ':charset=6d4b' family 2>/dev/null) && [[ -n "$families" ]]
}

packages=(xvfb libgtk-3-0t64 libgbm1 libasound2t64)
if ! has_workspace_glyph; then
  packages+=(fontconfig fonts-noto-cjk)
fi
for package in "${packages[@]}"; do
  if [[ $(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null) != installed ]]; then
    options=(
      -o Dir::Etc::sourcelist=/etc/apt/sources.list.d/ubuntu.sources
      -o Dir::Etc::sourceparts=-
      -o Acquire::Retries=3
    )
    sudo apt-get "${options[@]}" --no-list-cleanup update
    sudo apt-get "${options[@]}" install -y --no-upgrade "${packages[@]}"
    break
  fi
done

if ! has_workspace_glyph; then
  echo 'No installed font covers the Desktop workspace character 测 (U+6D4B).' >&2
  exit 1
fi
