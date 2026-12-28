import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { LoanStatus, UserRole } from "../src/domain/enums.js";
import {
    ForbiddenError,
    InvalidLoanError,
    LoanAlreadySettledError,
    LoanPaymentExceedsBalanceError,
} from "../src/domain/errors.js";
import {
    ADMIN_ID,
    BORROWER_ID,
    LENDER_ID,
    OUTSIDER_ID,
    READER_ID,
    around,
    ctx,
    loanWorld,
} from "./support/loan-world.js";

async function withLoan(wraps: Parameters<typeof loanWorld>[0] = {}) {
    const world = await loanWorld(wraps);
    const loan = await world.create(ctx(LENDER_ID), { amountInCents: 10000 });
    return { world, loan };
}

const payAs = (world: Awaited<ReturnType<typeof loanWorld>>, actor: string, loanId: string, amountInCents: number) =>
    world.pay.execute({ context: ctx(actor), loanId, amountInCents });

void test("R21, R24: un abono parcial deja ACTIVE, reduce saldo y delta y emite loan.payment_registered al final", async () => {
    const calls: string[] = [];
    const { world, loan } = await withLoan({
        loans: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    calls.push("loan.save");
                    return target.save(saved);
                },
            }),
        payments: (inner) =>
            around(inner, {
                save: (target, payment) => {
                    calls.push("payment.save");
                    return target.save(payment);
                },
            }),
        balances: (inner) =>
            around(inner, {
                lockGroup: (target, groupId) => {
                    calls.push("lock");
                    return target.lockGroup(groupId);
                },
                applyDeltas: (target, groupId, deltas) => {
                    calls.push("applyDeltas");
                    return target.applyDeltas(groupId, deltas);
                },
            }),
        events: (inner) =>
            around(inner, {
                append: (target, event) => {
                    calls.push("event");
                    return target.append(event);
                },
            }),
    });
    calls.length = 0;
    const { payment, loan: after } = await payAs(world, BORROWER_ID, loan.id, 4000);
    assert.deepEqual(calls, ["lock", "loan.save", "payment.save", "applyDeltas", "event"]);
    assert.equal(after.currentStatus, LoanStatus.ACTIVE);
    assert.equal(after.remainingBalance.amountInCents, 6000);
    assert.equal(payment.amount.amountInCents, 4000);
    assert.equal(payment.remainingAfter.amountInCents, 6000);
    assert.equal(payment.paidBy, BORROWER_ID);
    assert.equal(await world.net(LENDER_ID), 6000);

    const events = (await world.events()).map(({ event }) => event);
    const last = events[events.length - 1];
    assert.equal(last.type, DomainEventType.LOAN_PAYMENT_REGISTERED);
    assert.deepEqual(last.payload, { paymentId: payment.id, amountInCents: 4000, remainingInCents: 6000 });
    assert.equal(last.before?.remainingInCents, 10000);
    assert.equal(last.after?.remainingInCents, 6000);
});

void test("R21: abonar el saldo completo por la ruta de abonos pasa a PAID y atribuye al abonador", async () => {
    const { world, loan } = await withLoan();
    const { loan: after } = await payAs(world, BORROWER_ID, loan.id, 10000);
    assert.equal(after.currentStatus, LoanStatus.PAID);
    assert.equal(after.remainingBalance.amountInCents, 0);
    assert.equal(after.settledBy, BORROWER_ID);
    assert.ok(after.settledAt);
    assert.equal(await world.net(LENDER_ID), 0);
});

void test("R22: un centavo de exceso y un abono sobre PAID dan 409 sin escribir nada", async () => {
    const { world, loan } = await withLoan();
    const eventsBefore = (await world.events()).length;
    await assert.rejects(payAs(world, BORROWER_ID, loan.id, 10001), LoanPaymentExceedsBalanceError);
    assert.equal(await world.net(LENDER_ID), 10000);
    assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 0);
    assert.equal((await world.events()).length, eventsBefore);

    await payAs(world, BORROWER_ID, loan.id, 10000);
    await assert.rejects(payAs(world, BORROWER_ID, loan.id, 1), LoanAlreadySettledError);
    assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 1);
});

void test("R22: sobre un prestamo liquidado por liquidar tambien es LoanAlreadySettledError", async () => {
    const { world, loan } = await withLoan();
    await world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id });
    await assert.rejects(payAs(world, BORROWER_ID, loan.id, 1), LoanAlreadySettledError);
});

