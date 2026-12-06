import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HouseholdDebt } from "../src/domain/entities/household-debt.js";
import { DisputeResolution, HouseholdDebtStatus } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    DisputeAlreadyResolvedError,
    DomainValidationError,
    HouseholdDebtPaymentExceedsBalanceError,
    InvalidHouseholdDebtTransitionError,
} from "../src/domain/errors.js";
import { expenseDebtCapacity } from "../src/domain/expense-debt-capacity.js";
import { HOUSEHOLD_DEBT_TRANSITIONS, canTransition } from "../src/domain/household-debt-state-machine.js";

const T0 = new Date("2026-12-01T10:00:00Z");
const T1 = new Date("2026-12-02T10:00:00Z");
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

function debt(amountInCents = 10_000): HouseholdDebt {
    return HouseholdDebt.create({
        id: "d1",
        groupId: "g1",
        expenseId: "e1",
        creditorUserId: U1,
        debtorUserId: U2,
        createdBy: U1,
        concept: "  Super  ",
        amountInCents,
        now: T0,
    });
}

void describe("HouseholdDebt (R1, R8)", () => {
    void it("R1: se crea ACTIVE con saldo igual al monto y concepto recortado", () => {
        const created = debt();
        assert.equal(created.status, HouseholdDebtStatus.ACTIVE);
        assert.equal(created.remainingInCents, 10_000);
        assert.equal(created.concept, "Super");
        assert.equal(created.notes, null);
    });

    void it("R1: rechaza acreedor igual al deudor y montos no enteros o no positivos", () => {
        const base = { id: "d", groupId: "g", expenseId: "e", createdBy: U1, concept: "x" };
        assert.throws(
            () =>
                HouseholdDebt.create({ ...base, creditorUserId: U1, debtorUserId: U1.toUpperCase(), amountInCents: 5 }),
            DomainValidationError,
        );
        for (const amountInCents of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2]) {
            assert.throws(
                () => HouseholdDebt.create({ ...base, creditorUserId: U1, debtorUserId: U2, amountInCents }),
                DomainValidationError,
            );
        }
    });

    void it("R8: un cobro parcial reduce el saldo y el total liquida la deuda", () => {
        const partial = debt().applyCollection(4_000, T1);
        assert.equal(partial.remainingInCents, 6_000);
        assert.equal(partial.status, HouseholdDebtStatus.ACTIVE);
        const settled = partial.applyCollection(6_000, T1);
        assert.equal(settled.status, HouseholdDebtStatus.SETTLED);
        assert.equal(settled.settledAt?.toISOString(), T1.toISOString());
        assert.equal(settled.remainingInCents, 0);
    });

    void it("R8: un cobro mayor al saldo o sobre una deuda no ACTIVE falla", () => {
        assert.throws(() => debt().applyCollection(10_001, T1), HouseholdDebtPaymentExceedsBalanceError);
        assert.throws(() => debt().dispute("no es mia", T1).applyCollection(1, T1), BusinessConflictError);
    });

    void it("R10: disputar guarda el motivo; retirar o conservar vuelve a ACTIVE", () => {
        const disputed = debt().dispute("  monto erroneo ", T1);
        assert.equal(disputed.status, HouseholdDebtStatus.DISPUTED);
        assert.equal(disputed.disputeReason, "monto erroneo");
        assert.equal(disputed.disputeResolution, DisputeResolution.OPEN);
        assert.equal(disputed.withdrawDispute(T1).disputeResolution, DisputeResolution.WITHDRAWN);
        const kept = disputed.resolveDispute("KEEP", T1);
        assert.equal(kept.status, HouseholdDebtStatus.ACTIVE);
        assert.equal(kept.disputeResolution, DisputeResolution.KEPT);
    });

    void it("R10: tras KEEP no se puede disputar de nuevo; tras retirar si", () => {
        const kept = debt().dispute("a", T1).resolveDispute("KEEP", T1);
        assert.throws(() => kept.dispute("b", T1), DisputeAlreadyResolvedError);
        assert.equal(debt().dispute("a", T1).withdrawDispute(T1).dispute("b", T1).status, HouseholdDebtStatus.DISPUTED);
    });

    void it("R10: el motivo vacio o de mas de 500 caracteres es invalido", () => {
        assert.throws(() => debt().dispute("   ", T1), DomainValidationError);
        assert.throws(() => debt().dispute("x".repeat(501), T1), DomainValidationError);
    });

    void it("R10: resolver sin disputa abierta es una transicion invalida", () => {
        assert.throws(() => debt().resolveDispute("KEEP", T1), InvalidHouseholdDebtTransitionError);
    });

    void it("R11: anular limpia la disputa; con cobros previos no se puede anular", () => {
        const cancelled = debt().dispute("a", T1).resolveDispute("CANCEL", T1);
        assert.equal(cancelled.status, HouseholdDebtStatus.CANCELLED);
        assert.equal(cancelled.disputeReason, null);
        assert.equal(cancelled.cancelledAt?.toISOString(), T1.toISOString());
        assert.throws(() => debt().applyCollection(1, T1).cancel(T1), BusinessConflictError);
    });

    void it("R9: SETTLED y CANCELLED son terminales", () => {
        const settled = debt(100).applyCollection(100, T1);
        assert.throws(() => settled.cancel(T1), InvalidHouseholdDebtTransitionError);
        assert.throws(() => settled.dispute("a", T1), InvalidHouseholdDebtTransitionError);
        assert.throws(() => debt().cancel(T1).cancel(T1), InvalidHouseholdDebtTransitionError);
    });

    void it("restore rechaza estado incoherente con lo cobrado o con la disputa", () => {
        const props = debt().toProps();
        assert.throws(() => HouseholdDebt.restore({ ...props, status: HouseholdDebtStatus.SETTLED }));
        assert.throws(() => HouseholdDebt.restore({ ...props, collectedInCents: 10_001 }));
        assert.throws(() => HouseholdDebt.restore({ ...props, status: HouseholdDebtStatus.DISPUTED }));
        assert.deepEqual(HouseholdDebt.restore(props).toProps(), props);
    });
});

