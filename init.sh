#!/usr/bin/env bash
set -euo pipefail

# Verificación base: tipos (src, pruebas y scripts), lint, build, capa unit (node:test), guardia de capas, capa timing y smoke funcional.
npm run typecheck
npm run typecheck:tests
npm run lint
npm run build
node scripts/verify-compute-dist.mjs
npm test
npm run test:layers
npm run test:timing
npx tsx scripts/smoke-week-05.ts

if [ "${RUN_INTEGRATION:-0}" = "1" ]; then
  REQUIRE_SERVICES=1 npm run test:integration
  REQUIRE_SERVICES=1 npm run test:e2e
fi
