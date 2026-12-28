import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource, QueryRunner } from "typeorm";
import { DomainEventBus } from "../../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../../src/application/domain-event-recorder.js";
import type { DomainEventDraft } from "../../src/application/domain-event-recorder.js";
import { Account } from "../../src/domain/entities/account.js";
import type { StoredDomainEvent } from "../../src/domain/entities/domain-event.js";
import { GroupMembership } from "../../src/domain/entities/group-membership.js";
import { User } from "../../src/domain/entities/user.js";
import { AccountType, GroupRole, UserRole } from "../../src/domain/enums.js";
import { DomainEventType } from "../../src/domain/domain-event-types.js";
import { ForeignKeyViolationError, UniqueConstraintViolationError } from "../../src/domain/errors.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { PostgresEventRepository } from "../../src/infrastructure/postgres/postgres-event-repository.js";
import { PostgresUnitOfWork } from "../../src/infrastructure/postgres/postgres-unit-of-work.js";
import { TransactionContext } from "../../src/infrastructure/postgres/transaction-context.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, serve, testJwtConfig } from "../support/auth-support.js";
import type { RunningApp } from "../support/auth-support.js";
import { defineAdminEventVisibilityContract } from "../contracts/admin-visibility-contract.js";
import { defineEventRepositoryContract } from "../contracts/event-repository-contract.js";
import { DEMO_USER_ID } from "../contracts/fixtures.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { makeEvent } from "../support/domain-events.js";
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

defineEventRepositoryContract("postgres", () => createPostgresBackend(dataSource));

type Repos = ReturnType<typeof createPostgresRepositories>;

async function freshRepos(): Promise<Repos> {
    await createPostgresBackend(dataSource);
    return createPostgresRepositories(dataSource);
}

const eventCount = async (): Promise<number> => {
    const [row] = await dataSource.query<{ count: string }[]>(`SELECT count(*) FROM eventos_dominio`);
    return Number(row.count);
};

const draft = (overrides: Partial<DomainEventDraft> = {}): DomainEventDraft => ({
    type: DomainEventType.ACCOUNT_CREATED,
    aggregateId: randomUUID(),
    groupId: null,
    context: { ownerUserId: DEMO_USER_ID },
    ...overrides,
});

function recorderFor(repos: Repos, bus = new DomainEventBus(), ids?: () => string) {
    return new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus,
        ids,
    });
}

const gate = () => {
    let open!: () => void;
    const promise = new Promise<void>((resolve) => {
        open = resolve;
    });
    return { promise, open };
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

void test("R18: la base rechaza UPDATE y DELETE por fila con el trigger de inmutabilidad", async () => {
    const repos = await freshRepos();
    const event = makeEvent();
    await repos.eventRepository.append(event);
    await assert.rejects(
        dataSource.query(`UPDATE eventos_dominio SET ip = 'otra' WHERE id = $1`, [event.id]),
        /eventos_dominio es append-only/,
    );
    await assert.rejects(
        dataSource.query(`UPDATE eventos_dominio SET payload = '{}'::jsonb`),
        /eventos_dominio es append-only/,
    );
    await assert.rejects(
        dataSource.query(`DELETE FROM eventos_dominio WHERE id = $1`, [event.id]),
        /eventos_dominio es append-only/,
    );
    await assert.rejects(dataSource.query(`DELETE FROM eventos_dominio`), /eventos_dominio es append-only/);
    assert.equal(await eventCount(), 1);
    const [stored] = (await repos.eventRepository.search({ page: 1, limit: 5, visibility: { kind: "all" } })).items;
    assert.equal(stored.event.ipAddress, "127.0.0.1");
});

void test("R18: el rechazo ocurre tambien dentro de una transaccion y la deja abortada", async () => {
    const repos = await freshRepos();
    const event = makeEvent();
    await repos.eventRepository.append(event);
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.eventRepository.append(makeEvent());
            await dataSource.manager.query(`SELECT 1`);
            await repos.accountRepository.save(
                Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "x", type: AccountType.DEBIT }),
            );
            throw new Error("fuerza rollback");
        }),
        /fuerza rollback/,
    );
    assert.equal(await eventCount(), 1);
});

void test("R18: TRUNCATE (limpieza de pruebas) no dispara el trigger por fila", async () => {
    const repos = await freshRepos();
    await repos.eventRepository.append(makeEvent());
    await dataSource.query(`TRUNCATE TABLE eventos_dominio RESTART IDENTITY`);
    assert.equal(await eventCount(), 0);
    const stored = await repos.eventRepository.append(makeEvent());
    assert.equal(stored.sequence, 1);
});