void describe("maquina de estados de deuda del hogar (R9)", () => {
    void it("solo permite las transiciones declaradas, por actor", () => {
        const S = HouseholdDebtStatus;
        assert.equal(canTransition(S.ACTIVE, S.DISPUTED, "debtor"), true);
        assert.equal(canTransition(S.ACTIVE, S.DISPUTED, "creditor"), false);
        assert.equal(canTransition(S.ACTIVE, S.CANCELLED, "creditor"), true);
        assert.equal(canTransition(S.ACTIVE, S.CANCELLED, "debtor"), false);
        assert.equal(canTransition(S.ACTIVE, S.SETTLED, "system"), true);
        assert.equal(canTransition(S.ACTIVE, S.SETTLED, "creditor"), false);
        assert.equal(canTransition(S.DISPUTED, S.ACTIVE, "debtor"), true);
        assert.equal(canTransition(S.DISPUTED, S.ACTIVE, "creditor"), true);
        assert.equal(canTransition(S.DISPUTED, S.CANCELLED, "creditor"), true);
        assert.equal(canTransition(S.DISPUTED, S.SETTLED, "system"), false);
        for (const from of [S.SETTLED, S.CANCELLED]) {
            for (const to of Object.values(S)) {
                for (const actor of ["debtor", "creditor", "system"] as const) {
                    assert.equal(canTransition(from, to, actor), false);
                }
            }
        }
        assert.equal(Object.keys(HOUSEHOLD_DEBT_TRANSITIONS).length, 4);
    });
});

void describe("capacidad de deuda de un gasto (R4)", () => {
    const base = { amountInCents: 10_000, paidBy: U1, openDebtsInCents: 0 };

    void it("sin participaciones ni deudas la capacidad es el monto completo", () => {
        assert.equal(expenseDebtCapacity({ ...base, participations: [] }), 10_000);
    });

    void it("las participaciones ajenas y las deudas abiertas consumen capacidad", () => {
        assert.equal(
            expenseDebtCapacity({
                ...base,
                participations: [{ userId: U2, amountInCents: 3_000 }],
                openDebtsInCents: 2_000,
            }),
            5_000,
        );
    });

    void it("la participacion del pagador no consume capacidad, sin importar mayusculas", () => {
        assert.equal(
            expenseDebtCapacity({ ...base, participations: [{ userId: U1.toUpperCase(), amountInCents: 10_000 }] }),
            10_000,
        );
    });

    void it("puede ser negativa cuando el gasto quedo sobrecomprometido", () => {
        assert.equal(
            expenseDebtCapacity({
                ...base,
                participations: [{ userId: U2, amountInCents: 9_000 }],
                openDebtsInCents: 2_000,
            }),
            -1_000,
        );
    });
});
