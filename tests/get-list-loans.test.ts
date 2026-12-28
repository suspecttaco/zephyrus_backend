import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupRole, LoanStatus, UserRole } from "../src/domain/enums.js";
import { ForbiddenError } from "../src/domain/errors.js";
import {
    ADMIN_ID,
    BORROWER_ID,
    GROUP_ID,
    LENDER_ID,
    OUTSIDER_ID,
    READER_ID,
    ctx,
    loanWorld,
} from "./support/loan-world.js";

const PAGE = { page: 1, limit: 50 } as const;

void test("R10: cualquier rol del hogar lee el detalle y el listado; el administrador del sistema ajeno no", async () => {
    const world = await loanWorld();
    const loan = await world.create(ctx(LENDER_ID));
    for (const actor of [ADMIN_ID, LENDER_ID, BORROWER_ID, READER_ID]) {
        const found = await world.get.execute({ context: ctx(actor), loanId: loan.id });
        assert.equal(found.id, loan.id);
        const page = await world.list.execute({ context: ctx(actor), groupId: GROUP_ID, query: PAGE });
        assert.equal(page.total, 1);
    }
    const global = ctx(OUTSIDER_ID, UserRole.SYSTEM_ADMIN);
    await assert.rejects(world.get.execute({ context: global, loanId: loan.id }), ForbiddenError);
    await assert.rejects(world.list.execute({ context: global, groupId: GROUP_ID, query: PAGE }), ForbiddenError);
});

void test("R8, R10: un ajeno recibe 403 en detalle y listado, exista o no el prestamo o el hogar", async () => {
    const world = await loanWorld();
    const loan = await world.create(ctx(LENDER_ID));
    const outsider = ctx(OUTSIDER_ID);
    await assert.rejects(world.get.execute({ context: outsider, loanId: loan.id }), ForbiddenError);
    await assert.rejects(world.get.execute({ context: outsider, loanId: randomUUID() }), ForbiddenError);
    await assert.rejects(world.get.execute({ context: outsider, loanId: "no-es-uuid" }), ForbiddenError);
    await assert.rejects(world.list.execute({ context: outsider, groupId: GROUP_ID, query: PAGE }), ForbiddenError);
    await assert.rejects(world.list.execute({ context: outsider, groupId: randomUUID(), query: PAGE }), ForbiddenError);
    await assert.rejects(
        world.get.execute({ context: ctx(OUTSIDER_ID, UserRole.SYSTEM_ADMIN), loanId: randomUUID() }),
        ForbiddenError,
    );
});

void test("R10: el listado filtra por estado, prestamista y prestatario, ordena y pagina", async () => {
    const world = await loanWorld();
    const first = await world.create(ctx(LENDER_ID), { amountInCents: 300 });
    const second = await world.create(ctx(BORROWER_ID), {
        lenderId: BORROWER_ID,
        borrowerId: LENDER_ID,
        amountInCents: 100,
    });
    const third = await world.create(ctx(LENDER_ID), { amountInCents: 200 });
    await world.liquidate.execute({ context: ctx(LENDER_ID), loanId: first.id });

    const ids = async (query: Partial<Parameters<typeof world.list.execute>[0]>) =>
        (await world.list.execute({ context: ctx(ADMIN_ID), groupId: GROUP_ID, query: PAGE, ...query })).items.map(
            (loan) => loan.id,
        );
    assert.deepEqual(await ids({}), [third.id, second.id, first.id]);
    assert.deepEqual(await ids({ status: LoanStatus.PAID }), [first.id]);
    assert.deepEqual(await ids({ status: LoanStatus.ACTIVE }), [third.id, second.id]);
    assert.deepEqual(await ids({ lenderId: BORROWER_ID }), [second.id]);
    assert.deepEqual(await ids({ borrowerId: BORROWER_ID }), [third.id, first.id]);
    assert.deepEqual(await ids({ query: { ...PAGE, sortBy: "amountInCents", order: "asc" } }), [
        second.id,
        third.id,
        first.id,
    ]);
    const paged = await world.list.execute({
        context: ctx(ADMIN_ID),
        groupId: GROUP_ID,
        query: { page: 2, limit: 2, sortBy: "amountInCents", order: "asc" },
    });
    assert.equal(paged.total, 3);
    assert.deepEqual(
        paged.items.map((loan) => loan.id),
        [first.id],
    );
});

void test("R10: el listado de un hogar nunca contiene prestamos de otro hogar", async () => {
    const world = await loanWorld();
    const mine = await world.create(ctx(LENDER_ID));
    const otherGroupId = randomUUID();
    await world.repos.groupRepository.save(
        Group.restore({
            id: otherGroupId,
            name: "Otro",
            description: null,
            createdBy: ADMIN_ID,
            createdAt: new Date(),
            updatedAt: new Date(),
            deletedAt: null,
        }),
    );
    for (const userId of [ADMIN_ID, LENDER_ID, BORROWER_ID]) {
        await world.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: otherGroupId, userId, role: GroupRole.MEMBER }),
        );
    }
    const theirs = await world.create(ctx(LENDER_ID), { groupId: otherGroupId });
    const own = await world.list.execute({ context: ctx(LENDER_ID), groupId: GROUP_ID, query: PAGE });
    const other = await world.list.execute({ context: ctx(LENDER_ID), groupId: otherGroupId, query: PAGE });
    assert.deepEqual(
        own.items.map((loan) => loan.id),
        [mine.id],
    );
    assert.deepEqual(
        other.items.map((loan) => loan.id),
        [theirs.id],
    );
});