void test("R18: la base rechaza tipos y agregados fuera del catalogo y estados que no son objetos", async () => {
    await freshRepos();
    const insert = (tipo: string, agregado: string, payload = "{}", antes: string | null = null) =>
        dataSource.query(
            `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, actor_id, ocurrido_en, payload, antes)
             VALUES ($1, $2, $3, $4, $5, now(), $6::jsonb, $7::jsonb)`,
            [randomUUID(), tipo, agregado, randomUUID(), randomUUID(), payload, antes],
        );
    await assert.rejects(insert("expense.exploded", "expense"), /ck_eventos_dominio_tipo/);
    await assert.rejects(insert("expense.created", "settlement"), /ck_eventos_dominio_agregado/);
    await assert.rejects(insert("expense.created", "grupo"), /ck_eventos_dominio_agregado/);
    await assert.rejects(insert("expense.created", "expense", "[]"), /ck_eventos_dominio_payload/);
    await assert.rejects(insert("expense.created", "expense", "{}", `"texto"`), /ck_eventos_dominio_antes/);
    await insert("expense.created", "expense");
    for (const tipo of ["loan.registered", "loan.payment_registered", "loan.liquidated"]) await insert(tipo, "loan");
    await assert.rejects(insert("loan.registered", "expense"), /ck_eventos_dominio_agregado/);
    await assert.rejects(insert("loan.forgiven", "loan"), /ck_eventos_dominio_tipo/);
    for (const tipo of ["investment.created", "investment.contribution_registered", "investment.return_registered"]) {
        await insert(tipo, "investment");
    }
    await assert.rejects(insert("investment.created", "loan"), /ck_eventos_dominio_agregado/);
    await assert.rejects(insert("investment.liquidated", "investment"), /ck_eventos_dominio_tipo/);
    for (const tipo of ["shopping_list.created", "shopping_list.item_added", "shopping_list.item_purchased"]) {
        await insert(tipo, "shopping_list");
    }
    await assert.rejects(insert("shopping_list.created", "investment"), /ck_eventos_dominio_agregado/);
    await assert.rejects(insert("shopping_list.closed", "shopping_list"), /ck_eventos_dominio_tipo/);
    for (const tipo of ["created", "updated", "archived", "restored", "deleted"])
        await insert(`contact.${tipo}`, "contact");
    await assert.rejects(insert("contact.created", "account"), /ck_eventos_dominio_agregado/);
    await assert.rejects(insert("contact.linked", "contact"), /ck_eventos_dominio_tipo/);
    for (const tipo of ["created", "updated", "deleted"])
        await insert(`recurring_payment.${tipo}`, "recurring_payment");
    await assert.rejects(insert("recurring_payment.created", "contact"), /ck_eventos_dominio_agregado/);
    await assert.rejects(insert("recurring_payment.confirmed", "recurring_payment"), /ck_eventos_dominio_tipo/);
    assert.equal(await eventCount(), 18);
});

void test("R18: sin claves foraneas, el evento sobrevive al borrado del usuario y de un actor inexistente", async () => {
    const repos = await freshRepos();
    const user = User.create({
        id: randomUUID(),
        email: "borrar@example.test",
        passwordHash: "not-a-real-hash",
        name: "Borrar",
        role: UserRole.MEMBER,
    });
    await repos.userRepository.save(user);
    await repos.eventRepository.append(makeEvent({ actorId: user.id }));
    await repos.eventRepository.append(makeEvent({ actorId: randomUUID(), groupId: randomUUID() }));
    await dataSource.query(`DELETE FROM users WHERE id = $1`, [user.id]);
    assert.equal(await eventCount(), 2);
});

void test("R16: la secuencia se asigna en el orden de commit y el lector no ve la mayor antes que la menor", async () => {
    const repos = await freshRepos();
    const first = makeEvent();
    const second = makeEvent();
    const holdFirst = gate();
    const firstAppended = gate();
    const txA = repos.unitOfWork.run(async () => {
        await repos.eventRepository.append(first);
        firstAppended.open();
        await holdFirst.promise;
    });
    await firstAppended.promise;
    let secondDone = false;
    const txB = repos.unitOfWork.run(async () => {
        await repos.eventRepository.append(second);
        secondDone = true;
    });
    await pause(150);
    assert.equal(secondDone, false, "el candado asesor debe retener la segunda transaccion");
    assert.deepEqual(await repos.eventRepository.readAfter(0, 10), []);
    holdFirst.open();
    await Promise.all([txA, txB]);
    const read = await repos.eventRepository.readAfter(0, 10);
    assert.deepEqual(
        read.map((stored) => stored.event.id),
        [first.id, second.id],
    );
    assert.ok(read[0].sequence < read[1].sequence);
});

