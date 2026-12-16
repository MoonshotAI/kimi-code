#!/usr/bin/env bash
set -euo pipefail

packages=(xvfb libgtk-3-0t64 libgbm1 libasound2t64)
for package in "${packages[@]}"; do
  if [[ $(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null) != installed ]]; then
    sudo apt-get -o Acquire::Retries=3 update
    sudo apt-get -o Acquire::Retries=3 install -y --no-upgrade "${packages[@]}"
    break
  fi
done
