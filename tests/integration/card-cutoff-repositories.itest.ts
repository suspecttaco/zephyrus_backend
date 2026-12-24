import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { AccountType } from "../../src/domain/enums.js";
import { Account } from "../../src/domain/entities/account.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest } from "../../src/infrastructure/postgres/migrator.js";
import { translatePersistenceError } from "../../src/infrastructure/postgres/postgres-error-translator.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { cutOffReminderFor, notificationFor, seedEntry } from "../contracts/notification-contract.js";
import { DEMO_USER_ID, OTHER_USER_ID, seedFixtures } from "../contracts/fixtures.js";
import {
    connectTestDataSource,
    createPostgresBackend,
    openTestDataSource,
    withAccountColumns,
} from "./postgres-test-support.js";

let dataSource: DataSource;
const extra: DataSource[] = [];

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

afterEach(async () => {
    for (const source of extra.splice(0)) if (source.isInitialized) await source.destroy();
});

function rawReminder(overrides: Record<string, unknown> = {}): Promise<unknown> {
    const row = {
        id: randomUUID(),
        user: DEMO_USER_ID,
        type: "CARD_CUTOFF_REMINDER",
        settlement: null,
        group: null,
        entry: null,
        actor: null,
        account: randomUUID(),
        date: "2026-12-15",
        ...overrides,
    };
    return dataSource
        .query(
            `INSERT INTO notificaciones (id, usuario_id, tipo, liquidacion_id, grupo_id, historial_id, actor_id,
                                         cuenta_id, fecha_corte, monto_centavos, mensaje, creado_en)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 100, 'Aviso', now())`,
            [row.id, row.user, row.type, row.settlement, row.group, row.entry, row.actor, row.account, row.date],
        )
        .catch((error: unknown) => {
            throw translatePersistenceError(error);
        });
}

async function expectConstraint(operation: Promise<unknown>, constraint: string): Promise<void> {
    await assert.rejects(operation, (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal((error as { cause?: { constraint?: string } }).cause?.constraint, constraint);
        return true;
    });
}

void test("R5: findCreditWithCutOff usa el indice parcial y pagina por afterId en PostgreSQL", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
        const account = Account.create({
            id: randomUUID(),
            userId: index % 2 === 0 ? DEMO_USER_ID : OTHER_USER_ID,
            name: `Tarjeta ${String(index)}`,
            type: AccountType.CREDIT,
            creditLimitInCents: 100_000,
            cutOffDay: 31,
        });
        await repos.accountRepository.save(account);
        ids.push(account.id);
    }
    await repos.accountRepository.save(
        Account.create({
            id: randomUUID(),
            userId: DEMO_USER_ID,
            name: "Debito",
            type: AccountType.DEBIT,
            cutOffDay: 5,
        }),
    );
    ids.sort();
    const first = await repos.accountRepository.findCreditWithCutOff({ afterId: null, limit: 2 });
    const second = await repos.accountRepository.findCreditWithCutOff({ afterId: first[1].id, limit: 2 });
    const third = await repos.accountRepository.findCreditWithCutOff({ afterId: second[1].id, limit: 2 });
    assert.deepEqual(
        [...first, ...second, ...third].map((account) => account.id),
        ids,
    );
    assert.deepEqual([first.length, second.length, third.length], [2, 2, 1]);
    await assert.rejects(
        Promise.resolve().then(() => repos.accountRepository.findCreditWithCutOff({ afterId: "no-uuid", limit: 2 })),
        RangeError,
    );
    const plan = await dataSource.query<{ "QUERY PLAN": string }[]>(
        `EXPLAIN SELECT id FROM accounts WHERE type = 'CREDIT' AND cut_off_day IS NOT NULL ORDER BY id LIMIT 200`,
    );
    assert.match(plan.map((row) => row["QUERY PLAN"]).join("\n"), /Index|Sort|Scan/);
});

void test("R7: la unicidad (cuenta, fecha, usuario) convive con filas de liquidacion y se aplica por la base", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const seed = await seedEntry(repos);
    const account = randomUUID();
    assert.equal(
        await repos.notificationRepository.createMany([
            notificationFor(seed, DEMO_USER_ID),
            cutOffReminderFor(account, DEMO_USER_ID, "2026-12-15"),
        ]),
        2,
    );
    assert.equal(
        await repos.notificationRepository.createMany([cutOffReminderFor(account, DEMO_USER_ID, "2026-12-15")]),
        0,
    );
    await expectConstraint(rawReminder({ account, date: "2026-12-15" }), "uq_notificaciones_corte_usuario");
    await rawReminder({ account, date: "2027-01-15" });
    await rawReminder({ account, date: "2026-12-15", user: OTHER_USER_ID });
});

