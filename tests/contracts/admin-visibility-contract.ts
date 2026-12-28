import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import type { DomainEvent } from "../../src/domain/entities/domain-event.js";
import type { EventVisibility } from "../../src/domain/repositories/event-repository.js";
import { SecurityAuditAction } from "../../src/domain/security-audit-types.js";
import { makeAuditEntry } from "../support/audit-log.js";
import { makeEvent } from "../support/domain-events.js";
import { makeSecurityEntry } from "../support/security-audit.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const MY_GROUP = "44444444-4444-4444-8444-444444444444";
const ADMIN: EventVisibility = { kind: "scoped", userId: DEMO_USER_ID, groupIds: [MY_GROUP] };
const at = (minute: number): Date => new Date(Date.UTC(2026, 10, 20, 10, minute));

async function withRepos(
    createBackend: () => Promise<ContractBackend>,
    body: (repos: ContractRepositories) => Promise<void>,
): Promise<void> {
    const backend = await createBackend();
    try {
        await body(backend.repos);
    } finally {
        await backend.dispose();
    }
}

export function defineAdminEventVisibilityContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`admin event visibility contract: ${label}`, () => {
        const run = (body: (repos: ContractRepositories) => Promise<void>) => withRepos(createBackend, body);
        const ids = (items: { event: DomainEvent }[]): string[] => items.map(({ event }) => event.id);

        async function seedMixed(repos: ContractRepositories) {
            const rows = {
                foreignAccount: makeEvent({
                    type: DomainEventType.ACCOUNT_CREATED,
                    groupId: null,
                    actorId: OTHER_USER_ID,
                }),
                foreignMovement: makeEvent({
                    type: DomainEventType.MOVEMENT_CREATED,
                    groupId: null,
                    actorId: OTHER_USER_ID,
                }),
                foreignPlan: makeEvent({
                    type: DomainEventType.INSTALLMENT_PURCHASE_CREATED,
                    groupId: null,
                    actorId: OTHER_USER_ID,
                }),
                ownAccount: makeEvent({ type: DomainEventType.ACCOUNT_CREATED, groupId: null, actorId: DEMO_USER_ID }),
                expense: makeEvent({
                    type: DomainEventType.EXPENSE_CREATED,
                    groupId: MY_GROUP,
                    actorId: OTHER_USER_ID,
                }),
                loan: makeEvent({ type: DomainEventType.LOAN_REGISTERED, groupId: MY_GROUP, actorId: OTHER_USER_ID }),
                foreignExpense: makeEvent({ type: DomainEventType.EXPENSE_CREATED, actorId: OTHER_USER_ID }),
                role: makeEvent({ type: DomainEventType.USER_ROLE_CHANGED, groupId: null, actorId: DEMO_USER_ID }),
            };
            for (const event of Object.values(rows)) await repos.eventRepository.append(event);
            return rows;
        }

        void test("R1/R3: el administrador ve sus hogares y lo propio, nunca hogares ni personales ajenos", () =>
            run(async (repos) => {
                const rows = await seedMixed(repos);
                const page = await repos.eventRepository.search({
                    page: 1,
                    limit: 50,
                    order: "asc",
                    visibility: ADMIN,
                });
                assert.deepEqual(ids(page.items), [rows.ownAccount.id, rows.expense.id, rows.loan.id, rows.role.id]);
                assert.equal(page.total, 4);
            }));

        void test("R1: los filtros por agregado y agregadoId no revelan personales ajenos (pagina vacia)", () =>
            run(async (repos) => {
                const rows = await seedMixed(repos);
                for (const aggregate of ["account", "movement", "installment_purchase"] as const) {
                    const page = await repos.eventRepository.search({
                        page: 1,
                        limit: 50,
                        aggregate,
                        visibility: { kind: "scoped", userId: "33333333-3333-4333-8333-333333333333", groupIds: [] },
                    });
                    assert.equal(page.total, 0, aggregate);
                    assert.deepEqual(page.items, []);
                }
                const byId = await repos.eventRepository.search({
                    page: 1,
                    limit: 50,
                    aggregateId: rows.foreignAccount.aggregateId,
                    visibility: ADMIN,
                });
                assert.equal(byId.total, 0);
                const own = await repos.eventRepository.search({
                    page: 1,
                    limit: 50,
                    aggregate: "account",
                    visibility: ADMIN,
                });
                assert.deepEqual(ids(own.items), [rows.ownAccount.id]);
            }));

        void test("R4: total, totalPages y la paginacion cuentan solo lo visible, intercalando personales ajenos", () =>
            run(async (repos) => {
                const visible: string[] = [];
                for (let index = 0; index < 5; index += 1) {
                    await repos.eventRepository.append(
                        makeEvent({ type: DomainEventType.MOVEMENT_CREATED, groupId: null, actorId: OTHER_USER_ID }),
                    );
                    const shared = makeEvent({
                        type: DomainEventType.EXPENSE_CREATED,
                        groupId: MY_GROUP,
                        occurredAt: at(index),
                    });
                    await repos.eventRepository.append(shared);
                    visible.push(shared.id);
                }
                const seen: string[] = [];
                let total = -1;
                for (const page of [1, 2, 3]) {
                    const result = await repos.eventRepository.search({
                        page,
                        limit: 2,
                        order: "asc",
                        visibility: ADMIN,
                    });
                    total = result.total;
                    seen.push(...ids(result.items));
                }
                assert.equal(total, 5);
                assert.deepEqual(seen, visible);
            }));

        void test("R4: ordenar por occurredAt y combinar con tipo y fechas respeta la visibilidad", () =>
            run(async (repos) => {
                const early = makeEvent({
                    type: DomainEventType.EXPENSE_CREATED,
                    groupId: MY_GROUP,
                    occurredAt: at(1),
                });
                const late = makeEvent({ type: DomainEventType.EXPENSE_CREATED, groupId: MY_GROUP, occurredAt: at(9) });
                const hidden = makeEvent({
                    type: DomainEventType.ACCOUNT_UPDATED,
                    groupId: null,
                    actorId: OTHER_USER_ID,
                    occurredAt: at(5),
                });
                for (const event of [late, hidden, early]) await repos.eventRepository.append(event);
                const sorted = await repos.eventRepository.search({
                    page: 1,
                    limit: 10,
                    sortBy: "occurredAt",
                    order: "asc",
                    visibility: ADMIN,
                });
                assert.deepEqual(ids(sorted.items), [early.id, late.id]);
                const ranged = await repos.eventRepository.search({
                    page: 1,
                    limit: 10,
                    from: at(0),
                    to: at(6),
                    visibility: ADMIN,
                });
                assert.deepEqual(ids(ranged.items), [early.id]);
            }));

        void test("R3: la visibilidad all conserva todo (consumo interno)", () =>
            run(async (repos) => {
                await seedMixed(repos);
                const page = await repos.eventRepository.search({ page: 1, limit: 50, visibility: { kind: "all" } });
                assert.equal(page.total, 8);
            }));
    });
}

