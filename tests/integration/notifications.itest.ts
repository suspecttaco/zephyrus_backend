import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { inspect } from "node:util";
import type { DataSource } from "typeorm";
import type { DomainError } from "../../src/domain/errors.js";
import {
    DataIntegrityError,
    ForeignKeyViolationError,
    UniqueConstraintViolationError,
} from "../../src/domain/errors.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { createStatementRecorder, type StatementLog } from "../../scripts/perf/database.js";
import { summarizePlan, type PlanSummary } from "../../scripts/perf/plan-summary.js";
import {
    defineNotificationRepositoryContract,
    minutes,
    notificationFor,
    seedEntry,
} from "../contracts/notification-contract.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

defineNotificationRepositoryContract("postgres", () => createPostgresBackend(dataSource));

async function expectDomainError(
    operation: Promise<unknown>,
    type: new (...args: never[]) => DomainError,
    constraint: string,
): Promise<void> {
    try {
        await operation;
    } catch (error) {
        assert.ok(error instanceof type, `expected ${type.name}, got ${inspect(error)}`);
        assert.equal((error as { cause?: { constraint?: string } }).cause?.constraint, constraint);
        return;
    }
    throw new assert.AssertionError({ message: `expected ${type.name} but nothing was thrown` });
}

interface RawNotification {
    id?: string;
    user?: string;
    type?: string;
    settlement: string;
    group: string;
    entry: string;
    actor?: string;
    amount?: number;
    message?: string;
    createdAt?: Date;
    readAt?: Date | null;
}

const insertRaw = (row: RawNotification) =>
    dataSource
        .query(
            `INSERT INTO notificaciones (id, usuario_id, tipo, liquidacion_id, grupo_id, historial_id, actor_id,
                                         monto_centavos, mensaje, leida_en, creado_en)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
                row.id ?? randomUUID(),
                row.user ?? DEMO_USER_ID,
                row.type ?? "SETTLEMENT_CREATED",
                row.settlement,
                row.group,
                row.entry,
                row.actor ?? OTHER_USER_ID,
                row.amount ?? 500,
                row.message ?? "Mensaje",
                row.readAt ?? null,
                row.createdAt ?? minutes(0),
            ],
        )
        .catch((error: unknown) => {
            throw translatePersistenceError(error);
        });

void test("R3: la base rechaza duplicados, tipo, monto y mensaje invalidos y lecturas anteriores a la creacion con su restriccion", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const seed = await seedEntry(repos);
    const base = { settlement: seed.settlementId, group: seed.groupId, entry: seed.entryId };
    await insertRaw(base);
    await expectDomainError(insertRaw(base), UniqueConstraintViolationError, "uq_notificaciones_historial_usuario");
    const other = { ...base, user: OTHER_USER_ID };
    await expectDomainError(insertRaw({ ...other, type: "OTRO" }), DataIntegrityError, "ck_notificaciones_tipo");
    await expectDomainError(insertRaw({ ...other, amount: 0 }), DataIntegrityError, "ck_notificaciones_monto");
    await expectDomainError(insertRaw({ ...other, message: "  " }), DataIntegrityError, "ck_notificaciones_mensaje");
    await expectDomainError(
        insertRaw({ ...other, readAt: new Date(minutes(0).getTime() - 1) }),
        DataIntegrityError,
        "ck_notificaciones_lectura",
    );
    await insertRaw({ ...other, readAt: minutes(0) });
});

void test("R3: las claves foraneas son RESTRICT hacia usuario, actor, liquidacion, hogar e historial", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const seed = await seedEntry(repos);
    const base = { settlement: seed.settlementId, group: seed.groupId, entry: seed.entryId };
    await expectDomainError(
        insertRaw({ ...base, user: randomUUID() }),
        ForeignKeyViolationError,
        "fk_notificaciones_usuario",
    );
    await expectDomainError(
        insertRaw({ ...base, actor: randomUUID() }),
        ForeignKeyViolationError,
        "fk_notificaciones_actor",
    );
    await expectDomainError(
        insertRaw({ ...base, settlement: randomUUID() }),
        ForeignKeyViolationError,
        "fk_notificaciones_liquidacion",
    );
    await expectDomainError(
        insertRaw({ ...base, group: randomUUID() }),
        ForeignKeyViolationError,
        "fk_notificaciones_grupo",
    );
    await expectDomainError(
        insertRaw({ ...base, entry: randomUUID() }),
        ForeignKeyViolationError,
        "fk_notificaciones_historial",
    );
    await insertRaw(base);
    await assert.rejects(
        dataSource.query(`DELETE FROM users WHERE id = $1`, [DEMO_USER_ID]).catch((error: unknown) => {
            throw translatePersistenceError(error);
        }),
        ForeignKeyViolationError,
    );
    await assert.rejects(
        dataSource.query(`DELETE FROM liquidacion_historial WHERE id = $1`, [seed.entryId]).catch((error: unknown) => {
            throw translatePersistenceError(error);
        }),
        ForeignKeyViolationError,
    );
});

void test("R3: createMany usa ON CONFLICT DO NOTHING con RETURNING y cuenta solo las filas realmente insertadas", async () => {
    const recorder = createStatementRecorder();
    const logged = await connectTestDataSource({ logging: ["query"], logger: recorder.logger });
    try {
        const { repos } = await createPostgresBackend(logged);
        const seed = await seedEntry(repos);
        const first = notificationFor(seed, DEMO_USER_ID);
        const { result, statements } = await recorder.record(() =>
            repos.notificationRepository.createMany([
                first,
                notificationFor(seed, DEMO_USER_ID),
                notificationFor(seed, OTHER_USER_ID),
            ]),
        );
        assert.equal(result, 2);
        const inserts = statements.filter((statement) => /^\s*INSERT INTO "notificaciones"/i.test(statement.query));
        assert.equal(inserts.length, 1, "una sola sentencia para todos los destinatarios");
        assert.match(inserts[0].query, /ON CONFLICT DO NOTHING/);
        assert.match(inserts[0].query, /RETURNING id/);
        const stored = await repos.notificationRepository.search({ userId: DEMO_USER_ID, page: 1, limit: 10 });
        assert.deepEqual(
            stored.items.map((item) => item.id),
            [first.id],
        );
    } finally {
        await logged.destroy();
    }
});

void test("R3: dos createMany concurrentes con las mismas claves dejan una sola fila por clave y suman lo insertado", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const seeds: Awaited<ReturnType<typeof seedEntry>>[] = [];
    for (let index = 0; index < 6; index += 1) seeds.push(await seedEntry(repos, { at: minutes(index) }));
    const batch = () =>
        seeds.flatMap((seed) => [notificationFor(seed, DEMO_USER_ID), notificationFor(seed, OTHER_USER_ID)]);
    const [one, two] = await Promise.all([
        repos.notificationRepository.createMany(batch()),
        repos.notificationRepository.createMany(batch()),
    ]);
    assert.equal(one + two, 12);
    const [{ total }] = await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM notificaciones`);
    assert.equal(Number(total), 12);
});

