#!/usr/bin/env bash
# Run in a disposable Linux container with the .devcontainer directory mounted at /fixture.
set -euo pipefail

[[ ! -e /workspaces && "${CODESPACES:-}" != true ]]
mkdir /workspaces
export CODESPACES=true CODESPACE_NAME=fixture GITHUB_REPOSITORY=example/project

repo=/workspaces/project
state=/workspaces/.t3-codespace-host
mkdir -p "$repo/.devcontainer" "$repo/apps/server/dist/client"
cp /fixture/t3-{host,tailnet}.sh "$repo/.devcontainer/"
git -C "$repo" init --quiet
printf '/apps/server/dist/\n' > "$repo/.gitignore"
git -C "$repo" add .gitignore .devcontainer
git -C "$repo" -c user.name=Fixture -c user.email=fixture@example.test commit -qm fixture
git -C "$repo" remote add origin https://github.com/example/project.git
touch "$repo/apps/server/dist/client/index.html"
mkdir -m 700 "$state"
git -C "$repo" rev-parse HEAD > "$state/built-revision"

cat > "$repo/apps/server/dist/bin.mjs" <<'EOF'
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";

if (process.argv.slice(2, 5).join(" ") === "auth pairing create") {
  console.log(JSON.stringify({ credential: "fixture-pairing-code" }, null, 2));
  process.exit(0);
}
assert(process.argv.includes("--single-project"));
assert.equal(process.argv[process.argv.indexOf("--host") + 1], "127.0.0.1");
const base = process.argv[process.argv.indexOf("--base-dir") + 1];
assert.equal(base, "/workspaces/.t3-codespace-host/t3");
assert.equal(process.env.CODEX_HOME, "/workspaces/.t3-codespace-host/codex");
assert.equal(process.env.CLAUDE_CONFIG_DIR, "/workspaces/.t3-codespace-host/claude");
assert.equal(process.env.T3CODE_DEV_AUTH_TOKEN, undefined);
const userData = base + "/userdata";
mkdirSync(userData, { recursive: true });
const identity = userData + "/environment-id";
try {
  writeFileSync(identity, "fixture-environment", { flag: "wx" });
} catch (error) {
  if (error.code !== "EEXIST") throw error;
}
const environmentId = readFileSync(identity, "utf8").trim();
writeFileSync(userData + "/fixture.pid", String(process.pid));
const server = createServer(async (request, response) => {
  if (request.url === "/.well-known/t3/environment") {
    response.end(JSON.stringify({ environmentId, label: "Fixture" }));
    return;
  }
  if (request.url !== "/mcp" || request.headers.authorization !== "Bearer fixture-mcp-key") {
    response.writeHead(401).end();
    return;
  }
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const call = JSON.parse(Buffer.concat(chunks).toString());
  assert.equal(call.method, "tools/call");
  assert.equal(call.params.name, "fixture-tool");
  response.setHeader("Content-Type", "application/json");
  response.end(JSON.stringify({
    jsonrpc: "2.0",
    id: call.id,
    result: { content: [{ type: "text", text: "fixture-tool-completed:" + environmentId }] },
  }));
}).listen(13774, "127.0.0.1");
process.on("SIGTERM", () => {
  server.close(() => writeFileSync(base + "/../fixture-stop", "stopped\n"));
});
EOF

host_script="$repo/.devcontainer/t3-host.sh"
export T3CODE_DEV_AUTH_TOKEN=fixture-development-credential
mkdir /workspaces/.t3-executors
if rejected=$(bash "$host_script" start 2>&1); then exit 1; fi
[[ "$rejected" == *"workspace executor"* ]]
rmdir /workspaces/.t3-executors

start=$(bash "$host_script" start)
[[ "$start" == *"Project host ready: fixture"* ]]
[[ "$start" != *fixture-development-credential* ]]
first_pid=$(cat "$state/t3/userdata/fixture.pid")
env_url=http://127.0.0.1:13774/.well-known/t3/environment

tool_result=$(curl --fail --silent -H 'Authorization: Bearer fixture-mcp-key' \
  -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"fixture-tool"}}' \
  http://127.0.0.1:13774/mcp)
[[ "$tool_result" == *"fixture-tool-completed:fixture-environment"* ]]
first_environment=$(curl --fail --silent "$env_url")
bash "$host_script" start >/dev/null
[[ "$(cat "$state/t3/userdata/fixture.pid")" == "$first_pid" ]]

