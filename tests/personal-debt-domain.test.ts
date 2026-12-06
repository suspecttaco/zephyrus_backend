import { test } from "node:test";
import assert from "node:assert/strict";
import { DebtCollection } from "../src/domain/entities/debt-collection.js";
import { PersonalDebt, splitInstallments } from "../src/domain/entities/personal-debt.js";
import { PersonalDebtCancelReason, PersonalDebtOrigin, PersonalDebtStatus } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    CashLoanAccountTypeError,
    CollectionAccountRequiredError,
    FieldValidationError,
    PersonalDebtPaymentExceedsBalanceError,
    UnprocessableEntityError,
} from "../src/domain/errors.js";
import { DEBT_TRANSITIONS, assertTransition, canTransition } from "../src/domain/personal-debt-state-machine.js";
import { errorToResponse } from "../src/presentation/http.js";

const NOW = new Date("2026-12-04T12:00:00Z");
const ID = "11111111-1111-4111-8111-111111111111";

const movementDebt = (amountInCents = 300) =>
    PersonalDebt.create({
        id: ID,
        creditorUserId: ID,
        contactId: ID,
        concept: "  Cena  ",
        amountInCents,
        origin: PersonalDebtOrigin.MOVEMENT,
        movementId: ID,
        creditorAccountId: ID,
        date: NOW,
        now: NOW,
    });

const purchaseDebt = (amountInCents: number, installmentCount: number, charged = 0, advanced = 0) =>
    PersonalDebt.create({
        id: ID,
        creditorUserId: ID,
        contactId: ID,
        concept: "Laptop",
        amountInCents,
        origin: PersonalDebtOrigin.INSTALLMENT_PURCHASE,
        purchaseId: ID,
        creditorAccountId: ID,
        date: NOW,
        installmentCount,
        chargedInstallments: charged,
        advancedInstallments: advanced,
        now: NOW,
    });

void test("R12: la tabla de transiciones permite solo ACTIVE -> SETTLED y ACTIVE -> CANCELLED, celda por celda", () => {
    const expected: Record<string, string[]> = { ACTIVE: ["SETTLED", "CANCELLED"], SETTLED: [], CANCELLED: [] };
    for (const from of Object.values(PersonalDebtStatus)) {
        for (const to of Object.values(PersonalDebtStatus)) {
            const allowed = expected[from].includes(to);
            assert.equal(canTransition(from, to), allowed, `${from} -> ${to}`);
            if (allowed) {
                assert.doesNotThrow(() => {
                    assertTransition(from, to);
                });
            } else {
                assert.throws(() => {
                    assertTransition(from, to);
                }, BusinessConflictError);
            }
        }
    }
    assert.deepEqual(Object.keys(DEBT_TRANSITIONS).sort(), ["ACTIVE", "CANCELLED", "SETTLED"]);
});

void test("R12/R9: un cobro parcial conserva ACTIVE, el total liquida con settledAt y el exceso por 1 centavo se rechaza", () => {
    const debt = movementDebt();
    assert.equal(debt.concept, "Cena");
    const partial = debt.applyCollection(100, NOW);
    assert.equal(partial.status, PersonalDebtStatus.ACTIVE);
    assert.equal(partial.remainingInCents, 200);
    assert.equal(partial.settledAt, null);
    assert.throws(() => partial.applyCollection(201, NOW), PersonalDebtPaymentExceedsBalanceError);
    const settled = partial.applyCollection(200, NOW);
    assert.equal(settled.status, PersonalDebtStatus.SETTLED);
    assert.deepEqual(settled.settledAt, NOW);
    assert.throws(() => settled.applyCollection(1, NOW), BusinessConflictError);
    assert.throws(() => debt.applyCollection(0, NOW));
});

void test("R11: anular una deuda ACTIVE guarda el motivo; una terminal no se anula", () => {
    const cancelled = movementDebt().cancel(PersonalDebtCancelReason.CREDITOR, NOW);
    assert.equal(cancelled.status, PersonalDebtStatus.CANCELLED);
    assert.equal(cancelled.cancelReason, PersonalDebtCancelReason.CREDITOR);
    assert.equal(cancelled.collectedBeforeCancelInCents, null);
    assert.throws(() => cancelled.cancel(PersonalDebtCancelReason.CREDITOR, NOW), BusinessConflictError);
    const settled = movementDebt().applyCollection(300, NOW);
    assert.throws(() => settled.cancel(PersonalDebtCancelReason.CREDITOR, NOW), BusinessConflictError);
});

