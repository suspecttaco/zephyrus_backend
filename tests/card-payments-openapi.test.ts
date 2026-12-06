import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { withCardPaymentWorld } from "./support/card-payment-http.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
};
const PAYMENTS = "/cuentas/{id}/pagos";

const codes = (entry: Json): string[] =>
    Object.keys(entry.responses as Json)
        .filter((code) => code !== "default")
        .sort();

void test("R15: el documento declara registerCardPayment y listCardPayments con seguridad y codigos observables", () => {
    const operations = OPENAPI_OPERATIONS.filter((entry) => entry.path === PAYMENTS);
    assert.deepEqual(
        operations.map((entry) => [entry.method, entry.tag, entry.operationId, entry.public]),
        [
            ["post", "Cuentas", "registerCardPayment", false],
            ["get", "Cuentas", "listCardPayments", false],
        ],
    );
    const post = doc.paths[PAYMENTS].post;
    const get = doc.paths[PAYMENTS].get;
    assert.deepEqual(post.security, [{ bearerAuth: [] }]);
    assert.deepEqual(codes(post), ["201", "400", "401", "403", "404", "405", "409", "413", "415"]);
    assert.deepEqual(codes(get), ["200", "400", "401", "404", "405", "409"]);
});

void test("R15: la descripcion fija tope, origen, reserva MSI, no ingreso ni gasto y falta de idempotencia", () => {
    const text = String(doc.paths[PAYMENTS].post.description);
    for (const fragment of [
        /DEBIT o CASH/,
        /no es ingreso ni gasto|nunca es ingreso ni gasto/,
        /cardPayments/,
        /no es deuda pagable/,
        /deuda cargada/,
        /Sin Idempotency-Key/,
        /409/,
        /404/,
    ]) {
        assert.match(text, fragment);
    }
});

void test("R15: los esquemas del pago son estrictos y declaran la forma exacta", () => {
    const { schemas } = doc.components;
    assert.equal(schemas.CardPaymentRequest.additionalProperties, false);
    assert.deepEqual((schemas.CardPaymentRequest.required as string[]).sort(), ["amountInCents", "sourceAccountId"]);
    assert.deepEqual((schemas.CardPayment.required as string[]).sort(), [
        "amountInCents",
        "createdAt",
        "date",
        "description",
        "id",
        "sourceAccountId",
    ]);
    assert.deepEqual((schemas.CardPaymentResult.required as string[]).sort(), ["card", "payment", "sourceAccount"]);
});

void test("R15: las respuestas reales de crear y listar pagos y sus rechazos cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withCardPaymentWorld(async (world) => {
            const card = await world.card(world.ana, 50_000);
            const debit = await world.debit(world.ana, 100_000);
            await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 20_000 });
            await world.pay(world.ana, card.id, { sourceAccountId: debit.id, amountInCents: 30_001 });
            await world.pay(world.beto, card.id, { sourceAccountId: debit.id, amountInCents: 1 });
            await world.payments(world.ana, card.id);
            await world.payments(world.ana, debit.id);
            await world.payments(world.beto, card.id);
        });
    } finally {
        recorder.stop();
    }
    const seen = recorder.responses.filter((response) => response.path.includes("/pagos"));
    assert.equal(seen.length, 6);
    assert.deepEqual(
        seen.map((response) => validator.validate(response).status),
        ["201", "409", "404", "200", "409", "404"],
    );
});
