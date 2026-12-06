import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { SecurityAuditLimiter } from "../../src/application/security-audit-limiter.js";
import { BestEffortSecurityAuditRecorder } from "../../src/application/security-audit-recorder.js";
import type { SecurityAuditRecorder } from "../../src/application/security-audit-recorder.js";
import { SubjectFingerprint } from "../../src/application/security-subject-fingerprint.js";
import { User } from "../../src/domain/entities/user.js";
import { UserRole } from "../../src/domain/enums.js";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { sqlStringList } from "../../src/infrastructure/postgres/schemas/sql-literals.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { defineSecurityAuditRepositoryContract } from "../contracts/security-audit-repository-contract.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { makeAuditEntry } from "../support/audit-log.js";
import { makeSecurityEntry } from "../support/security-audit.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineSecurityAuditRepositoryContract("postgres", () => createPostgresBackend(dataSource));

type Repos = ReturnType<typeof createPostgresRepositories>;

async function freshRepos(): Promise<Repos> {
    await createPostgresBackend(dataSource);
    return createPostgresRepositories(dataSource);
}

const scalar = async (sql: string, params: unknown[] = []): Promise<number> => {
    const [row] = await dataSource.query<{ count: string }[]>(sql, params);
    return Number(row.count);
};
const securityRows = () => scalar(`SELECT count(*) FROM audit_logs WHERE evento_id IS NULL`);
const DOMAIN_ACTIONS = sqlStringList(Object.values(DomainEventType));

void test("R7: una fila de seguridad escrita con la transaccion de negocio abierta sobrevive a su rollback y la de dominio no", async () => {
    const repos = await freshRepos();
    const entry = makeSecurityEntry({ action: "auth.login_throttled", reason: "rate_limited" });
    await assert.rejects(
        () =>
            repos.unitOfWork.run(async () => {
                await repos.auditLogRepository.append(makeAuditEntry());
                await repos.securityAuditRepository.append(entry);
                // Otra conexion ya ve la fila de seguridad confirmada mientras la de negocio sigue abierta.
                assert.equal(await securityRows(), 1);
                assert.equal(await scalar(`SELECT count(*) FROM audit_logs WHERE evento_id IS NOT NULL`), 0);
                throw new Error("revierte");
            }),
        /revierte/,
    );
    assert.equal(await securityRows(), 1);
    assert.equal(await scalar(`SELECT count(*) FROM audit_logs WHERE evento_id IS NOT NULL`), 0);
    const page = await repos.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 10 });
    assert.deepEqual(
        page.items.map((record) => [record.kind, record.entry.id]),
        [["security", entry.id]],
    );
});

void test("R7: la escritura de seguridad dentro del alcance asincrono de una transaccion activa se confirma por otra conexion", async () => {
    const repos = await freshRepos();
    let seenOutside = 0;
    await assert.rejects(() =>
        repos.unitOfWork.run(async () => {
            await Promise.all([1, 2, 3].map(() => repos.securityAuditRepository.append(makeSecurityEntry())));
            seenOutside = await securityRows();
            throw new Error("revierte");
        }),
    );
    assert.equal(seenOutside, 3);
    assert.equal(await securityRows(), 3);
});

void test("R13: UPDATE de cada columna y DELETE de una fila de seguridad se rechazan con la fila intacta; TRUNCATE sigue permitido", async () => {
    const repos = await freshRepos();
    const entry = makeSecurityEntry({
        action: "access.denied",
        reason: "policy_rule",
        resource: "GET /x",
        subject: null,
    });
    await repos.securityAuditRepository.append(entry);
    const columns = [
        "id",
        "seq",
        "evento_id",
        "accion",
        "entidad",
        "entidad_id",
        "grupo_id",
        "actor_id",
        "ip",
        "ocurrido_en",
        "antes",
        "despues",
        "resultado",
        "motivo",
        "recurso",
        "sujeto",
    ];
    for (const column of columns) {
        await assert.rejects(
            () => dataSource.query(`UPDATE audit_logs SET ${column} = ${column} WHERE id = $1`, [entry.id]),
            (error: unknown) =>
                String(error).includes("append-only") &&
                (error as { driverError?: { code?: string } }).driverError?.code === "23001",
            column,
        );
    }
    await assert.rejects(() => dataSource.query(`DELETE FROM audit_logs WHERE id = $1`, [entry.id]), /append-only/);
    const [row] = await dataSource.query<{ motivo: string; recurso: string }[]>(
        `SELECT motivo, recurso FROM audit_logs WHERE id = $1`,
        [entry.id],
    );
    assert.deepEqual(row, { motivo: "policy_rule", recurso: "GET /x" });
    await dataSource.query(`TRUNCATE TABLE audit_logs`);
    assert.equal(await securityRows(), 0);
});

