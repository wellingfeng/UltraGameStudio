#!/usr/bin/env bash
# UltraGameStudio Runner (macOS / Linux) — counterpart to run.bat.
# Builds the NATIVE desktop app with Tauri and launches it (same as run.bat),
# rather than opening a web page.
#
#   ./run.sh           auto : rebuild if sources changed, then launch the app  [default]
#   ./run.sh run       launch the existing built app only (no rebuild)
#   ./run.sh build     build only, do not launch
#   ./run.sh web       quick browser preview via Vite dev server (no Rust needed)
#   ./run.sh --help    show this help
#
# Building the native app requires Rust/cargo (https://rustup.rs); the script can
# install it for you on first run. The Vite `web` mode is only a fallback preview.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$SCRIPT_DIR/app"
TAURI_DIR="$APP_DIR/src-tauri"
# macOS/Linux native binary built by Tauri (no .exe suffix). Named via [[bin]] in Cargo.toml.
EXE="$TAURI_DIR/target/release/UltraGameStudio"
APP_BUNDLE="$TAURI_DIR/target/release/bundle/macos/UltraGameStudio.app"
STAMP="$SCRIPT_DIR/.ugs-run/build-fingerprint.txt"
PORT=5173

c_ok()   { printf '\033[32m[OK]\033[0m %s\n' "$*"; }
c_info() { printf '\033[36m[..]\033[0m %s\n' "$*"; }
c_err()  { printf '\033[31m[X]\033[0m %s\n' "$*" >&2; }

usage() { sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

MODE="auto"
case "${1:-}" in
  ""|auto)         MODE="auto" ;;
  run|--run)       MODE="run" ;;
  build|--build)   MODE="build" ;;
  web|--web|dev)   MODE="web" ;;
  -h|--help|help)  usage; exit 0 ;;
  *) c_err "unknown option: $1"; echo; usage; exit 2 ;;
esac

echo "============================================================"
echo "  UltraGameStudio Runner  (mode: $MODE)"
echo "============================================================"

# ---- Node.js / npm ----
require_node() {
  command -v node >/dev/null 2>&1 || { c_err "Node.js 20.19+ or 22.12+ not found: https://nodejs.org"; exit 1; }
  node -e "const [maj,min]=process.versions.node.split('.').map(Number); process.exit((maj===20&&min>=19)||maj>22||(maj===22&&min>=12)?0:1)" >/dev/null 2>&1 \
    || { c_err "Node.js $(node -v) is unsupported. Install Node.js 20.19+ or 22.12+."; exit 1; }
  c_ok "Node.js $(node -v)"
}
require_node
command -v npm  >/dev/null 2>&1 || { c_err "npm not found (ships with Node.js)"; exit 1; }
c_ok "npm $(npm -v)"

# ---- web fallback: quick browser preview, no Rust needed ----
ensure_deps() {
  cd "$APP_DIR"
  if [ ! -d node_modules ]; then
    c_info "installing dependencies (npm install) ..."
  else
    c_info "checking dependencies (npm install) ..."
  fi
  npm install || { c_err "npm install failed"; exit 1; }
  c_ok "dependencies installed"
}

open_browser() {
  if command -v open >/dev/null 2>&1; then open "$1" >/dev/null 2>&1 || true
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 || true
  fi
}

if [ "$MODE" = "web" ]; then
  ensure_deps
  c_info "starting Vite dev server (browser preview) on http://localhost:$PORT ..."
  c_info "NOTE: this is a WEB preview, not the native app. Use './run.sh' for the real desktop app."
  echo "------------------------------------------------------------"
  ( for _ in $(seq 1 600); do curl -s -o /dev/null "http://localhost:$PORT/" 2>/dev/null && { open_browser "http://localhost:$PORT/"; break; }; sleep 1; done ) &
  exec npm run dev
fi

# ---- native modes (auto / run / build) need Rust ----
# Make a user-local rustup install visible even if the shell didn't load it yet.
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env" 2>/dev/null || true

ensure_rust() {
  if command -v cargo >/dev/null 2>&1; then
    c_ok "$(cargo -V)"
    return 0
  fi
  c_err "Rust/cargo not found — required to build the native desktop app."
  printf '    Install it now with rustup? [y/N] '
  read -r ans
  case "$ans" in
    y|Y|yes|YES)
      command -v curl >/dev/null 2>&1 || { c_err "curl not found; install Rust manually: https://rustup.rs"; exit 1; }
      c_info "installing Rust via rustup (https://rustup.rs) ..."
      curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y || { c_err "rustup install failed"; exit 1; }
      . "$HOME/.cargo/env" 2>/dev/null || true
      command -v cargo >/dev/null 2>&1 || { c_err "cargo still not on PATH; open a new terminal and re-run."; exit 1; }
      c_ok "$(cargo -V)"
      ;;
    *)
      c_err "Aborting. Install Rust from https://rustup.rs, then re-run. (Or './run.sh web' for a browser preview.)"
      exit 1
      ;;
  esac
}

