import { test } from "node:test";
import assert from "node:assert/strict";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { INSTALLMENT_PURCHASES, withInstallmentWorld } from "./support/installment-http.js";
import { createContractValidator } from "./support/openapi-contract.js";
import { recordResponses } from "./support/response-recorder.js";

type Json = Record<string, unknown>;
const doc = buildOpenApiDocument() as unknown as {
    paths: Record<string, Record<string, Json>>;
    components: { schemas: Record<string, Json> };
    tags: { name: string }[];
};

const operations = OPENAPI_OPERATIONS.filter((operation) => operation.path.startsWith("/compras-plazos"));
const key = (operation: { method: string; path: string }): string =>
    `${operation.method.toUpperCase()} ${operation.path}`;
const codes = (method: string, path: string): string[] =>
    Object.keys(doc.paths[path][method].responses as Json)
        .filter((code) => code !== "default")
        .sort();

void test("R16, N83 R10: el documento declara las diez operaciones de /compras-plazos con seguridad Bearer y conserva la inglesa", () => {
    assert.deepEqual(operations.map(key).sort(), [
        "GET /compras-plazos",
        "GET /compras-plazos/resumen",
        "GET /compras-plazos/{id}",
        "POST /compras-plazos",
        "POST /compras-plazos/simular",
        "POST /compras-plazos/{id}/adelantar",
        "POST /compras-plazos/{id}/cancelar",
        "POST /compras-plazos/{id}/fecha-asiento/simular",
        "POST /compras-plazos/{id}/pagar",
        "PUT /compras-plazos/{id}/fecha-asiento",
    ]);
    assert.ok(doc.tags.some((tag) => tag.name === "Compras a meses"));
    for (const operation of operations) {
        assert.equal(operation.tag, "Compras a meses", key(operation));
        assert.equal(operation.public, false, key(operation));
        assert.deepEqual(doc.paths[operation.path][operation.method].security, [{ bearerAuth: [] }]);
    }
    assert.ok(doc.paths["/installment-purchases/{id}/cancel"].post);
    assert.ok(Object.keys(doc.paths).every((path) => path !== "/installment-purchases"));
});

void test("R16: en compras a plazos, los codigos documentados de cada operacion son los observables", () => {
    assert.deepEqual(codes("post", "/compras-plazos"), ["201", "400", "401", "403", "405", "409", "413", "415", "422"]);
    assert.deepEqual(codes("get", "/compras-plazos"), ["200", "400", "401", "404", "405"]);
    assert.deepEqual(codes("get", "/compras-plazos/resumen"), ["200", "400", "401", "405"]);
    assert.deepEqual(codes("get", "/compras-plazos/{id}"), ["200", "400", "401", "404", "405"]);
    const errors = ["400", "401", "403", "404", "405", "409", "413", "415"];
    assert.deepEqual(codes("post", "/compras-plazos/{id}/pagar"), errors);
    for (const action of ["adelantar", "cancelar", "fecha-asiento/simular"]) {
        assert.deepEqual(codes("post", `/compras-plazos/{id}/${action}`), ["200", ...errors]);
    }
    assert.deepEqual(codes("put", "/compras-plazos/{id}/fecha-asiento"), ["200", ...errors]);
    assert.deepEqual(codes("post", "/compras-plazos/simular"), [
        "200",
        "400",
        "401",
        "403",
        "405",
        "409",
        "413",
        "415",
        "422",
    ]);
});

void test("R16: los esquemas nuevos existen, los de entrada rechazan propiedades extra y el resultado combina compra y movimiento", () => {
    const { schemas } = doc.components;
    for (const name of [
        "InstallmentPurchase",
        "InstallmentPurchasePage",
        "CreateInstallmentPurchaseRequest",
        "AdvanceInstallmentsRequest",
        "InstallmentPaymentResult",
    ]) {
        assert.ok(schemas[name], name);
    }
    for (const name of [
        "CreateInstallmentPurchaseRequest",
        "AdvanceInstallmentsByCountRequest",
        "AdvanceInstallmentsByAmountRequest",
    ]) {
        assert.equal(schemas[name].additionalProperties, false, name);
    }
    assert.deepEqual((schemas.CreateInstallmentPurchaseRequest.required as string[]).sort(), [
        "accountId",
        "description",
        "monthlyPaymentInCents",
        "totalAmountInCents",
        "totalInstallments",
    ]);
    assert.deepEqual(schemas.AdvanceInstallmentsRequest.oneOf, [
        { $ref: "#/components/schemas/AdvanceInstallmentsByCountRequest" },
        { $ref: "#/components/schemas/AdvanceInstallmentsByAmountRequest" },
    ]);
    assert.deepEqual(schemas.AdvanceInstallmentsByCountRequest.required, ["count"]);
    assert.deepEqual(schemas.AdvanceInstallmentsByAmountRequest.required, ["amountInCents"]);
    assert.deepEqual(schemas.InstallmentPaymentResult.required, ["purchase", "movement"]);
    const total = (schemas.CreateInstallmentPurchaseRequest.properties as Record<string, Json>).totalInstallments;
    assert.deepEqual([total.minimum, total.maximum], [1, 120]);
    const count = (schemas.AdvanceInstallmentsByCountRequest.properties as Record<string, Json>).count;
    assert.deepEqual([count.minimum, count.maximum], [1, 120]);
    const amount = (schemas.AdvanceInstallmentsByAmountRequest.properties as Record<string, Json>).amountInCents;
    assert.deepEqual([amount.type, amount.minimum], ["integer", 1]);
});

