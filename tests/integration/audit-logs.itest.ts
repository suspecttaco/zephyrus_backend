import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource, QueryRunner } from "typeorm";
import { AuditLogSink } from "../../src/application/audit-log-sink.js";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { DomainEventDraft, TransactionalEventSink } from "../../src/application/domain-event-recorder.js";
import { Account } from "../../src/domain/entities/account.js";
import type { AuditEntry } from "../../src/domain/entities/audit-entry.js";
import { Group } from "../../src/domain/entities/group.js";
import { User } from "../../src/domain/entities/user.js";
import { GroupRole, AccountType, UserRole } from "../../src/domain/enums.js";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import { ForeignKeyViolationError, PersistenceError, UniqueConstraintViolationError } from "../../src/domain/errors.js";
import type { IAuditLogRepository } from "../../src/domain/repositories/audit-log-repository.js";
import { sqlStringList } from "../../src/infrastructure/postgres/schemas/sql-literals.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { PostgresAuditLogRepository } from "../../src/infrastructure/postgres/postgres-audit-log-repository.js";
import { PostgresEventRepository } from "../../src/infrastructure/postgres/postgres-event-repository.js";
import { PostgresUnitOfWork } from "../../src/infrastructure/postgres/postgres-unit-of-work.js";
import { TransactionContext } from "../../src/infrastructure/postgres/transaction-context.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { defineAdminAuditVisibilityContract } from "../contracts/admin-visibility-contract.js";
import { defineAuditLogRepositoryContract } from "../contracts/audit-log-repository-contract.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { allEntries, makeAuditEntry } from "../support/audit-log.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineAuditLogRepositoryContract("postgres", () => createPostgresBackend(dataSource));

type Repos = ReturnType<typeof createPostgresRepositories>;

async function freshRepos(): Promise<Repos> {
    await createPostgresBackend(dataSource);
    return createPostgresRepositories(dataSource);
}

const count = async (table: "eventos_dominio" | "audit_logs"): Promise<number> => {
    const [row] = await dataSource.query<{ count: string }[]>(`SELECT count(*) FROM ${table}`);
    return Number(row.count);
};

const draft = (overrides: Partial<DomainEventDraft> = {}): DomainEventDraft => ({
    type: DomainEventType.ACCOUNT_CREATED,
    aggregateId: randomUUID(),
    groupId: null,
    context: { ownerUserId: DEMO_USER_ID, ipAddress: "127.0.0.1" },
    after: { id: "x" },
    ...overrides,
});

function recorderFor(
    repos: Repos,
    audit: IAuditLogRepository = repos.auditLogRepository,
    extra: TransactionalEventSink[] = [],
) {
    return new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
        sinks: [new AuditLogSink(audit), ...extra],
    });
}

const DOMAIN_ACTIONS_SQL = sqlStringList(Object.values(DomainEventType));

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function assertAntiJoinEmpty(): Promise<void> {
    const [eventsWithoutEntry] = await dataSource.query<{ count: string }[]>(
        `SELECT count(*) FROM eventos_dominio e LEFT JOIN audit_logs a ON a.evento_id = e.id WHERE a.id IS NULL`,
    );
    const [entriesWithoutEvent] = await dataSource.query<{ count: string }[]>(
        `SELECT count(*) FROM audit_logs a LEFT JOIN eventos_dominio e ON e.id = a.evento_id WHERE e.id IS NULL AND a.resultado = 'success' AND a.accion IN (${DOMAIN_ACTIONS_SQL})`,
    );
    assert.equal(Number(eventsWithoutEntry.count), 0, "evento sin entrada de auditoria");
    assert.equal(Number(entriesWithoutEvent.count), 0, "entrada de auditoria sin evento");
    const [domainEntries] = await dataSource.query<{ count: string }[]>(
        `SELECT count(*) FROM audit_logs WHERE accion IN (${DOMAIN_ACTIONS_SQL})`,
    );
    assert.equal(Number(domainEntries.count), await count("eventos_dominio"));
    const [mismatch] = await dataSource.query<{ count: string }[]>(
        `SELECT count(*) FROM eventos_dominio e JOIN audit_logs a ON a.evento_id = e.id
         WHERE a.accion <> e.tipo OR a.entidad <> e.agregado OR a.entidad_id <> e.agregado_id
            OR a.grupo_id IS DISTINCT FROM e.grupo_id OR a.actor_id <> e.actor_id
            OR a.ip IS DISTINCT FROM e.ip OR a.ocurrido_en <> e.ocurrido_en
            OR a.antes IS DISTINCT FROM e.antes OR a.despues IS DISTINCT FROM e.despues`,
    );
    assert.equal(Number(mismatch.count), 0, "campos distintos entre evento y entrada");
}

