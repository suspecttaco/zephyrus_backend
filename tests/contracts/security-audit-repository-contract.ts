import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { SecurityAuditAction } from "../../src/domain/security-audit-types.js";
import { securityProps } from "../support/security-audit.js";
import { SecurityAuditEntry } from "../../src/domain/entities/security-audit-entry.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const PAGE = { page: 1, limit: 50, visibility: { kind: "all" } } as const;

function every(actor: string, entity: string): SecurityAuditEntry[] {
    return [
        securityProps({ action: SecurityAuditAction.AUTH_LOGIN_SUCCEEDED, actorId: actor, entityId: actor }),
        securityProps({ action: SecurityAuditAction.AUTH_LOGIN_FAILED, reason: "unknown_subject" }),
        securityProps({
            action: SecurityAuditAction.AUTH_LOGIN_THROTTLED,
            reason: "rate_limited",
            subject: "fedcba9876543210",
        }),
        securityProps({ action: SecurityAuditAction.AUTH_REGISTER_SUCCEEDED, actorId: actor }),
        securityProps({
            action: SecurityAuditAction.AUTH_REGISTER_FAILED,
            reason: "email_taken",
            subject: "0011223344556677",
        }),
        securityProps({
            action: SecurityAuditAction.ACCESS_DENIED,
            actorId: actor,
            entityId: entity,
            reason: "not_owner_or_member",
            resource: "DELETE /api/v1/gastos/:id",
            subject: null,
        }),
        securityProps({ action: SecurityAuditAction.AUTH_REFRESH_REUSE_DETECTED, actorId: actor, entityId: actor }),
        securityProps({ action: SecurityAuditAction.AUTH_REFRESH_THROTTLED, reason: "rate_limited" }),
        securityProps({
            action: SecurityAuditAction.SECURITY_AUDIT_SUPPRESSED,
            reason: "burst_ip",
            resource: "access.denied",
            subject: null,
            ipAddress: null,
        }),
    ].map((props) => SecurityAuditEntry.create(props));
}

export function defineSecurityAuditRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`security audit repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R11: append devuelve la misma entrada con secuencias estrictamente crecientes", () =>
            withRepos(async (repos) => {
                const first = SecurityAuditEntry.create(securityProps());
                const second = SecurityAuditEntry.create(securityProps());
                const storedFirst = await repos.securityAuditRepository.append(first);
                const storedSecond = await repos.securityAuditRepository.append(second);
                assert.equal(storedFirst.entry, first);
                assert.ok(Number.isSafeInteger(storedFirst.sequence));
                assert.ok(storedSecond.sequence > storedFirst.sequence);
            }));

        void test("R2/R11: cada una de las nueve acciones hace ida y vuelta con todos sus campos, incluidos los nulos", () =>
            withRepos(async (repos) => {
                const entries = every(randomUUID(), randomUUID());
                for (const entry of entries) await repos.securityAuditRepository.append(entry);
                const page = await repos.auditLogRepository.search({ ...PAGE, sortBy: "sequence", order: "asc" });
                assert.equal(page.total, 9);
                page.items.forEach((record, index) => {
                    assert.equal(record.kind, "security");
                    assert.deepEqual(record.entry.toProps(), entries[index].toProps(), entries[index].action);
                });
            }));

        void test("R11: una entrada sin IP, actor ni entidad conserva los null", () =>
            withRepos(async (repos) => {
                await repos.securityAuditRepository.append(
                    SecurityAuditEntry.create(securityProps({ ipAddress: null, actorId: null, entityId: null })),
                );
                const [record] = (await repos.auditLogRepository.search(PAGE)).items;
                assert.equal(record.kind, "security");
                assert.deepEqual(
                    [record.entry.ipAddress, record.entry.actorId, record.entry.entityId],
                    [null, null, null],
                );
            }));
    });
}