void test("R22: un monto cero o negativo es InvalidLoanError sin escrituras", async () => {
    const { world, loan } = await withLoan();
    for (const amount of [0, -5]) await assert.rejects(payAs(world, BORROWER_ID, loan.id, amount), InvalidLoanError);
    assert.equal(await world.net(LENDER_ID), 10000);
});

void test("R23: abonan el prestatario, el administrador del hogar; no el prestamista, el lector ni ajenos, incluido el del sistema", async () => {
    for (const [actor, role] of [
        [BORROWER_ID, UserRole.MEMBER],
        [ADMIN_ID, UserRole.MEMBER],
    ] as const) {
        const { world, loan } = await withLoan();
        const { loan: after } = await world.pay.execute({
            context: ctx(actor, role),
            loanId: loan.id,
            amountInCents: 100,
        });
        assert.equal(after.remainingBalance.amountInCents, 9900);
    }
    for (const actor of [LENDER_ID, READER_ID, OUTSIDER_ID]) {
        const { world, loan } = await withLoan();
        await assert.rejects(
            world.pay.execute({ context: ctx(actor, UserRole.SYSTEM_ADMIN), loanId: loan.id, amountInCents: 100 }),
            ForbiddenError,
            actor,
        );
        assert.equal(await world.net(LENDER_ID), 10000);
    }
});

void test("R23: un id inexistente o mal formado es 403, también para el administrador del sistema", async () => {
    const { world } = await withLoan();
    for (const loanId of [randomUUID(), "no-es-uuid"]) {
        await assert.rejects(payAs(world, BORROWER_ID, loanId, 1), ForbiddenError);
        await assert.rejects(
            world.pay.execute({ context: ctx(OUTSIDER_ID, UserRole.SYSTEM_ADMIN), loanId, amountInCents: 1 }),
            ForbiddenError,
        );
    }
});

void test("R25: el prestamo se relee bajo el bloqueo del hogar y un abono concurrente ya reducido se respeta", async () => {
    let armed = false;
    let fired = false;
    const world = await loanWorld({
        loans: (inner) =>
            around(inner, {
                findById: async (target, id) => {
                    const stale = await target.findById(id);
                    if (armed && !fired) {
                        fired = true;
                        const other = await target.findById(id);
                        other?.settle({ userId: LENDER_ID, at: new Date() });
                        if (other) await target.save(other);
                    }
                    return stale;
                },
            }),
    });
    const loan = await world.create(ctx(LENDER_ID));
    armed = true;
    await assert.rejects(payAs(world, BORROWER_ID, loan.id, 100), LoanAlreadySettledError);
    assert.ok(fired);
    assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 0);
});

void test("R25: dos abonos que juntos exceden: el primero aplica y el segundo es 409 por exceso", async () => {
    const { world, loan } = await withLoan();
    await payAs(world, BORROWER_ID, loan.id, 7000);
    await assert.rejects(payAs(world, BORROWER_ID, loan.id, 4000), LoanPaymentExceedsBalanceError);
    await payAs(world, BORROWER_ID, loan.id, 3000);
    assert.equal(await world.net(LENDER_ID), 0);
});

void test("R24: si falla el guardado del prestamo, del abono, el delta o el evento se revierte todo", async () => {
    const injected = new Error("falla inyectada");
    let failAt: string | null = null;
    const fail = (stage: string) => (failAt === stage ? Promise.reject(injected) : undefined);
    const world = await loanWorld({
        loans: (inner) => around(inner, { save: (target, loan) => fail("loans.save") ?? target.save(loan) }),
        payments: (inner) =>
            around(inner, { save: (target, payment) => fail("payments.save") ?? target.save(payment) }),
        balances: (inner) =>
            around(inner, {
                applyDeltas: (target, groupId, deltas) =>
                    fail("balances.applyDeltas") ?? target.applyDeltas(groupId, deltas),
            }),
        events: (inner) => around(inner, { append: (target, event) => fail("events.append") ?? target.append(event) }),
    });
    const loan = await world.create(ctx(LENDER_ID));
    const eventsBefore = (await world.events()).length;
    const rowsBefore = await world.rows();
    for (const stage of ["loans.save", "payments.save", "balances.applyDeltas", "events.append"]) {
        failAt = stage;
        await assert.rejects(payAs(world, BORROWER_ID, loan.id, 2500), injected, stage);
        failAt = null;
        assert.deepEqual(await world.rows(), rowsBefore, stage);
        const stored = await world.repos.loanRepository.findById(loan.id);
        assert.equal(stored?.remainingBalance.amountInCents, 10000, stage);
        assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 0, stage);
        assert.equal((await world.events()).length, eventsBefore, stage);
    }
});