# Older checkouts pinned a Windows MSVC toolchain in rust-toolchain.toml. If
# present, override it on macOS/Linux so cargo uses this host's stable toolchain.
override_windows_toolchain() {
  local os
  os="$(uname -s)"
  [ "$os" = "Darwin" ] || [ "$os" = "Linux" ] || return 0   # only needed off-Windows
  grep -q 'pc-windows' "$TAURI_DIR/rust-toolchain.toml" 2>/dev/null || return 0
  # `stable` (bare) lets rustup resolve the correct host triple and auto-install.
  if command -v rustup >/dev/null 2>&1; then
    rustup toolchain list 2>/dev/null | grep -q '^stable' || {
      c_info "installing host stable toolchain (rustup toolchain install stable) ..."
      rustup toolchain install stable || { c_err "failed to install stable toolchain"; exit 1; }
    }
  fi
  export RUSTUP_TOOLCHAIN="stable"
  c_info "overriding Windows toolchain pin -> RUSTUP_TOOLCHAIN=stable (host)"
}

# Decide whether a rebuild is needed (mirrors needs-rebuild.ps1):
# rebuild if the binary is missing, no build fingerprint exists, or source
# content changed. This survives copying files from another machine with older
# timestamps.
hash_stream() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum
  else shasum -a 256
  fi
}

hash_file() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'
  fi
}

source_files() {
  find "$APP_DIR/src" "$APP_DIR/cli" "$APP_DIR/scripts" "$APP_DIR/public" \
       "$TAURI_DIR/src" "$TAURI_DIR/capabilities" "$TAURI_DIR/resources" "$TAURI_DIR/icons" \
       -type f -not -path "$APP_DIR/cli/dist/*" \( -name '*.ts' -o -name '*.tsx' -o -name '*.js' -o -name '*.jsx' \
                  -o -name '*.mjs' -o -name '*.cjs' -o -name '*.json' \
                  -o -name '*.css' -o -name '*.html' -o -name '*.rs' \
                  -o -name '*.toml' -o -name '*.svg' -o -name '*.png' \
                  -o -name '*.ico' -o -name '*.icns' -o -name '*.md' \) \
       -print 2>/dev/null

  for file in \
    "$APP_DIR/index.html" \
    "$APP_DIR/package.json" \
    "$APP_DIR/package-lock.json" \
    "$APP_DIR/vite.config.ts" \
    "$APP_DIR/vite.config.js" \
    "$APP_DIR/tailwind.config.ts" \
    "$APP_DIR/postcss.config.js" \
    "$APP_DIR/tsconfig.json" \
    "$APP_DIR/tsconfig.node.json" \
    "$APP_DIR/tsconfig.cli.json" \
    "$TAURI_DIR/tauri.conf.json" \
    "$TAURI_DIR/tauri.macos.conf.json" \
    "$TAURI_DIR/tauri.linux.conf.json" \
    "$TAURI_DIR/Cargo.toml" \
    "$TAURI_DIR/Cargo.lock" \
    "$TAURI_DIR/rust-toolchain.toml" \
    "$TAURI_DIR/build.rs" \
    "$TAURI_DIR/app-icon.svg" \
    "$TAURI_DIR/app-icon-round.svg" \
    "$SCRIPT_DIR/build.bat" \
    "$SCRIPT_DIR/run.bat" \
    "$SCRIPT_DIR/run.sh"; do
    [ -f "$file" ] && printf '%s\n' "$file"
  done
}

source_fingerprint() {
  source_files | sort -u | while IFS= read -r file; do
    [ -f "$file" ] || continue
    rel="${file#$SCRIPT_DIR/}"
    printf '%s\t%s\n' "$rel" "$(hash_file "$file")"
  done | hash_stream | awk '{print $1}'
}

stored_fingerprint() {
  [ -f "$STAMP" ] || return 0
  sed -n 's/^fingerprint=//p' "$STAMP" | head -n 1
}