void test("R23: el origen exige el vinculo exclusivo y la restauracion valida el estado", () => {
    assert.throws(() =>
        PersonalDebt.create({
            id: ID,
            creditorUserId: ID,
            contactId: ID,
            concept: "x",
            amountInCents: 1,
            origin: PersonalDebtOrigin.MOVEMENT,
            purchaseId: ID,
            creditorAccountId: ID,
            date: NOW,
        }),
    );
    assert.throws(() => purchaseDebt(100, 0));
    assert.throws(() => purchaseDebt(100, 121));
    assert.throws(() => purchaseDebt(100, 10, 6, 5));
    assert.throws(() => movementDebt(0));
    assert.throws(() => PersonalDebt.restore({ ...movementDebt().toProps(), status: PersonalDebtStatus.SETTLED }));
    assert.throws(() => PersonalDebt.restore({ ...movementDebt().toProps(), collectedInCents: 301 }));
});

void test("R4: reparto de cuotas exacto: 1000 en 10 son 100; 1000 en 3 son 334, 333, 333; barrido de s y n con suma exacta", () => {
    assert.deepEqual(splitInstallments(1_000, 10), Array<number>(10).fill(100));
    assert.deepEqual(splitInstallments(1_000, 3), [334, 333, 333]);
    for (let count = 1; count <= 24; count += 1) {
        for (let total = 1; total <= 400; total += 7) {
            const parts = splitInstallments(total, count);
            assert.equal(
                parts.reduce((sum, part) => sum + part, 0),
                total,
            );
            assert.ok(Math.max(...parts) - Math.min(...parts) <= 1);
            assert.deepEqual(
                parts,
                [...parts].sort((a, b) => b - a),
            );
        }
    }
});

void test("R18: escenario 3000/10 con parte 1000: cargo de 2, adelanto de 3, cobro de 250 y cancelacion", () => {
    let debt = purchaseDebt(1_000, 10);
    assert.equal(debt.dueNowInCents, 0);
    debt = debt.syncInstallments(2, 0, NOW);
    assert.equal(debt.dueNowInCents, 200);
    debt = debt.syncInstallments(2, 3, NOW);
    assert.equal(debt.dueNowInCents, 500);
    assert.deepEqual(
        debt
            .installmentPlan()
            .filter((item) => item.due)
            .map((item) => item.number),
        [1, 2, 8, 9, 10],
    );
    debt = debt.applyCollection(250, NOW);
    assert.deepEqual(
        debt
            .installmentPlan()
            .slice(0, 3)
            .map((item) => item.collectedInCents),
        [100, 100, 50],
    );
    assert.equal(debt.remainingInCents, 750);
    assert.equal(debt.dueNowInCents, 250);
    const cancelled = debt.cancel(PersonalDebtCancelReason.PURCHASE_CANCELLED, NOW);
    assert.equal(cancelled.collectedBeforeCancelInCents, 250);
    assert.equal(cancelled.dueNowInCents, 0);
});

void test("R18: la sincronizacion asigna, no suma: repetirla devuelve la misma instancia y una deuda no MSI no cambia", () => {
    const debt = purchaseDebt(1_000, 10).syncInstallments(2, 1, NOW);
    assert.equal(debt.syncInstallments(2, 1, NOW), debt);
    assert.equal(movementDebt().syncInstallments(5, 5, NOW).chargedInstallments, null);
    assert.throws(() => debt.syncInstallments(8, 3, NOW));
});

void test("R9: DebtCollection valida monto y nota", () => {
    const base = { id: ID, debtId: ID, accountId: ID, now: NOW };
    assert.equal(DebtCollection.create({ ...base, amountInCents: 5, note: "   " }).note, null);
    assert.equal(DebtCollection.create({ ...base, amountInCents: 5, note: " hola " }).note, "hola");
    assert.throws(() => DebtCollection.create({ ...base, amountInCents: 0 }));
    assert.throws(() => DebtCollection.create({ ...base, amountInCents: 1, note: "x".repeat(501) }));
});

void test("R22: errores de deudas: 422 sin cuenta de cobro o prestamo con tarjeta, 409 por exceso, 400 con details por campo", () => {
    assert.equal(errorToResponse(new CollectionAccountRequiredError("x")).status, 422);
    assert.equal(errorToResponse(new CashLoanAccountTypeError("x")).status, 422);
    assert.ok(new CashLoanAccountTypeError("x") instanceof UnprocessableEntityError);
    const exceeded = errorToResponse(new PersonalDebtPaymentExceedsBalanceError("x"));
    assert.equal(exceeded.status, 409);
    assert.equal(exceeded.body.error.code, "conflict");
    const ambiguous = errorToResponse(new FieldValidationError("accountId", "falta"));
    assert.equal(ambiguous.status, 400);
    assert.deepEqual(ambiguous.body.error.details, [{ field: "accountId", message: "falta" }]);
});
