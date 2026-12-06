import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { InvestmentStatus, UserRole } from "../src/domain/enums.js";
import { ForbiddenError, NotFoundError } from "../src/domain/errors.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupRole } from "../src/domain/enums.js";
import {
    ADMIN_ID,
    GROUP_ID,
    MEMBER2_ID,
    MEMBER_ID,
    OUTSIDER_ID,
    READER_ID,
    ctx,
    investmentWorld,
} from "./support/investment-world.js";

const PAGE = { page: 1, limit: 50 } as const;

void test("R7, R12: miembro, lector y administrador global leen detalle y listados; el ajeno recibe 403", async () => {
    const world = await investmentWorld();
    const investment = await world.create(ctx(ADMIN_ID));
    const account = await world.accountFor(MEMBER_ID, 5000);
    await world.contribute.execute({
        context: ctx(MEMBER_ID),
        investmentId: investment.id,
        accountId: account.id,
        amountInCents: 1000,
    });
    await world.registerReturn.execute({ context: ctx(ADMIN_ID), investmentId: investment.id, amountInCents: 50 });
    for (const reader of [ctx(MEMBER_ID), ctx(READER_ID), ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN)]) {
        const found = await world.get.execute({ context: reader, investmentId: investment.id });
        assert.equal(found.investedAmount.amountInCents, 1000);
        assert.equal(found.totalReturn, 50);
        assert.equal((await world.list.execute({ context: reader, groupId: GROUP_ID, query: PAGE })).total, 1);
        assert.equal(
            (await world.listContributions.execute({ context: reader, investmentId: investment.id, query: PAGE }))
                .total,
            1,
        );
        assert.equal(
            (await world.listReturns.execute({ context: reader, investmentId: investment.id, query: PAGE })).total,
            1,
        );
    }
    const outsider = ctx(OUTSIDER_ID);
    await assert.rejects(world.get.execute({ context: outsider, investmentId: investment.id }), ForbiddenError);
    await assert.rejects(world.list.execute({ context: outsider, groupId: GROUP_ID, query: PAGE }), ForbiddenError);
    await assert.rejects(
        world.listContributions.execute({ context: outsider, investmentId: investment.id, query: PAGE }),
        ForbiddenError,
    );
    await assert.rejects(
        world.listReturns.execute({ context: outsider, investmentId: investment.id, query: PAGE }),
        ForbiddenError,
    );
});

void test("R7: un id inexistente o mal formado es 403 y para el administrador global 404", async () => {
    const world = await investmentWorld();
    for (const investmentId of [randomUUID(), "no-es-uuid"]) {
        await assert.rejects(world.get.execute({ context: ctx(MEMBER_ID), investmentId }), ForbiddenError);
        await assert.rejects(
            world.get.execute({ context: ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), investmentId }),
            NotFoundError,
        );
        await assert.rejects(
            world.listContributions.execute({ context: ctx(MEMBER_ID), investmentId, query: PAGE }),
            ForbiddenError,
        );
        await assert.rejects(
            world.listReturns.execute({
                context: ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN),
                investmentId,
                query: PAGE,
            }),
            NotFoundError,
        );
    }
});

void test("R12: listado de inversiones filtra por estado, ordena, pagina y aisla por hogar", async () => {
    const world = await investmentWorld();
    const first = await world.create(ctx(ADMIN_ID), { name: "b" });
    const second = await world.create(ctx(ADMIN_ID), { name: "a" });
    const third = await world.create(ctx(ADMIN_ID), { name: "c" });
    const stored = await world.repos.investmentRepository.findById(second.id);
    stored?.liquidate();
    if (stored) await world.repos.investmentRepository.save(stored);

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
    await world.repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: otherGroupId, userId: ADMIN_ID, role: GroupRole.GROUP_ADMIN }),
    );
    const foreign = await world.create(ctx(ADMIN_ID), { groupId: otherGroupId, name: "ajena" });

    const names = async (query: Partial<Parameters<typeof world.list.execute>[0]> & { query?: object }) =>
        (
            await world.list.execute({
                context: ctx(MEMBER_ID),
                groupId: GROUP_ID,
                query: PAGE,
                ...query,
            })
        ).items.map((investment) => investment.name);

    assert.deepEqual((await names({})).sort(), ["a", "b", "c"]);
    assert.deepEqual(await names({ status: InvestmentStatus.LIQUIDATED }), ["a"]);
    assert.deepEqual(await names({ query: { ...PAGE, sortBy: "name", order: "asc" } }), ["a", "b", "c"]);
    assert.deepEqual(await names({ query: { page: 2, limit: 2, sortBy: "name", order: "asc" } }), ["c"]);
    const ids = (await world.list.execute({ context: ctx(ADMIN_ID), groupId: otherGroupId, query: PAGE })).items.map(
        (investment) => investment.id,
    );
    assert.deepEqual(ids, [foreign.id]);
    assert.ok(![first.id, third.id].some((id) => ids.includes(id)));
});

void test("R12: el listado de aportes filtra por userId y no mezcla inversiones", async () => {
    const world = await investmentWorld();
    const one = await world.create(ctx(ADMIN_ID), { name: "uno" });
    const two = await world.create(ctx(ADMIN_ID), { name: "dos" });
    const mine = await world.accountFor(MEMBER_ID, 10000);
    const theirs = await world.accountFor(MEMBER2_ID, 10000);
    const contribute = (investmentId: string, userId: string, accountId: string, amountInCents: number) =>
        world.contribute.execute({ context: ctx(userId), investmentId, accountId, amountInCents });
    await contribute(one.id, MEMBER_ID, mine.id, 100);
    await contribute(one.id, MEMBER2_ID, theirs.id, 200);
    await contribute(two.id, MEMBER_ID, mine.id, 300);

    const byUser = await world.listContributions.execute({
        context: ctx(ADMIN_ID),
        investmentId: one.id,
        userId: MEMBER_ID,
        query: PAGE,
    });
    assert.deepEqual(
        byUser.items.map((item) => item.amount.amountInCents),
        [100],
    );
    const all = await world.listContributions.execute({
        context: ctx(ADMIN_ID),
        investmentId: one.id,
        query: { ...PAGE, sortBy: "amountInCents", order: "asc" },
    });
    assert.deepEqual(
        all.items.map((item) => item.amount.amountInCents),
        [100, 200],
    );
});