write_build_fingerprint() {
  mkdir -p "$(dirname "$STAMP")"
  {
    printf 'version=2\n'
    printf 'fingerprint=%s\n' "$(source_fingerprint)"
    printf 'writtenAt=%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')"
    printf 'exe=%s\n' "$EXE"
  } > "$STAMP"
  c_ok "build fingerprint saved: $STAMP"
}

source_changed_since_build() {
  [ -f "$EXE" ] || return 0   # no binary yet -> needs build
  [ -f "$STAMP" ] || return 0 # no fingerprint yet -> needs build
  [ "$(source_fingerprint)" != "$(stored_fingerprint)" ]
}

# Decide whether we need to build, before requiring Rust — so `run` with an
# already-built binary launches without cargo, just like run.bat /run.
NEED_BUILD=0
case "$MODE" in
  build) NEED_BUILD=1 ;;
  run)
    [ -f "$EXE" ] || { c_err "no built app found at $EXE — run './run.sh build' first."; exit 1; }
    ;;
  auto)
    if [ ! -f "$EXE" ]; then
      c_info "no built app yet — first build required."
      NEED_BUILD=1
    elif source_changed_since_build; then
      c_info "source changed since last build — will rebuild."
      NEED_BUILD=1
    else
      c_ok "app up to date — skip build."
    fi
    ;;
esac

# Rust + JS deps are only needed when we actually build.
if [ "$NEED_BUILD" = "1" ]; then
  ensure_rust
  override_windows_toolchain
  ensure_deps
fi

# Stop a running instance before rebuilding (mirrors stop-running-exe.ps1).
stop_running_app() {
  command -v pkill >/dev/null 2>&1 || return 0
  if pkill -x UltraGameStudio >/dev/null 2>&1; then
    c_info "closing running UltraGameStudio before rebuild ..."
    sleep 1
  fi
}

# Heads-up about slow first-time crate downloads (common in mainland China when
# no crates.io mirror is configured). We only advise — we don't touch the user's
# global cargo config.
hint_cargo_mirror() {
  [ -f "$HOME/.cargo/config.toml" ] && return 0
  [ -f "$HOME/.cargo/config" ] && return 0
  c_info "tip: first build downloads many Rust crates. If it stalls on 'Fetch ... pending',"
  c_info "     a crates.io mirror can help. e.g. add to ~/.cargo/config.toml:"
  c_info "       [source.crates-io]"
  c_info "       replace-with = 'rsproxy'"
  c_info "       [source.rsproxy]"
  c_info "       registry = 'sparse+https://rsproxy.cn/index/'"
}

# Build the native release binary via the official Tauri flow, skipping the
# bundler for speed. `--no-bundle` compiles just the launchable binary (Tauri
# still runs beforeBuildCommand `npm run build` to produce the frontend).
# This is the macOS/Linux equivalent of UltraGameStudio.exe on Windows.
build_native() {
  stop_running_app
  hint_cargo_mirror
  local build_args=(build --no-bundle)
  if [ "$(uname -s)" = "Darwin" ]; then
    build_args=(build --bundles app)
  fi
  c_info "building app (tauri ${build_args[*]}) ..."
  c_info "IMPORTANT: the FIRST build downloads + compiles 100+ Rust crates and can take"
  c_info "           several minutes. Do NOT close this terminal until you see 'build done'."
  echo "------------------------------------------------------------"
  ( cd "$APP_DIR" && npm run cli:build && npm run check:built-in-workflows && npm run tauri -- "${build_args[@]}" ) || { c_err "build failed — see errors above"; exit 1; }
  [ -f "$EXE" ] || { c_err "build finished but binary not found at $EXE"; exit 1; }
  write_build_fingerprint
  c_ok "build done: $EXE"
}

launch_native() {
  if [ "$(uname -s)" = "Darwin" ] && [ -d "$APP_BUNDLE" ]; then
    c_info "launching $APP_BUNDLE ..."
    open "$APP_BUNDLE"
    c_ok "UltraGameStudio launched. You can close this terminal."
    return 0
  fi
  [ -f "$EXE" ] || { c_err "binary not found: $EXE"; exit 1; }
  c_info "launching UltraGameStudio ..."
  # Detach so closing the terminal won't kill the app window.
  ( "$EXE" >/dev/null 2>&1 & )
  c_ok "UltraGameStudio launched in its own window. You can close this terminal."
}

[ "$NEED_BUILD" = "1" ] && build_native

case "$MODE" in
  build) c_ok "build complete (not launched)." ;;
  run|auto) launch_native ;;
esac