export function defineAdminAuditVisibilityContract(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`admin audit visibility contract: ${label}`, () => {
        const run = (body: (repos: ContractRepositories) => Promise<void>) => withRepos(createBackend, body);
        const admin = { kind: "admin", userId: DEMO_USER_ID, groupIds: [MY_GROUP] } as const;
        const entryIds = (items: { entry: { id: string } }[]): string[] => items.map(({ entry }) => entry.id);

        async function seedMixed(repos: ContractRepositories) {
            const rows = {
                foreignAccount: makeAuditEntry({
                    action: DomainEventType.ACCOUNT_UPDATED,
                    groupId: null,
                    actorId: OTHER_USER_ID,
                }),
                foreignMovement: makeAuditEntry({
                    action: DomainEventType.MOVEMENT_CREATED,
                    groupId: null,
                    actorId: OTHER_USER_ID,
                }),
                foreignPlan: makeAuditEntry({
                    action: DomainEventType.INSTALLMENT_PURCHASE_PAID,
                    groupId: null,
                    actorId: OTHER_USER_ID,
                }),
                ownAccount: makeAuditEntry({
                    action: DomainEventType.ACCOUNT_CREATED,
                    groupId: null,
                    actorId: DEMO_USER_ID,
                }),
                expense: makeAuditEntry({
                    action: DomainEventType.EXPENSE_CREATED,
                    groupId: MY_GROUP,
                    actorId: OTHER_USER_ID,
                }),
                foreignExpense: makeAuditEntry({ action: DomainEventType.EXPENSE_CREATED, actorId: OTHER_USER_ID }),
                role: makeAuditEntry({
                    action: DomainEventType.USER_ROLE_CHANGED,
                    groupId: null,
                    actorId: OTHER_USER_ID,
                }),
            };
            for (const entry of Object.values(rows)) await repos.auditLogRepository.append(entry);
            const security = makeSecurityEntry({ action: SecurityAuditAction.AUTH_LOGIN_FAILED });
            await repos.securityAuditRepository.append(security);
            return { ...rows, security };
        }

        void test("R2/R3: el administrador ve las propias, las de sus hogares, user.role_changed y las de seguridad, nunca hogares ni personales ajenos", () =>
            run(async (repos) => {
                const rows = await seedMixed(repos);
                const page = await repos.auditLogRepository.search({
                    page: 1,
                    limit: 50,
                    order: "asc",
                    visibility: admin,
                });
                assert.deepEqual(entryIds(page.items), [
                    rows.ownAccount.id,
                    rows.expense.id,
                    rows.role.id,
                    rows.security.id,
                ]);
                assert.equal(page.total, 4);
            }));

        void test("R2: entidad, entidadId y actor ajenos no revelan filas personales (pagina vacia)", () =>
            run(async (repos) => {
                const rows = await seedMixed(repos);
                for (const entity of ["account", "movement", "installment_purchase"] as const) {
                    const page = await repos.auditLogRepository.search({
                        page: 1,
                        limit: 50,
                        entity,
                        actorId: OTHER_USER_ID,
                        visibility: admin,
                    });
                    assert.equal(page.total, 0, entity);
                }
                const byId = await repos.auditLogRepository.search({
                    page: 1,
                    limit: 50,
                    entityId: rows.foreignAccount.entityId,
                    visibility: admin,
                });
                assert.equal(byId.total, 0);
                const own = await repos.auditLogRepository.search({
                    page: 1,
                    limit: 50,
                    entity: "account",
                    visibility: admin,
                });
                assert.deepEqual(entryIds(own.items), [rows.ownAccount.id]);
            }));

        void test("R4: total y paginacion cuentan solo lo visible", () =>
            run(async (repos) => {
                const visible: string[] = [];
                for (let index = 0; index < 5; index += 1) {
                    await repos.auditLogRepository.append(
                        makeAuditEntry({
                            action: DomainEventType.MOVEMENT_CREATED,
                            groupId: null,
                            actorId: OTHER_USER_ID,
                        }),
                    );
                    const shared = makeAuditEntry({ action: DomainEventType.EXPENSE_CREATED, groupId: MY_GROUP });
                    await repos.auditLogRepository.append(makeAuditEntry({ action: DomainEventType.EXPENSE_CREATED }));
                    await repos.auditLogRepository.append(shared);
                    visible.push(shared.id);
                }
                const seen: string[] = [];
                let total = -1;
                for (const page of [1, 2, 3]) {
                    const result = await repos.auditLogRepository.search({
                        page,
                        limit: 2,
                        order: "asc",
                        visibility: admin,
                    });
                    total = result.total;
                    seen.push(...entryIds(result.items));
                }
                assert.equal(total, 5);
                assert.deepEqual(seen, visible);
            }));

        void test("R3: la visibilidad all conserva todo (consumo interno)", () =>
            run(async (repos) => {
                await seedMixed(repos);
                const all = await repos.auditLogRepository.search({ page: 1, limit: 50, visibility: { kind: "all" } });
                assert.equal(all.total, 8);
            }));
    });
}