void test("R13: markRead concurrente sobre la misma notificacion converge en un unico readAt", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const mine = notificationFor(await seedEntry(repos), DEMO_USER_ID);
    await repos.notificationRepository.createMany([mine]);
    const earlier = new Date(Date.now() - 20_000);
    const later = new Date(Date.now() - 10_000);
    const [first, second] = await Promise.all([
        repos.notificationRepository.markRead(mine.id, DEMO_USER_ID, earlier),
        repos.notificationRepository.markRead(mine.id, DEMO_USER_ID, later),
    ]);
    const stored = await repos.notificationRepository.findOwned(mine.id, DEMO_USER_ID);
    assert.ok(stored?.readAt);
    assert.ok([earlier.getTime(), later.getTime()].includes(stored.readAt.getTime()));
    assert.equal(first?.readAt?.getTime(), stored.readAt.getTime());
    assert.equal(second?.readAt?.getTime(), stored.readAt.getTime());
});

void test("R13: markAllRead concurrente con createMany deja contado exactamente lo no leido", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const seeds: Awaited<ReturnType<typeof seedEntry>>[] = [];
    for (let index = 0; index < 8; index += 1) seeds.push(await seedEntry(repos, { at: minutes(index) }));
    await repos.notificationRepository.createMany(seeds.slice(0, 4).map((seed) => notificationFor(seed, DEMO_USER_ID)));
    const [updated] = await Promise.all([
        repos.notificationRepository.markAllRead(DEMO_USER_ID, new Date()),
        repos.notificationRepository.createMany(seeds.slice(4).map((seed) => notificationFor(seed, DEMO_USER_ID))),
    ]);
    const unread = await repos.notificationRepository.countUnread(DEMO_USER_ID);
    const total = (await repos.notificationRepository.search({ userId: DEMO_USER_ID, page: 1, limit: 50 })).total;
    assert.equal(total, 8);
    assert.equal(updated + unread, 8);
});

