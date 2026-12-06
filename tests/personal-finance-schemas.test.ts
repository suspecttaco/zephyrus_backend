import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { z } from "zod";
import {
    cancelPurchaseSchema,
    createMovementSchema,
    updateMovementSchema,
} from "../src/presentation/schemas/movement-schemas.js";
import { createAccountSchema, updateAccountSchema } from "../src/presentation/schemas/account-schemas.js";
import { CORPUS } from "./support/personal-finance-corpus.js";
import type { CorpusKind } from "./support/personal-finance-corpus.js";

const SCHEMAS: Record<CorpusKind, z.ZodType> = {
    createAccount: createAccountSchema,
    updateAccount: updateAccountSchema,
    createMovement: createMovementSchema,
    updateMovement: updateMovementSchema,
};

const plain = (body: Record<string, unknown>): unknown =>
    JSON.parse(JSON.stringify(body).replace("ACCOUNT", randomUUID()));

void test("todo cuerpo que la validación manual aceptaba lo acepta el esquema, salvo las diferencias listadas", () => {
    const mismatches: string[] = [];
    for (const entry of CORPUS) {
        const accepted = SCHEMAS[entry.kind].safeParse(plain(entry.body)).success;
        const expected = entry.schema === undefined ? entry.legacy !== 400 : entry.schema === "accept";
        if (accepted !== expected) {
            mismatches.push(`${entry.kind} ${entry.label}: esquema ${accepted ? "acepta" : "rechaza"}`);
        }
    }
    assert.deepEqual(mismatches, []);
});

void test("las diferencias deliberadas con la validación manual son exactamente las seis documentadas", () => {
    const differences = CORPUS.filter((entry) => entry.schema === "reject").map(
        (entry) => `${entry.kind}: ${entry.label}`,
    );
    assert.deepEqual(differences, [
        "createMovement: fecha solo día",
        "createMovement: fecha sin desfase",
        "createMovement: fecha en prosa que Date acepta",
        "createMovement: destino que no es UUID",
        "updateMovement: fecha solo día",
        "updateMovement: cuenta que no es UUID",
    ]);
});

void test("la lista cerrada de asignación masiva se rechaza como clave desconocida en las cuatro entradas", () => {
    const bases: [CorpusKind, Record<string, unknown>][] = [
        ["createAccount", { name: "Cartera", type: "CASH" }],
        ["updateAccount", { name: "Cartera" }],
        ["createMovement", { type: "INCOME", amountInCents: 5, description: "x" }],
        [
            "updateMovement",
            {
                type: "INCOME",
                amountInCents: 5,
                description: "x",
                accountId: randomUUID(),
                date: "2026-11-05T10:00:00Z",
            },
        ],
    ];
    for (const [kind, base] of bases) {
        assert.equal(SCHEMAS[kind].safeParse(base).success, true, kind);
        for (const key of [
            "id",
            "userId",
            "balanceInCents",
            "availableCreditInCents",
            "createdAt",
            "updatedAt",
            "deletedAt",
            "role",
            "status",
        ]) {
            if (key in base) continue;
            assert.equal(SCHEMAS[kind].safeParse({ ...base, [key]: "x" }).success, false, `${kind} ${key}`);
        }
    }
});

void test("el esquema de cancelación acepta solo un objeto vacío", () => {
    assert.equal(cancelPurchaseSchema.safeParse({}).success, true);
    assert.equal(cancelPurchaseSchema.safeParse({ reason: "x" }).success, false);
});

void test("un campo largo se acota: nombre de 200, descripción de 1000", () => {
    assert.equal(createAccountSchema.safeParse({ name: "n".repeat(200), type: "CASH" }).success, true);
    assert.equal(createAccountSchema.safeParse({ name: "n".repeat(201), type: "CASH" }).success, false);
    const movement = { type: "INCOME", amountInCents: 5 };
    assert.equal(createMovementSchema.safeParse({ ...movement, description: "d".repeat(1000) }).success, true);
    assert.equal(createMovementSchema.safeParse({ ...movement, description: "d".repeat(1001) }).success, false);
});
