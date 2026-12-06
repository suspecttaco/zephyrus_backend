import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Request } from "express";
import { NotFoundError } from "../src/domain/errors.js";
import { RequestValidationError } from "../src/presentation/http.js";
import { parseParams } from "../src/presentation/request-validation.js";
import { routeParams } from "../src/presentation/route-params.js";
import {
    accountMovementParams,
    accountParams,
    groupMemberParams,
    idParams,
    shoppingItemParams,
} from "../src/presentation/schemas/param-schemas.js";

const ID = "3f2a9c1e-7b4d-4e8a-9c21-5d6e7f8091a2";
const OTHER = "0b9d8c7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a";
const requestOf = (params: Record<string, string>): Request => ({ params }) as unknown as Request;

void test("R1/R2: idParams normaliza un UUID en mayusculas o mixto", () => {
    assert.deepEqual(parseParams(idParams, { id: ID.toUpperCase() }), { id: ID });
    assert.deepEqual(parseParams(idParams, { id: "3F2A9C1E-7b4d-4E8A-9c21-5D6E7F8091a2" }), { id: ID });
});

void test("R2: un id mal formado se devuelve sin cambios (no hay 400/422 por formato)", () => {
    for (const id of ["abc", "ABC", "../x", "3f2a9c1e", "ñandú"]) {
        assert.deepEqual(parseParams(idParams, { id }), { id });
    }
});

void test("R2: 128 caracteres pasan; 129 y la cadena vacia fallan como params", () => {
    assert.equal(parseParams(idParams, { id: "a".repeat(128) }).id.length, 128);
    for (const id of ["a".repeat(129), ""]) {
        assert.throws(
            () => parseParams(idParams, { id }),
            (error: unknown) => error instanceof RequestValidationError && error.source === "params",
        );
    }
});

void test("R1: cada esquema es estricto y devuelve solo sus claves normalizadas", () => {
    assert.deepEqual(parseParams(accountParams, { accountId: ID.toUpperCase() }), { accountId: ID });
    assert.deepEqual(
        parseParams(accountMovementParams, { accountId: ID.toUpperCase(), movementId: OTHER.toUpperCase() }),
        { accountId: ID, movementId: OTHER },
    );
    assert.deepEqual(parseParams(groupMemberParams, { id: ID.toUpperCase(), usuarioId: OTHER }), {
        id: ID,
        usuarioId: OTHER,
    });
    assert.deepEqual(parseParams(shoppingItemParams, { id: ID, itemId: OTHER.toUpperCase() }), {
        id: ID,
        itemId: OTHER,
    });
    assert.throws(() => parseParams(idParams, { id: ID, extra: "x" }), RequestValidationError);
    assert.throws(() => parseParams(accountMovementParams, { accountId: ID }), RequestValidationError);
});

void test("R2: routeParams lee req.params y traduce un fallo a NotFoundError sin eco del valor", () => {
    assert.deepEqual(routeParams(idParams, requestOf({ id: ID.toUpperCase() })), { id: ID });
    const value = "a".repeat(129);
    assert.throws(
        () => routeParams(idParams, requestOf({ id: value })),
        (error: unknown) =>
            error instanceof NotFoundError && error.message === "resource not found" && !error.message.includes(value),
    );
});

void test("R1: ningun controlador lee req.params y todo esquema de params es strictObject con z.infer", () => {
    const controllers = join(import.meta.dirname, "..", "src", "presentation", "controllers");
    const offenders = readdirSync(controllers)
        .filter((name) => readFileSync(join(controllers, name), "utf8").includes("req.params"))
        .sort();
    assert.deepEqual(offenders, []);

    const schemasSource = readFileSync(
        join(import.meta.dirname, "..", "src", "presentation", "schemas", "param-schemas.ts"),
        "utf8",
    );
    const schemas = [...schemasSource.matchAll(/export const (\w+Params) = (z\.\w+)\(/g)];
    assert.equal(schemas.length, 5);
    for (const [, name, factory] of schemas) {
        assert.equal(factory, "z.strictObject", name);
        const alias = `${name[0].toUpperCase()}${name.slice(1)}`;
        assert.match(schemasSource, new RegExp(`export type ${alias} = z\\.infer<typeof ${name}>`));
    }
});

void test("R1: parseParams tiene consumidores en src", () => {
    const routeParamsSource = readFileSync(
        join(import.meta.dirname, "..", "src", "presentation", "route-params.ts"),
        "utf8",
    );
    assert.match(routeParamsSource, /parseParams\(schema, req\.params\)/);
});
