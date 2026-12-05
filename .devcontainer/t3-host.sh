#!/usr/bin/env bash
set -euo pipefail
umask 077

fail() {
  printf '%s\n' "$1" >&2
  exit 1
}

action=${1:-start}
case "$action" in
  start|resume|pair|pair-tailnet|describe|pair-json) ;;
  *) fail "Usage: bash .devcontainer/t3-host.sh {start|resume|pair|pair-tailnet}" ;;
esac

if [[ "${CODESPACES:-}" != true ]]; then
  [[ "$action" == resume ]] && exit 0
  fail "Run this inside a repo-backed GitHub Codespace."
fi

state=/workspaces/.t3-codespace-host
if [[ "$action" == resume && ! -f "$state/binding" ]]; then
  exit 0
fi

[[ "${CODESPACE_NAME:-}" =~ ^[a-z0-9][a-z0-9-]{0,56}$ ]] ||
  fail "GitHub did not provide a valid Codespace name."
[[ "${GITHUB_REPOSITORY:-}" =~ ^[A-Za-z0-9_-]+/[A-Za-z0-9_.-]+$ ]] ||
  fail "GitHub did not provide a repository for this Codespace."
runtime=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
repo=$(cd -- "${2:-$runtime}" && pwd -P)
if [[ "$action" == resume && -f "$state/runtime/.devcontainer/t3-host.sh" ]]; then
  runtime="$state/runtime"
