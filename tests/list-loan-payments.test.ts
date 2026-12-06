import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError } from "../src/domain/errors.js";
import { ADMIN_ID, BORROWER_ID, LENDER_ID, OUTSIDER_ID, READER_ID, ctx, loanWorld } from "./support/loan-world.js";

const PAGE = { page: 1, limit: 50 } as const;

async function withPayments(amounts: readonly number[]) {
    const world = await loanWorld();
    const loan = await world.create(ctx(LENDER_ID), { amountInCents: 100000 });
    const ids: string[] = [];
    for (const amountInCents of amounts) {
        const { payment } = await world.pay.execute({ context: ctx(BORROWER_ID), loanId: loan.id, amountInCents });
        ids.push(payment.id);
    }
    return { world, loan, ids };
}

void test("R26: lista los abonos del prestamo, mas recientes primero y con paginacion estable", async () => {
    const { world, loan, ids } = await withPayments([300, 100, 300, 200]);
    const page = await world.listPayments.execute({ context: ctx(ADMIN_ID), loanId: loan.id, query: PAGE });
    assert.equal(page.total, 4);
    assert.deepEqual(
        page.items.map((payment) => payment.id),
        [...ids].reverse(),
    );
    const byAmount = await world.listPayments.execute({
        context: ctx(ADMIN_ID),
        loanId: loan.id,
        query: { page: 1, limit: 2, sortBy: "amountInCents", order: "desc" },
    });
    assert.deepEqual(
        byAmount.items.map((payment) => payment.id),
        [ids[2], ids[0]],
    );
    const second = await world.listPayments.execute({
        context: ctx(ADMIN_ID),
        loanId: loan.id,
        query: { page: 2, limit: 3, sortBy: "createdAt", order: "asc" },
    });
    assert.equal(second.total, 4);
    assert.deepEqual(
        second.items.map((payment) => payment.id),
        [ids[3]],
    );
});

void test("R26: cualquier miembro del hogar y el administrador global leen; el lector tambien", async () => {
    const { world, loan } = await withPayments([100]);
    for (const actor of [ADMIN_ID, LENDER_ID, BORROWER_ID, READER_ID]) {
        const page = await world.listPayments.execute({ context: ctx(actor), loanId: loan.id, query: PAGE });
        assert.equal(page.total, 1, actor);
    }
    const global = ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN);
    assert.equal((await world.listPayments.execute({ context: global, loanId: loan.id, query: PAGE })).total, 1);
});

void test("R26: los abonos de un prestamo no aparecen en otro", async () => {
    const { world, loan } = await withPayments([100, 200]);
    const other = await world.create(ctx(LENDER_ID));
    const { payment } = await world.pay.execute({ context: ctx(BORROWER_ID), loanId: other.id, amountInCents: 50 });
    const page = await world.listPayments.execute({ context: ctx(ADMIN_ID), loanId: other.id, query: PAGE });
    assert.deepEqual(
        page.items.map((item) => item.id),
        [payment.id],
    );
    assert.equal((await world.listPayments.execute({ context: ctx(ADMIN_ID), loanId: loan.id, query: PAGE })).total, 2);
});

void test("R26: ajenos, ids inexistentes o mal formados siguen la politica de R8", async () => {
    const { world, loan } = await withPayments([100]);
    const outsider = ctx(OUTSIDER_ID);
    for (const loanId of [loan.id, randomUUID(), "no-es-uuid"]) {
        await assert.rejects(world.listPayments.execute({ context: outsider, loanId, query: PAGE }), ForbiddenError);
    }
    await assert.rejects(
        world.listPayments.execute({
            context: ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN),
            loanId: randomUUID(),
            query: PAGE,
        }),
        NotFoundError,
    );
});