void test("R10: la base rechaza UPDATE de cada columna y DELETE por fila con restrict_violation y la fila queda intacta", async () => {
    const repos = await freshRepos();
    const entry = makeAuditEntry({ before: { a: 1 }, after: { a: 2 } });
    await repos.auditLogRepository.append(entry);
    const updates: [string, string, unknown[]][] = [
        ["id", `id = $2`, [randomUUID()]],
        ["evento_id", `evento_id = $2`, [randomUUID()]],
        ["accion", `accion = $2`, ["account.deleted"]],
        ["entidad", `entidad = $2`, ["account"]],
        ["entidad_id", `entidad_id = $2`, [randomUUID()]],
        ["grupo_id", `grupo_id = $2`, [randomUUID()]],
        ["actor_id", `actor_id = $2`, [randomUUID()]],
        ["ip", `ip = $2`, ["otra"]],
        ["ocurrido_en", `ocurrido_en = $2`, [new Date()]],
        ["antes", `antes = $2::jsonb`, ["{}"]],
        ["despues", `despues = $2::jsonb`, ["{}"]],
        ["seq", `seq = $2`, [999]],
    ];
    for (const [column, assignment, params] of updates) {
        await assert.rejects(
            dataSource.query(`UPDATE audit_logs SET ${assignment} WHERE id = $1`, [entry.id, ...params]),
            (error: { code?: string; message: string }) => {
                assert.equal(error.code, "23001", column);
                assert.match(error.message, /audit_logs es append-only/, column);
                return true;
            },
            column,
        );
    }
    await assert.rejects(dataSource.query(`UPDATE audit_logs SET ip = 'x'`), /audit_logs es append-only/);
    await assert.rejects(
        dataSource.query(`DELETE FROM audit_logs WHERE id = $1`, [entry.id]),
        (error: { code?: string; message: string }) => {
            assert.equal(error.code, "23001");
            assert.match(error.message, /audit_logs es append-only/);
            return true;
        },
    );
    await assert.rejects(dataSource.query(`DELETE FROM audit_logs`), /audit_logs es append-only/);
    assert.equal(await count("audit_logs"), 1);
    const [stored] = (await repos.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 5 })).items;
    assert.deepEqual(stored.entry.toProps(), entry.toProps());
});

void test("R10: el rechazo tambien ocurre dentro de una transaccion y la deja abortada, sin perder lo ya confirmado", async () => {
    const repos = await freshRepos();
    const entry = makeAuditEntry();
    await repos.auditLogRepository.append(entry);
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.auditLogRepository.append(makeAuditEntry());
            await dataSource.manager.query(`UPDATE audit_logs SET ip = 'x'`);
        }),
        (error: unknown) => {
            assert.ok(error instanceof PersistenceError);
            assert.equal((error.cause as { sqlState: string | null }).sqlState, "23001");
            return true;
        },
    );
    assert.equal(await count("audit_logs"), 1);
});