void test("R10: ck_notificaciones_origen rechaza filas mixtas o incompletas", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const seed = await seedEntry(repos);
    await expectConstraint(rawReminder({ account: null }), "ck_notificaciones_origen");
    await expectConstraint(rawReminder({ date: null }), "ck_notificaciones_origen");
    await expectConstraint(
        rawReminder({ settlement: seed.settlementId, group: seed.groupId, entry: seed.entryId, actor: OTHER_USER_ID }),
        "ck_notificaciones_origen",
    );
    await expectConstraint(
        rawReminder({ type: "SETTLEMENT_CREATED", account: randomUUID(), date: "2026-12-15" }),
        "ck_notificaciones_origen",
    );
    await expectConstraint(
        rawReminder({ type: "SETTLEMENT_CREATED", account: null, date: null }),
        "ck_notificaciones_origen",
    );
    await assert.rejects(
        dataSource.query(
            `INSERT INTO notificaciones (id, usuario_id, tipo, monto_centavos, mensaje, creado_en)
                          VALUES ($1, $2, 'CARD_CUTOFF_REMINDER', 1, 'x', now())`,
            [randomUUID(), DEMO_USER_ID],
        ),
    );
});

void test("R7: la fecha de corte se lee como YYYY-MM-DD aunque la zona del proceso no sea UTC", async () => {
    const { repos } = await createPostgresBackend(dataSource);
    const reminder = cutOffReminderFor(randomUUID(), DEMO_USER_ID, "2026-12-15");
    await repos.notificationRepository.createMany([reminder]);
    const previous = process.env.TZ;
    try {
        for (const zone of ["Pacific/Auckland", "America/Mexico_City", "UTC"]) {
            process.env.TZ = zone;
            const found = await repos.notificationRepository.findOwned(reminder.id, DEMO_USER_ID);
            assert.equal(found?.cutOffDate, "2026-12-15", zone);
        }
    } finally {
        if (previous === undefined) delete process.env.TZ;
        else process.env.TZ = previous;
    }
});

void test("R10: la migracion conserva las filas previas de liquidacion y su down retira los avisos de corte", async () => {
    const cutoffIndex = migrations.findIndex((migration) => new migration().name.startsWith("CardCutoffNotifications"));
    const previous = await connectTestDataSource({ dropSchema: true, migrations: migrations.slice(0, cutoffIndex) });
    extra.push(previous);
    await migrateToLatest(previous);
    const repos = createPostgresRepositories(previous);
    await withAccountColumns(previous, () => seedFixtures(repos));
    const seed = await seedEntry(repos);
    const legacyId = randomUUID();
    await previous.query(
        `INSERT INTO notificaciones (id, usuario_id, tipo, liquidacion_id, grupo_id, historial_id, actor_id,
                                     monto_centavos, mensaje, creado_en)
         VALUES ($1, $2, 'SETTLEMENT_CREATED', $3, $4, $5, $6, 500, 'Previa', now())`,
        [legacyId, DEMO_USER_ID, seed.settlementId, seed.groupId, seed.entryId, OTHER_USER_ID],
    );
    await previous.destroy();

    const full = await connectTestDataSource();
    extra.push(full);
    assert.deepEqual(
        await migrateToLatest(full),
        migrations.slice(cutoffIndex).map((migration) => new migration().name),
    );
    const migrated = createPostgresRepositories(full);
    const kept = await migrated.notificationRepository.findOwned(legacyId, DEMO_USER_ID);
    assert.equal(kept?.settlementId, seed.settlementId);
    assert.equal(kept.accountId, null);
    await migrated.notificationRepository.createMany([cutOffReminderFor(randomUUID(), DEMO_USER_ID, "2026-12-15")]);

    const queryRunner = full.createQueryRunner();
    try {
        const migration = new migrations[cutoffIndex]();
        await migration.down(queryRunner);
        const rows = await full.query<{ id: string }[]>(`SELECT id FROM notificaciones`);
        assert.deepEqual(
            rows.map((row) => row.id),
            [legacyId],
        );
        const columns = await full.query<{ column_name: string; is_nullable: string }[]>(
            `SELECT column_name, is_nullable FROM information_schema.columns
             WHERE table_name = 'notificaciones' AND column_name IN ('cuenta_id', 'fecha_corte', 'historial_id')`,
        );
        assert.deepEqual(columns, [{ column_name: "historial_id", is_nullable: "NO" }]);
    } finally {
        await queryRunner.release();
    }
});