void test("R16: un lector por cursor concurrente a 25 transacciones no se salta ningun evento", async () => {
    const repos = await freshRepos();
    const seen: StoredDomainEvent[] = [];
    let cursor = 0;
    const state = { running: true };
    const poller = (async () => {
        while (state.running) {
            const batch = await repos.eventRepository.readAfter(cursor, 7);
            for (const stored of batch) {
                assert.ok(stored.sequence > cursor, "la secuencia debe avanzar");
                cursor = stored.sequence;
                seen.push(stored);
            }
            if (batch.length === 0) await pause(2);
        }
    })();
    const events = Array.from({ length: 25 }, () => makeEvent());
    await Promise.all(
        events.map((event, index) =>
            repos.unitOfWork.run(async () => {
                if (index % 2 === 0) await pause(index % 5);
                await repos.eventRepository.append(event);
                if (index % 3 === 0) await pause(3);
            }),
        ),
    );
    await pause(50);
    state.running = false;
    await poller;
    assert.deepEqual(seen.map((stored) => stored.event.id).sort(), events.map((event) => event.id).sort());
    const sequences = seen.map((stored) => stored.sequence);
    assert.deepEqual(
        sequences,
        [...sequences].sort((a, b) => a - b),
    );
    assert.equal(new Set(sequences).size, 25);
});

void test("R14: un rollback tras el append no deja evento huerfano y la secuencia no es contigua", async () => {
    const repos = await freshRepos();
    const kept = await repos.eventRepository.append(makeEvent());
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.eventRepository.append(makeEvent());
            await repos.eventRepository.append(makeEvent());
            throw new Error("falla despues del append");
        }),
        /falla despues del append/,
    );
    assert.equal(await eventCount(), 1);
    const next = await repos.eventRepository.append(makeEvent());
    assert.ok(
        next.sequence >= kept.sequence + 3,
        `huecos esperados: ${String(kept.sequence)} -> ${String(next.sequence)}`,
    );
    assert.deepEqual(
        (await repos.eventRepository.readAfter(0, 10)).map((stored) => stored.sequence),
        [kept.sequence, next.sequence],
    );
});

void test("R14: una violacion posterior al append (clave foranea) revierte tambien el evento", async () => {
    const repos = await freshRepos();
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.eventRepository.append(makeEvent());
            await repos.accountRepository.save(
                Account.create({ id: randomUUID(), userId: randomUUID(), name: "huerfana", type: AccountType.DEBIT }),
            );
        }),
        ForeignKeyViolationError,
    );
    assert.equal(await eventCount(), 0);
});

void test("R14: si el append falla la operacion completa se revierte y el error es el mapeado", async () => {
    const repos = await freshRepos();
    const fixed = randomUUID();
    const recorder = recorderFor(repos, new DomainEventBus(), () => fixed);
    const account = Account.create({ id: randomUUID(), userId: DEMO_USER_ID, name: "Cuenta", type: AccountType.DEBIT });
    await assert.rejects(
        repos.unitOfWork.run(async () => {
            await repos.accountRepository.save(account);
            await recorder.record(draft({ aggregateId: account.id }));
            await recorder.record(draft({ aggregateId: account.id }));
        }),
        UniqueConstraintViolationError,
    );
    assert.equal(await repos.accountRepository.findById(account.id), null);
    assert.equal(await eventCount(), 0);
});

void test("R6: afterCommit corre solo tras el commit exterior, una vez con anidados, y no tras un rollback", async () => {
    const repos = await freshRepos();
    const seen: string[] = [];
    await repos.unitOfWork.run(async () => {
        await repos.unitOfWork.run(() => {
            repos.unitOfWork.afterCommit(() => seen.push("anidado"));
            return Promise.resolve();
        });
        seen.push("cuerpo");
        assert.equal(await eventCount(), 0);
    });
    assert.deepEqual(seen, ["cuerpo", "anidado"]);
    await assert.rejects(
        repos.unitOfWork.run(() => {
            repos.unitOfWork.afterCommit(() => seen.push("descartado"));
            return Promise.reject(new Error("falla"));
        }),
    );
    assert.deepEqual(seen, ["cuerpo", "anidado"]);
    repos.unitOfWork.afterCommit(() => seen.push("inmediato"));
    assert.equal(seen.at(-1), "inmediato");
});

