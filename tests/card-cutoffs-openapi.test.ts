import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { cutOffReminderFor } from "./contracts/notification-contract.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { withInstallmentWorld } from "./support/installment-http.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    info: { description: string };
};

void test("R15: el documento declara GET /cuentas/cortes con tag, operationId, parametro dias y codigos observables", () => {
    const operation = OPENAPI_OPERATIONS.find((entry) => entry.path === "/cuentas/cortes");
    assert.ok(operation);
    assert.deepEqual([operation.method, operation.tag, operation.operationId], ["get", "Cuentas", "listCardCutoffs"]);
    assert.equal(operation.public, false);
    const entry = doc.paths["/cuentas/cortes"].get;
    assert.deepEqual(entry.security, [{ bearerAuth: [] }]);
    assert.deepEqual(
        Object.keys(entry.responses as Json)
            .filter((code) => code !== "default")
            .sort(),
        ["200", "400", "401", "405"],
    );
    const parameters = entry.parameters as { name: string; in: string; schema: Json }[];
    assert.deepEqual(
        parameters.map((parameter) => [
            parameter.name,
            parameter.in,
            parameter.schema.minimum,
            parameter.schema.maximum,
        ]),
        [["dias", "query", 0, 366]],
    );
    assert.match(doc.info.description, /\/cuentas\/cortes/);
});

void test("R15: CardCutoff es estricto y Notification gana los campos nulables y el tipo nuevo", () => {
    const { schemas } = doc.components;
    assert.equal(schemas.CardCutoff.additionalProperties, false);
    assert.deepEqual((schemas.CardCutoff.required as string[]).sort(), [
        "accountId",
        "availableCreditInCents",
        "balanceInCents",
        "creditLimitInCents",
        "currentPaymentDueDate",
        "cutOffDay",
        "daysUntilCutOff",
        "daysUntilPaymentDue",
        "daysUntilStatementDue",
        "installmentsDueAtCutOffInCents",
        "name",
        "nextCutOffDate",
        "nextPaymentDueDate",
        "payableInCents",
        "paymentDueDays",
        "statementBalanceInCents",
        "statementCutOffDate",
        "statementDueDate",
        "statementPaidInCents",
        "type",
        "unbilledInCents",
    ]);
    const cutoffProperties = (schemas.CardCutoff as { properties: Record<string, Record<string, unknown>> }).properties;
    assert.deepEqual([cutoffProperties.paymentDueDays.minimum, cutoffProperties.paymentDueDays.maximum], [1, 28]);
    for (const field of ["paymentDueDays", "nextPaymentDueDate", "currentPaymentDueDate", "daysUntilPaymentDue"]) {
        assert.equal(cutoffProperties[field].nullable, true, field);
    }
    const account = schemas.Account as { properties: Record<string, Record<string, unknown>>; required: string[] };
    assert.ok(account.required.includes("paymentDueDays"));
    assert.equal(account.properties.paymentDueDays.maximum, 28);
    const notification = schemas.Notification as { properties: Record<string, Json>; required: string[] };
    for (const field of ["settlementId", "groupId", "actorUserId", "accountId", "cutOffDate"]) {
        assert.equal(notification.properties[field].nullable, true, field);
        assert.ok(notification.required.includes(field), field);
    }
    assert.ok((schemas.NotificationType.enum as string[]).includes("CARD_CUTOFF_REMINDER"));
    const summary = schemas.AccountSummary as { properties: Record<string, Json> };
    assert.equal(summary.properties.nextCutOffDate.nullable, true);
    assert.equal(summary.properties.daysUntilCutOff.nullable, true);
});

void test("R15: las respuestas reales de cortes, bandeja con aviso y resumen cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withInstallmentWorld(async (world, app) => {
            const card = Account.create({
                id: randomUUID(),
                userId: world.ana.user.id,
                name: "Visa",
                type: AccountType.CREDIT,
                creditLimitInCents: 100_000,
                cutOffDay: 31,
                paymentDueDays: 20,
            });
            await app.repos.accountRepository.save(card);
            await app.repos.notificationRepository.createMany([
                cutOffReminderFor(card.id, world.ana.user.id, "2026-12-31"),
            ]);
            await app.call("GET", "/api/v1/cuentas/cortes", world.ana);
            await app.call("GET", "/api/v1/cuentas/cortes?dias=0", world.ana);
            await app.call("GET", "/api/v1/cuentas/cortes?dias=x", world.ana);
            await app.call("GET", "/api/v1/cuentas/cortes", world.admin);
            await app.call("GET", "/api/v1/cuentas/cortes");
            await app.call("GET", "/api/v1/notificaciones", world.ana);
            await app.call("GET", "/api/v1/notificaciones?tipo=CARD_CUTOFF_REMINDER", world.ana);
            await app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, world.ana);
        });
    } finally {
        recorder.stop();
    }
    const relevant = recorder.responses.filter(
        (response) => response.path.includes("/cuentas/") || response.path.includes("/notificaciones"),
    );
    assert.equal(relevant.length, 8);
    const statuses = relevant.map((response) => validator.validate(response).status);
    assert.deepEqual(statuses, ["200", "200", "400", "200", "401", "200", "200", "200"]);
});

void test("N65 R17: Notification declara dueDate y las fuentes de los recordatorios, y el filtro admite sus tipos", () => {
    const { schemas } = doc.components;
    const notification = schemas.Notification as { properties: Record<string, Json>; required: string[] };
    for (const field of ["dueDate", "recurringPaymentId", "personalDebtId"]) {
        assert.ok(notification.required.includes(field), field);
        assert.equal(notification.properties[field].nullable, true, field);
    }
    for (const type of [
        "CARD_PAYMENT_REMINDER",
        "INSTALLMENT_CHARGE_REMINDER",
        "RECURRING_PAYMENT_REMINDER",
        "DEBT_PAYMENT_REMINDER",
        "DEBT_COLLECTION_REMINDER",
    ]) {
        assert.ok((schemas.NotificationType.enum as string[]).includes(type), type);
    }
});
