# shellcheck shell=bash
# Shared by ./check and ./setup. Each module of the project gets one call per stack.

red() { printf '\n./check is red: %s\n' "$*" >&2; exit 1; }

step() {
  local name="$1"
  shift
  printf '\n== %s\n' "$name"
  "$@" || red "$name failed: $*"
}

need() { command -v "$1" >/dev/null || red "install $1 ($2)"; }

# ---------- Go ----------

check_go() (
  cd "$1" || exit 1
  need go "https://go.dev/dl"
  need golangci-lint "https://golangci-lint.run/welcome/install"
  # shellcheck disable=SC2016
  step "go: format ($1)" sh -c 'out="$(gofmt -l .)"; [ -z "$out" ] || { echo "$out"; exit 1; }'
  step "go: vet ($1)" go vet ./...
  step "go: lint ($1)" golangci-lint run ./...
  step "go: build ($1)" go build ./...
  step "go: test ($1)" go test -race ./...
)

setup_go() ( cd "$1" && go mod download )

# ---------- Node / TypeScript (React, Vite, Astro) ----------

pm_for() {
  if [ -f pnpm-lock.yaml ]; then echo pnpm
  elif [ -f bun.lock ] || [ -f bun.lockb ]; then echo bun
  elif [ -f yarn.lock ]; then echo yarn
  else echo npm; fi
}

has_script() { node -e "process.exit(require('./package.json').scripts?.['$1'] ? 0 : 1)"; }
has_dep() { node -e "const p=require('./package.json');process.exit({...p.dependencies,...p.devDependencies}['$1'] ? 0 : 1)"; }

check_node() (
  cd "$1" || exit 1
  need node "https://nodejs.org"
  local pm
  pm="$(pm_for)"

  has_script lint || red "add a \"lint\" script to $1/package.json (eslint, or biome)"
  step "node: lint ($1)" "$pm" run lint

  if has_script typecheck; then step "node: types ($1)" "$pm" run typecheck
  elif has_dep astro; then step "node: types ($1)" npx astro check
  elif [ -f tsconfig.json ]; then
    if grep -q '"references"' tsconfig.json; then step "node: types ($1)" npx tsc -b
    else step "node: types ($1)" npx tsc --noEmit; fi
  fi

  if has_script format:check; then step "node: format ($1)" "$pm" run format:check
  elif has_dep prettier; then step "node: format ($1)" npx prettier --check .
  elif has_dep @biomejs/biome; then step "node: format ($1)" npx biome format .
  else red "add prettier or a \"format:check\" script to $1/package.json"; fi

  has_script test || red "add a \"test\" script to $1/package.json (vitest)"
  if has_dep vitest; then step "node: test ($1)" npx vitest run
  else step "node: test ($1)" "$pm" run test; fi

  if has_script build; then step "node: build ($1)" "$pm" run build; fi
)

require_node_version() {
  need node "https://nodejs.org"
  local current major minimum
  current="$(node --version)"
  current="${current#v}"
  major="$(cat .nvmrc)"
  minimum="$(sed -n 's/.*"node": *">=\([0-9.]*\)".*/\1/p' package.json)"
  [ -n "$minimum" ] || red "package.json needs engines.node in the form \">=x.y\""
  if [ "${current%%.*}" = "$major" ] && printf '%s\n' "$minimum" "$current" | sort -V -C; then return; fi
  printf 'setup: this project needs Node %s, version %s or later; you have %s. Run "nvm install", then ./setup again.\n' \
    "$major" "$minimum" "$current" >&2
  exit 1
}

setup_node() (
  cd "$1" || exit 1
  case "$(pm_for)" in
    pnpm) pnpm install --frozen-lockfile ;;
    bun) bun install --frozen-lockfile ;;
    yarn) yarn install --frozen-lockfile ;;
    npm) if [ -f package-lock.json ]; then npm ci; else npm install; fi ;;
  esac
)

# ---------- Python ----------

py_run() { if [ -f uv.lock ]; then uv run "$@"; else "$@"; fi; }

