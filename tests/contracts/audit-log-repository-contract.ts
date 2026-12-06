import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import type { AuditSearchQuery, StoredAuditRecord } from "../../src/domain/repositories/audit-log-repository.js";
import { makeAuditEntry } from "../support/audit-log.js";
import { makeSecurityEntry } from "../support/security-audit.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const PAGE = { page: 1, limit: 50, visibility: { kind: "all" } } as const;

const at = (minute: number): Date => new Date(Date.UTC(2026, 10, 20, 10, minute));

export function defineAuditLogRepositoryContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`audit log repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        const search = (repos: ContractRepositories, query: Partial<AuditSearchQuery> = {}) =>
            repos.auditLogRepository.search({ ...PAGE, ...query });
        const ids = (items: StoredAuditRecord[]): string[] => items.map(({ entry }) => entry.id);

        void test("R7: append asigna secuencias estrictamente crecientes y devuelve la misma entrada", () =>
            withRepos(async (repos) => {
                const first = makeAuditEntry();
                const second = makeAuditEntry();
                const storedFirst = await repos.auditLogRepository.append(first);
                const storedSecond = await repos.auditLogRepository.append(second);
                assert.equal(storedFirst.entry, first);
                assert.ok(Number.isSafeInteger(storedFirst.sequence));
                assert.ok(storedSecond.sequence > storedFirst.sequence);
            }));

        void test("R1: append y lectura conservan todos los campos de la entrada", () =>
            withRepos(async (repos) => {
                const entry = makeAuditEntry({
                    action: DomainEventType.SETTLEMENT_STATUS_CHANGED,
                    before: { id: "x", monto: 10, lista: [1, "dos", null, { tres: 3 }] },
                    after: { id: "x", monto: 20, flag: true },
                    ipAddress: "::1",
                });
                const stored = await repos.auditLogRepository.append(entry);
                const page = await search(repos);
                assert.equal(page.total, 1);
                assert.equal(page.items[0].sequence, stored.sequence);
                assert.equal(page.items[0].kind, "domain");
                assert.deepEqual(page.items[0].entry.toProps(), entry.toProps());
            }));

        void test("R1: una entrada sin hogar, IP ni estados conserva los null", () =>
            withRepos(async (repos) => {
                await repos.auditLogRepository.append(
                    makeAuditEntry({ groupId: null, ipAddress: null, before: null, after: null }),
                );
                const [stored] = (await search(repos)).items;
                assert.equal(stored.kind, "domain");
                assert.deepEqual(
                    [stored.entry.groupId, stored.entry.ipAddress, stored.entry.before, stored.entry.after],
                    [null, null, null, null],
                );
            }));

        void test("R11: la busqueda por defecto es de la secuencia mas nueva a la mas vieja y pagina con total", () =>
            withRepos(async (repos) => {
                const entries = Array.from({ length: 5 }, () => makeAuditEntry());
                for (const entry of entries) await repos.auditLogRepository.append(entry);
                const first = await search(repos, { page: 1, limit: 2 });
                const second = await search(repos, { page: 2, limit: 2 });
                const third = await search(repos, { page: 3, limit: 2 });
                assert.equal(first.total, 5);
                assert.deepEqual(ids(first.items), [entries[4].id, entries[3].id]);
                assert.deepEqual(ids(second.items), [entries[2].id, entries[1].id]);
                assert.deepEqual(ids(third.items), [entries[0].id]);
                assert.equal((await search(repos, { page: 9, limit: 2 })).items.length, 0);
                const ascending = await search(repos, { sortBy: "sequence", order: "asc" });
                assert.deepEqual(
                    ids(ascending.items),
                    entries.map((entry) => entry.id),
                );
                assert.equal((await search(repos, { limit: 3 })).items.length, 3);
            }));

        void test("R11: sortBy occurredAt ordena por instante y desempata por secuencia en la misma direccion", () =>
            withRepos(async (repos) => {
                const late = makeAuditEntry({ occurredAt: at(30) });
                const earlyA = makeAuditEntry({ occurredAt: at(10) });
                const earlyB = makeAuditEntry({ occurredAt: at(10) });
                for (const entry of [late, earlyA, earlyB]) await repos.auditLogRepository.append(entry);
                assert.deepEqual(ids((await search(repos, { sortBy: "occurredAt", order: "asc" })).items), [
                    earlyA.id,
                    earlyB.id,
                    late.id,
                ]);
                assert.deepEqual(ids((await search(repos, { sortBy: "occurredAt", order: "desc" })).items), [
                    late.id,
                    earlyB.id,
                    earlyA.id,
                ]);
            }));

        void test("R12: filtra por actor, entidad, entityId y accion, solos y combinados, con total filtrado", () =>
            withRepos(async (repos) => {
                const actor = randomUUID();
                const created = makeAuditEntry({ action: DomainEventType.EXPENSE_CREATED, actorId: actor });
                const deleted = makeAuditEntry({
                    action: DomainEventType.EXPENSE_DELETED,
                    actorId: actor,
                    entityId: created.entityId,
                });
                const settlement = makeAuditEntry({ action: DomainEventType.SETTLEMENT_CREATED, actorId: actor });
                const other = makeAuditEntry({ action: DomainEventType.EXPENSE_CREATED });
                for (const entry of [created, deleted, settlement, other]) await repos.auditLogRepository.append(entry);
                const idsOf = async (query: Partial<AuditSearchQuery>) =>
                    ids((await search(repos, query)).items).sort();
                assert.deepEqual(await idsOf({ actorId: actor }), [created.id, deleted.id, settlement.id].sort());
                assert.deepEqual(await idsOf({ entity: "settlement" }), [settlement.id]);
                assert.deepEqual(await idsOf({ entityId: created.entityId }), [created.id, deleted.id].sort());
                assert.deepEqual(
                    await idsOf({ action: DomainEventType.EXPENSE_CREATED }),
                    [created.id, other.id].sort(),
                );
                assert.deepEqual(
                    await idsOf({ actorId: actor, entity: "expense", action: DomainEventType.EXPENSE_DELETED }),
                    [deleted.id],
                );
                assert.deepEqual(await idsOf({ actorId: actor, action: DomainEventType.ACCOUNT_CREATED }), []);
                assert.equal((await search(repos, { actorId: actor })).total, 3);
                assert.equal((await search(repos, { actorId: actor, limit: 1 })).items.length, 1);
            }));

        void test("R12: un actorId o entityId ajeno o mal formado devuelve pagina vacia sin fallar", () =>
            withRepos(async (repos) => {
                await repos.auditLogRepository.append(makeAuditEntry());
                for (const query of [
                    { actorId: randomUUID() },
                    { entityId: randomUUID() },
                    { actorId: "no-es-uuid" },
                    { entityId: "no-es-uuid" },
                ]) {
                    const page = await search(repos, query);
                    assert.deepEqual([page.items.length, page.total], [0, 0], JSON.stringify(query));
                }
            }));

        void test("R12: from es inclusivo y to exclusivo", () =>
            withRepos(async (repos) => {
                const entries = [at(0), at(10), at(20), at(30)].map((occurredAt) => makeAuditEntry({ occurredAt }));
                for (const entry of entries) await repos.auditLogRepository.append(entry);
                const window = async (query: Partial<AuditSearchQuery>) =>
                    ids((await search(repos, { ...query, order: "asc" })).items);
                assert.deepEqual(await window({ from: at(10), to: at(30) }), [entries[1].id, entries[2].id]);
                assert.deepEqual(await window({ from: at(10) }), [entries[1].id, entries[2].id, entries[3].id]);
                assert.deepEqual(await window({ to: at(10) }), [entries[0].id]);
                assert.deepEqual(await window({ from: at(10), to: at(10) }), []);
            }));

        void test("R11/E2: la busqueda une dominio y seguridad bajo una sola secuencia, con kind discriminante", () =>
            withRepos(async (repos) => {
                const domain = makeAuditEntry({ occurredAt: at(1) });
                const denied = makeSecurityEntry({
                    action: "access.denied",
                    reason: "insufficient_role",
                    resource: "GET /api/v1/gastos/:id",
                    subject: null,
                    occurredAt: at(2),
                });
                const failed = makeSecurityEntry({ occurredAt: at(3) });
                await repos.auditLogRepository.append(domain);
                await repos.securityAuditRepository.append(denied);
                await repos.auditLogRepository.append(makeAuditEntry({ occurredAt: at(4) }));
                await repos.securityAuditRepository.append(failed);
                const page = await search(repos, { sortBy: "sequence", order: "asc" });
                assert.equal(page.total, 4);
                assert.deepEqual(
                    page.items.map((record) => record.kind),
                    ["domain", "security", "domain", "security"],
                );
                const sequences = page.items.map((record) => record.sequence);
                assert.deepEqual(
                    sequences,
                    [...sequences].sort((a, b) => a - b),
                );
                assert.equal(new Set(sequences).size, 4);
                const [, securityRecord] = page.items;
                assert.equal(securityRecord.kind, "security");
                assert.deepEqual(securityRecord.entry.toProps(), denied.toProps());
                const byTime = await search(repos, { sortBy: "occurredAt", order: "desc" });
                assert.equal(byTime.items[0].entry.occurredAt.getTime(), at(4).getTime());
            }));

        void test("R11/R15: filtra por outcome, por las acciones y entidades nuevas y combina con from, to y actor", () =>
            withRepos(async (repos) => {
                const actor = randomUUID();
                const failed = makeSecurityEntry({ occurredAt: at(10), actorId: actor });
                const unknown = makeSecurityEntry({ reason: "unknown_subject", occurredAt: at(20) });
                const denied = makeSecurityEntry({
                    action: "access.denied",
                    reason: "policy_rule",
                    resource: "POST /api/v1/gastos",
                    subject: null,
                    actorId: actor,
                    occurredAt: at(30),
                });
                const domain = makeAuditEntry({ actorId: actor, occurredAt: at(40) });
                await repos.securityAuditRepository.append(failed);
                await repos.securityAuditRepository.append(unknown);
                await repos.securityAuditRepository.append(denied);
                await repos.auditLogRepository.append(domain);
                const idsOf = async (query: Partial<AuditSearchQuery>) =>
                    ids((await search(repos, query)).items).sort();
                assert.deepEqual(await idsOf({ outcome: "failure" }), [failed.id, unknown.id].sort());
                assert.deepEqual(await idsOf({ outcome: "denied" }), [denied.id]);
                assert.deepEqual(await idsOf({ outcome: "success" }), [domain.id]);
                assert.deepEqual(await idsOf({ outcome: "throttled" }), []);
                assert.deepEqual(await idsOf({ action: "auth.login_failed" }), [failed.id, unknown.id].sort());
                assert.deepEqual(await idsOf({ entity: "access" }), [denied.id]);
                assert.deepEqual(await idsOf({ entity: "auth" }), [failed.id, unknown.id].sort());
                assert.deepEqual(await idsOf({ actorId: actor }), [failed.id, denied.id, domain.id].sort());
                assert.deepEqual(await idsOf({ actorId: actor, outcome: "failure" }), [failed.id]);
                assert.deepEqual(await idsOf({ from: at(15), to: at(35) }), [unknown.id, denied.id].sort());
                assert.equal((await search(repos, { outcome: "failure", limit: 1 })).total, 2);
            }));

        void test("R11: una entrada de seguridad con actor y entidad nulos nunca coincide con un filtro por actor o entityId", () =>
            withRepos(async (repos) => {
                await repos.securityAuditRepository.append(makeSecurityEntry({ actorId: null, entityId: null }));
                assert.equal((await search(repos, { actorId: randomUUID() })).total, 0);
                assert.equal((await search(repos, { entityId: randomUUID() })).total, 0);
                assert.equal((await search(repos)).total, 1);
            }));
    });
}