void test("R10: TRUNCATE (limpieza de pruebas) no dispara el trigger por fila y la secuencia reinicia", async () => {
    const repos = await freshRepos();
    await repos.auditLogRepository.append(makeAuditEntry());
    await dataSource.query(`TRUNCATE TABLE audit_logs RESTART IDENTITY`);
    assert.equal(await count("audit_logs"), 0);
    assert.equal((await repos.auditLogRepository.append(makeAuditEntry())).sequence, 1);
});

void test("R9: la base rechaza acciones y entidades fuera del catalogo, estados que no son objetos y un evento repetido", async () => {
    await freshRepos();
    const insert = (accion: string, entidad: string, antes: string | null = null, eventId = randomUUID()) =>
        dataSource.query(
            `INSERT INTO audit_logs (id, evento_id, accion, entidad, entidad_id, actor_id, ocurrido_en, antes)
             VALUES ($1, $2, $3, $4, $5, $6, now(), $7::jsonb)`,
            [randomUUID(), eventId, accion, entidad, randomUUID(), randomUUID(), antes],
        );
    await assert.rejects(insert("expense.exploded", "expense"), /ck_audit_logs_accion/);
    await assert.rejects(insert("expense.created", "settlement"), /ck_audit_logs_entidad/);
    await assert.rejects(insert("expense.created", "grupo"), /ck_audit_logs_entidad/);
    await assert.rejects(insert("expense.created", "expense", `"texto"`), /ck_audit_logs_antes/);
    await assert.rejects(insert("expense.created", "expense", "[1]"), /ck_audit_logs_antes/);
    const repeated = randomUUID();
    await insert("expense.created", "expense", null, repeated);
    await assert.rejects(insert("expense.created", "expense", null, repeated), /uq_audit_logs_evento/);
    assert.equal(await count("audit_logs"), 1);
});

void test("R9/R10: sin claves foraneas la bitacora sobrevive al borrado del usuario, del hogar y del evento", async () => {
    const repos = await freshRepos();
    const user = User.create({
        id: randomUUID(),
        email: "borrar-auditoria@example.test",
        passwordHash: "not-a-real-hash",
        name: "Borrar",
        role: UserRole.MEMBER,
    });
    await repos.userRepository.save(user);
    const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: user.id });
    await repos.groupRepository.save(group);
    await repos.auditLogRepository.append(makeAuditEntry({ actorId: user.id, groupId: group.id }));
    await repos.auditLogRepository.append(makeAuditEntry({ actorId: randomUUID(), groupId: randomUUID() }));
    await dataSource.query(`DELETE FROM grupos_hogar WHERE id = $1`, [group.id]);
    await dataSource.query(`DELETE FROM users WHERE id = $1`, [user.id]);
    await dataSource.query(`TRUNCATE TABLE eventos_dominio`);
    assert.equal(await count("audit_logs"), 2);
});

void test("R5: un rollback tras el record no deja evento ni entrada huerfanos y la secuencia no es contigua", async () => {
    const repos = await freshRepos();
    const recorder = recorderFor(repos);
    await repos.unitOfWork.run(() => recorder.record(draft()));
    const kept = (await repos.auditLogRepository.search({ visibility: { kind: "all" }, page: 1, limit: 5 })).items[0]
        .sequence;
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await recorder.record(draft());
            await recorder.record(draft());
            throw new Error("falla despues del record");
        }),
        /falla despues del record/,
    );
    assert.deepEqual([await count("eventos_dominio"), await count("audit_logs")], [1, 1]);
    await repos.unitOfWork.run(() => recorder.record(draft()));
    const sequences = (
        await repos.auditLogRepository.search({
            visibility: { kind: "all" },
            page: 1,
            limit: 10,
            sortBy: "sequence",
            order: "asc",
        })
    ).items.map((stored) => stored.sequence);
    assert.equal(sequences[0], kept);
    assert.ok(sequences[1] >= kept + 3, `huecos esperados: ${sequences.join(",")}`);
    await assertAntiJoinEmpty();
});