void test("R3: los indices de la migracion tienen la definicion esperada (parcial y descendente)", async () => {
    const rows = await dataSource.query<{ indexname: string; indexdef: string }[]>(
        `SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'
           AND indexname IN ('ix_notificaciones_usuario', 'ix_notificaciones_usuario_no_leidas', 'ix_liquidacion_historial_creado_en')
         ORDER BY indexname`,
    );
    assert.deepEqual(
        rows.map((row) => row.indexdef),
        [
            "CREATE INDEX ix_liquidacion_historial_creado_en ON public.liquidacion_historial USING btree (creado_en)",
            "CREATE INDEX ix_notificaciones_usuario ON public.notificaciones USING btree (usuario_id, creado_en DESC, seq DESC)",
            "CREATE INDEX ix_notificaciones_usuario_no_leidas ON public.notificaciones USING btree (usuario_id) WHERE (leida_en IS NULL)",
        ],
    );
});

async function explain(statement: StatementLog): Promise<PlanSummary> {
    const runner = dataSource.createQueryRunner();
    await runner.connect();
    await runner.startTransaction();
    try {
        // Con pocas filas el planificador prefiere recorrer la tabla: se desactiva para comprobar que el índice sirve.
        await runner.query("SET LOCAL enable_seqscan = off");
        const rows = (await runner.query(
            `EXPLAIN (ANALYZE, FORMAT JSON) ${statement.query}`,
            statement.parameters,
        )) as {
            "QUERY PLAN": unknown;
        }[];
        return summarizePlan(rows[0]["QUERY PLAN"]);
    } finally {
        await runner.rollbackTransaction();
        await runner.release();
    }
}

void test("R3: la bandeja, el conteo y el barrido usan sus indices y la bandeja no necesita ordenar", async () => {
    const recorder = createStatementRecorder();
    const logged = await connectTestDataSource({ logging: ["query"], logger: recorder.logger });
    try {
        const { repos } = await createPostgresBackend(logged);
        const seed = await seedEntry(repos);
        await dataSource.query(
            `INSERT INTO liquidacion_historial (id, liquidacion_id, estado_anterior, estado_nuevo, actor_id, creado_en)
             SELECT gen_random_uuid(), $1, 'CALCULATED_PENDING', 'NOTIFIED', $2, $3::timestamptz + n * interval '1 second'
             FROM generate_series(1, 600) AS n`,
            [seed.settlementId, DEMO_USER_ID, minutes(0)],
        );
        await dataSource.query(
            `INSERT INTO notificaciones (id, usuario_id, tipo, liquidacion_id, grupo_id, historial_id, actor_id,
                                         monto_centavos, mensaje, creado_en)
             SELECT gen_random_uuid(), u.id, 'SETTLEMENT_NOTIFIED', h.liquidacion_id, $1, h.id, $2, 500, 'Mensaje', h.creado_en
             FROM liquidacion_historial h CROSS JOIN (VALUES ($3::uuid), ($2::uuid)) AS u(id)
             WHERE h.estado_anterior IS NOT NULL AND (h.seq % 2 = 0)`,
            [seed.groupId, OTHER_USER_ID, DEMO_USER_ID],
        );
        await dataSource.query("ANALYZE notificaciones");
        await dataSource.query("ANALYZE liquidacion_historial");

        const inbox = await recorder.record(() =>
            repos.notificationRepository.search({ userId: DEMO_USER_ID, page: 1, limit: 20 }),
        );
        const inboxSelect = inbox.statements.find((statement) => /^\s*SELECT\b/i.test(statement.query));
        assert.ok(inboxSelect);
        const inboxPlan = await explain(inboxSelect);
        assert.ok(inboxPlan.usesIndex("ix_notificaciones_usuario"), inboxPlan.nodes.map((n) => n.type).join(" > "));
        assert.equal(inboxPlan.sortInputRows(), 0, "la bandeja sale ordenada del indice");

        const unread = await recorder.record(() => repos.notificationRepository.countUnread(DEMO_USER_ID));
        const countSelect = unread.statements.find((statement) => /COUNT\(/i.test(statement.query));
        assert.ok(countSelect);
        assert.ok((await explain(countSelect)).usesIndex("ix_notificaciones_usuario_no_leidas"));

        const sweep = await recorder.record(() =>
            repos.notificationRepository.findUnnotifiedEntryIds({ after: minutes(0), before: minutes(1), limit: 50 }),
        );
        const sweepSelect = sweep.statements.find((statement) => /NOT EXISTS/i.test(statement.query));
        assert.ok(sweepSelect);
        assert.ok((await explain(sweepSelect)).usesIndex("ix_liquidacion_historial_creado_en"));
    } finally {
        await logged.destroy();
    }
});
