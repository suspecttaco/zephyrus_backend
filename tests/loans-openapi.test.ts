import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { LOANS, withLoanWorld } from "./support/loan-http.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    tags: { name: string }[];
};

const loanOperations = OPENAPI_OPERATIONS.filter((operation) => operation.tag === "Prestamos");
const key = (operation: { method: string; path: string }): string =>
    `${operation.method.toUpperCase()} ${operation.path}`;

void test("R16: el documento declara exactamente las seis operaciones de /prestamos, sin alias", () => {
    assert.deepEqual(loanOperations.map(key).sort(), [
        "GET /prestamos",
        "GET /prestamos/{id}",
        "GET /prestamos/{id}/abonos",
        "POST /prestamos",
        "POST /prestamos/{id}/abonos",
        "POST /prestamos/{id}/liquidar",
    ]);
    assert.ok(doc.tags.some((tag) => tag.name === "Prestamos"));
    assert.ok(Object.keys(doc.paths).every((path) => !path.startsWith("/loans")));
    for (const operation of loanOperations) {
        assert.equal(operation.public, false, key(operation));
        assert.deepEqual(doc.paths[operation.path][operation.method].security, [{ bearerAuth: [] }]);
    }
});

void test("R16: los codigos documentados de cada operacion son los observables", () => {
    const codes = (method: string, path: string): string[] =>
        Object.keys(doc.paths[path][method].responses as Json)
            .filter((code) => code !== "default")
            .sort();
    assert.deepEqual(codes("get", "/prestamos"), ["200", "400", "401", "403", "404", "405"]);
    assert.deepEqual(codes("post", "/prestamos"), ["201", "400", "401", "403", "405", "413", "415", "422"]);
    assert.deepEqual(codes("get", "/prestamos/{id}"), ["200", "400", "401", "403", "404", "405"]);
    assert.deepEqual(codes("post", "/prestamos/{id}/liquidar"), [
        "200",
        "400",
        "401",
        "403",
        "404",
        "405",
        "409",
        "413",
        "415",
    ]);
    assert.deepEqual(codes("post", "/prestamos/{id}/abonos"), [
        "201",
        "400",
        "401",
        "403",
        "404",
        "405",
        "409",
        "413",
        "415",
    ]);
});

void test("R16: los esquemas de prestamos y abonos existen y los de entrada rechazan propiedades extra", () => {
    const { schemas } = doc.components;
    for (const name of [
        "Loan",
        "LoanPage",
        "CreateLoanRequest",
        "LoanPayment",
        "LoanPaymentPage",
        "CreateLoanPaymentRequest",
        "LoanPaymentResult",
    ]) {
        assert.ok(schemas[name], name);
    }
    assert.equal(schemas.CreateLoanRequest.additionalProperties, false);
    assert.equal(schemas.CreateLoanPaymentRequest.additionalProperties, false);
    assert.deepEqual((schemas.CreateLoanPaymentRequest.required as string[]).sort(), ["amountInCents"]);
    assert.deepEqual(Object.keys(schemas.LoanPaymentResult.properties as Json).sort(), [
        "amountInCents",
        "createdAt",
        "groupId",
        "id",
        "loanId",
        "loanStatus",
        "paidBy",
        "remainingAfterInCents",
        "remainingInCents",
    ]);
});

void test("R16: las respuestas reales de cada ruta, incluidos los abonos, cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withLoanWorld(async (world, app) => {
            const id = String((await world.loan({ amountInCents: 1000 })).id);
            await world.list(world.ana);
            await world.get(world.beto, id);
            await world.pay(world.carla, id, 400);
            await world.payments(world.beto, id);
            await world.liquidate(world.beto, id);
            await world.pay(world.carla, id, 1);
            await app.call("POST", LOANS, world.ajeno, {});
        });
    } finally {
        recorder.stop();
    }
    const ok = new Set<string>();
    for (const response of recorder.responses) {
        const result = validator.validate(response);
        if (result.status.startsWith("2")) ok.add(result.key);
    }
    assert.deepEqual([...ok].filter((entry) => entry.includes("/prestamos")).sort(), loanOperations.map(key).sort());
});
