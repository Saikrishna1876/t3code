#!/usr/bin/env bash
# Run in a disposable Linux container with the checkout mounted read-only at /fixture.
set -euo pipefail

[[ ! -e /workspaces && "${CODESPACES:-}" != true ]]
export CODESPACES=true CODESPACE_NAME=fixture GITHUB_REPOSITORY=example/project
export bootstrap_fixture
bootstrap_fixture=$(mktemp -d)
export bootstrap_node bootstrap_curl
bootstrap_node=$(command -v node)
bootstrap_curl=$(command -v curl)
runtime="$bootstrap_fixture/runtime"
state=/workspaces/.t3-codespace-host
mkdir -p "$runtime/.devcontainer" /workspaces/project "$bootstrap_fixture/bin"
cp /fixture/.devcontainer/t3-{host,tailnet}.sh "$runtime/.devcontainer/"
printf '/apps/server/dist/\n' > "$runtime/.gitignore"
git -C "$runtime" init --quiet
git -C "$runtime" add .devcontainer .gitignore
git -C "$runtime" -c user.name=Fixture -c user.email=fixture@example.test commit -qm fixture
revision=$(git -C "$runtime" rev-parse HEAD)
git -C /workspaces/project init --quiet
git -C /workspaces/project remote add origin https://github.com/example/project.git
export GIT_CONFIG_COUNT=1
export GIT_CONFIG_KEY_0="url.file://$runtime.insteadOf"
export GIT_CONFIG_VALUE_0=https://github.com/Saikrishna1876/t3code.git

node --input-type=module -e '
  import { projectHostScript } from "/fixture/apps/server/src/codespaces/projectHostScript.ts";
  process.stdout.write(projectHostScript);
' > "$bootstrap_fixture/bootstrap.sh"

node_archive=node-v26.13.1-linux-x64.tar.xz
vp_archive=vp-x86_64-unknown-linux-gnu.tar.gz
node_dir="$bootstrap_fixture/${node_archive%.tar.xz}"
mkdir -p "$node_dir/bin" "$bootstrap_fixture/vp-package"
cat > "$node_dir/bin/node" <<'MOCK'
#!/bin/sh
exec "$bootstrap_node" "$@"
MOCK
cat > "$bootstrap_fixture/vp-package/vp" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$PWD" == /workspaces/.t3-codespace-host/runtime ]]
[[ "$VP_NODE_MANAGER" == no && "$VP_BIN_DIR" == /workspaces/.t3-codespace-host/tools/bin ]]
case "$*" in
  i)
    [[ "$CI" == true ]]
    echo install >> "$bootstrap_fixture/events"
    mkdir -p node_modules
    if [[ ! -f "$bootstrap_fixture/install-attempted" ]]; then
      touch "$bootstrap_fixture/install-attempted"
      echo 'fixture dependency failure' >&2
      exit 23
    fi ;;
  "run --filter t3 build")
    echo build >> "$bootstrap_fixture/events"
    mkdir -p apps/server/dist/client
    cp "$bootstrap_fixture/server.mjs" apps/server/dist/bin.mjs
    touch apps/server/dist/client/index.html ;;
  *) exit 1 ;;
esac
MOCK
chmod +x "$node_dir/bin/node" "$bootstrap_fixture/vp-package/vp"
tar -cJf "$bootstrap_fixture/$node_archive" -C "$bootstrap_fixture" "${node_archive%.tar.xz}"
tar -czf "$bootstrap_fixture/$vp_archive" -C "$bootstrap_fixture/vp-package" vp
(cd "$bootstrap_fixture" && sha256sum "$node_archive" "$vp_archive" > checksums)

# Force the tool install branches and serve fixture archives instead of making network requests.
printf '#!/bin/sh\nexit 1\n' > "$bootstrap_fixture/bin/node"
printf '#!/bin/sh\nprintf "%%s\\n" x86_64\n' > "$bootstrap_fixture/bin/uname"
cat > "$bootstrap_fixture/bin/curl" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" != -fsSL ]]; then
  [[ "${*: -1}" == http://127.0.0.1:13774/* ]]
  exec "$bootstrap_curl" "$@"
fi
[[ "$2" == --retry && "$3" == 2 && "$5" == -o ]]
case "$4" in
  https://nodejs.org/dist/v26.13.1/node-v26.13.1-linux-x64.tar.xz) echo node-download ;;
  https://github.com/voidzero-dev/vite-plus/releases/download/v1.8.0/vp-x86_64-unknown-linux-gnu.tar.gz) echo vp-download ;;
  *) exit 1 ;;
esac >> "$bootstrap_fixture/events"
cp "$bootstrap_fixture/${4##*/}" "$6"
MOCK
cat > "$bootstrap_fixture/bin/sha256sum" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == "--check --status" ]]
read -r pinned archive
[[ "$pinned" =~ ^[a-f0-9]{64}$ ]]
case "$archive" in
  node-v26.13.1-linux-x64.tar.xz) echo node-check ;;
  vp-x86_64-unknown-linux-gnu.tar.gz) echo vp-check ;;
  *) exit 1 ;;
esac >> "$bootstrap_fixture/events"
# Production hashes refer to public archives. Verify the substituted fixture bytes.
awk -v archive="$archive" '$2 == archive' "$bootstrap_fixture/checksums" | /usr/bin/sha256sum "$@"
MOCK
chmod +x "$bootstrap_fixture/bin/"*
cat > "$bootstrap_fixture/server.mjs" <<'MOCK'
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
const [, , command, project, ...options] = process.argv;
assert.equal(command, "serve");
assert.equal(project, "/workspaces/project");
assert(options.includes("--single-project"));
assert.equal(options[options.indexOf("--host") + 1], "127.0.0.1");
const base = options[options.indexOf("--base-dir") + 1];
assert.equal(base, "/workspaces/.t3-codespace-host/t3");
mkdirSync(base + "/userdata", { recursive: true });
writeFileSync(base + "/userdata/environment-id", "fixture-environment");
createServer((_request, response) => {
  response.end(JSON.stringify({ environmentId: "fixture-environment", label: process.env.T3CODE_ENVIRONMENT_LABEL }));
}).listen(13774, "127.0.0.1");
MOCK

export PATH="$bootstrap_fixture/bin:$PATH"
start_host() {
  sh "$bootstrap_fixture/bootstrap.sh" start fixture example/project 1 "" "$revision"
}

if start_host >"$bootstrap_fixture/first-output" 2>&1; then
  echo "Bootstrap should fail when dependency setup fails." >&2
  exit 1
fi
[[ "$(cat "$state/tools/dependencies.log")" == 'fixture dependency failure' ]]
[[ ! -s "$bootstrap_fixture/first-output" && ! -e "$state/tools/dependencies-ready" && ! -e "$state/binding" ]]
[[ "$(git -C "$state/runtime" rev-parse HEAD)" == "$revision" ]]
[[ -d "$state/runtime/node_modules" ]]

descriptor=$(start_host)
[[ "$descriptor" == '{"environmentId":"fixture-environment","label":"GitHub Codespace 1"}' ]]
[[ -f "$state/tools/dependencies-ready" && "$(cat "$state/built-revision")" == "$revision" ]]
[[ "$(start_host)" == "$descriptor" ]]
diff -u - "$bootstrap_fixture/events" <<'EOF_EVENTS'
node-download
node-check
vp-download
vp-check
install
install
build
EOF_EVENTS
printf '%s\n' 'Default Codespace bootstrap passed clone, tool verification, dependency retry, build, and reuse checks.'
