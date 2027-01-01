import { randomBytes, randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { RETENTION_DAYS, RunDataRetention } from "../../src/application/data-retention.js";
import { createLogger } from "../../src/application/logging/logger.js";
import { Feedback } from "../../src/domain/entities/feedback.js";
import { publishedNote } from "../support/release-note-support.js";
import { FeedbackStatus, FeedbackType } from "../../src/domain/enums.js";
import { Notification } from "../../src/domain/entities/notification.js";
import { Group } from "../../src/domain/entities/group.js";
import { HouseholdInvitation } from "../../src/domain/entities/household-invitation.js";
import { GroupRole } from "../../src/domain/enums.js";
import { RefreshSession } from "../../src/domain/entities/refresh-session.js";
import { SecurityAuditEntry } from "../../src/domain/entities/security-audit-entry.js";
import { SupportRequest } from "../../src/domain/entities/support-request.js";
import { STORED_RETENTION_CATEGORIES } from "../../src/domain/repositories/data-retention-repository.js";
import type { StoredRetentionCategory } from "../../src/domain/repositories/data-retention-repository.js";
import { OUTCOME_OF, REASONS_OF, securityEntityOf } from "../../src/domain/security-audit-types.js";
import type { SecurityAuditAction } from "../../src/domain/security-audit-types.js";
import type { createMemoryRepositories } from "../../src/infrastructure/memory/index.js";
import { allRecords, makeAuditEntry } from "../support/audit-log.js";
import { addExpense } from "../support/report-facts.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";

export type RetentionRepos = ReturnType<typeof createMemoryRepositories>;

const DAY_MS = 24 * 60 * 60 * 1000;

interface Row {
    label: string;
    expired: boolean;
    exists: () => Promise<boolean>;
}

const daysBefore = (date: Date, days: number): Date => new Date(date.getTime() - days * DAY_MS);
const hash = (): string => randomBytes(32).toString("hex");

export function cutoffOf(category: StoredRetentionCategory, now: Date): Date {
    return daysBefore(now, RETENTION_DAYS[category]);
}

// Tres instantes por categoría: justo en el corte (se queda), un milisegundo antes y un día antes (se borran).
function edges(category: StoredRetentionCategory, now: Date): { label: string; at: Date; expired: boolean }[] {
    const cutoff = cutoffOf(category, now);
    return [
        { label: `${category}: en el corte`, at: cutoff, expired: false },
        { label: `${category}: 1 ms antes`, at: new Date(cutoff.getTime() - 1), expired: true },
        { label: `${category}: 1 día antes`, at: daysBefore(cutoff, 1), expired: true },
    ];
}

async function session(repos: RetentionRepos, expiresAt: Date): Promise<Row["exists"]> {
    const tokenHash = hash();
    await repos.refreshSessionRepository.insert(
        RefreshSession.restore({
            id: randomUUID(),
            familyId: randomUUID(),
            userId: DEMO_USER_ID,
            tokenHash,
            createdAt: daysBefore(expiresAt, 1),
            expiresAt,
            familyStartedAt: daysBefore(expiresAt, 1),
            usedAt: null,
            parentId: null,
            revokedAt: null,
            revokedReason: null,
            accessTokenId: randomUUID(),
            accessExpiresAt: expiresAt,
        }),
    );
    return async () =>
        (await repos.unitOfWork.run(() => repos.refreshSessionRepository.findByHashForUpdate(tokenHash))) !== null;
}

async function accountToken(repos: RetentionRepos, expiresAt: Date): Promise<Row["exists"]> {
    const tokenHash = hash();
    await repos.accountTokenRepository.insert({
        id: randomUUID(),
        userId: DEMO_USER_ID,
        purpose: "verify_email",
        tokenHash,
        email: "demo@example.test",
        createdAt: daysBefore(expiresAt, 1),
        expiresAt,
        usedAt: null,
        attempts: 0,
    });
    return async () => (await repos.accountTokenRepository.findByHash(tokenHash)) !== null;
}

async function expenseRequest(repos: RetentionRepos, createdAt: Date): Promise<Row["exists"]> {
    const key = randomUUID();
    await repos.expenseRequestRepository.save({
        userId: DEMO_USER_ID,
        key,
        fingerprint: hash(),
        expenseId: (await addExpense(repos, { amountInCents: 100 })).id,
        createdAt,
    });
    return async () => (await repos.expenseRequestRepository.find(DEMO_USER_ID, key)) !== null;
}

async function notification(repos: RetentionRepos, createdAt: Date, read: boolean): Promise<Row["exists"]> {
    const id = randomUUID();
    await repos.notificationRepository.createMany([
        Notification.createCardCutOffReminder({
            id,
            userId: DEMO_USER_ID,
            accountId: randomUUID(),
            cutOffDate: "2026-12-15",
            amountInCents: 100,
            message: "Corte",
            createdAt,
        }),
    ]);
    if (read) await repos.notificationRepository.markRead(id, DEMO_USER_ID, createdAt);
    return async () => (await repos.notificationRepository.findOwned(id, DEMO_USER_ID)) !== null;
}

async function feedback(repos: RetentionRepos, changedAt: Date): Promise<Row["exists"]> {
    const id = randomUUID();
    await repos.feedbackRepository.create(
        Feedback.restore({
            id,
            userId: DEMO_USER_ID,
            type: FeedbackType.IDEA,
            message: "Un modo oscuro estaría bien",
            page: null,
            appVersion: null,
            userAgent: null,
            screenWidth: null,
            screenHeight: null,
            status: FeedbackStatus.RESOLVED,
            createdAt: daysBefore(changedAt, 500),
            statusChangedAt: changedAt,
        }),
    );
    return async () => (await repos.feedbackRepository.findById(id)) !== null;
}

async function support(repos: RetentionRepos, closedAt: Date): Promise<Row["exists"]> {
    const id = randomUUID();
    await repos.supportRequestRepository.insert(
        SupportRequest.restore({
            id,
            userId: OTHER_USER_ID,
            requestedBy: DEMO_USER_ID,
            kind: "email_change",
            status: "CANCELLED",
            reason: "Perdió el acceso a su correo",
            previousEmail: "other@example.test",
            newEmail: "new@example.test",
            createdAt: daysBefore(closedAt, 500),
            expiresAt: null,
            confirmedAt: null,
            noticeSentAt: null,
            appliesAt: null,
            closedAt,
            cancelledBy: "ADMIN",
            failureReason: null,
            deliveryAttempts: 0,
            nextAttemptAt: null,
            deliveredAt: null,
            previousNoticePending: false,
        }),
    );
    return async () => (await repos.supportRequestRepository.findById(id)) !== null;
}

async function securityRow(
    repos: RetentionRepos,
    action: SecurityAuditAction,
    occurredAt: Date,
): Promise<Row["exists"]> {
    const id = randomUUID();
    await repos.securityAuditRepository.append(
        SecurityAuditEntry.create({
            id,
            action,
            entity: securityEntityOf(action),
            entityId: null,
            actorId: null,
            ipAddress: "127.0.0.1",
            occurredAt,
            outcome: OUTCOME_OF[action],
            reason: REASONS_OF[action].at(0) ?? null,
            resource: action === "access.denied" ? "GET /gastos" : null,
            subject: null,
        }),
    );
    return async () => (await allRecords(repos.auditLogRepository)).some((record) => record.entry.id === id);
}

async function domainRow(repos: RetentionRepos, occurredAt: Date): Promise<Row["exists"]> {
    const entry = makeAuditEntry({ occurredAt });
    await repos.auditLogRepository.append(entry);
    return async () => (await allRecords(repos.auditLogRepository)).some((record) => record.entry.id === entry.id);
}

async function invitation(repos: RetentionRepos, expiresAt: Date): Promise<Row["exists"]> {
    const id = randomUUID();
    const groupId = randomUUID();
    await repos.groupRepository.save(Group.create({ id: groupId, name: "Casa", createdBy: DEMO_USER_ID }));
    await repos.householdInvitationRepository.insert(
        HouseholdInvitation.restore({
            id,
            groupId,
            createdBy: DEMO_USER_ID,
            role: GroupRole.MEMBER,
            codeHash: hash(),
            createdAt: daysBefore(expiresAt, 7),
            expiresAt,
            usedAt: null,
            usedBy: null,
            revokedAt: null,
        }),
    );
    return async () => (await repos.householdInvitationRepository.findById(id)) !== null;
}

const SEEDS: Record<StoredRetentionCategory, (repos: RetentionRepos, at: Date) => Promise<Row["exists"]>> = {
    sessions: session,
    account_tokens: accountToken,
    expense_requests: expenseRequest,
    household_invitations: invitation,
};

async function releaseNote(repos: RetentionRepos, publishedAt: Date): Promise<Row["exists"]> {
    const note = publishedNote(publishedAt.toISOString());
    await repos.releaseNoteRepository.create(note);
    return async () => (await repos.releaseNoteRepository.findById(note.id)) !== null;
}

// Filas muy antiguas que ninguna categoría puede tocar.
async function untouchables(repos: RetentionRepos, now: Date): Promise<Row[]> {
    const old = daysBefore(now, 1000);
    const kept: [string, Promise<Row["exists"]>][] = [
        ["notificación leída", notification(repos, old, true)],
        ["notificación sin leer", notification(repos, old, false)],
        ["comentario resuelto", feedback(repos, old)],
        ["soporte cerrado", support(repos, old)],
        ["novedad publicada", releaseNote(repos, old)],
        ["fila de ruido de la bitácora", securityRow(repos, "auth.login_failed", old)],
        ["fila de seguridad de la bitácora", securityRow(repos, "auth.login_succeeded", old)],
        ["auth.account_deleted", securityRow(repos, "auth.account_deleted", old)],
        ["fila de dominio de la bitácora", domainRow(repos, old)],
    ];
    const rows: Row[] = [];
    for (const [label, seeded] of kept) rows.push({ label, expired: false, exists: await seeded });
    return rows;
}

async function seed(repos: RetentionRepos, now: Date): Promise<Row[]> {
    const rows = await untouchables(repos, now);
    for (const category of STORED_RETENTION_CATEGORIES) {
        for (const { label, at, expired } of edges(category, now)) {
            rows.push({ label, expired, exists: await SEEDS[category](repos, at) });
        }
    }
    return rows;
}

async function present(rows: Row[]): Promise<string[]> {
    const labels: string[] = [];
    for (const row of rows) if (await row.exists()) labels.push(row.label);
    return labels;
}

const labelsOf = (rows: Row[]): string[] => rows.map((row) => row.label);

export function defineDataRetentionContract(label: string, createBackend: () => Promise<RetentionRepos>): void {
    void describe(`data retention contract: ${label}`, () => {
        void test("N99 R12, R13: cada categoría borra solo lo anterior a su corte y nada más", async () => {
            const repos = await createBackend();
            const now = new Date();
            const rows = await seed(repos, now);
            assert.deepEqual(await present(rows), labelsOf(rows), "la siembra debe estar completa");

            const report = await new RunDataRetention(
                repos.dataRetentionRepository,
                undefined,
                createLogger({ level: "silent" }),
            ).execute({ now });

            assert.deepEqual(report.failed, []);
            assert.deepEqual(report.categories, Object.fromEntries(STORED_RETENTION_CATEGORIES.map((c) => [c, 2])));
            assert.deepEqual(await present(rows), labelsOf(rows.filter((row) => !row.expired)));
        });

        void test("N99 R15, R17: contar no borra y los lotes respetan su tamaño", async () => {
            const repos = await createBackend();
            const now = new Date();
            const rows = await seed(repos, now);
            const retention = repos.dataRetentionRepository;

            for (const category of STORED_RETENTION_CATEGORIES) {
                const before = cutoffOf(category, now);
                assert.equal(await retention.count(category, before), 2, category);
                assert.equal(await retention.count(category, before), 2, category);
                assert.equal(await retention.delete(category, before, 1), 1, category);
                assert.equal(await retention.count(category, before), 1, category);
                assert.equal(await retention.delete(category, before, 10), 1, category);
                assert.equal(await retention.delete(category, before, 10), 0, category);
            }
            assert.deepEqual(await present(rows), labelsOf(rows.filter((row) => !row.expired)));
        });
    });
}