fi
[[ "$repo" == /workspaces/* && "$(git -C "$repo" rev-parse --show-toplevel)" == "$repo" ]] ||
  fail "Use the Codespace repository's root checkout."
remote=$(git -C "$repo" config --local --get remote.origin.url 2>/dev/null) ||
  fail "The checkout has no GitHub origin."
case "${remote,,}" in
  https://github.com/*) origin=${remote:19} ;;
  git@github.com:*) origin=${remote:15} ;;
  ssh://git@github.com/*) origin=${remote:21} ;;
  *) fail "The checkout must use a GitHub origin." ;;
esac
origin=${origin%.git}
[[ "${origin,,}" == "${GITHUB_REPOSITORY,,}" ]] ||
  fail "The checkout does not match the Codespace repository."

[[ ! -L "$state" ]] || fail "The Codespace state directory must not be a symlink."
if [[ ! -d "$state" ]]; then
  [[ "$action" == start ]] || fail "Start the project host first."
  mkdir -m 700 -- "$state" 2>/dev/null || [[ -d "$state" ]] ||
    sudo -n install -d -m 700 -o "$(id -u)" -g "$(id -g)" -- "$state"
fi
[[ "$(stat -c '%u:%a' -- "$state")" == "$(id -u):700" ]] ||
  fail "The Codespace state directory must be private and owned by the Codespace user."

# Serialize the binding, build, and listener readiness across VS Code and SSH starts.
exec 9>"$state/start.lock"
flock -w 300 9 || fail "Another project host start is still in progress."
exec 8>>/workspaces/.t3-host-kind.lock
flock -w 30 8 || fail "Another Codespace setup is still in progress."
[[ ! -d /workspaces/.t3-executors ]] ||
  fail "This Codespace is already configured as a workspace executor. Use a dedicated Codespace."
binding=$(printf '%s\n' "$CODESPACE_NAME" "${GITHUB_REPOSITORY,,}" "$repo")
if [[ -f "$state/binding" ]]; then
  [[ "$(cat "$state/binding")" == "$binding" ]] ||
    fail "This Codespace already belongs to a different project."
else
  [[ "$action" == start ]] || fail "Start the project host first."
  printf '%s\n' "$binding" > "$state/binding.tmp"
  mv -f -- "$state/binding.tmp" "$state/binding"
  [[ ! -d /workspaces/.t3-executors ]] ||
    fail "A workspace executor also claimed this Codespace. Use a dedicated Codespace."
fi
exec 8>&-

port=13774
endpoint="https://$CODESPACE_NAME-$port.app.github.dev"
base_dir="$state/t3"
cli="$runtime/apps/server/dist/bin.mjs"
export PATH="$state/tools/bin:$PATH"
if [[ "$runtime" == "$state/runtime" ]]; then
  export VP_NODE_MANAGER=no VP_BIN_DIR="$state/tools/bin"
  export VP_DATA_DIR="$state/tools/vp-data" VP_CACHE_DIR="$state/tools/vp-cache"
fi
if [[ -n "${T3CODE_ENVIRONMENT_LABEL:-}" && "$action" == start ]]; then
  printf '%s\n' "$T3CODE_ENVIRONMENT_LABEL" > "$state/environment-label"
elif [[ -s "$state/environment-label" ]]; then
  T3CODE_ENVIRONMENT_LABEL=$(cat "$state/environment-label")
  export T3CODE_ENVIRONMENT_LABEL
fi
export CODEX_HOME="$state/codex" CLAUDE_CONFIG_DIR="$state/claude"

describe() {
  [[ -s "$base_dir/userdata/environment-id" ]] &&
    curl --silent --fail --max-time 2 "http://127.0.0.1:$port/.well-known/t3/environment" |
    node -e '
      const fs = require("node:fs");
      try {
        const expected = fs.readFileSync(process.argv[1], "utf8").trim();
        const descriptor = fs.readFileSync(0, "utf8").trim();
        if (!expected || expected !== JSON.parse(descriptor).environmentId) process.exit(1);
        console.log(descriptor);
      } catch {
        process.exit(1);
      }
    ' "$base_dir/userdata/environment-id"
}

ready() { describe >/dev/null; }

if [[ "$action" == describe ]]; then
  describe || fail "Start the project host first."
  exit
fi
if [[ "$action" == pair-json ]]; then
  ready || fail "Start the project host first."
  source "$runtime/.devcontainer/t3-tailnet.sh"
  tailnet_pair || fail "Could not prepare Tailscale pairing."
  exit
fi

if [[ "$action" == pair || "$action" == pair-tailnet ]]; then
  [[ -t 1 ]] || fail "Print pairing details only in an interactive terminal."
  ready || fail "Start the project host before pairing."
  if [[ "$action" == pair-tailnet ]]; then
    source "$runtime/.devcontainer/t3-tailnet.sh"
    pairing=$(tailnet_pair) || fail "Could not prepare Tailscale pairing."
    printf '%s' "$pairing" | node -e '
      const result = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      if (result.status === "tailscale-authorization") {
        console.log("Authorize this Codespace, then run pairing again: " + result.authorizationUrl);
      } else if (result.status === "tailscale-settings-required") {
        console.error("Enable MagicDNS and HTTPS Certificates in your Tailscale DNS settings.");
        process.exitCode = 1;
      } else {
        const url = new URL("/pair", result.httpBaseUrl);
        url.hash = new URLSearchParams({ token: result.pairingCode }).toString();
        console.log(url.href);
      }
    '
    exit
  fi
  exec node "$cli" auth pairing create --base-dir "$base_dir" --base-url "$endpoint" --ttl 5m
fi

if ! ready; then
  # A different server on the same port must never be acknowledged as this host.
  if curl --silent --max-time 2 "http://127.0.0.1:$port/" >/dev/null; then
    fail "The host port is already in use. Check the existing server before retrying."
  fi
  revision=$(git -C "$runtime" rev-parse HEAD)
  changes=$(git -C "$runtime" status --porcelain)
  if [[ ! -f "$cli" || ! -f "$runtime/apps/server/dist/client/index.html" ||
    -n "$changes" ||
    "$(cat "$state/built-revision" 2>/dev/null || true)" != "$revision" ]]; then
    rm -f -- "$state/built-revision"
    (cd -- "$runtime" && vp run --filter t3 build)
    if [[ -z "$changes" && "$(git -C "$runtime" rev-parse HEAD)" == "$revision" &&
      -z "$(git -C "$runtime" status --porcelain)" ]]; then
      printf '%s\n' "$revision" > "$state/built-revision"
    fi
  fi
  mkdir -p -- "$CODEX_HOME" "$CLAUDE_CONFIG_DIR"
  # The server owns its normal runtime lock. Close the startup lock in its child.
  nohup env -u VITE_DEV_SERVER_URL -u T3CODE_DEV_AUTH_TOKEN -u T3CODE_BOOTSTRAP_FD \
    node "$cli" serve "$repo" --single-project --mode web --host 127.0.0.1 --port "$port" \
    --no-tailscale-serve --base-dir "$base_dir" \
    9>&- </dev/null >>"$state/server.log" 2>&1 &
  server_pid=$!
  for ((attempt = 0; attempt < 120; attempt++)); do
    ready && break
    kill -0 "$server_pid" 2>/dev/null || fail "T3 exited. See $state/server.log."
    sleep 1
  done
  ready || fail "T3 is still starting. See $state/server.log and retry start."
fi

if [[ -s "$state/tailnet/node.state" ]]; then
  source "$runtime/.devcontainer/t3-tailnet.sh"
  tailnet_pair restore || printf '%s\n' "Tailscale is unavailable. Retry pairing in T3." >&2
fi

printf 'Project host ready: %s\n' "$CODESPACE_NAME"