void test("R6: un intento descartado por reintento de serializacion no entrega su hook ni deja su evento", async () => {
    const context = new TransactionContext(dataSource);
    const events = new PostgresEventRepository(context);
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
    const bus = new DomainEventBus();
    const delivered: number[] = [];
    bus.subscribe({ handle: (stored) => void delivered.push(stored.sequence) });
    const recorder = new TransactionalDomainEventRecorder({ events, unitOfWork, bus });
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
    assert.equal(await eventCount(), 1);
    assert.equal(delivered.length, 1);
    const [row] = await events.readAfter(0, 10);
    assert.equal(delivered[0], row.sequence);
});

void test("R6: el hook solo se ejecuta cuando el commit ya es visible para otra conexion", async () => {
    const repos = await freshRepos();
    const visibleAtHook: number[] = [];
    const bus = new DomainEventBus();
    bus.subscribe({
        handle: () => {
            void dataSource.query<{ count: string }[]>(`SELECT count(*) FROM eventos_dominio`).then((rows) => {
                visibleAtHook.push(Number(rows[0].count));
            });
        },
    });
    const recorder = recorderFor(repos, bus);
    await repos.unitOfWork.run(async () => {
        await recorder.record(draft());
        assert.equal(await eventCount(), 0);
    });
    await pause(100);
    assert.deepEqual(visibleAtHook, [1]);
});

