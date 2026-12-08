#!/bin/sh
# Builds the npm package `@mcpc-tech/acp-ai-provider` as a local tarball, without publishing it.
# Needs `deno test` to have run once (for node_modules), and `esbuild` and `tsc` on PATH
# or named by $ESBUILD and $TSC.
#
#   ./scripts/pack-npm.sh <output directory>
set -eu

out=$(cd "$1" && pwd)
cd "$(dirname "$0")/.."
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT

for format in esm:mjs cjs:cjs; do
  "${ESBUILD:-esbuild}" mod.ts --bundle --platform=node --packages=external \
    --format="${format%:*}" --outfile="$build/index.${format#*:}" --log-level=warning
done

"${TSC:-tsc}" mod.ts --declaration --emitDeclarationOnly --allowImportingTsExtensions \
  --module esnext --moduleResolution bundler --target es2022 --strict --skipLibCheck --types node \
  --outDir "$build/types"
find "$build/types" -name '*.d.ts' -exec perl -pi -e 's/(from "\.[^"]*)\.ts"/$1.js"/g; s/(import\("\.[^"]*)\.ts"\)/$1.js")/g' {} +

cp README.md ../../LICENSE "$build/"
node -e '
const fs = require("node:fs");
const deno = require(process.cwd() + "/deno.json");
const dependencies = {};
for (const [name, spec] of Object.entries(deno.imports)) {
  if (spec.startsWith("npm:")) dependencies[name] = spec.slice(spec.lastIndexOf("@") + 1);
}
fs.writeFileSync(process.argv[1] + "/package.json", JSON.stringify({
  name: "@mcpc-tech/acp-ai-provider",
  version: deno.version,
  license: "MIT",
  repository: deno.repository,
  dependencies,
  exports: {
    ".": { types: "./types/mod.d.ts", import: "./index.mjs", require: "./index.cjs" },
    "./types/*": "./types/*",
  },
  main: "./index.cjs",
  module: "./index.mjs",
}, null, 2) + "\n");
' "$build"

(cd "$build" && npm pack --silent --pack-destination "$out")
