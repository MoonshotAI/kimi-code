#!/usr/bin/env bash
set -euo pipefail

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
reports="${KIMI_SERVER_E2E_REPORT_DIR_HOST:-$PWD/reports/docker-kap}"
mkdir -p "$reports"
reports="$(cd "$reports" && pwd)"
image="${KIMI_SERVER_E2E_IMAGE:-kimi-klient-testkit:local}"

# Build only from versioned inputs. Never mount the developer's home or node_modules.
if [[ "${KIMI_SERVER_E2E_SKIP_BUILD:-0}" != 1 ]]; then
  git ls-files -z | tar -cf - --null -T - | docker build -t "$image" -f packages/klient/Dockerfile -
fi
docker run --init --rm --network none --volume "$reports:/reports" "$image"
echo "KAP case reports: $reports"
