import { randomUUID } from "node:crypto";
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { RefreshSession } from "../../src/domain/entities/refresh-session.js";
import { BusinessConflictError, NotFoundError, UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { hashRefreshToken } from "../../src/domain/refresh-token.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const DAY = 86_400_000;
const LIFETIMES = { idleTtlMs: 7 * DAY, absoluteTtlMs: 30 * DAY };
const START = new Date("2026-03-03T09:00:00.000Z");
const at = (hours: number): Date => new Date(START.getTime() + hours * 3_600_000);

let counter = 0;
function tokenHash(): string {
    counter += 1;
    return hashRefreshToken(String(counter).padStart(43, "B"));
}

function nextTokens() {
    return { id: randomUUID(), tokenHash: tokenHash(), accessTokenId: randomUUID(), accessExpiresAt: at(1) };
}

function family(userId: string, now: Date = START): RefreshSession {
    return RefreshSession.open({ ...nextTokens(), familyId: randomUUID(), userId }, LIFETIMES, now);
}

export function defineRefreshSessionRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`refresh session repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R10: insert y findByHashForUpdate conservan todos los campos", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const find = (hash: string) => repos.unitOfWork.run(() => sessions.findByHashForUpdate(hash));
                const session = family(DEMO_USER_ID);
                await sessions.insert(session);
                const found = await find(session.tokenHash);
                assert.ok(found);
                assert.deepEqual(found, session);
                assert.equal(await find(tokenHash()), null);
                assert.equal(await find("not-a-hash"), null);
            }));

        void test("R10: un hash repetido y un segundo hijo del mismo padre violan unicos", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const parent = family(DEMO_USER_ID);
                await sessions.insert(parent);
                const duplicate = RefreshSession.restore({ ...propsOf(parent), id: randomUUID() });
                await assert.rejects(() => sessions.insert(duplicate), UniqueConstraintViolationError);
                const first = parent.rotate(nextTokens(), LIFETIMES, at(1)).child;
                await sessions.insert(first);
                const second = parent.rotate(nextTokens(), LIFETIMES, at(1)).child;
                await assert.rejects(() => sessions.insert(second), UniqueConstraintViolationError);
            }));

        void test("R6: markUsed solo una vez; despues BusinessConflictError y sin fila NotFoundError", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const find = (hash: string) => repos.unitOfWork.run(() => sessions.findByHashForUpdate(hash));
                const session = family(DEMO_USER_ID);
                await sessions.insert(session);
                await sessions.markUsed(session.id, at(1));
                const used = await find(session.tokenHash);
                assert.equal(used?.usedAt?.getTime(), at(1).getTime());
                await assert.rejects(() => sessions.markUsed(session.id, at(2)), BusinessConflictError);
                assert.equal((await find(session.tokenHash))?.usedAt?.getTime(), at(1).getTime());
                await assert.rejects(() => sessions.markUsed(randomUUID(), at(2)), NotFoundError);
            }));

        void test("R5: latestOfFamily devuelve la hoja aunque las filas compartan marca de tiempo", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const root = family(DEMO_USER_ID);
                await sessions.insert(root);
                const middle = root.rotate(nextTokens(), LIFETIMES, START).child;
                await sessions.insert(middle);
                const leaf = middle.rotate(nextTokens(), LIFETIMES, START).child;
                await sessions.insert(leaf);
                assert.equal((await sessions.latestOfFamily(root.familyId))?.id, leaf.id);
                assert.equal(await sessions.latestOfFamily(randomUUID()), null);
                assert.equal(await sessions.latestOfFamily("not-a-uuid"), null);
            }));

        void test("N95 R25: findByAccessTokenId encuentra la fila que emitió el token solo para su dueño", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const root = family(DEMO_USER_ID);
                await sessions.insert(root);
                await sessions.insert(root.rotate(nextTokens(), LIFETIMES, at(1)).child);
                const found = await sessions.findByAccessTokenId(DEMO_USER_ID, root.accessTokenId);
                assert.equal(found?.id, root.id);
                assert.equal(await sessions.findByAccessTokenId(OTHER_USER_ID, root.accessTokenId), null);
                assert.equal(await sessions.findByAccessTokenId(DEMO_USER_ID, randomUUID()), null);
                assert.equal(await sessions.findByAccessTokenId(DEMO_USER_ID, "not-a-uuid"), null);
            }));

        void test("R5: revokeFamily revoca todas las filas de la familia y respeta las ajenas y el primer motivo", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const find = (hash: string) => repos.unitOfWork.run(() => sessions.findByHashForUpdate(hash));
                const root = family(DEMO_USER_ID);
                const child = root.rotate(nextTokens(), LIFETIMES, at(1)).child;
                const other = family(DEMO_USER_ID);
                await sessions.insert(root);
                await sessions.insert(child);
                await sessions.insert(other);
                await sessions.revokeFamily(root.familyId, "reuse", at(2));
                await sessions.revokeFamily(root.familyId, "logout", at(3));
                for (const row of [root, child]) {
                    const found = await find(row.tokenHash);
                    assert.ok(found?.revokedAt);
                    assert.equal(found.revokedReason, "reuse");
                    assert.equal(found.revokedAt.getTime(), at(2).getTime());
                }
                assert.equal((await find(other.tokenHash))?.revokedAt, null);
            }));

        void test("R11: revokeAllForUser devuelve la hoja de cada familia viva y no toca a otros usuarios", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const find = (hash: string) => repos.unitOfWork.run(() => sessions.findByHashForUpdate(hash));
                const root = family(DEMO_USER_ID);
                const leaf = root.rotate(nextTokens(), LIFETIMES, at(1)).child;
                const second = family(DEMO_USER_ID, at(2));
                const dead = family(DEMO_USER_ID, at(3));
                const stranger = family(OTHER_USER_ID);
                for (const row of [root, leaf, second, dead, stranger]) await sessions.insert(row);
                await sessions.revokeFamily(dead.familyId, "logout", at(4));
                const affected = await sessions.revokeAllForUser(DEMO_USER_ID, "admin", at(5));
                assert.deepEqual(affected.map((row) => row.id).sort(), [leaf.id, second.id].sort());
                assert.ok(affected.every((row) => row.revokedReason !== null));
                assert.equal((await find(dead.tokenHash))?.revokedReason, "logout");
                assert.equal((await find(stranger.tokenHash))?.revokedAt, null);
                assert.deepEqual(await sessions.revokeAllForUser(DEMO_USER_ID, "admin", at(6)), []);
            }));

        void test("R10: activeFamilies lista solo familias vivas del usuario ordenadas por inicio", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const old = family(DEMO_USER_ID, at(0));
                const rotated = old.rotate(nextTokens(), LIFETIMES, at(1)).child;
                const recent = family(DEMO_USER_ID, at(5));
                const revoked = family(DEMO_USER_ID, at(2));
                const expired = family(DEMO_USER_ID, new Date(START.getTime() - 8 * DAY));
                const stranger = family(OTHER_USER_ID, at(1));
                for (const row of [old, rotated, recent, revoked, expired, stranger]) await sessions.insert(row);
                await sessions.revokeFamily(revoked.familyId, "evicted", at(3));
                const active = await sessions.activeFamilies(DEMO_USER_ID, at(6));
                assert.deepEqual(
                    active.map((item) => item.familyId),
                    [old.familyId, recent.familyId],
                );
                assert.equal(active[0].startedAt.getTime(), at(0).getTime());
                assert.deepEqual(await sessions.activeFamilies("not-a-uuid", at(6)), []);
            }));

        void test("R11: deleteByUser borra todas las filas del usuario y ninguna ajena", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const find = (hash: string) => repos.unitOfWork.run(() => sessions.findByHashForUpdate(hash));
                const mine = family(DEMO_USER_ID);
                const child = mine.rotate(nextTokens(), LIFETIMES, at(1)).child;
                const theirs = family(OTHER_USER_ID);
                for (const row of [mine, child, theirs]) await sessions.insert(row);
                await sessions.deleteByUser(DEMO_USER_ID);
                assert.equal(await find(mine.tokenHash), null);
                assert.equal(await find(child.tokenHash), null);
                assert.ok(await find(theirs.tokenHash));
            }));

        void test("R12: deleteExpired borra solo lo vencido (estrictamente), respeta limite y usuario", () =>
            withRepos(async (repos) => {
                const sessions = repos.refreshSessionRepository;
                const find = (hash: string) => repos.unitOfWork.run(() => sessions.findByHashForUpdate(hash));
                const old = [0, 1, 2].map((offset) =>
                    family(DEMO_USER_ID, new Date(START.getTime() - (20 + offset) * DAY)),
                );
                const edge = family(DEMO_USER_ID, new Date(START.getTime() - 7 * DAY));
                const live = family(DEMO_USER_ID, START);
                const strangerOld = family(OTHER_USER_ID, new Date(START.getTime() - 30 * DAY));
                for (const row of [...old, edge, live, strangerOld]) await sessions.insert(row);

                assert.equal(await sessions.deleteExpired(START, 10, DEMO_USER_ID), 3);
                assert.ok(await find(edge.tokenHash), "vence exactamente ahora: aun no es < ahora");
                assert.ok(await find(strangerOld.tokenHash));
                assert.equal(await sessions.deleteExpired(START, 10, DEMO_USER_ID), 0);

                assert.equal(await sessions.deleteExpired(new Date(START.getTime() + 1), 1), 1);
                assert.equal(await sessions.deleteExpired(new Date(START.getTime() + 1), 10), 1);
                assert.ok(await find(live.tokenHash));
                assert.equal(await sessions.deleteExpired(START, 10, "not-a-uuid"), 0);
            }));
    });
}

function propsOf(session: RefreshSession) {
    return {
        id: session.id,
        familyId: session.familyId,
        userId: session.userId,
        tokenHash: session.tokenHash,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        familyStartedAt: session.familyStartedAt,
        usedAt: session.usedAt,
        parentId: session.parentId,
        revokedAt: session.revokedAt,
        revokedReason: session.revokedReason,
        accessTokenId: session.accessTokenId,
        accessExpiresAt: session.accessExpiresAt,
    };
}