void test("R5: una violacion posterior al record (clave foranea) revierte evento y entrada", async () => {
    const repos = await freshRepos();
    const recorder = recorderFor(repos);
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await recorder.record(draft());
            await repos.accountRepository.save(
                Account.create({ id: randomUUID(), userId: randomUUID(), name: "huerfana", type: AccountType.DEBIT }),
            );
        }),
        ForeignKeyViolationError,
    );
    assert.deepEqual([await count("eventos_dominio"), await count("audit_logs")], [0, 0]);
});

void test("R5: un append de auditoria que lanza revierte la cuenta, el evento y la entrada ya escrita", async () => {
    const repos = await freshRepos();
    const throwing: IAuditLogRepository = {
        append: async (entry: AuditEntry) => {
            await repos.auditLogRepository.append(entry);
            throw new Error("auditoria rota");
        },
        eraseActor: () => Promise.resolve(),
        search: (query) => repos.auditLogRepository.search(query),
    };
    const recorder = recorderFor(repos, throwing);
    const account = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Cuenta", type: AccountType.DEBIT });
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.accountRepository.save(account);
            await recorder.record(draft({ aggregateId: account.id }));
        }),
        /auditoria rota/,
    );
    assert.equal(await repos.accountRepository.findById(account.id), null);
    assert.deepEqual([await count("eventos_dominio"), await count("audit_logs")], [0, 0]);
});

void test("R4/R5: una entrada repetida para el mismo evento viola uq_audit_logs_evento y revierte la operacion completa", async () => {
    const repos = await freshRepos();
    const twice: TransactionalEventSink = new AuditLogSink(repos.auditLogRepository);
    const recorder = recorderFor(repos, repos.auditLogRepository, [twice]);
    const account = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Cuenta", type: AccountType.DEBIT });
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.accountRepository.save(account);
            await recorder.record(draft({ aggregateId: account.id }));
        }),
        UniqueConstraintViolationError,
    );
    assert.equal(await repos.accountRepository.findById(account.id), null);
    assert.deepEqual([await count("eventos_dominio"), await count("audit_logs")], [0, 0]);
});

void test("R5: un intento descartado por reintento de serializacion no duplica entradas y deja una por evento", async () => {
    const context = new TransactionContext(dataSource);
    const events = new PostgresEventRepository(context);
    const audit = new PostgresAuditLogRepository(context);
    let attempts = 0;
    const flaky = {
        createQueryRunner(): QueryRunner {
            const queryRunner = dataSource.createQueryRunner();
            const realCommit = queryRunner.commitTransaction.bind(queryRunner);
            attempts += 1;
            if (attempts === 1) {
                queryRunner.commitTransaction = () =>
                    Promise.reject(Object.assign(new Error("commit failed"), { code: "40001" }));
            } else {
                queryRunner.commitTransaction = realCommit;
            }
            return queryRunner;
        },
    } as unknown as DataSource;
    await createPostgresBackend(dataSource);
    const unitOfWork = new PostgresUnitOfWork(flaky, context, { sleep: () => Promise.resolve(), baseDelayMs: 0 });
    const recorder = new TransactionalDomainEventRecorder({
        events,
        unitOfWork,
        bus: new DomainEventBus(),
        sinks: [new AuditLogSink(audit)],
    });
    const warn = console.warn;
    console.warn = () => undefined;
    try {
        await unitOfWork.run(async () => {
            await recorder.record(draft());
        });
    } finally {
        console.warn = warn;
    }
    assert.equal(attempts, 2);
    assert.deepEqual([await count("eventos_dominio"), await count("audit_logs")], [1, 1]);
    await assertAntiJoinEmpty();
});