# Exercise the launcher protocol with an isolated stand-in for the native daemon.
mkdir -p "$state/tools/bin"
cat > "$state/tools/bin/tailscale" <<'MOCK'
#!/usr/bin/env bash
set -euo pipefail
[[ "$1" == --socket=/workspaces/.t3-codespace-host/tailnet/local.sock ]]
shift
case "$*" in
  "status --json")
    if [[ -f /workspaces/.t3-codespace-host/tailnet/node.state ]]; then
      echo '{"BackendState":"Running","Self":{"DNSName":"fixture.tail.test.ts.net.","CapMap":{"https":[]}}}'
    else
      echo '{"BackendState":"NeedsLogin","AuthURL":"https://login.tailscale.com/a/fixture-authorization"}'
    fi ;;
  "up --accept-dns=false --hostname=t3-fixture --timeout=10s") exit 1 ;;
  "serve --bg --yes http://127.0.0.1:13774") exit 0 ;;
  *) exit 1 ;;
esac
MOCK
printf '#!/bin/bash\nexit 0\n' > "$state/tools/bin/tailscaled"
chmod +x "$state/tools/bin/"tailscale*
authorization=$(bash "$host_script" pair-json)
node -e '
  const assert = require("node:assert/strict");
  assert.deepEqual(JSON.parse(process.argv[1]), {
    status: "tailscale-authorization",
    authorizationUrl: "https://login.tailscale.com/a/fixture-authorization",
  });
' "$authorization"
printf 'fixture-native-state\n' > "$state/tailnet/node.state"
pairing=$(bash "$host_script" pair-json)
node -e '
  const assert = require("node:assert/strict");
  assert.deepEqual(JSON.parse(process.argv[1]), {
    status: "ready", environmentId: "fixture-environment", label: "Fixture",
    httpBaseUrl: "https://fixture.tail.test.ts.net", pairingCode: "fixture-pairing-code",
    workspacePath: "/workspaces/project",
  });
' "$pairing"
[[ "$(bash "$host_script" start)" != *fixture-pairing-code* ]]
log=$(cat "$state/server.log")
[[ "$log" != *fixture-authorization* && "$log" != *fixture-pairing-code* && "$log" != *fixture-development-credential* ]]

git -C "$repo" remote set-url origin https://fixture-origin-credential@github.com/example/project.git
if rejected=$(bash "$host_script" start 2>&1); then exit 1; fi
[[ "$rejected" == *"GitHub origin"* && "$rejected" != *fixture-origin-credential* ]]
git -C "$repo" remote set-url origin https://github.com/example/project.git
other=/workspaces/second-checkout
git clone -q "$repo" "$other"
git -C "$other" remote set-url origin https://github.com/example/project.git
if rejected=$(bash "$other/.devcontainer/t3-host.sh" start 2>&1); then exit 1; fi
[[ "$rejected" == *"different project"* ]]

mkfifo "$state/fixture-stop"
exec 8<>"$state/fixture-stop"
stop_fixture() {
  kill "$(cat "$state/t3/userdata/fixture.pid")"
  read -r -t 5 -u 8 stopped
  [[ "$stopped" == stopped ]]
}
stop_fixture
mkdir "$state/test-bin"
cat > "$state/test-bin/vp" <<'EOF'
#!/usr/bin/env bash
set -euo pipefail
[[ "$*" == "run --filter t3 build" ]]
touch /workspaces/.t3-codespace-host/build-called
EOF
chmod +x "$state/test-bin/vp"
printf '\n# Uncommitted build input\n' >> "$repo/.gitignore"
export PATH="$state/test-bin:$PATH"
bash "$host_script" resume >/dev/null
[[ -f "$state/build-called" ]]
[[ ! -e "$state/built-revision" ]]
[[ "$(cat "$state/t3/userdata/fixture.pid")" != "$first_pid" ]]
[[ "$(curl --fail --silent "$env_url")" == "$first_environment" ]]
stop_fixture
git -C "$repo" show HEAD:.gitignore > "$repo/.gitignore"
rm "$state/build-called"
bash "$host_script" resume >/dev/null
[[ -f "$state/build-called" && -f "$state/built-revision" ]]
[[ "$(curl --fail --silent "$env_url")" == "$first_environment" ]]
exec 8>&-
[[ "$(cat "$state/server.log")" != *fixture-development-credential* ]]
printf '%s\n' 'Codespace host passed detached tool access, binding, redaction, reuse, and restart checks.'