interface Booted {
    repos: Repos;
    running: RunningApp;
    admin: { token: string; id: string };
    member: { token: string; id: string };
    reader: { token: string; id: string };
    call: (
        method: string,
        path: string,
        who?: { token: string },
        body?: unknown,
    ) => Promise<{ status: number; headers: Headers; body: Record<string, unknown> }>;
}

async function boot(recorder?: (repos: Repos) => SecurityAuditRecorder): Promise<Booted> {
    const repos = await freshRepos();
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });
    const hasher = fastPasswordHasher();
    const running = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            auth: { userRepository: repos.userRepository, passwordHasher: hasher, tokenService },
            ...(recorder && { securityAuditRecorder: recorder(repos) }),
        }),
    );
    const add = async (role: UserRole, email: string) => {
        const user = User.create({
            id: randomUUID(),
            email,
            passwordHash: await hasher.hash("Clave1234"),
            name: email,
            role,
        });
        await repos.userRepository.save(user);
        return { id: user.id, token: (await tokenService.sign(user.id)).accessToken };
    };
    const call: Booted["call"] = async (method, path, who, body) => {
        const response = await fetch(`${running.baseURL}${path}`, {
            method,
            headers: { ...(who ? { authorization: `Bearer ${who.token}` } : {}), "content-type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return {
            status: response.status,
            headers: response.headers,
            body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
        };
    };
    return {
        repos,
        running,
        call,
        admin: await add(UserRole.HOUSEHOLD_ADMIN, "admin-seg@example.test"),
        member: await add(UserRole.MEMBER, "miembro-seg@example.test"),
        reader: await add(UserRole.READER, "lector-seg@example.test"),
    };
}

void test("R22: sobre Postgres un login fallido y exitoso, un 403 por rol y por hogar ajeno aparecen para el admin y nunca el correo", async () => {
    const app = await boot();
    try {
        const wrong = await app.call("POST", "/api/v1/auth/login", undefined, {
            email: "miembro-seg@example.test",
            password: "Incorrecta99",
        });
        const ghost = await app.call("POST", "/api/v1/auth/login", undefined, {
            email: "fantasma-seg@example.test",
            password: "Incorrecta99",
        });
        assert.equal(wrong.status, 401);
        assert.deepEqual(wrong.body, ghost.body);
        assert.equal(
            (
                await app.call("POST", "/api/v1/auth/login", undefined, {
                    email: "miembro-seg@example.test",
                    password: "Clave1234",
                })
            ).status,
            200,
        );
        assert.equal((await app.call("POST", "/api/v1/gastos", app.reader, {})).status, 403);
        const home = await app.call("POST", "/api/v1/grupohogares", app.member, { name: "Casa" });
        assert.equal(home.status, 201);
        const stranger = await app.call("GET", `/api/v1/grupohogares/${String(home.body.id)}`, app.reader);
        assert.equal(stranger.status, 403);

        const listed = await app.call("GET", "/api/v1/audit-logs?resultado=failure", app.admin);
        assert.equal(listed.status, 200);
        const items = listed.body.data as { action: string; reason: string; subject: string; actorId: string | null }[];
        assert.deepEqual(items.map((item) => item.reason).sort(), ["bad_password", "unknown_subject"]);
        assert.ok(items.every((item) => /^[0-9a-f]{16}$/.test(item.subject)));
        const denied = (await app.call("GET", "/api/v1/audit-logs?accion=access.denied&order=asc", app.admin)).body
            .data as {
            reason: string;
            resource: string;
            actorId: string;
            entityId: string | null;
        }[];
        assert.deepEqual(
            denied.map((item) => [item.reason, item.resource, item.actorId]),
            [
                ["insufficient_role", "POST /api/v1/gastos", app.reader.id],
                ["not_owner_or_member", "GET /api/v1/grupohogares/:id", app.reader.id],
            ],
        );
        assert.equal(denied[1].entityId, String(home.body.id));
        assert.equal(
            (
                (await app.call("GET", "/api/v1/audit-logs?accion=auth.login_succeeded", app.admin)).body
                    .data as unknown[]
            ).length,
            1,
        );

        assert.equal((await app.call("GET", "/api/v1/audit-logs", app.member)).status, 403);
        assert.equal((await app.call("GET", "/api/v1/audit-logs")).status, 401);
        const dump = await dataSource.query<{ row: string }[]>(`SELECT to_json(a)::text AS row FROM audit_logs a`);
        assert.ok(dump.length >= 6);
        for (const { row } of dump) {
            assert.doesNotMatch(row, /example\.test|Clave1234|Incorrecta99|eyJ/);
        }
    } finally {
        await app.running.close();
    }
});

void test("R8: el anti-join eventos <-> entradas de dominio sigue vacio en ambos sentidos tras mezclar negocio, logins fallidos y 403", async () => {
    const app = await boot();
    try {
        for (let index = 0; index < 4; index += 1) {
            const created = await app.call("POST", "/api/v1/accounts", app.member, {
                name: `Cuenta ${String(index)}`,
                type: "DEBIT",
            });
            assert.equal(created.status, 201);
            await app.call("POST", "/api/v1/auth/login", undefined, {
                email: `nadie${String(index)}@example.test`,
                password: "Incorrecta99",
            });
            assert.equal((await app.call("POST", "/api/v1/gastos", app.reader, {})).status, 403);
        }
        assert.equal(
            await scalar(
                `SELECT count(*) FROM eventos_dominio e LEFT JOIN audit_logs a ON a.evento_id = e.id WHERE a.id IS NULL`,
            ),
            0,
        );
        assert.equal(
            await scalar(
                `SELECT count(*) FROM audit_logs a LEFT JOIN eventos_dominio e ON e.id = a.evento_id WHERE e.id IS NULL AND a.accion IN (${DOMAIN_ACTIONS})`,
            ),
            0,
        );
        assert.equal(
            await scalar(`SELECT count(*) FROM audit_logs WHERE accion IN (${DOMAIN_ACTIONS})`),
            await scalar(`SELECT count(*) FROM eventos_dominio`),
        );
        assert.equal(
            await scalar(
                `SELECT count(*) FROM audit_logs WHERE evento_id IS NOT NULL AND accion NOT IN (${DOMAIN_ACTIONS})`,
            ),
            0,
        );
        assert.equal(await securityRows(), 8);
    } finally {
        await app.running.close();
    }
});

void test("R9: una base que rechaza el INSERT de seguridad deja el 401 y el 403 como estaban", async () => {
    const failing = {
        append: () =>
            dataSource
                .query(
                    `INSERT INTO audit_logs (id, accion, entidad, ocurrido_en) VALUES ('${randomUUID()}', 'auth.inventada', 'auth', now())`,
                )
                .then(() => {
                    throw new Error("deberia haber fallado");
                }),
    };
    const app = await boot(
        () =>
            new BestEffortSecurityAuditRecorder({
                repository: failing,
                fingerprint: SubjectFingerprint.derive({}),
            }),
    );
    const original = console.error;
    const lines: string[] = [];
    console.error = (line: unknown) => {
        lines.push(String(line));
    };
    try {
        const login = await app.call("POST", "/api/v1/auth/login", undefined, {
            email: "miembro-seg@example.test",
            password: "Incorrecta99",
        });
        assert.equal(login.status, 401);
        const denied = await app.call("POST", "/api/v1/gastos", app.reader, {});
        assert.equal(denied.status, 403);
        assert.deepEqual(denied.body, {
            error: { code: "forbidden", message: "You are not allowed to perform this action." },
        });
        assert.equal(await securityRows(), 0);
        assert.equal(lines.length, 2);
        assert.ok(
            lines.every((line) => line.includes("security_audit_write_failed") && !line.includes("example.test")),
        );
    } finally {
        console.error = original;
        await app.running.close();
    }
});

void test("R10: una rafaga de 400 peticiones concurrentes con 403 y logins fallidos acota las filas y conserva los estados", async () => {
    const fixed = new Date("2026-11-22T12:00:00.000Z");
    const app = await boot(
        (repos) =>
            new BestEffortSecurityAuditRecorder({
                repository: repos.securityAuditRepository,
                fingerprint: SubjectFingerprint.derive({}),
                limiter: new SecurityAuditLimiter(undefined, () => fixed),
            }),
    );
    try {
        const requests = Array.from({ length: 400 }, (_, index) =>
            index % 2 === 0
                ? app.call("POST", "/api/v1/gastos", app.reader, {})
                : app.call("POST", "/api/v1/auth/login", undefined, {
                      email: `rafaga${String(index)}@example.test`,
                      password: "Incorrecta99",
                  }),
        );
        const replies = await Promise.all(requests);
        const denied = replies.filter((_, index) => index % 2 === 0);
        const logins = replies.filter((_, index) => index % 2 === 1);
        assert.ok(denied.every((reply) => reply.status === 403));
        assert.ok(logins.every((reply) => reply.status === 401 || reply.status === 429));
        assert.ok(
            logins.filter((reply) => reply.status === 429).every((reply) => reply.headers.get("retry-after") !== null),
        );
        const rows = await securityRows();
        // 30 por IP mas, a lo sumo, un marcador por clave y por IP; nunca mas de los 300 globales.
        assert.ok(rows >= 5 && rows <= 30 + 1 + 3, String(rows));
        assert.ok(rows <= 300);
        assert.ok((await scalar(`SELECT count(*) FROM audit_logs WHERE accion = 'security.audit_suppressed'`)) >= 1);
        const listed = await app.call("GET", "/api/v1/audit-logs?limit=100", app.admin);
        assert.equal(listed.status, 200);
        assert.equal(listed.body.total, rows);
    } finally {
        await app.running.close();
    }
});
