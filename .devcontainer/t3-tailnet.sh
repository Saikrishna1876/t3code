# Sourced by t3-host.sh while the project host startup lock is held.
tailnet_pair() {
  local bin="$state/tools/bin" release archive sha socket status
  release=1.106.4
  case "$(uname -m)" in
    x86_64)
      archive="tailscale_${release}_amd64"
      sha=b2ed0c7b6109669d690ceef57e9112a0fc24f45c5cafacdc2ae999a91d1050f1 ;;
    aarch64)
      archive="tailscale_${release}_arm64"
      sha=60f9338104b1fef6cb1a9bfc2343ada46af245f31ec725851df267b8fa4d987d ;;
    *) return 1 ;;
  esac
  mkdir -p -- "$bin" "$state/tailnet" || return 1
  if [[ ! -x "$bin/tailscaled" || ! -x "$bin/tailscale" ]]; then
    (
      cd -- "$state/tools" || exit 1
      trap 'rm -f -- "$archive.tgz"' EXIT
      curl -fsSL --retry 2 "https://pkgs.tailscale.com/stable/$archive.tgz" -o "$archive.tgz" || exit 1
      printf '%s  %s\n' "$sha" "$archive.tgz" | sha256sum --check --status || exit 1
      tar -xzf "$archive.tgz" -C "$bin" --strip-components=1 "$archive/tailscale" "$archive/tailscaled"
    ) || return 1
  fi
  socket="$state/tailnet/local.sock"
  ts() { "$bin/tailscale" --socket="$socket" "$@"; }
  if ! ts status --json >/dev/null 2>&1 && ! ts debug prefs >/dev/null 2>&1; then
    nohup "$bin/tailscaled" --tun=userspace-networking --socket="$socket" \
      --state="$state/tailnet/node.state" --statedir="$state/tailnet" \
      9>&- </dev/null >/dev/null 2>&1 &
    for ((attempt = 0; attempt < 20; attempt++)); do
      ts debug prefs >/dev/null 2>&1 && break
      sleep 1
    done
  fi

  status=$(ts status --json 2>/dev/null || true)
  if [[ "${1:-}" != restore ]] && ! printf '%s' "$status" | node -e '
    const status = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    process.exit(status.BackendState === "Running" ? 0 : 1);
  ' 2>/dev/null; then
    # The native pending URL is read from LocalAPI. Never put it in the daemon or bootstrap log.
    ts up --accept-dns=false --hostname="t3-$CODESPACE_NAME" --timeout=10s >/dev/null 2>&1 || true
    status=$(ts status --json 2>/dev/null || true)
  fi
  local endpoint
  endpoint=$(printf '%s' "$status" | node -e '
    const data = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    if (data.BackendState === "Running") {
      const name = data.Self?.DNSName?.replace(/\.$/, "");
      const https = "https";
      if (data.CurrentTailnet?.MagicDNSEnabled === false ||
          !(Object.hasOwn(data.Self?.CapMap ?? {}, https) ||
            data.Self?.Capabilities?.includes(https))) {
        console.log(JSON.stringify({ status: "tailscale-settings-required" }));
        process.exit(0);
      }
      if (!name || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+\.ts\.net$/.test(name)) process.exit(1);
      console.log("https://" + name);
    } else {
      const url = new URL(data.AuthURL);
      if (url.origin !== "https://login.tailscale.com" || url.username || url.password ||
          !url.pathname.startsWith("/a/")) process.exit(1);
      console.log(JSON.stringify({ status: "tailscale-authorization", authorizationUrl: url.href }));
    }
  ' 2>/dev/null) || {
    [[ "${1:-}" != restore ]] || return 0
    return 1
  }
  if [[ "$endpoint" == '{'* ]]; then
    if [[ "${1:-}" != restore ]]; then printf '%s\n' "$endpoint"; fi
    return
  fi

  # This daemon is private to this project, so its Serve config has one owner.
  ts serve --bg --yes "http://127.0.0.1:$port" >/dev/null 2>&1 || {
    [[ "${1:-}" != restore ]] || return 0
    return 1
  }
  [[ "${1:-}" != restore ]] || return 0
  local descriptor
  descriptor=$(describe) || return 1
  node "$cli" auth pairing create --base-dir "$base_dir" --ttl 5m --json |
    node -e '
      const { credential } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
      const { environmentId, label } = JSON.parse(process.argv[2]);
      if (!credential || !environmentId || !label) process.exit(1);
      console.log(JSON.stringify({
        status: "ready", environmentId, label, httpBaseUrl: process.argv[1],
        pairingCode: credential, workspacePath: process.argv[3],
      }));
    ' "$endpoint" "$descriptor" "$repo"
}
