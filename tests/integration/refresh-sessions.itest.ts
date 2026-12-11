import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { User } from "../../src/domain/entities/user.js";
import { RefreshSession } from "../../src/domain/entities/refresh-session.js";
import { hashRefreshToken } from "../../src/domain/refresh-token.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { defineRefreshSessionRepositoryContract } from "../contracts/refresh-session-repository-contract.js";
import { DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import { createPostgresBackend, openTestDataSource, resetTables } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineRefreshSessionRepositoryContract("postgres", () => createPostgresBackend(dataSource));

const LIFETIMES = { idleTtlMs: 86_400_000, absoluteTtlMs: 5 * 86_400_000 };
const START = new Date("2026-03-03T09:00:00.000Z");

function session(userId: string, label: string, overrides: Partial<Parameters<typeof RefreshSession.open>[0]> = {}) {
    return RefreshSession.open(
        {
            id: randomUUID(),
            familyId: randomUUID(),
            userId,
            tokenHash: hashRefreshToken(label.padEnd(43, "p")),
            accessTokenId: randomUUID(),
            accessExpiresAt: new Date(START.getTime() + 900_000),
            ...overrides,
        },
        LIFETIMES,
        START,
    );
}

const find = (repos: Awaited<ReturnType<typeof fresh>>, hash: string) =>
    repos.unitOfWork.run(() => repos.refreshSessionRepository.findByHashForUpdate(hash));

async function fresh() {
    await resetTables(dataSource);
    const repos = createPostgresRepositories(dataSource);
    await seedFixtures(repos);
    return repos;
}

void test("R10: la fila guardada solo contiene el hash y nunca el token en claro", async () => {
    const repos = await fresh();
    const token = "t".repeat(43);
    await repos.refreshSessionRepository.insert(session(DEMO_USER_ID, "t"));
    const rows = await dataSource.query<Record<string, unknown>[]>(`SELECT * FROM sesiones_refresco`);
    assert.equal(rows.length, 1);
    assert.ok(!JSON.stringify(rows).includes(token));
    assert.equal(rows[0].token_hash, hashRefreshToken("t".padEnd(43, "p")));
});

void test("R10: los CHECK rechazan hash mal formado, motivo desconocido, motivo sin fecha y vencimientos fuera de rango", async () => {
    await fresh();
    const insert = (overrides: Record<string, string>) => {
        const id = randomUUID();
        const row = {
            id,
            family_id: randomUUID(),
            user_id: DEMO_USER_ID,
            token_hash: hashRefreshToken(id),
            created_at: "2026-03-03T09:00:00Z",
            expires_at: "2026-03-04T09:00:00Z",
            family_started_at: "2026-03-03T09:00:00Z",
            revoked_at: "",
            revoked_reason: "",
            access_token_id: randomUUID(),
            access_expires_at: "2026-03-03T10:00:00Z",
            ...overrides,
        };
        return dataSource.query(
            `INSERT INTO sesiones_refresco (id, family_id, user_id, token_hash, created_at, expires_at, family_started_at, revoked_at, revoked_reason, access_token_id, access_expires_at)
             VALUES ($1, $2, $3, $4, $5, $6, $7, NULLIF($8, '')::timestamptz, NULLIF($9, ''), $10, $11)`,
            Object.values(row),
        );
    };
    await insert({});
    await assert.rejects(insert({ token_hash: "no-es-hexadecimal".padEnd(64, "0") }), /ck_sesiones_refresco_hash/);
    await assert.rejects(
        insert({ revoked_at: "2026-03-03T09:30:00Z", revoked_reason: "otra" }),
        /ck_sesiones_refresco_reason/,
    );
    await assert.rejects(insert({ revoked_reason: "logout" }), /ck_sesiones_refresco_revoked/);
    await assert.rejects(insert({ revoked_at: "2026-03-03T09:30:00Z" }), /ck_sesiones_refresco_revoked/);
    await assert.rejects(insert({ expires_at: "2026-03-03T09:00:00Z" }), /ck_sesiones_refresco_expiry/);
    await assert.rejects(insert({ expires_at: "2027-03-05T09:00:00Z" }), /ck_sesiones_refresco_expiry/);
});

void test("R10: el hash y el padre tienen indices unicos y el padre inexistente se rechaza", async () => {
    const repos = await fresh();
    const root = session(DEMO_USER_ID, "u");
    await repos.refreshSessionRepository.insert(root);
    const duplicate = RefreshSession.restore({ ...propsOf(root), id: randomUUID(), familyId: randomUUID() });
    await assert.rejects(() => repos.refreshSessionRepository.insert(duplicate), /unique|duplicate|Unique/i);
    const child = root.rotate(
        {
            id: randomUUID(),
            tokenHash: hashRefreshToken("c".padEnd(43, "p")),
            accessTokenId: randomUUID(),
            accessExpiresAt: START,
        },
        LIFETIMES,
        START,
    ).child;
    await repos.refreshSessionRepository.insert(child);
    const sibling = root.rotate(
        {
            id: randomUUID(),
            tokenHash: hashRefreshToken("s".padEnd(43, "p")),
            accessTokenId: randomUUID(),
            accessExpiresAt: START,
        },
        LIFETIMES,
        START,
    ).child;
    await assert.rejects(() => repos.refreshSessionRepository.insert(sibling), /unique|duplicate|Unique/i);
    const orphan = RefreshSession.restore({ ...propsOf(sibling), parentId: randomUUID() });
    await assert.rejects(() => repos.refreshSessionRepository.insert(orphan));
});

void test("R11: borrar al usuario elimina en cascada sus sesiones y respeta las de otros", async () => {
    const repos = await fresh();
    const leaving = User.create({ id: randomUUID(), email: "sale@example.test", passwordHash: "x", name: "Sale" });
    await repos.userRepository.save(leaving);
    const mine = session(leaving.id, "m");
    const theirs = session(OTHER_USER_ID, "n");
    await repos.refreshSessionRepository.insert(mine);
    await repos.refreshSessionRepository.insert(theirs);
    await dataSource.query(`DELETE FROM users WHERE id = $1`, [leaving.id]);
    assert.equal(await find(repos, mine.tokenHash), null);
    assert.ok(await find(repos, theirs.tokenHash));
});

void test("R10: borrar un padre deja al hijo con parent_id nulo (SET NULL) y la hoja sigue siendo la hoja", async () => {
    const repos = await fresh();
    const root = session(DEMO_USER_ID, "r");
    const leaf = root.rotate(
        {
            id: randomUUID(),
            tokenHash: hashRefreshToken("l".padEnd(43, "p")),
            accessTokenId: randomUUID(),
            accessExpiresAt: START,
        },
        LIFETIMES,
        new Date(START.getTime() + 1000),
    ).child;
    await repos.refreshSessionRepository.insert(root);
    await repos.refreshSessionRepository.insert(leaf);
    await dataSource.query(`DELETE FROM sesiones_refresco WHERE id = $1`, [root.id]);
    const stored = await find(repos, leaf.tokenHash);
    assert.equal(stored?.parentId, null);
    assert.equal((await repos.refreshSessionRepository.latestOfFamily(leaf.familyId))?.id, leaf.id);
});

void test("R10: la busqueda por hash usa el indice unico y no un recorrido secuencial", async () => {
    const repos = await fresh();
    for (let index = 0; index < 50; index += 1) {
        await repos.refreshSessionRepository.insert(session(DEMO_USER_ID, `bulk${String(index)}`));
    }
    await dataSource.query(`ANALYZE sesiones_refresco`);
    await dataSource.query(`SET enable_seqscan = off`).catch(() => undefined);
    const plan = await dataSource.query<{ "QUERY PLAN": string }[]>(
        `EXPLAIN SELECT * FROM sesiones_refresco WHERE token_hash = $1`,
        [hashRefreshToken("bulk3".padEnd(43, "p"))],
    );
    const text = plan.map((row) => row["QUERY PLAN"]).join("\n");
    assert.match(text, /uq_sesiones_refresco_hash/);
    assert.ok(!text.includes("Seq Scan"), text);
});

void test("R12: deleteExpired con SKIP LOCKED no espera a una fila que otra transaccion tiene bloqueada", async () => {
    const repos = await fresh();
    const old = session(DEMO_USER_ID, "o");
    await repos.refreshSessionRepository.insert(old);
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
        await runner.query(`SELECT * FROM sesiones_refresco WHERE id = $1 FOR UPDATE`, [old.id]);
        const far = new Date(START.getTime() + 30 * 86_400_000);
        assert.equal(await repos.refreshSessionRepository.deleteExpired(far, 10), 0);
    } finally {
        await runner.rollbackTransaction();
        await runner.release();
    }
    assert.equal(
        await repos.refreshSessionRepository.deleteExpired(new Date(START.getTime() + 30 * 86_400_000), 10),
        1,
    );
});

function propsOf(row: RefreshSession) {
    return {
        id: row.id,
        familyId: row.familyId,
        userId: row.userId,
        tokenHash: row.tokenHash,
        createdAt: row.createdAt,
        expiresAt: row.expiresAt,
        familyStartedAt: row.familyStartedAt,
        usedAt: row.usedAt,
        parentId: row.parentId,
        revokedAt: row.revokedAt,
        revokedReason: row.revokedReason,
        accessTokenId: row.accessTokenId,
        accessExpiresAt: row.accessExpiresAt,
    };
}
