#!/usr/bin/env bash
set -euo pipefail

packages=(xvfb xdotool libgtk-3-0t64 libgbm1 libasound2t64)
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