void test("R14: advanceInstallments documenta ambas ramas, la regla de aplicacion, el 409 y el ejemplo 3000/10 con 2600", () => {
    const operation = doc.paths["/compras-plazos/{id}/adelantar"].post;
    assert.deepEqual(
        (operation.requestBody as { content: Record<string, { schema: Json }> }).content["application/json"].schema,
        { $ref: "#/components/schemas/AdvanceInstallmentsRequest" },
    );
    const description = String(operation.description);
    for (const fragment of [
        "amountInCents",
        "count",
        "floor((monto + abono) / mensualidad)",
        "409",
        "3000 a 10 meses",
        "2600",
    ]) {
        assert.ok(description.includes(fragment), fragment);
    }
    const { schemas } = doc.components;
    assert.deepEqual(schemas.AdvanceInstallmentsByCountRequest.example, { count: 2 });
    assert.deepEqual(schemas.AdvanceInstallmentsByAmountRequest.example, { amountInCents: 2600 });
    for (const field of ["partialPaidInCents", "nextChargeAmountInCents"]) {
        assert.ok((schemas.InstallmentPurchase.properties as Record<string, Json>)[field], field);
        assert.ok((schemas.PendingInstallment.properties as Record<string, Json>)[field], field);
    }
    assert.match(String(doc.paths["/compras-plazos/{id}/cancelar"].post.description), /abono parcial/);
});

void test("R16: payInstallment se publica obsoleta, sin exito y con el 409 que cumple el contrato", async () => {
    const operation = doc.paths["/compras-plazos/{id}/pagar"].post;
    assert.equal(operation.deprecated, true);
    const description = String(operation.description);
    for (const fragment of [
        "Ya no escribe nada",
        'details[0] = { field: "installmentPurchase", message: "the installment of the current cycle is already charged" }',
        "sin `details`",
        "404",
    ]) {
        assert.ok(description.includes(fragment), fragment);
    }
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withInstallmentWorld(async (world) => {
            const card = await world.card();
            const id = String((await world.purchase(card.id)).id);
            const again = await world.pay(world.ana, id, {});
            assert.equal(again.status, 409);
            assert.deepEqual((again.body.error as Json).details, [
                {
                    field: "installmentPurchase",
                    message: "the installment of the current cycle is already charged",
                },
            ]);
        });
    } finally {
        recorder.stop();
    }
    const statuses = recorder.responses.map((response) => validator.validate(response).status);
    assert.ok(statuses.includes("409"));
});

void test("R16: las respuestas reales de cada ruta cumplen el contrato", async () => {
    const validator = createContractValidator(buildOpenApiDocument());
    const recorder = recordResponses();
    try {
        await withInstallmentWorld(async (world, app) => {
            const card = await world.card();
            const id = String((await world.purchase(card.id)).id);
            await world.list(world.ana, card.id);
            await world.listAll(world.ana);
            await world.summary(world.ana);
            await world.get(world.ana, id);
            await app.call("POST", `${INSTALLMENT_PURCHASES}/simular`, world.ana, world.purchaseBody(card.id));
            const posting = `${INSTALLMENT_PURCHASES}/${id}/fecha-asiento`;
            await app.call("PUT", posting, world.ana, { postedDate: "2026-12-14" });
            await app.call("POST", `${posting}/simular`, world.ana, { postedDate: "2026-12-11" });
            await world.pay(world.ana, id, {});
            await world.advance(world.ana, id, { count: 2 });
            await world.advance(world.ana, id, { amountInCents: 1_500 });
            await world.cancel(world.ana, id, {});
            await app.call("POST", INSTALLMENT_PURCHASES, world.beto, {});
        });
    } finally {
        recorder.stop();
    }
    const ok = new Set<string>();
    for (const response of recorder.responses) {
        const result = validator.validate(response);
        if (result.status.startsWith("2")) ok.add(result.key);
    }
    assert.deepEqual(
        [...ok].filter((entry) => entry.includes("/compras-plazos")).sort(),
        operations
            .filter((operation) => !operation.retired)
            .map(key)
            .sort(),
    );
});
