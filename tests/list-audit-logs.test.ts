import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { ListAuditLogs } from "../src/application/use-cases/audit/list-audit-logs.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { ForbiddenError } from "../src/domain/errors.js";
import type { AuditSearchQuery, IAuditLogRepository } from "../src/domain/repositories/audit-log-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { makeAuditEntry } from "./support/audit-log.js";

function spyRepository(): { repository: IAuditLogRepository; calls: AuditSearchQuery[] } {
    const calls: AuditSearchQuery[] = [];
    const repository: IAuditLogRepository = {
        append: () => Promise.reject(new Error("no se escribe")),
        eraseActor: () => Promise.resolve(),
        search: (query) => {
            calls.push(query);
            return Promise.resolve({ items: [], total: 0 });
        },
    };
    return { repository, calls };
}

const noMemberships = { findByUser: () => Promise.resolve([]) };

const input = (role: UserRole) => ({
    context: { ownerUserId: randomUUID(), role },
    filters: {},
    query: { page: 1, limit: 20 },
});

void test("R13: el caso de uso niega a MEMBER y READER con ForbiddenError sin tocar el repositorio", async () => {
    const { repository, calls } = spyRepository();
    const useCase = new ListAuditLogs(repository, noMemberships);
    for (const role of [UserRole.MEMBER, UserRole.READER]) {
        await assert.rejects(() => useCase.execute(input(role)), ForbiddenError, role);
    }
    assert.deepEqual(calls, []);
});

void test("R13: el administrador lista, y filtros y paginacion llegan al repositorio", async () => {
    const { repository, calls } = spyRepository();
    const useCase = new ListAuditLogs(repository, noMemberships);
    const actorId = randomUUID();
    const ownerUserId = randomUUID();
    const from = new Date("2026-01-01T00:00:00Z");
    await useCase.execute({
        context: { ownerUserId, role: UserRole.SYSTEM_ADMIN },
        filters: { actorId, entity: "expense", action: "expense.created", from },
        query: { page: 2, limit: 5, sortBy: "occurredAt", order: "asc" },
    });
    assert.deepEqual(calls, [
        {
            actorId,
            entity: "expense",
            action: "expense.created",
            from,
            page: 2,
            limit: 5,
            sortBy: "occurredAt",
            order: "asc",
            visibility: { kind: "admin", userId: ownerUserId, groupIds: [] },
        },
    ]);
});

void test("R10: el administrador ve las entradas sin hogar y las de sus hogares, nunca las de hogares ajenos", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const request = input(UserRole.SYSTEM_ADMIN);
    const mine = randomUUID();
    await repos.groupMembershipRepository.save(
        new GroupMembership({ groupId: mine, userId: request.context.ownerUserId, role: GroupRole.READER }),
    );
    const own = makeAuditEntry({ groupId: mine });
    const global = makeAuditEntry({ action: "user.role_changed", groupId: null });
    for (const entry of [own, makeAuditEntry({ groupId: randomUUID() }), global]) {
        await repos.auditLogRepository.append(entry);
    }
    const page = await new ListAuditLogs(repos.auditLogRepository, repos.groupMembershipRepository).execute(request);
    assert.deepEqual(
        page.items.map(({ entry }) => entry.id),
        [global.id, own.id],
    );
    assert.equal(page.total, 2);
});
