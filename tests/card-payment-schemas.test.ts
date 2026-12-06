import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
    cardPaymentListQuerySchema,
    createCardPaymentSchema,
} from "../src/presentation/schemas/card-payment-schemas.js";

const sourceAccountId = randomUUID();

void test("R2: el cuerpo exige origen UUID y monto entero positivo y rechaza claves desconocidas", () => {
    const ok = createCardPaymentSchema.safeParse({ sourceAccountId: sourceAccountId.toUpperCase(), amountInCents: 5 });
    assert.ok(ok.success);
    assert.equal(ok.data.sourceAccountId, sourceAccountId);
    for (const body of [
        {},
        { sourceAccountId },
        { amountInCents: 5 },
        { sourceAccountId: "x", amountInCents: 5 },
        { sourceAccountId, amountInCents: 0 },
        { sourceAccountId, amountInCents: -1 },
        { sourceAccountId, amountInCents: 1.5 },
        { sourceAccountId, amountInCents: "5" },
        { sourceAccountId, amountInCents: Number.MAX_SAFE_INTEGER + 1 },
        { sourceAccountId, amountInCents: 5, description: "" },
        { sourceAccountId, amountInCents: 5, description: "x".repeat(1001) },
        { sourceAccountId, amountInCents: 5, date: "ayer" },
        { sourceAccountId, amountInCents: 5, date: "2026-12-01" },
        { sourceAccountId, amountInCents: 5, destinationAccountId: sourceAccountId },
    ]) {
        assert.equal(createCardPaymentSchema.safeParse(body).success, false, JSON.stringify(body));
    }
    const full = createCardPaymentSchema.safeParse({
        sourceAccountId,
        amountInCents: Number.MAX_SAFE_INTEGER,
        description: "  Pago  ",
        date: "2026-12-01T10:00:00-07:00",
    });
    assert.ok(full.success);
    assert.equal(full.data.description, "Pago");
    assert.equal(full.data.date?.toISOString(), "2026-12-01T17:00:00.000Z");
});

void test("R7: la consulta aplica valores por defecto, valida rango y rechaza campos de movimientos", () => {
    const defaults = cardPaymentListQuerySchema.parse({});
    assert.deepEqual([defaults.page, defaults.limit, defaults.sortBy, defaults.order], [1, 20, "date", "desc"]);
    assert.equal(cardPaymentListQuerySchema.safeParse({ limit: "101" }).success, false);
    assert.equal(cardPaymentListQuerySchema.safeParse({ sortBy: "description" }).success, false);
    assert.equal(cardPaymentListQuerySchema.safeParse({ type: "TRANSFER" }).success, false);
    assert.equal(cardPaymentListQuerySchema.safeParse({ category: "OTHER" }).success, false);
    assert.equal(
        cardPaymentListQuerySchema.safeParse({ from: "2026-12-02T00:00:00Z", to: "2026-12-01T00:00:00Z" }).success,
        false,
    );
    assert.ok(cardPaymentListQuerySchema.safeParse({ sortBy: "amountInCents", order: "asc" }).success);
});
