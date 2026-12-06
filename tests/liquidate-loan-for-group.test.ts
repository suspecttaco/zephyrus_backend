import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { LoanStatus, UserRole } from "../src/domain/enums.js";
import { ForbiddenError, InvalidLoanError, LoanAlreadySettledError, NotFoundError } from "../src/domain/errors.js";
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

void test("R6: el prestamista liquida: PAID, saldo 0, settledBy, fila de abono por el remanente y saldo revertido", async () => {
    const { world, loan } = await withLoan();
    const done = await world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id });
    assert.equal(done.currentStatus, LoanStatus.PAID);
    assert.equal(done.remainingBalance.amountInCents, 0);
    assert.equal(done.settledBy, LENDER_ID);
    assert.ok(done.settledAt);

    assert.deepEqual(
        (await world.rows()).map(([, , amount]) => amount),
        [0],
    );
    assert.equal(await world.net(LENDER_ID), 0);
    assert.equal(await world.net(BORROWER_ID), 0);

    const payments = await world.repos.loanPaymentRepository.findByLoan(loan.id);
    assert.equal(payments.length, 1);
    assert.equal(payments[0].amount.amountInCents, 10000);
    assert.equal(payments[0].remainingAfter.amountInCents, 0);
    assert.equal(payments[0].paidBy, LENDER_ID);

    const stored = await world.repos.loanRepository.findById(loan.id);
    assert.equal(stored?.currentStatus, LoanStatus.PAID);
});

void test("R14: la liquidacion emite solo loan.liquidated con before y after", async () => {
    const { world, loan } = await withLoan();
    await world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id });
    const events = (await world.events()).map(({ event }) => event);
    assert.deepEqual(
        events.map((event) => event.type),
        [DomainEventType.LOAN_REGISTERED, DomainEventType.LOAN_LIQUIDATED],
    );
    const liquidated = events[1];
    const { before, after } = liquidated;
    assert.ok(before && after);
    assert.equal(before.status, "ACTIVE");
    assert.equal(before.remainingInCents, 10000);
    assert.equal(after.status, "PAID");
    assert.equal(after.remainingInCents, 0);
    const payments = await world.repos.loanPaymentRepository.findByLoan(loan.id);
    assert.deepEqual(liquidated.payload, { paymentId: payments[0].id, amountInCents: 10000 });
});

void test("R6: tras abonos parciales solo revierte el remanente y la suma de abonos iguala el monto", async () => {
    const { world, loan } = await withLoan();
    await world.pay.execute({ context: ctx(BORROWER_ID), loanId: loan.id, amountInCents: 3000 });
    await world.pay.execute({ context: ctx(BORROWER_ID), loanId: loan.id, amountInCents: 2500 });
    assert.equal(await world.net(LENDER_ID), 4500);
    await world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id });
    assert.equal(await world.net(LENDER_ID), 0);
    const payments = await world.repos.loanPaymentRepository.findByLoan(loan.id);
    assert.deepEqual(
        payments.map((payment) => payment.amount.amountInCents),
        [3000, 2500, 4500],
    );
    assert.equal(
        payments.reduce((sum, payment) => sum + payment.amount.amountInCents, 0),
        10000,
    );
});

void test("R7: la segunda liquidacion es LoanAlreadySettledError sin segundo delta ni evento", async () => {
    const { world, loan } = await withLoan();
    await world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id });
    const eventsBefore = (await world.events()).length;
    await assert.rejects(
        world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id }),
        LoanAlreadySettledError,
    );
    await assert.rejects(world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id }), InvalidLoanError);
    assert.equal(await world.net(LENDER_ID), 0);
    assert.equal((await world.events()).length, eventsBefore);
    assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 1);
});

void test("R8: el administrador del hogar y el global pueden liquidar; el prestatario, otro miembro, el lector y ajenos no", async () => {
    for (const actor of [ADMIN_ID, OUTSIDER_ID]) {
        const { world, loan } = await withLoan();
        const role = actor === OUTSIDER_ID ? UserRole.HOUSEHOLD_ADMIN : UserRole.MEMBER;
        const done = await world.liquidate.execute({ context: ctx(actor, role), loanId: loan.id });
        assert.equal(done.currentStatus, LoanStatus.PAID);
    }
    for (const actor of [BORROWER_ID, READER_ID, OUTSIDER_ID]) {
        const { world, loan } = await withLoan();
        await assert.rejects(world.liquidate.execute({ context: ctx(actor), loanId: loan.id }), ForbiddenError, actor);
        assert.equal(await world.net(LENDER_ID), 10000);
        assert.equal((await world.repos.loanRepository.findById(loan.id))?.currentStatus, LoanStatus.ACTIVE);
    }
});

void test("R8: un id inexistente o mal formado es 403 y para el administrador global 404", async () => {
    const { world } = await withLoan();
    for (const loanId of [randomUUID(), "no-es-uuid"]) {
        await assert.rejects(world.liquidate.execute({ context: ctx(LENDER_ID), loanId }), ForbiddenError);
        await assert.rejects(
            world.liquidate.execute({ context: ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), loanId }),
            NotFoundError,
        );
    }
});

void test("R7: el lock del hogar precede a los deltas y el prestamo se relee bajo bloqueo", async () => {
    const calls: string[] = [];
    let armed = false;
    let fired = false;
    const world = await loanWorld({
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
        loans: (inner) =>
            around(inner, {
                findById: async (target, id) => {
                    const stale = await target.findById(id);
                    if (armed && !fired) {
                        // Otro actor liquida entre la primera lectura y el bloqueo del hogar.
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
    calls.length = 0;
    armed = true;
    await assert.rejects(
        world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id }),
        LoanAlreadySettledError,
    );
    assert.ok(fired);
    assert.deepEqual(calls, ["lock"]);
    assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 0);
});

void test("R6: si falla el guardado del prestamo, del abono, el delta o el evento se revierte todo", async () => {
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
        await assert.rejects(world.liquidate.execute({ context: ctx(LENDER_ID), loanId: loan.id }), injected, stage);
        failAt = null;
        assert.deepEqual(await world.rows(), rowsBefore, stage);
        assert.equal((await world.repos.loanRepository.findById(loan.id))?.currentStatus, LoanStatus.ACTIVE, stage);
        assert.equal((await world.repos.loanPaymentRepository.findByLoan(loan.id)).length, 0, stage);
        assert.equal((await world.events()).length, eventsBefore, stage);
    }
});