void test("R7: 25 transacciones concurrentes dejan el orden de sequence de auditoria igual al de los eventos", async () => {
    const repos = await freshRepos();
    const recorder = recorderFor(repos);
    await Promise.all(
        Array.from({ length: 25 }, (_, index) =>
            repos.unitOfWork.run(async () => {
                if (index % 2 === 0) await pause(index % 5);
                await recorder.record(draft());
                if (index % 3 === 0) await pause(3);
            }),
        ),
    );
    const events = await repos.eventRepository.readAfter(0, 100);
    const entries = await allEntries(repos.auditLogRepository);
    assert.equal(events.length, 25);
    assert.deepEqual(
        entries.map((stored) => stored.entry.eventId),
        events.map((stored) => stored.event.id),
    );
    const sequences = entries.map((stored) => stored.sequence);
    assert.deepEqual(
        sequences,
        [...sequences].sort((a, b) => a - b),
    );
    assert.equal(new Set(sequences).size, 25);
    await assertAntiJoinEmpty();
});

void test("R6/R11/R13: sobre Postgres los flujos HTTP concilian eventos y entradas, y el endpoint responde 200 al admin, 403 al miembro y 401 al anonimo", async () => {
    const repos = await freshRepos();
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });
    let running: RunningApp | undefined;
    try {
        running = await serve(
            createApp({
                computePool: new InlineComputePool(),
                ...repos,
                ...dormantProjection(repos),
                requestLogging: false,
                auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
            }),
        );
        const baseURL = running.baseURL;
        const add = async (role: UserRole, email: string) => {
            const user = User.create({ id: randomUUID(), email, passwordHash: "not-a-real-hash", name: email, role });
            await repos.userRepository.save(user);
            return { user, token: (await tokenService.sign(user.id)).accessToken };
        };
        const call = async (method: string, path: string, who?: { token: string }, body?: unknown) => {
            const response = await fetch(`${baseURL}${path}`, {
                method,
                headers: {
                    ...(who ? { authorization: `Bearer ${who.token}` } : {}),
                    "content-type": "application/json",
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const text = await response.text();
            return {
                status: response.status,
                headers: response.headers,
                body: (text ? JSON.parse(text) : {}) as Record<string, unknown>,
            };
        };
        const ana = await add(UserRole.MEMBER, "ana-audit@example.test");
        const beto = await add(UserRole.MEMBER, "beto-audit@example.test");
        const admin = await add(UserRole.SYSTEM_ADMIN, "admin-audit@example.test");
        const [category] = (await repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items;
        const home = await call("POST", "/api/v1/grupohogares", ana, { name: "Casa" });
        assert.equal(home.status, 201);
        const groupId = String(home.body.id);
        await repos.groupMembershipRepository.save(
            new GroupMembership({ groupId, userId: admin.user.id, role: GroupRole.READER }),
        );
        const expense = await call("POST", "/api/v1/gastos", ana, {
            groupId,
            categoryId: category.id,
            description: "Compra",
            amountInCents: 100,
            split: [{ userId: ana.user.id, amountInCents: 100 }],
        });
        assert.equal(expense.status, 201, JSON.stringify(expense.body));
        const patched = await call("PATCH", `/api/v1/gastos/${String(expense.body.id)}`, ana, {
            description: "Renombrada",
        });
        assert.equal(patched.status, 200);
        const account = await call("POST", "/api/v1/cuentas", ana, { name: "Ahorro", type: "DEBIT" });
        assert.equal(account.status, 201);
        const role = await call("PATCH", `/api/v1/usuarios/${beto.user.id}/rol`, admin, { role: "READER" });
        assert.equal(role.status, 200);
        const rejected = await call("POST", "/api/v1/gastos", beto, {
            groupId,
            categoryId: category.id,
            description: "Ajeno",
            amountInCents: 5,
            split: [{ userId: beto.user.id, amountInCents: 5 }],
        });
        assert.equal(rejected.status, 403);

        assert.equal(await count("eventos_dominio"), 4);
        await assertAntiJoinEmpty();

        const list = await call("GET", "/api/v1/bitacora", admin);
        assert.equal(list.status, 200);
        assert.equal(list.headers.get("cache-control"), "no-store");
        assert.equal(list.body.total, 4);
        const data = list.body.data as {
            action: string;
            ipAddress: string | null;
            actorId: string;
            before: unknown;
            after: Record<string, unknown> | null;
        }[];
        assert.deepEqual(
            data.map((item) => item.action),
            ["access.denied", "user.role_changed", "expense.updated", "expense.created"],
        );
        for (const item of data) assert.equal(item.ipAddress, "127.0.0.1");
        assert.equal(data[0].after, null);
        assert.deepEqual(data[1].after, { id: beto.user.id, role: "READER" });
        assert.doesNotMatch(JSON.stringify(list.body), /not-a-real-hash|@example\.test|passwordHash/);

        const filtered = await call(
            "GET",
            `/api/v1/bitacora?actor=${ana.user.id}&entidad=expense&limit=1&page=2`,
            admin,
        );
        assert.deepEqual([filtered.body.total, filtered.body.totalPages], [2, 2]);
        const byRange = await call(
            "GET",
            `/api/v1/bitacora?accion=expense.created&from=${encodeURIComponent("2000-01-01T00:00:00Z")}&to=${encodeURIComponent("2999-01-01T00:00:00Z")}`,
            admin,
        );
        assert.equal(byRange.body.total, 1);
        const none = await call("GET", `/api/v1/bitacora?from=${encodeURIComponent("2999-01-01T00:00:00Z")}`, admin);
        assert.equal(none.body.total, 0);
        const ordered = await call("GET", "/api/v1/bitacora?sortBy=occurredAt&order=asc", admin);
        assert.equal((ordered.body.data as { action: string }[])[0].action, "expense.created");

        const personal = await call("GET", "/api/v1/bitacora?entidad=account", admin);
        assert.equal(personal.body.total, 0);
        assert.equal((await call("GET", "/api/v1/bitacora", ana)).status, 403);
        assert.equal((await call("GET", `/api/v1/bitacora?actor=${ana.user.id}`, ana)).status, 403);
        assert.equal((await call("GET", "/api/v1/bitacora", beto)).status, 403);
        assert.equal((await call("GET", "/api/v1/bitacora")).status, 401);
        assert.equal((await call("GET", "/api/v1/bitacora?limit=0", admin)).status, 400);
        assert.equal((await call("POST", "/api/v1/bitacora", admin, {})).status, 405);
        assert.equal(await count("audit_logs"), 8);

        const other = await call("POST", "/api/v1/grupohogares", ana, { name: "Ajena" });
        const foreign = await call("POST", "/api/v1/gastos", ana, {
            groupId: other.body.id,
            categoryId: category.id,
            description: "Fuera",
            amountInCents: 7,
            split: [{ userId: ana.user.id, amountInCents: 7 }],
        });
        assert.equal(foreign.status, 201, JSON.stringify(foreign.body));
        // A las cuatro entradas previas se suman los tres accesos denegados de arriba; la del hogar ajeno no.
        const scoped = await call("GET", "/api/v1/bitacora", admin);
        assert.equal(scoped.body.total, 7);
        assert.doesNotMatch(JSON.stringify(scoped.body), /Fuera/);
    } finally {
        await running?.close();
    }
});

defineAdminAuditVisibilityContract("postgres", () => createPostgresBackend(dataSource));

void test("R3: bitacora con un userId de administrador mal formado devuelve la pagina vacia sin consultar", async () => {
    const repos = await freshRepos();
    await repos.auditLogRepository.append(makeAuditEntry({ action: DomainEventType.EXPENSE_CREATED }));
    const page = await repos.auditLogRepository.search({
        page: 1,
        limit: 10,
        visibility: { kind: "admin", userId: "no-es-uuid", groupIds: [] },
    });
    assert.equal(page.total, 0);
});
