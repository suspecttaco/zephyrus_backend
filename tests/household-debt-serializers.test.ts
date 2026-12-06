import { test } from "node:test";
import assert from "node:assert/strict";
import { HouseholdDebt } from "../src/domain/entities/household-debt.js";
import { HouseholdDebtCollection } from "../src/domain/entities/household-debt-collection.js";
import { serializeHouseholdDebt, serializeHouseholdDebtCollection } from "../src/presentation/serializers.js";

const ID = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const at = new Date("2026-12-01T10:00:00.000Z");

const debt = (): HouseholdDebt =>
    HouseholdDebt.create({
        id: ID(1),
        groupId: ID(2),
        expenseId: ID(3),
        creditorUserId: ID(4),
        debtorUserId: ID(5),
        createdBy: ID(4),
        concept: "Cena",
        notes: "nota",
        amountInCents: 3_000,
        idempotencyKey: "clave-secreta-1",
        fingerprint: "huella-interna",
        now: at,
    });

void test("R5: la deuda serializada expone el rol y las fechas ISO, sin clave de idempotencia ni huella", () => {
    const dto = serializeHouseholdDebt({ debt: debt(), role: "creditor" });
    assert.deepEqual(
        [dto.role, dto.status, dto.remainingInCents, dto.dispute, dto.settledAt, dto.cancelledAt, dto.createdAt],
        ["creditor", "ACTIVE", 3_000, null, null, null, at.toISOString()],
    );
    assert.doesNotMatch(JSON.stringify(dto), /clave-secreta|huella-interna|createdBy|fingerprint/);
});

void test("R5: la disputa abierta se serializa con motivo, apertura y resolucion", () => {
    const disputed = debt().dispute("No fui yo", new Date("2026-12-02T10:00:00.000Z"));
    const dto = serializeHouseholdDebt({ debt: disputed, role: "debtor" });
    assert.deepEqual(dto.dispute, { reason: "No fui yo", openedAt: "2026-12-02T10:00:00.000Z", resolution: "OPEN" });
    assert.equal(dto.status, "DISPUTED");
});

void test("R5: el cobro serializado lleva monto, saldo posterior y autor, nunca la huella", () => {
    const collection = HouseholdDebtCollection.create({
        id: ID(9),
        debtId: ID(1),
        groupId: ID(2),
        amountInCents: 100,
        remainingAfterInCents: 2_900,
        collectedBy: ID(4),
        idempotencyKey: "clave-cobro-1",
        fingerprint: "huella-cobro",
        now: at,
    });
    const dto = serializeHouseholdDebtCollection(collection);
    assert.deepEqual(dto, {
        id: ID(9),
        debtId: ID(1),
        amountInCents: 100,
        remainingAfterInCents: 2_900,
        collectedBy: ID(4),
        createdAt: at.toISOString(),
    });
});