void test("R14/R19: sobre Postgres un gasto HTTP persiste su evento y GET /eventos lo filtra por hogar con total correcto", async () => {
    const repos = await freshRepos();
    const clock = fakeClock();
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: clock.now });
    const bus = new DomainEventBus();
    const delivered: string[] = [];
    bus.subscribe({ handle: (stored) => void delivered.push(stored.event.type) });
    let running: RunningApp | undefined;
    try {
        running = await serve(
            createApp({
                computePool: new InlineComputePool(),
                ...repos,
                ...dormantProjection(repos),
                requestLogging: false,
                eventBus: bus,
                auth: { userRepository: repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
            }),
        );
        const baseURL = running.baseURL;
        const add = async (role: UserRole, email: string) => {
            const user = User.create({ id: randomUUID(), email, passwordHash: "not-a-real-hash", name: email, role });
            await repos.userRepository.save(user);
            return { user, token: (await tokenService.sign(user.id)).accessToken };
        };
        const call = async (method: string, path: string, who: { token: string }, body?: unknown) => {
            const response = await fetch(`${baseURL}${path}`, {
                method,
                headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const text = await response.text();
            return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
        };
        const ana = await add(UserRole.MEMBER, "ana@example.test");
        const beto = await add(UserRole.MEMBER, "beto@example.test");
        const admin = await add(UserRole.SYSTEM_ADMIN, "admin@example.test");
        const [category] = (await repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items;
        const homeOf = async (owner: { token: string }, name: string) => {
            const created = await call("POST", "/api/v1/grupohogares", owner, { name });
            assert.equal(created.status, 201, JSON.stringify(created.body));
            return String(created.body.id);
        };
        const casaAna = await homeOf(ana, "Casa Ana");
        const casaBeto = await homeOf(beto, "Casa Beto");
        for (const groupId of [casaAna, casaBeto]) {
            await repos.groupMembershipRepository.save(
                new GroupMembership({ groupId, userId: admin.user.id, role: GroupRole.READER }),
            );
        }
        const spend = async (owner: { token: string; user: User }, groupId: string, amountInCents: number) => {
            const reply = await call("POST", "/api/v1/gastos", owner, {
                groupId,
                categoryId: category.id,
                description: "Compra",
                amountInCents,
                split: [{ userId: owner.user.id, amountInCents }],
            });
            assert.equal(reply.status, 201, JSON.stringify(reply.body));
            return String(reply.body.id);
        };
        const mine = await spend(ana, casaAna, 100);
        await spend(beto, casaBeto, 200);
        assert.equal(await eventCount(), 2);
        assert.deepEqual(delivered, ["expense.created", "expense.created"]);

        const anaList = await call("GET", "/api/v1/eventos", ana);
        assert.equal(anaList.status, 200);
        assert.equal(anaList.body.total, 1);
        assert.equal((anaList.body.data as { aggregateId: string }[])[0].aggregateId, mine);
        assert.equal((await call("GET", `/api/v1/eventos?grupo=${casaBeto}`, ana)).status, 403);
        assert.equal((await call("GET", `/api/v1/eventos?agregadoId=${mine}`, beto)).body.total, 0);

        const adminList = await call("GET", "/api/v1/eventos?limit=1&page=2", admin);
        assert.deepEqual([adminList.body.total, adminList.body.totalPages], [2, 2]);
        const byRange = await call(
            "GET",
            `/api/v1/eventos?tipo=expense.created&from=${encodeURIComponent("2000-01-01T00:00:00Z")}&to=${encodeURIComponent("2999-01-01T00:00:00Z")}`,
            admin,
        );
        assert.equal(byRange.body.total, 2);
        const none = await call("GET", `/api/v1/eventos?from=${encodeURIComponent("2999-01-01T00:00:00Z")}`, admin);
        assert.equal(none.body.total, 0);
        assert.equal((await call("GET", `/api/v1/eventos?grupo=${randomUUID()}`, admin)).status, 403);

        const rejected = await call("POST", "/api/v1/gastos", beto, {
            groupId: casaAna,
            categoryId: category.id,
            description: "Ajeno",
            amountInCents: 5,
            split: [{ userId: beto.user.id, amountInCents: 5 }],
        });
        assert.equal(rejected.status, 403);
        assert.equal(await eventCount(), 2);
        assert.deepEqual(delivered.length, 2);
    } finally {
        await running?.close();
    }
});

void test("R14: el listado Postgres ordena por occurredAt con desempate por secuencia", async () => {
    const repos = await freshRepos();
    const same = new Date("2026-11-20T10:00:00.000Z");
    const a = makeEvent({ occurredAt: same });
    const b = makeEvent({ occurredAt: same });
    await repos.eventRepository.append(a);
    await repos.eventRepository.append(b);
    const asc = await repos.eventRepository.search({
        page: 1,
        limit: 10,
        sortBy: "occurredAt",
        order: "asc",
        visibility: { kind: "all" },
    });
    assert.deepEqual(
        asc.items.map((stored) => stored.event.id),
        [a.id, b.id],
    );
});

defineAdminEventVisibilityContract("postgres", () => createPostgresBackend(dataSource));

void test("R3: eventos con un userId de administrador mal formado devuelve la pagina vacia sin consultar", async () => {
    const repos = await freshRepos();
    await repos.eventRepository.append(makeEvent({ type: DomainEventType.EXPENSE_CREATED, groupId: null }));
    const page = await repos.eventRepository.search({
        page: 1,
        limit: 10,
        visibility: { kind: "scoped", userId: "no-es-uuid", groupIds: [] },
    });
    assert.equal(page.total, 0);
});

void test("R4: con 20000 eventos mezclados el total y la pagina con alcance salen de la consulta", async () => {
    const repos = await freshRepos();
    const OTHER = "22222222-2222-4222-8222-222222222222";
    await dataSource.query(
        `INSERT INTO eventos_dominio (id, tipo, agregado, agregado_id, grupo_id, actor_id, ocurrido_en, payload)
         SELECT gen_random_uuid(),
                CASE WHEN n % 2 = 0 THEN 'movement.created' ELSE 'expense.created' END,
                CASE WHEN n % 2 = 0 THEN 'movement' ELSE 'expense' END,
                gen_random_uuid(),
                CASE WHEN n % 2 = 0 THEN NULL ELSE '44444444-4444-4444-8444-444444444444'::uuid END,
                $1::uuid, now(), '{}'::jsonb
         FROM generate_series(1, 20000) AS n`,
        [OTHER],
    );
    const started = Date.now();
    const page = await repos.eventRepository.search({
        page: 3,
        limit: 25,
        visibility: { kind: "scoped", userId: DEMO_USER_ID, groupIds: ["44444444-4444-4444-8444-444444444444"] },
    });
    assert.equal(page.total, 10000);
    assert.equal(page.items.length, 25);
    assert.ok(page.items.every(({ event }) => event.aggregate === "expense"));
    assert.ok(Date.now() - started < 5000);
});
