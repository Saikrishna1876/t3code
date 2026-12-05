export const projectHostScript = `set -eu
umask 077
action=$1
name=$2
repository=$3
number=$4
script=$5
revision=$6
state=/workspaces/.t3-codespace-host
[ "\${CODESPACES:-}" = true ] && [ "\${CODESPACE_NAME:-}" = "$name" ] || exit 1
[ "$(printf '%s' "\${GITHUB_REPOSITORY:-}" | tr '[:upper:]' '[:lower:]')" = "$repository" ]
project="/workspaces/\${GITHUB_REPOSITORY#*/}"
[ -d "$project" ] && [ ! -L "$project" ] && [ ! -L "$state" ] || exit 1
if [ ! -d "$state" ]; then
  mkdir -m 700 -- "$state" 2>/dev/null || [ -d "$state" ] ||
    sudo -n install -d -m 700 -o "$(id -u)" -g "$(id -g)" -- "$state"
fi
[ "$(stat -c '%u:%a' -- "$state")" = "$(id -u):700" ]
export PATH="$state/tools/bin:$PATH"
export VP_NODE_MANAGER=no VP_BIN_DIR="$state/tools/bin"
export VP_DATA_DIR="$state/tools/vp-data" VP_CACHE_DIR="$state/tools/vp-cache"
export T3CODE_ENVIRONMENT_LABEL="GitHub Codespace $number"
if [ -z "$script" ]; then
  runtime="$state/runtime"
  if [ "$action" = start ]; then
    (
      flock -w 600 8
      if [ ! -d "$runtime/.git" ]; then
        rm -rf -- "$state/runtime-clone"
        case "$revision" in ''|*[!a-f0-9]*) exit 1 ;; esac
        [ "\${#revision}" -eq 40 ]
        git init --quiet "$state/runtime-clone"
        GIT_TERMINAL_PROMPT=0 git -C "$state/runtime-clone" fetch --quiet --depth 1 \
          https://github.com/Saikrishna1876/t3code.git "$revision"
        [ "$(git -C "$state/runtime-clone" rev-parse FETCH_HEAD)" = "$revision" ]
        git -C "$state/runtime-clone" checkout --quiet --detach "$revision"
        mv -- "$state/runtime-clone" "$runtime"
      fi
      test -f "$runtime/.devcontainer/t3-tailnet.sh"
      mkdir -p "$state/tools/bin"
      if ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 26 ? 0 : 1)' >/dev/null 2>&1; then
        version=26.13.1
        dist=https://nodejs.org/dist/v$version
        case "$(uname -m)" in
          x86_64)
            platform=linux-x64
            sha=5c063e46bab0fbc1c17cc445d7ff129cbdcd0471be6ed83b6ab864f8143bc864
            if [ -e /lib/ld-musl-x86_64.so.1 ]; then
              platform=linux-x64-musl
              sha=1b8a8a393c7fa5b2f66eaf0314aaa23c2f3cd3a3be14d5c7bac011bf9de236ea
            fi ;;
          aarch64)
            platform=linux-arm64
            sha=89e1853138db51e8b82d3e98ba9c0d3f2956a28e5e55ea1b7e12d25aae92d5dd
            if [ -e /lib/ld-musl-aarch64.so.1 ]; then
              platform=linux-arm64-musl
              sha=8cc9e687c32c40d6d849a4058fdf4ab8a1248a95b5758fa22eaf1b7069869b76
            fi ;;
          *) exit 1 ;;
        esac
        case "$platform" in
          *-musl) dist=https://unofficial-builds.nodejs.org/download/release/v$version ;;
        esac
        archive="node-v$version-$platform.tar.xz"
        curl -fsSL --retry 2 "$dist/$archive" -o "$state/tools/$archive"
        (cd "$state/tools" && printf '%s  %s\\n' "$sha" "$archive" | sha256sum --check --status)
        tar -xJf "$state/tools/$archive" -C "$state/tools/bin" --strip-components=2 "\${archive%.tar.xz}/bin/node"
        rm -f -- "$state/tools/$archive"
      fi
      if ! command -v vp >/dev/null; then
        version=1.8.0
        case "$(uname -m)" in
          x86_64)
            platform=x86_64-unknown-linux-gnu
            sha=09c610b61f22f3a02bb38dae948d4ddcdada0c019ff96341b72894be576c6b03
            if [ -e /lib/ld-musl-x86_64.so.1 ]; then
              platform=x86_64-unknown-linux-musl
              sha=c26d29dbbd4c128c78a61e30bcbb4f0f77040c7a75676f74688c98202772a035
            fi ;;
          aarch64)
            platform=aarch64-unknown-linux-gnu
            sha=21cc1ee922571b59dc9b8dedb2d0a0f7adaa8783354849d51f937043c7c9c948
            if [ -e /lib/ld-musl-aarch64.so.1 ]; then
              platform=aarch64-unknown-linux-musl
              sha=796624a3043779f09b451ec0b904cc66e14f3524c96df9c1c4e42fd07c5b7c16
            fi ;;
          *) exit 1 ;;
        esac
        archive="vp-$platform.tar.gz"
        release="$state/tools/vp-$version"
        curl -fsSL --retry 2 "https://github.com/voidzero-dev/vite-plus/releases/download/v$version/$archive" -o "$state/tools/$archive"
        (cd "$state/tools" && printf '%s  %s\\n' "$sha" "$archive" | sha256sum --check --status)
        mkdir -p "$release"
        tar -xzf "$state/tools/$archive" -C "$release"
        rm -f -- "$state/tools/$archive"
        ln -sfn "$release/vp" "$state/tools/bin/vp"
      fi
      if [ ! -f "$state/tools/dependencies-ready" ] || [ ! -d "$runtime/node_modules" ]; then
        (cd "$runtime" && CI=true vp i) >"$state/tools/dependencies.log" 2>&1
        touch "$state/tools/dependencies-ready"
      fi
    ) 8>"$state/install.lock"
  fi
  script="$runtime/.devcontainer/t3-host.sh"
fi
if [ "$action" = start ]; then
  bash "$script" start "$project" >"$state/bootstrap.log" 2>&1
  action=describe
fi
exec bash "$script" "$action" "$project"
`;
