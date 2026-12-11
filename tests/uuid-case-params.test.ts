import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";
import { assertUuidCaseParams, rowsWithPathIds } from "./support/uuid-case-params.js";

let app: RbacApp;

before(async () => {
    app = await startRbacApp();
});

after(async () => {
    await app.close();
});

// Siembra un mundo por celda: sola tarda ~220 s y bajo la suite completa supera el limite global de 300 s.
const CELLS_TIMEOUT_MS = 900_000;

void test(
    "R3/R5: toda operacion con parametros de ruta da lo mismo con el id en mayusculas para dueno, ajeno, administrador y fantasma",
    { timeout: CELLS_TIMEOUT_MS },
    async () => {
        const rows = rowsWithPathIds();
        assert.ok(rows.length >= 60, `solo ${String(rows.length)} filas con ids en la ruta`);
        assert.ok((await assertUuidCaseParams(app, rows)) > rows.length * 3);
    },
);