check_python() (
  cd "$1" || exit 1
  step "python: lint ($1)" py_run ruff check .
  step "python: format ($1)" py_run ruff format --check .
  step "python: types ($1)" py_run mypy .
  step "python: test ($1)" py_run pytest
)

setup_python() (
  cd "$1" || exit 1
  if [ -f uv.lock ] || [ -f pyproject.toml ]; then uv sync; else pip install -r requirements.txt; fi
)

# ---------- C (CMake) ----------

c_build=build/check
c_flags="-Wall -Wextra -Wpedantic -Werror -fsanitize=address,undefined -fno-omit-frame-pointer"
c_sources() { git ls-files -co --exclude-standard -- "$@" ':(exclude)build'; }

c_configure() {
  [ -f CMakeLists.txt ] || red "add a CMakeLists.txt to $(pwd) (see /factory-bootstrap's STACKS.md)"
  cmake -S . -B "$c_build" -DCMAKE_BUILD_TYPE=Debug -DCMAKE_EXPORT_COMPILE_COMMANDS=ON \
    -DCMAKE_C_FLAGS="$c_flags" -DCMAKE_EXE_LINKER_FLAGS="-fsanitize=address,undefined"
}

c_format() { c_sources '*.c' '*.h' | xargs -r clang-format --dry-run --Werror; }
c_default_tidy_checks='clang-analyzer-*,bugprone-*,-bugprone-easily-swappable-parameters,performance-*,portability-*'

c_lint() {
  local checks=()
  [ -f .clang-tidy ] || checks=(--checks="$c_default_tidy_checks")
  c_sources '*.c' | xargs -r clang-tidy -p "$c_build" --quiet --warnings-as-errors='*' "${checks[@]}"
}

check_c() (
  cd "$1" || exit 1
  need cmake "https://cmake.org/download"
  need clang-format "apt install clang-format"
  need clang-tidy "apt install clang-tidy"
  step "c: format ($1)" c_format
  step "c: configure ($1)" c_configure
  step "c: build, warnings are errors ($1)" cmake --build "$c_build" -j
  step "c: lint ($1)" c_lint
  step "c: test, with address and undefined-behaviour sanitizers ($1)" ctest --test-dir "$c_build" --output-on-failure --no-tests=error
)

setup_c() ( cd "$1" && c_configure )

# ---------- Every project ----------

check_secrets() {
  need gitleaks "see the blueprint's tools/README.md"
  step "secrets" gitleaks detect --no-banner --redact --source . --log-opts=HEAD
}

setup_env() {
  local dir
  for dir in "$@"; do
    if [ -f "$dir/.env.example" ] && [ ! -f "$dir/.env" ]; then cp "$dir/.env.example" "$dir/.env"; fi
  done
}

# ---------- Stripe (test mode only) ----------

# Installs the Stripe CLI into ~/.stripe/bin when missing. Add that folder to PATH.
setup_stripe_cli() {
  if command -v stripe >/dev/null || [ -x "$HOME/.stripe/bin/stripe" ]; then return; fi
  local dir
  dir="$(mktemp -d)"
  curl -fsSL https://cli.stripe.com/install.sh -o "$dir/install.sh"
  STRIPE_CLI_TELEMETRY_OPTOUT=1 sh "$dir/install.sh"
  rm -rf "$dir"
}

# Copies the machine's Stripe test key into <dir>/.secret.local, where the Firebase
# emulator reads function secrets. The key itself lives outside the repo.
setup_stripe_test_key() {
  local source="$HOME/.config/admiterepoli/stripe-test.env" target="$1/.secret.local"
  if [ ! -f "$source" ]; then
    echo "setup: no Stripe test key at $source; Stripe tests will not run" >&2
    return
  fi
  grep -q '^STRIPE_SECRET_KEY=rk_test_\|^STRIPE_SECRET_KEY=sk_test_' "$source" || red "$source must hold a test-mode key"
  [ -f "$target" ] || install -m 600 "$source" "$target"
}
