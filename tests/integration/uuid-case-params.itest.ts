import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { openBolaPostgres } from "../support/bola-postgres-harness.js";
import type { BolaPostgres } from "../support/bola-postgres-harness.js";
import { assertUuidCaseParams, rowsOnePerResource, rowsWithPathIds } from "../support/uuid-case-params.js";

let opened: BolaPostgres;

before(async () => {
    opened = await openBolaPostgres();
});

after(async () => {
    await opened.close();
});

void test("R3/R5: un id en mayusculas da lo mismo que en minusculas en cada recurso sobre Postgres", async () => {
    assert.ok(rowsWithPathIds().length >= 60);
    const rows = rowsOnePerResource();
    assert.ok(rows.length >= 20, `solo ${String(rows.length)} recursos con ids en la ruta`);
    assert.ok((await assertUuidCaseParams(opened.harness, rows)) > rows.length * 3);
});
