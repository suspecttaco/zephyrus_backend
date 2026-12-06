import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { GroupViewCache } from "../src/application/group-view-cache.js";
import type { GetGroupLedger, GroupLedgerEntry } from "../src/application/use-cases/get-group-ledger.js";
import { GetGroupLedgerPage } from "../src/application/use-cases/groups/get-group-ledger-view.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { ForbiddenError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const entry = (id: string, day: number): GroupLedgerEntry => ({
    type: "expense",
    id,
    description: id,
    amountInCents: 100,
    date: new Date(Date.UTC(2026, 10, day)),
    involvedUserIds: [],
    implicitPayerShareInCents: 0,
});

async function setup(entries: GroupLedgerEntry[] = []) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const owner = randomUUID();
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: owner });
    await repos.groupRepository.save(group);
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: group.id, userId: owner, role: GroupRole.GROUP_ADMIN }),
    );
    const calls: string[] = [];
    const ledger = {
        execute: (groupId: string) => {
            calls.push(groupId);
            return Promise.resolve(entries);
        },
    } as unknown as GetGroupLedger;
    const useCase = new GetGroupLedgerPage({
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        ledger,
    });
    const context = { ownerUserId: owner, role: UserRole.MEMBER };
    return { useCase, group, context, calls, repos };
}

void test("R6: no consulta la libreta antes de autorizar", async () => {
    const { useCase, group, calls } = await setup();
    await assert.rejects(
        () =>
            useCase.execute({
                context: { ownerUserId: randomUUID(), role: UserRole.MEMBER },
                groupId: group.id,
                query: { page: 1, limit: 20 },
            }),
        ForbiddenError,
    );
    assert.deepEqual(calls, []);
});

void test("R6: pagina la lista completa con total exacto", async () => {
    const entries = ["e", "d", "c", "b", "a"].map((id, index) => entry(id, 5 - index));
    const { useCase, group, context } = await setup(entries);
    const first = await useCase.execute({ context, groupId: group.id, query: { page: 1, limit: 2 } });
    const last = await useCase.execute({ context, groupId: group.id, query: { page: 3, limit: 2 } });
    const beyond = await useCase.execute({ context, groupId: group.id, query: { page: 9, limit: 2 } });
    assert.deepEqual([first.total, first.items.map((item) => item.id)], [5, ["e", "d"]]);
    assert.deepEqual(
        last.items.map((item) => item.id),
        ["a"],
    );
    assert.deepEqual(beyond.items, []);
});

void test("R6: la cache recibe solo la carga posterior a autorizar y la paginacion se aplica despues", async () => {
    const { group, context, repos } = await setup();
    const seen: unknown[] = [];
    const views: GroupViewCache = {
        read: (input) => {
            seen.push(input);
            return Promise.resolve([entry("x", 1), entry("y", 2)] as never);
        },
    };
    const useCase = new GetGroupLedgerPage({
        groups: repos.groupRepository,
        memberships: repos.groupMembershipRepository,
        ledger: {} as unknown as GetGroupLedger,
        views,
    });
    const page = await useCase.execute({ context, groupId: group.id, query: { page: 2, limit: 1 } });
    assert.deepEqual(seen, [{ groupId: group.id, view: "ledger" }]);
    assert.deepEqual([page.total, page.items.map((item) => item.id)], [2, ["y"]]);
});
