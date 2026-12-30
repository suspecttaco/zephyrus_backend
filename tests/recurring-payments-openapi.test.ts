import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    tags: { name: string }[];
};

const codes = (entry: Json): string[] =>
    Object.keys(entry.responses as Json)
        .filter((code) => code !== "default")
        .sort();

void test("R20: el documento declara las siete operaciones con tag, seguridad y codigos observables", () => {
    const operations = OPENAPI_OPERATIONS.filter((entry) => entry.path.startsWith("/pagos-recurrentes"));
    assert.deepEqual(
        operations.map((entry) => [entry.method, entry.path, entry.operationId, entry.tag, entry.public]),
        [
            ["get", "/pagos-recurrentes", "listRecurringPayments", "PagosRecurrentes", false],
            ["post", "/pagos-recurrentes", "createRecurringPayment", "PagosRecurrentes", false],
            ["get", "/pagos-recurrentes/ocurrencias", "listRecurringPaymentOccurrences", "PagosRecurrentes", false],
            ["get", "/pagos-recurrentes/{id}", "getRecurringPayment", "PagosRecurrentes", false],
            ["put", "/pagos-recurrentes/{id}", "updateRecurringPayment", "PagosRecurrentes", false],
            ["delete", "/pagos-recurrentes/{id}", "deleteRecurringPayment", "PagosRecurrentes", false],
            ["post", "/pagos-recurrentes/{id}/confirmaciones", "confirmRecurringPayment", "PagosRecurrentes", false],
        ],
    );
    assert.ok(doc.tags.some((tag) => tag.name === "PagosRecurrentes"));
    for (const entry of operations) {
        assert.deepEqual(doc.paths[entry.path][entry.method].security, [{ bearerAuth: [] }], entry.operationId);
    }
    const { paths } = doc;
    assert.deepEqual(codes(paths["/pagos-recurrentes"].post), [
        "201",
        "400",
        "401",
        "403",
        "404",
        "405",
        "409",
        "413",
        "415",
        "422",
    ]);
    assert.deepEqual(codes(paths["/pagos-recurrentes/{id}"].delete), ["204", "400", "401", "403", "404", "405"]);
    assert.deepEqual(codes(paths["/pagos-recurrentes/{id}/confirmaciones"].post), [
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
    assert.deepEqual(codes(paths["/pagos-recurrentes/ocurrencias"].get), ["200", "400", "401", "404", "405"]);
});

void test("R20: los esquemas son estrictos, declaran la forma exacta y el movimiento gana los tres campos", () => {
    const { schemas } = doc.components;
    for (const name of ["RecurringPaymentRequest", "RecurringPaymentConfirmationRequest"]) {
        assert.equal(schemas[name].additionalProperties, false, name);
    }
    assert.deepEqual((schemas.RecurringPaymentRequest.required as string[]).sort(), [
        "accountId",
        "amountInCents",
        "frequency",
        "name",
        "payDay",
    ]);
    assert.deepEqual(schemas.RecurringPaymentConfirmationRequest.required, ["occurrenceDate"]);
    assert.deepEqual((schemas.RecurringPayment.required as string[]).sort(), [
        "accountId",
        "amountInCents",
        "category",
        "createdAt",
        "frequency",
        "id",
        "name",
        "nextDueDate",
        "payDay",
        "payMonth",
        "processingDays",
        "startDate",
        "updatedAt",
    ]);
    assert.deepEqual((schemas.Posting.required as string[]).sort(), ["paidDate", "postedDate", "statement", "status"]);
    assert.deepEqual((schemas.StatementCycle.required as string[]).sort(), [
        "cutOffDate",
        "paidDateCutOffDate",
        "paymentDueDate",
        "shiftedToNextCycle",
    ]);
    const movement = schemas.Movement.properties as Record<string, Json>;
    for (const field of ["postedDate", "recurringPaymentId", "occurrenceDate"]) {
        assert.equal(movement[field].nullable, true, field);
        assert.ok((schemas.Movement.required as string[]).includes(field), field);
    }
    const create = (schemas.CreateMovementRequest.properties as Record<string, Json>).postedDate;
    assert.ok(create, "el alta de movimientos acepta postedDate");
    assert.equal((schemas.CreateMovementRequest.properties as Record<string, Json>).recurringPaymentId, undefined);
});

void test("R20: la descripcion declara que el pago es un recordatorio y la regla de la fecha de asiento", () => {
    const text =
        JSON.stringify(doc.paths["/pagos-recurrentes"].post) +
        JSON.stringify(doc.paths["/pagos-recurrentes/{id}/confirmaciones"].post);
    assert.match(text, /recordatorio: no cobra solo/);
    assert.match(text, /fecha de asiento/);
    assert.match(text, /shiftedToNextCycle/);
});

void test("R19: el calendario documenta el contrato para el resumen de proximos pagos y la vista por ciclo", () => {
    const text = JSON.stringify(doc.paths["/pagos-recurrentes/ocurrencias"].get);
    assert.match(text, /proximos pagos|próximos pagos/);
    assert.match(text, /statementCutOffFor/);
    assert.match(text, /processingDays/);
    assert.match(text, /shiftedToNextCycle/);
});

void test("R20: las respuestas reales de las siete operaciones y sus rechazos cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withRecurringWorld(async (world) => {
            const card = await world.card(world.ana);
            const created = await world.payment(
                world.ana,
                paymentBody(card, { startDate: "2026-10-01", processingDays: 4, category: "UTILITIES" }),
            );
            const id = String(created.id);
            await world.create(world.ana, {});
            await world.list(world.ana);
            await world.get(world.ana, id);
            await world.get(world.beto, id);
            await world.put(
                world.ana,
                id,
                paymentBody(card, { name: "Fibra", startDate: "2026-10-01", processingDays: 4 }),
            );
            await world.occurrences(world.ana, "from=2026-12-01&to=2027-01-01");
            await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12" });
            await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12" });
            await world.occurrences(world.ana, "from=2026-12-01&to=2027-01-01");
            await world.remove(world.ana, id);
        });
    } finally {
        recorder.stop();
    }
    const seen = recorder.responses.filter((response) => response.path.includes("/pagos-recurrentes"));
    assert.deepEqual(
        seen.map((response) => validator.validate(response).status),
        ["201", "400", "200", "200", "404", "200", "200", "201", "409", "200", "204"],
    );
});
