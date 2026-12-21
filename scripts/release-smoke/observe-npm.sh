#!/usr/bin/env bash
set -euo pipefail

work="${RUNNER_TEMP:?}/kimi-cli"
archives=("$work"/pack/*.tgz)
if [[ ${#archives[@]} != 1 || ! -f "${archives[0]}" ]]; then
  echo 'Expected the single CLI archive produced by this job' >&2
  exit 1
fi
npm install --prefix "$RUNNER_TEMP/cli-npm12" --ignore-scripts --no-audit --no-fund npm@12.2.3
node --import tsx scripts/release-smoke/install-path.mjs \
  --npm "$RUNNER_TEMP/cli-npm12/node_modules/npm/bin/npm-cli.js" \
  --entry "${TESTKIT_CLI_ENTRY:-$work/local/node_modules/@moonshot-ai/kimi-code/dist/main.mjs}" \
  --tarball "${archives[0]}" \
  --check-repair \
  --results "$RUNNER_TEMP/cli-command.json"
