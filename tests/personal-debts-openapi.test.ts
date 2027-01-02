import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { bulkWorld } from "./support/bulk-collection.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    tags: { name: string }[];
};

void test("R24: el documento declara las diez operaciones de deudas con tag y seguridad", () => {
    const operations = OPENAPI_OPERATIONS.filter((entry) => entry.tag === "DeudasPersonales");
    assert.deepEqual(
        operations.map((entry) => [entry.method, entry.path, entry.operationId, entry.tag, entry.public]).sort(),
        [
            ["get", "/deudas-personales", "listPersonalDebts", "DeudasPersonales", false],
            ["get", "/deudas-personales/resumen", "getPersonalDebtSummary", "DeudasPersonales", false],
            ["get", "/deudas-personales/{id}", "getPersonalDebt", "DeudasPersonales", false],
            ["get", "/deudas-personales/{id}/cobros", "listDebtCollections", "DeudasPersonales", false],
            ["post", "/deudas-personales", "createPersonalDebt", "DeudasPersonales", false],
            ["post", "/deudas-personales/{id}/anular", "cancelPersonalDebt", "DeudasPersonales", false],
            ["patch", "/deudas-personales/{id}/vencimiento", "setPersonalDebtDueDate", "DeudasPersonales", false],
            ["post", "/deudas-personales/{id}/cobros", "registerDebtCollection", "DeudasPersonales", false],
            ["get", "/contactos/{id}/por-cobrar", "getContactReceivable", "DeudasPersonales", false],
            ["post", "/contactos/{id}/cobros", "collectContactDebts", "DeudasPersonales", false],
        ].sort(),
    );
    assert.ok(doc.tags.some((tag) => tag.name === "DeudasPersonales"));
    for (const entry of operations) {
        assert.deepEqual(doc.paths[entry.path][entry.method].security, [{ bearerAuth: [] }], entry.operationId);
    }
});

void test("R24/R25: los esquemas de deuda son estrictos, declaran CASH_LOAN y los campos nuevos de reportes y movimientos", () => {
    const { schemas } = doc.components;
    assert.equal(schemas.CreatePersonalDebtRequest.additionalProperties, false);
    assert.match(JSON.stringify(schemas.CreatePersonalDebtRequest), /CASH_LOAN/);
    assert.match(JSON.stringify(schemas.PersonalDebt), /CASH_LOAN/);
    assert.ok(schemas.DebtCollection);
    for (const name of ["PersonalDebtPage", "DebtCollectionPage", "PersonalDebtSummary"]) {
        assert.ok(name in schemas, name);
    }
    const monthly = JSON.stringify(schemas.MonthlyReport);
    for (const field of ["reimbursementsInCents", "cashLoansInCents", "loanRepaymentsInCents", "netCashInCents"]) {
        assert.match(monthly, new RegExp(field), field);
    }
    assert.match(JSON.stringify(schemas.Movement), /cashLoan/);
    assert.match(JSON.stringify(schemas.Movement), /reimbursement/);
});

void test("R24: las respuestas reales de las ocho operaciones y sus rechazos cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withDebtWorld(async (w) => {
            const cash = await w.account(w.ana, AccountType.CASH, 1_000);
            const contact = await w.contact(w.ana);
            const debt = await w.ok(
                w.create(w.ana, {
                    contactId: contact,
                    concept: "p",
                    amountInCents: 300,
                    source: { type: "CASH_LOAN", accountId: cash },
                }),
            );
            const id = String(debt.id);
            await w.create(w.ana, { contactId: contact });
            const replayBody = {
                contactId: contact,
                concept: "r",
                amountInCents: 10,
                source: { type: "CASH_LOAN", accountId: cash },
            };
            const key = { "Idempotency-Key": "replay-clave-1" };
            await w.create(w.ana, replayBody, key);
            await w.create(w.ana, replayBody, key);
            await w.collect(w.ana, id, { amountInCents: 1 }, key);
            await w.collect(w.ana, id, { amountInCents: 1 }, key);
            await w.list(w.ana);
            await w.summary(w.ana);
            await w.get(w.ana, id);
            await w.get(w.beto, id);
            await w.collect(w.ana, id, { amountInCents: 100 });
            await w.collect(w.ana, id, { amountInCents: 9_999 });
            await w.collections(w.ana, id);
            await w.call("PATCH", `/api/v1/deudas-personales/${id}/vencimiento`, w.ana, { dueDate: null });
            await w.cancel(w.ana, id);
        });
    } finally {
        recorder.stop();
    }
    const seen = recorder.responses.filter((response) => response.path.includes("/deudas-personales"));
    const statuses = seen.map((response) => validator.validate(response).status);
    assert.deepEqual(statuses, [
        "201",
        "400",
        "201",
        "200",
        "201",
        "200",
        "200",
        "200",
        "200",
        "404",
        "201",
        "409",
        "200",
        "200",
        "409",
    ]);
});

void test("R15: las respuestas reales de la vista y del cobro agrupado cumplen el contrato", async () => {
    const { schemas } = doc.components;
    assert.equal(schemas.CollectContactDebtsRequest.additionalProperties, false);
    assert.deepEqual(schemas.CollectContactDebtsRequest.required, ["accountId", "amountInCents", "snapshot"]);
    const collect = doc.paths["/contactos/{id}/cobros"].post;
    assert.deepEqual(
        Object.keys(collect.responses as Json).filter((code) => code !== "default"),
        ["200", "201", "400", "401", "403", "404", "405", "409", "413", "415", "422"],
    );
    assert.match(JSON.stringify(collect.parameters), /Idempotency-Key/);
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withDebtWorld(async (w) => {
            const world = await bulkWorld(w);
            await world.debtFrom(world.debit, 100);
            await world.installmentDebt(1_000);
            const view = await world.view();
            const body = { accountId: world.debit, amountInCents: 150, snapshot: view.snapshot };
            const key = { "Idempotency-Key": "contrato-lote-1" };
            await world.send(body, key);
            await world.send(body, key);
            await world.send(body);
            await world.send({ ...body, accountId: world.card });
            await world.send(body, undefined, "00000000-0000-4000-8000-000000000000");
            await world.send({});
        });
    } finally {
        recorder.stop();
    }
    const seen = recorder.responses.filter((response) =>
        /\/(por-cobrar|contactos\/[^/]+\/cobros)$/.test(response.path),
    );
    assert.deepEqual(
        seen.map((response) => validator.validate(response).status),
        ["200", "201", "200", "409", "422", "404", "400"],
    );
});
