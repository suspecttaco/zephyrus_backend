import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    tags: { name: string }[];
};

void test("R23: el documento declara las once operaciones de deudas del hogar con tag y seguridad", () => {
    const operations = OPENAPI_OPERATIONS.filter((entry) => entry.path.startsWith("/deudas-hogar"));
    assert.deepEqual(
        operations.map((entry) => [entry.method, entry.path, entry.operationId, entry.tag, entry.public]).sort(),
        [
            ["get", "/deudas-hogar", "listHouseholdDebts", "DeudasHogar", false],
            ["patch", "/deudas-hogar/{id}/vencimiento", "setHouseholdDebtDueDate", "DeudasHogar", false],
            ["get", "/deudas-hogar/resumen", "getHouseholdDebtSummary", "DeudasHogar", false],
            ["get", "/deudas-hogar/{id}", "getHouseholdDebt", "DeudasHogar", false],
            ["get", "/deudas-hogar/{id}/cobros", "listHouseholdDebtCollections", "DeudasHogar", false],
            ["post", "/deudas-hogar", "createHouseholdDebt", "DeudasHogar", false],
            ["post", "/deudas-hogar/{id}/anular", "cancelHouseholdDebt", "DeudasHogar", false],
            ["post", "/deudas-hogar/{id}/cobros", "registerHouseholdDebtCollection", "DeudasHogar", false],
            ["post", "/deudas-hogar/{id}/disputar", "disputeHouseholdDebt", "DeudasHogar", false],
            ["post", "/deudas-hogar/{id}/resolver-disputa", "resolveHouseholdDebtDispute", "DeudasHogar", false],
            ["post", "/deudas-hogar/{id}/retirar-disputa", "withdrawHouseholdDebtDispute", "DeudasHogar", false],
        ].sort(),
    );
    assert.ok(doc.tags.some((tag) => tag.name === "DeudasHogar"));
    for (const entry of operations) {
        assert.deepEqual(doc.paths[entry.path][entry.method].security, [{ bearerAuth: [] }], entry.operationId);
    }
});

void test("R23: los esquemas son estrictos, y los cambios aditivos de gasto, balance y notificacion estan documentados", () => {
    const { schemas } = doc.components;
    for (const name of [
        "CreateHouseholdDebtRequest",
        "CollectHouseholdDebtRequest",
        "DisputeHouseholdDebtRequest",
        "ResolveHouseholdDebtDisputeRequest",
        "EmptyHouseholdDebtActionRequest",
    ]) {
        assert.equal(schemas[name].additionalProperties, false, name);
    }
    for (const name of [
        "HouseholdDebt",
        "HouseholdDebtPage",
        "HouseholdDebtCollection",
        "HouseholdDebtCollectionPage",
        "HouseholdDebtCollectionResult",
        "HouseholdDebtSummary",
    ]) {
        assert.ok(name in schemas, name);
    }
    assert.match(JSON.stringify(schemas.CreateHouseholdDebtRequest), /NEW_EXPENSE/);
    assert.match(JSON.stringify(schemas.CreateHouseholdDebtRequest), /"EXPENSE"/);
    assert.match(JSON.stringify(schemas.HouseholdDebt), /DISPUTED/);
    assert.match(JSON.stringify(schemas.Expense), /"debts"/);
    assert.match(JSON.stringify(schemas.BalanceReport), /openDebtsInCents/);
    assert.match(JSON.stringify(schemas.BalanceReport), /disputedDebtsInCents/);
    assert.match(JSON.stringify(schemas.Notification), /householdDebtId/);
});

void test("R23: las descripciones documentan la regla de visibilidad", () => {
    for (const operation of OPENAPI_OPERATIONS.filter((entry) => entry.path.startsWith("/deudas-hogar/{id}"))) {
        assert.match(operation.description ?? "", /404/, operation.operationId);
    }
});

void test("R23: las respuestas reales de las once operaciones y sus rechazos cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withHouseholdDebtWorld(async (w) => {
            const key = { "Idempotency-Key": "replay-clave-1" };
            const debt = await w.debt();
            const id = String(debt.id);
            await w.create(w.beto, w.newExpenseBody({ amountInCents: 0 }));
            await w.create(w.beto, w.newExpenseBody({ concept: "r" }), key);
            await w.create(w.beto, w.newExpenseBody({ concept: "r" }), key);
            await w.list(w.beto);
            await w.summary(w.beto);
            await w.get(w.beto, id);
            await w.get(w.dora, id);
            await w.collect(w.beto, id, 100, key);
            await w.collect(w.beto, id, 100, key);
            await w.collect(w.beto, id, 99_999);
            await w.collections(w.beto, id);
            await w.dispute(w.carla, id);
            await w.withdraw(w.carla, id);
            await w.dispute(w.carla, id);
            await w.resolve(w.beto, id, "KEEP");
            await w.app.call("PATCH", `/api/v1/deudas-hogar/${id}/vencimiento`, w.beto, { dueDate: null });
            await w.cancel(w.carla, id);
            await w.cancel(w.beto, id);
        });
    } finally {
        recorder.stop();
    }
    const seen = recorder.responses.filter((response) => response.path.includes("/deudas-hogar"));
    assert.ok(seen.length >= 17);
    const results = seen.map((response) => validator.validate(response).status);
    for (const status of ["200", "201", "400", "403", "404", "409"]) {
        assert.ok(results.includes(status), `sin respuesta ${status}: ${results.join(",")}`);
    }
});
