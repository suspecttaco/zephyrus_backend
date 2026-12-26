import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountType } from "../src/domain/enums.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    info: { description: string };
};
const SUMMARY = "/cuentas/{id}/resumen";

void test("R10: el documento declara GET /cuentas/{id}/resumen con tag, operationId, seguridad y codigos observables", () => {
    const operation = OPENAPI_OPERATIONS.find((entry) => entry.path === SUMMARY);
    assert.ok(operation);
    assert.deepEqual([operation.method, operation.tag, operation.operationId], ["get", "Cuentas", "getAccountSummary"]);
    assert.equal(operation.public, false);
    const entry = doc.paths[SUMMARY].get;
    assert.deepEqual(entry.security, [{ bearerAuth: [] }]);
    assert.deepEqual(
        Object.keys(entry.responses as Json)
            .filter((code) => code !== "default")
            .sort(),
        ["200", "400", "401", "404", "405"],
    );
    assert.match(String(entry.description), /404/);
    assert.match(doc.info.description, /\/cuentas\/\{id\}\/resumen/);
    assert.deepEqual(
        Object.keys(doc.paths).filter((path) => path.startsWith("/cuentas")),
        [
            "/cuentas",
            "/cuentas/{id}",
            "/cuentas/cortes",
            SUMMARY,
            "/cuentas/{id}/pagos",
            "/cuentas/{accountId}/movimientos",
            "/cuentas/{accountId}/movimientos/{movementId}",
            "/cuentas/{id}/ciclos",
        ],
    );
});

void test("R10: AccountSummary y PendingInstallment son estrictos y declaran los campos de R1/R2", () => {
    const { schemas } = doc.components;
    assert.equal(schemas.AccountSummary.additionalProperties, false);
    assert.equal(schemas.PendingInstallment.additionalProperties, false);
    assert.deepEqual((schemas.AccountSummary.required as string[]).sort(), [
        "accountId",
        "availableCreditInCents",
        "balanceInCents",
        "balanceInFavorInCents",
        "creditLimitInCents",
        "currentPaymentDueDate",
        "cutOffDay",
        "daysUntilCutOff",
        "daysUntilPaymentDue",
        "installmentDebtInCents",
        "name",
        "nextCutOffDate",
        "nextInstallmentsTotalInCents",
        "nextPaymentDueDate",
        "owedToMeInCents",
        "ownShareInCents",
        "paymentDueDays",
        "pendingInstallments",
        "totalDebtInCents",
        "type",
    ]);
    const properties = (schemas.AccountSummary as { properties: Record<string, Record<string, unknown>> }).properties;
    assert.deepEqual(
        [properties.paymentDueDays.minimum, properties.paymentDueDays.maximum, properties.paymentDueDays.nullable],
        [1, 28, true],
    );
    for (const field of ["nextPaymentDueDate", "currentPaymentDueDate"]) {
        assert.deepEqual([properties[field].format, properties[field].nullable], ["date", true], field);
    }
    assert.equal(properties.daysUntilPaymentDue.nullable, true);
    assert.deepEqual((schemas.PendingInstallment.required as string[]).sort(), [
        "advancedInstallments",
        "description",
        "monthlyPaymentInCents",
        "nextChargeAmountInCents",
        "nextChargeDate",
        "paidInstallments",
        "partialPaidInCents",
        "purchaseId",
        "remainingDebtInCents",
        "remainingInstallments",
        "startDate",
        "totalInstallments",
    ]);
});

void test("R10: el texto de installmentDebtInCents del reporte ya no afirma que este incluida en el credito usado", () => {
    const report = JSON.stringify(doc.paths["/reportes/balance"]);
    assert.doesNotMatch(report, /ya incluida en el crédito usado/);
    assert.match(report, /aún no cargada/);
});

void test("R10: las respuestas reales del resumen (tarjeta con compras, sin compras y DEBIT) cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withInstallmentWorld(async (world, app) => {
            const card = await world.card();
            const id = String((await world.purchase(card.id)).id);
            await world.advance(world.ana, id, { count: 1 });
            await app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, world.ana);
            const empty = await world.card(world.ana, 1_000_000, AccountType.CREDIT, 20);
            await app.call("GET", `/api/v1/cuentas/${empty.id}/resumen`, world.ana);
            await app.call(
                "GET",
                `/api/v1/cuentas/${(await world.card(world.ana, 0, AccountType.DEBIT)).id}/resumen`,
                world.ana,
            );
            await app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, world.beto);
        });
    } finally {
        recorder.stop();
    }
    const summaries = recorder.responses.filter((response) => response.path.includes("/resumen"));
    assert.equal(summaries.length, 4);
    const statuses = summaries.map((response) => validator.validate(response).status);
    assert.deepEqual(statuses, ["200", "200", "200", "404"]);
});
