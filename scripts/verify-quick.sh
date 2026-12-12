#!/usr/bin/env bash
set -euo pipefail

# Verificacion rapida diaria: sin servicios y sobre lo que cambio. No sustituye a ./init.sh, a verify:final ni a CI.
cd "$(dirname "$0")/.."

TYPECHECK_CMD="${VERIFY_QUICK_TYPECHECK_CMD:-npm run --silent typecheck}"
TYPECHECK_TESTS_CMD="${VERIFY_QUICK_TYPECHECK_TESTS_CMD:-npm run --silent typecheck:tests}"
LINT_CMD="${VERIFY_QUICK_LINT_CMD:-npx eslint}"
FORMAT_CMD="${VERIFY_QUICK_FORMAT_CMD:-npx prettier --check --ignore-unknown}"
LAYERS_CMD="${VERIFY_QUICK_LAYERS_CMD:-npm run --silent test:layers}"
UNIT_CMD="${VERIFY_QUICK_UNIT_CMD:-node --import tsx --test --test-timeout=300000}"
PLAN_CMD="${VERIFY_QUICK_PLAN_CMD:-node --import tsx scripts/verify-quick-plan.ts}"

if [ -n "${VERIFY_QUICK_FILES+x}" ]; then
  changed="$VERIFY_QUICK_FILES"
else
  base="${VERIFY_BASE:-$(git merge-base HEAD dev 2>/dev/null || git rev-parse HEAD)}"
  changed="$( { git diff --name-only --diff-filter=ACMR "$base"; git ls-files -o --exclude-standard; } | sort -u)"
fi

total_start=$SECONDS
step() {
  local label="$1"
  shift
  local start=$SECONDS
  echo "==> $label"
  if ! "$@"; then
    echo "FALLO en '$label' tras $((SECONDS - start)) s" >&2
    exit 1
  fi
  echo "    $label: $((SECONDS - start)) s"
}

plan="$($PLAN_CMD "$changed")"
field() { printf '%s' "$plan" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const v=JSON.parse(s)[process.argv[1]];console.log(Array.isArray(v)?v.join("\n"):String(v))})' "$1"; }

mapfile -t lint_files < <(field lintFiles | sed '/^$/d')
mapfile -t format_files < <(field formatFiles | sed '/^$/d')
mapfile -t unit_tests < <(field unitTests | sed '/^$/d')
mapfile -t bola_changed < <(field bolaChanged | sed '/^$/d')
bola_sample="$(field bolaSample)"

echo "verify:quick: ${#lint_files[@]} archivos cambiados de codigo, ${#unit_tests[@]} pruebas unitarias afectadas"

step "typecheck" $TYPECHECK_CMD
step "typecheck:tests" $TYPECHECK_TESTS_CMD
if [ "${#lint_files[@]}" -gt 0 ]; then step "eslint (cambiados)" $LINT_CMD "${lint_files[@]}"; fi
if [ "${#format_files[@]}" -gt 0 ]; then step "prettier --check (cambiados)" $FORMAT_CMD "${format_files[@]}"; fi
step "test:layers" $LAYERS_CMD
if [ "${#unit_tests[@]}" -gt 0 ]; then step "pruebas unitarias afectadas" $UNIT_CMD "${unit_tests[@]}"; fi
if [ "$bola_sample" = "true" ]; then
  BOLA_SAMPLE=family BOLA_CHANGED="$(IFS=,; echo "${bola_changed[*]}")" \
    step "muestra BOLA (family)" $UNIT_CMD tests/bola-matrix-shard-*.test.ts tests/bola-matrix.test.ts
fi

while IFS= read -r warning; do
  [ -n "$warning" ] && echo "AVISO: $warning"
done < <(field warnings)

echo
echo "verify:quick OK en $((SECONDS - total_start)) s."
echo "Esto NO sustituye a ./init.sh, a npm run verify:final ni a CI: la puerta de cierre sigue siendo la corrida completa."
