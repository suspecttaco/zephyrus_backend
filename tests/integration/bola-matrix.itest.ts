import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { fakeClock, forgeToken, VALID_HEADER, validClaims } from "../support/auth-support.js";
import {
    assertAdminAsymmetry,
    assertAnonymous,
    assertBodyIds,
    assertBodyUniformity,
    assertDeletedRows,
    assertListings,
    assertInvitationOracle,
    assertQueryIds,
    assertUniformity,
    assertUnsupportedMethods,
} from "../support/bola-scenarios.js";
import type { BolaHarness } from "../support/bola-world.js";
import { openBolaPostgres } from "../support/bola-postgres-harness.js";
import type { BolaPostgres } from "../support/bola-postgres-harness.js";

const clock = fakeClock();

let opened: BolaPostgres;
let harness: BolaHarness;

before(async () => {
    opened = await openBolaPostgres();
    harness = opened.harness;
});

after(async () => {
    await opened.close();
});

void test("sin token valido toda operacion protegida responde 401 con el mismo cuerpo sobre Postgres", async () => {
    await assertAnonymous(harness, [
        "no-es-un-jwt",
        forgeToken(VALID_HEADER, validClaims(clock), "otro-secreto-de-firma-0123456789abcdef"),
        "TOKEN_USUARIO_A_SIMULADO",
    ]);
});

void test("un ajeno recibe lo mismo con un id existente, inexistente, mal formado o en mayusculas sobre Postgres", async () => {
    assert.ok((await assertUniformity(harness)) > 1200);
});

void test("los ids del cuerpo y de la consulta se validan contra el actor sobre Postgres", async () => {
    await assertBodyIds(harness);
    await assertBodyUniformity(harness);
    await assertQueryIds(harness);
});

void test("listados, bandeja, eventos por hogar y administrador global sobre Postgres", async () => {
    await assertListings(harness);
    await assertAdminAsymmetry(harness);
});

void test("filas eliminadas, metodos no declarados e invitaciones sobre Postgres", async () => {
    await assertDeletedRows(harness);
    await assertUnsupportedMethods(harness);
    await assertInvitationOracle(harness);
});
