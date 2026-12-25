import { randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { Account } from "../../src/domain/entities/account.js";
import { AccountType, MovementType } from "../../src/domain/enums.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { SettlementStatus } from "../../src/domain/enums.js";
import { PENDING_SETTLEMENT_STATUSES } from "../../src/domain/settlement-status-groups.js";
import { monthRange } from "../../src/application/month-range.js";
import { stripAccents } from "../../src/domain/search-text.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID } from "../contracts/fixtures.js";
import { openParityApi } from "../contracts/entities-http-parity.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

const OTHER_GROUP_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const ROWS = 2_500;
const USERS = 20;

interface Captured {
    query: string;
    parameters: unknown[];
}

function ignore(): void {
    return undefined;
}

let migrated: DataSource;
let observed: DataSource;
let captured: Captured[] = [];

before(async () => {
    migrated = await openTestDataSource();
    observed = await connectTestDataSource({
        logging: ["query"],
        logger: {
            logQuery(query: string, parameters?: unknown[]) {
                captured.push({ query, parameters: parameters ?? [] });
            },
            logQueryError: ignore,
            logQuerySlow: ignore,
            logSchemaBuild: ignore,
            logMigration: ignore,
            log: ignore,
        },
    });
});

after(async () => {
    await observed.destroy();
    await migrated.destroy();
});

beforeEach(async () => {
    await createPostgresBackend(migrated);
    captured = [];
});

async function seedSyntheticRows(): Promise<string[]> {
    await migrated.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at)
         SELECT gen_random_uuid(), 'bulk' || n || '@example.test', 'h', 'Bulk', 'MEMBER', now()
         FROM generate_series(1, ${String(USERS)}) AS n`,
    );
    await migrated.query(
        `INSERT INTO grupos_hogar (id, nombre, creado_por, creado_en, actualizado_en)
         VALUES ($1, 'Otro hogar', $2, now(), now())`,
        [OTHER_GROUP_ID, DEMO_USER_ID],
    );
    await migrated.query(
        `INSERT INTO gastos (id, grupo_id, folio, pagado_por, categoria_id, descripcion, monto_centavos, fecha, creado_en, actualizado_en, eliminado_en)
         SELECT gen_random_uuid(),
                CASE WHEN n % 2 = 0 THEN $1::uuid ELSE $2::uuid END,
                (n + 1) / 2,
                $3::uuid, $4::uuid, 'Sintético', 100 + n,
                timestamptz '2026-01-01T00:00:00Z' + (n || ' hours')::interval,
                timestamptz '2026-01-01T00:00:00Z', timestamptz '2026-01-01T00:00:00Z',
                CASE WHEN n % 10 = 0 THEN timestamptz '2026-06-01T00:00:00Z' END
         FROM generate_series(1, ${String(ROWS)}) AS n`,
        [DEMO_GROUP_ID, OTHER_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID],
    );
    const users = await migrated.query<{ id: string }[]>(
        `SELECT id FROM users WHERE email LIKE 'bulk%' ORDER BY email`,
    );
    const ids = users.map((user) => user.id);
    await migrated.query(
        `INSERT INTO liquidaciones (id, grupo_id, de_usuario_id, para_usuario_id, monto_centavos, creado_en, actualizado_en, eliminado_en)
         SELECT gen_random_uuid(), $1::uuid, ($2::uuid[])[(n % ${String(USERS)}) + 1],
                ($2::uuid[])[((n + 1 + (n / ${String(USERS)}) % ${String(USERS - 1)}) % ${String(USERS)}) + 1],
                100 + n, timestamptz '2026-01-01T00:00:00Z', timestamptz '2026-01-01T00:00:00Z',
                CASE WHEN n % 10 = 0 THEN timestamptz '2026-06-01T00:00:00Z' END
         FROM generate_series(1, ${String(ROWS)}) AS n`,
        [DEMO_GROUP_ID, ids],
    );
    await migrated.query(
        `INSERT INTO participaciones_gasto (id, gasto_id, usuario_id, monto_centavos, creado_en)
         SELECT gen_random_uuid(), e.id, ($1::uuid[])[(n % ${String(USERS)}) + 1], 50 + n, timestamptz '2026-01-01T00:00:00Z'
         FROM (SELECT id FROM gastos WHERE eliminado_en IS NULL LIMIT 700) AS e
         CROSS JOIN generate_series(1, 3) AS n`,
        [ids],
    );
    await migrated.query("ANALYZE participaciones_gasto");
    await migrated.query("ANALYZE gastos");
    await migrated.query("ANALYZE liquidaciones");
    return ids;
}

async function explain(statement: Captured): Promise<string> {
    return observed.transaction(async (manager) => {
        await manager.query("SET LOCAL enable_seqscan = off");
        const rows = await manager.query<Record<string, string>[]>(`EXPLAIN ${statement.query}`, statement.parameters);
        return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
}

function selectFor(table: string): Captured {
    const statement = captured.find(
        (entry) =>
            entry.query.startsWith("SELECT") && entry.query.includes(`"${table}"`) && entry.query.includes("LIMIT"),
    );
    assert.ok(statement, `no se capturó la consulta paginada sobre ${table}`);
    return statement;
}

void test("la búsqueda de gastos por hogar y rango usa ix_gastos_grupo_fecha y no un barrido secuencial", async () => {
    await seedSyntheticRows();
    const repos = createPostgresRepositories(observed);
    const page = await repos.expenseRepository.search({
        page: 1,
        limit: 25,
        groupId: DEMO_GROUP_ID,
        from: new Date("2026-02-01T00:00:00Z"),
        to: new Date("2026-02-08T00:00:00Z"),
    });
    assert.ok(page.total > 0);
    assert.ok(page.items.every((expense) => expense.groupId === DEMO_GROUP_ID && !expense.isDeleted()));

    const statement = selectFor("gastos");
    assert.match(statement.query, /eliminado_en" IS NULL/);
    const plan = await explain(statement);
    assert.match(plan, /ix_gastos_grupo_fecha|ix_gastos_reporte/);
    assert.doesNotMatch(plan, /Seq Scan/);
});

void test("la búsqueda de liquidaciones por deudor y acreedor usa ix_liquidaciones_de_para y no un barrido secuencial", async () => {
    const ids = await seedSyntheticRows();
    const repos = createPostgresRepositories(observed);
    const page = await repos.settlementRepository.search({
        page: 1,
        limit: 25,
        fromUserId: ids[2],
        toUserId: ids[3],
    });
    assert.ok(page.total > 0);
    assert.ok(page.items.every((settlement) => settlement.fromUserId === ids[2] && settlement.toUserId === ids[3]));

    const statement = selectFor("liquidaciones");
    assert.match(statement.query, /eliminado_en" IS NULL/);
    const plan = await explain(statement);
    assert.match(plan, /ix_liquidaciones_de_para/);
    assert.doesNotMatch(plan, /Seq Scan/);
});

void test("el generador sintético deja al menos 2 000 filas por tabla y una fracción ya eliminada", async () => {
    await seedSyntheticRows();
    const [counts] = await migrated.query<{ gastos: string; eliminados: string; liquidaciones: string }[]>(
        `SELECT (SELECT count(*) FROM gastos) AS gastos,
                (SELECT count(*) FROM gastos WHERE eliminado_en IS NOT NULL) AS eliminados,
                (SELECT count(*) FROM liquidaciones) AS liquidaciones`,
    );
    assert.ok(Number(counts.gastos) >= 2_000);
    assert.ok(Number(counts.liquidaciones) >= 2_000);
    assert.ok(Number(counts.eliminados) > 0);
});

const NO_SEQ_SCAN = /Seq Scan/;

async function assertUsesIndex(table: string, index: RegExp): Promise<void> {
    const plan = await explain(selectFor(table));
    assert.match(plan, index);
    assert.doesNotMatch(plan, NO_SEQ_SCAN);
}

void test("las consultas nuevas de gastos por mes, categoría y orden son sargables sobre los índices existentes", async () => {
    await seedSyntheticRows();
    const repos = createPostgresRepositories(observed);
    const { from, to } = monthRange({ year: 2026, month: 2 }, new Date("2026-06-01T00:00:00Z"), DEFAULT_TIME_ZONE);
    const base = { page: 1, limit: 25, groupId: DEMO_GROUP_ID };
    const cases: [string, Parameters<typeof repos.expenseRepository.search>[0], RegExp][] = [
        ["grupo y mes", { ...base, from, to }, /ix_gastos_grupo_fecha|ix_gastos_reporte/],
        [
            "grupo y categoría",
            { ...base, categoryId: FIXTURE_CATEGORY_ID },
            /ix_gastos_grupo_fecha|ix_gastos_categoria_id/,
        ],
        [
            "orden por fecha ascendente",
            { ...base, sortBy: "date", order: "asc" },
            /ix_gastos_grupo_fecha|ix_gastos_reporte/,
        ],
        [
            "orden por monto descendente",
            { ...base, sortBy: "amountInCents", order: "desc" },
            /ix_gastos_grupo_fecha|ix_gastos_reporte|ux_gastos_grupo_folio/,
        ],
        [
            "orden por creación con mes",
            { ...base, sortBy: "createdAt", from, to },
            /ix_gastos_grupo_fecha|ix_gastos_reporte/,
        ],
    ];
    for (const [label, query, index] of cases) {
        captured = [];
        const page = await repos.expenseRepository.search(query);
        assert.ok(page.total > 0, label);
        const statement = selectFor("gastos");
        assert.doesNotMatch(statement.query, /EXTRACT|date_trunc/i, label);
        const plan = await explain(statement);
        assert.match(plan, index, label);
        assert.doesNotMatch(plan, NO_SEQ_SCAN, label);
    }
});

void test("las consultas nuevas de liquidaciones por hogar, pendiente y orden usan ix_liquidaciones_grupo_id", async () => {
    await seedSyntheticRows();
    const repos = createPostgresRepositories(observed);
    const base = { page: 1, limit: 25, groupId: DEMO_GROUP_ID };
    const queries = [
        { ...base, statuses: PENDING_SETTLEMENT_STATUSES },
        { ...base, statuses: [SettlementStatus.VERIFIED_SETTLED, SettlementStatus.CANCELLED] },
        { ...base, sortBy: "amountInCents", order: "desc" },
        { ...base, sortBy: "status", order: "asc", statuses: PENDING_SETTLEMENT_STATUSES },
    ] as const;
    for (const query of queries) {
        captured = [];
        const page = await repos.settlementRepository.search(query);
        assert.ok(page.total >= 0);
        await assertUsesIndex("liquidaciones", /ix_liquidaciones_grupo_id/);
    }
});

void test("la lista de participaciones de un gasto usa el índice único parcial por gasto y usuario", async () => {
    await seedSyntheticRows();
    const repos = createPostgresRepositories(observed);
    const [{ id }] = await migrated.query<{ id: string }[]>(
        "SELECT gasto_id AS id FROM participaciones_gasto WHERE eliminado_en IS NULL LIMIT 1",
    );
    for (const sortBy of ["createdAt", "amountInCents"] as const) {
        captured = [];
        const page = await repos.expenseParticipationRepository.list({
            page: 1,
            limit: 10,
            expenseId: id,
            sortBy,
            order: "desc",
        });
        assert.ok(page.total > 0);
        await assertUsesIndex("participaciones_gasto", /uq_participaciones_gasto_gasto_usuario/);
    }
});

void test("los filtros viajan como parámetros y el orden sale de un mapa constante, nunca del valor recibido", async () => {
    await seedSyntheticRows();
    const repos = createPostgresRepositories(observed);
    await repos.settlementRepository.search({
        page: 1,
        limit: 5,
        groupId: DEMO_GROUP_ID,
        statuses: [SettlementStatus.NOTIFIED, SettlementStatus.CANCELLED],
        sortBy: "status",
        order: "desc",
    });
    const settlements = selectFor("liquidaciones");
    assert.doesNotMatch(settlements.query, new RegExp(`${DEMO_GROUP_ID}|NOTIFIED|CANCELLED`));
    assert.ok(settlements.parameters.includes(DEMO_GROUP_ID));
    assert.ok(settlements.parameters.includes(SettlementStatus.NOTIFIED));
    assert.match(settlements.query, /ORDER BY "l"\."estado" COLLATE "C" DESC, "l"\."seq" DESC/);

    captured = [];
    const page = await repos.expenseRepository.search({
        page: 1,
        limit: 5,
        groupId: DEMO_GROUP_ID,
        from: new Date("2026-02-01T00:00:00Z"),
        sortBy: "amountInCents",
        order: "asc",
    });
    assert.ok(page.total > 0);
    const expenses = selectFor("gastos");
    assert.doesNotMatch(expenses.query, new RegExp(DEMO_GROUP_ID));
    assert.ok(expenses.parameters.includes(DEMO_GROUP_ID));
});

void test("un sortBy fuera de la lista blanca responde 400 y no ejecuta ninguna consulta sobre gastos", async () => {
    await seedSyntheticRows();
    const api = await openParityApi({ repos: createPostgresRepositories(observed), dispose: () => Promise.resolve() });
    try {
        for (const sortBy of ["fecha", "fecha;DROP", "date%20DESC", "e.fecha"]) {
            captured = [];
            const reply = await api.call("GET", `/api/v1/gastos?grupo=${DEMO_GROUP_ID}&sortBy=${sortBy}`, "admin");
            assert.equal(reply.status, 400, sortBy);
            assert.equal(captured.filter((entry) => entry.query.includes('"gastos"')).length, 0, sortBy);
        }
        captured = [];
        const missing = await api.call("GET", "/api/v1/gastos?grupo=11111111", "admin");
        assert.equal(missing.status, 400);
        const unknown = await api.call("GET", "/api/v1/gastos?grupo=ffffffff-ffff-4fff-8fff-ffffffffffff", "admin");
        assert.equal(unknown.status, 404);
    } finally {
        await api.close();
    }
});

async function seedMovements(): Promise<string[]> {
    const repos = createPostgresRepositories(migrated);
    const accountIds: string[] = [];
    for (let index = 0; index < 4; index += 1) {
        const account = Account.create({
            id: randomUUID(),
            userId: DEMO_USER_ID,
            name: `Cuenta ${String(index)}`,
            type: AccountType.DEBIT,
        });
        await repos.accountRepository.save(account);
        accountIds.push(account.id);
    }
    await migrated.query(
        `INSERT INTO movements (id, account_id, type, amount_cents, category, description, date, created_at)
         SELECT gen_random_uuid(), ($1::uuid[])[(n % 4) + 1],
                CASE WHEN n % 5 = 0 THEN 'INCOME' ELSE 'EXPENSE' END,
                100 + n, 'GROCERIES', 'Sintético',
                timestamptz '2026-01-01T00:00:00Z' + (n || ' hours')::interval, timestamptz '2026-01-01T00:00:00Z'
         FROM generate_series(1, 2000) AS n`,
        [accountIds],
    );
    await migrated.query("ANALYZE movements");
    return accountIds;
}

const REPORT_RANGE = { from: new Date("2026-02-01T00:00:00Z"), to: new Date("2026-02-08T00:00:00Z") };

// Con el mapa de visibilidad al día (lo que hace el autovacuum en producción) el índice cubriente gana al normal.
async function vacuumReportTables(): Promise<void> {
    await migrated.query("VACUUM (ANALYZE) gastos");
    await migrated.query("VACUUM (ANALYZE) participaciones_gasto");
}

void test("las lecturas de reportes de gastos usan ix_gastos_reporte y no recorren gastos en secuencia", async () => {
    await seedSyntheticRows();
    await vacuumReportTables();
    const repos = createPostgresRepositories(observed);
    const facts = await repos.reportDataRepository.expenseFacts(DEMO_GROUP_ID, REPORT_RANGE, 1000);
    assert.ok(facts.length > 0);
    const statement = selectFor("gastos");
    const plan = await explain(statement);
    assert.match(plan, /ix_gastos_reporte/);
    assert.doesNotMatch(plan, NO_SEQ_SCAN);
});

void test("la ventana multi-mes de la analitica usa ix_gastos_reporte en gastos y participaciones sin barrido secuencial", async () => {
    await seedSyntheticRows();
    await vacuumReportTables();
    const repos = createPostgresRepositories(observed);
    const window = { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-07-01T00:00:00Z") };
    captured = [];
    const facts = await repos.reportDataRepository.expenseFacts(DEMO_GROUP_ID, window, 100_001);
    assert.ok(facts.length > 0);
    const expensePlan = await explain(selectFor("gastos"));
    assert.match(expensePlan, /ix_gastos_reporte/);
    assert.doesNotMatch(expensePlan, NO_SEQ_SCAN);
    captured = [];
    const shares = await repos.reportDataRepository.shareFacts(DEMO_GROUP_ID, window, 100_001);
    assert.ok(shares.length > 0);
    const sharePlan = await explain(selectFor("participaciones_gasto"));
    assert.match(sharePlan, /ix_gastos_reporte/);
    assert.doesNotMatch(sharePlan, NO_SEQ_SCAN);
});

void test("la lectura de participaciones de reportes no recorre gastos en secuencia", async () => {
    await seedSyntheticRows();
    await vacuumReportTables();
    const repos = createPostgresRepositories(observed);
    captured = [];
    const shares = await repos.reportDataRepository.shareFacts(
        DEMO_GROUP_ID,
        { from: new Date("2026-01-01T00:00:00Z"), to: new Date("2026-03-01T00:00:00Z") },
        1000,
    );
    assert.ok(shares.length > 0);
    const statement = selectFor("participaciones_gasto");
    const plan = await explain(statement);
    assert.match(plan, /ix_gastos_reporte/);
    assert.doesNotMatch(plan, NO_SEQ_SCAN);
});

void test("la lectura de movimientos de reportes usa ix_movements_reporte y no recorre movements en secuencia", async () => {
    await seedSyntheticRows();
    const accountIds = await seedMovements();
    const repos = createPostgresRepositories(observed);
    captured = [];
    const facts = await repos.reportDataRepository.movementFacts(accountIds.slice(0, 2), REPORT_RANGE, 1000);
    assert.ok(facts.length > 0);
    const statement = selectFor("movements");
    assert.match(statement.query, /"type" = 'EXPENSE'/);
    const plan = await explain(statement);
    assert.match(plan, /ix_movements_reporte/);
    assert.doesNotMatch(plan, NO_SEQ_SCAN);
});

void test("el listado paginado de movimientos de una cuenta y su conteo no recorren movements en secuencia", async () => {
    await seedSyntheticRows();
    const accountIds = await seedMovements();
    const repos = createPostgresRepositories(observed);
    const queries = [
        { page: 1, limit: 25 },
        { page: 2, limit: 25, type: MovementType.EXPENSE, sortBy: "amountInCents" as const, order: "asc" as const },
        { page: 1, limit: 25, from: new Date("2026-01-10T00:00:00Z"), to: new Date("2026-01-20T00:00:00Z") },
    ];
    for (const query of queries) {
        captured = [];
        const page = await repos.movementRepository.search(accountIds[0], query);
        assert.ok(page.total > 25, JSON.stringify(query));
        const select = selectFor("movements");
        assert.match(select.query, /"seq" (ASC|DESC)/);
        const count = captured.find((entry) => entry.query.includes("COUNT(") && entry.query.includes('"movements"'));
        assert.ok(count, "no se capturó el conteo");
        for (const statement of [select, count]) {
            assert.doesNotMatch(await explain(statement), NO_SEQ_SCAN, JSON.stringify(query));
        }
    }
});

void test("el historial de pagos a una tarjeta usa un indice por cuenta de destino y no recorre movements en secuencia", async () => {
    await seedSyntheticRows();
    const accountIds = await seedMovements();
    await migrated.query(
        `INSERT INTO movements (id, account_id, destination_account_id, type, amount_cents, description, date, created_at)
         SELECT gen_random_uuid(), $1::uuid, $2::uuid, 'TRANSFER', 100 + n, 'Pago', timestamptz '2026-03-01T00:00:00Z' + (n || ' hours')::interval, timestamptz '2026-03-01T00:00:00Z'
         FROM generate_series(1, 600) AS n`,
        [accountIds[0], accountIds[1]],
    );
    await migrated.query("ANALYZE movements");
    const repos = createPostgresRepositories(observed);
    const query = { page: 1, limit: 25, from: new Date("2026-03-02T00:00:00Z"), to: new Date("2026-03-10T00:00:00Z") };
    captured = [];
    const page = await repos.movementRepository.searchIncomingTransfers(accountIds[1], query);
    assert.ok(page.total > 25);
    const select = selectFor("movements");
    const count = captured.find((entry) => entry.query.includes("COUNT(") && entry.query.includes('"movements"'));
    assert.ok(count, "no se capturó el conteo");
    for (const statement of [select, count]) {
        const plan = await explain(statement);
        assert.doesNotMatch(plan, NO_SEQ_SCAN);
        assert.match(plan, /ix_movements_destination_(date|account_id)/);
    }
});

async function seedOtherUsersMovements(userIds: string[]): Promise<string[]> {
    const repos = createPostgresRepositories(migrated);
    const accountIds: string[] = [];
    for (const userId of userIds.slice(0, 3)) {
        const account = Account.create({
            id: randomUUID(),
            userId,
            name: "Cuenta ajena",
            type: AccountType.DEBIT,
        });
        await repos.accountRepository.save(account);
        accountIds.push(account.id);
    }
    await migrated.query(
        `INSERT INTO movements (id, account_id, type, amount_cents, category, description, date, created_at)
         SELECT gen_random_uuid(), ($1::uuid[])[(n % 3) + 1], 'EXPENSE', 100 + n, 'GROCERIES', 'Ajeno',
                timestamptz '2026-01-01T00:00:00Z' + (n || ' hours')::interval, timestamptz '2026-01-01T00:00:00Z'
         FROM generate_series(1, 900) AS n`,
        [accountIds],
    );
    await migrated.query("ANALYZE movements");
    return accountIds;
}

void test("el listado global de movimientos de varias cuentas y su conteo no recorren movements en secuencia", async () => {
    const userIds = await seedSyntheticRows();
    const own = await seedMovements();
    await seedOtherUsersMovements(userIds);
    const [total] = await migrated.query<{ total: string }[]>("SELECT count(*) AS total FROM movements");
    assert.ok(Number(total.total) >= 2_500);
    const repos = createPostgresRepositories(observed);
    const queries: [string[], Parameters<typeof repos.movementRepository.searchByAccounts>[1]][] = [
        [own, { page: 1, limit: 25 }],
        [own.slice(0, 1), { page: 1, limit: 25 }],
        [own, { page: 2, limit: 25, type: MovementType.EXPENSE, sortBy: "amountInCents", order: "asc" }],
        [own, { page: 1, limit: 25, from: new Date("2026-01-10T00:00:00Z"), to: new Date("2026-01-20T00:00:00Z") }],
    ];
    for (const [accountIds, query] of queries) {
        captured = [];
        const page = await repos.movementRepository.searchByAccounts(accountIds, query);
        assert.ok(page.total > 25, JSON.stringify(query));
        const select = selectFor("movements");
        assert.match(select.query, /"seq" (ASC|DESC)/);
        assert.match(select.query, /ANY\(/);
        const count = captured.find((entry) => entry.query.includes("COUNT(") && entry.query.includes('"movements"'));
        assert.ok(count, "no se capturó el conteo");
        for (const statement of [select, count]) {
            assert.doesNotMatch(await explain(statement), NO_SEQ_SCAN, JSON.stringify(query));
        }
    }
});

void test("la búsqueda por texto y los totales parten de las cuentas propias, sin recorrer movements y con q solo como parámetro", async () => {
    const userIds = await seedSyntheticRows();
    const own = await seedMovements();
    await seedOtherUsersMovements(userIds);
    const repos = createPostgresRepositories(observed);
    const filters = [
        { q: "sintét" },
        { q: "SINTÉT", from: new Date("2026-01-10T00:00:00Z"), to: new Date("2026-01-20T00:00:00Z") },
        { q: "%_\\'; DROP TABLE movements; --" },
    ];
    for (const filter of filters) {
        captured = [];
        const page = await repos.movementRepository.searchByAccounts(own, { page: 1, limit: 25, ...filter });
        const select = selectFor("movements");
        const count = captured.find((entry) => entry.query.includes("COUNT(") && entry.query.includes('"movements"'));
        const matches = filter !== filters[2];
        // Sin coincidencias en la primera página el repositorio omite el conteo.
        assert.equal(count !== undefined, matches, "conteo capturado solo cuando hay coincidencias");
        for (const statement of matches && count ? [select, count] : [select]) {
            assert.match(statement.query, /ILIKE \$\d+ ESCAPE/);
            assert.doesNotMatch(statement.query, /sint|DROP/i);
            assert.doesNotMatch(await explain(statement), NO_SEQ_SCAN, JSON.stringify(filter));
        }
        assert.ok(
            captured.some((entry) =>
                entry.parameters.some(
                    (value) =>
                        typeof value === "string" && value.includes(stripAccents(filter.q).replace(/[\\%_]/g, "\\$&")),
                ),
            ),
        );
        assert.equal(page.total > 25, matches);

        captured = [];
        const totals = await repos.movementRepository.totals(own, filter);
        const aggregations = captured.filter((entry) => entry.query.includes("SUM("));
        assert.equal(aggregations.length, 1, "los totales son una sola agregación");
        assert.equal(captured.length, 1);
        assert.doesNotMatch(aggregations[0].query, /LIMIT|OFFSET|ORDER BY/);
        assert.match(aggregations[0].query, /ILIKE \$\d+ ESCAPE/);
        assert.doesNotMatch(aggregations[0].query, /sint|DROP/i);
        assert.doesNotMatch(await explain(aggregations[0]), NO_SEQ_SCAN, JSON.stringify(filter));
        assert.equal(totals.incomeCount + totals.expenseCount > 0, matches);
    }
});

void test("la banda de fechas de la vista por ciclo usa los indices de la cuenta y no recorre movements en secuencia", async () => {
    const userIds = await seedSyntheticRows();
    const own = await seedMovements();
    await seedOtherUsersMovements(userIds);
    const repos = createPostgresRepositories(observed);
    captured = [];
    const band = await repos.movementRepository.findByAccountsInBand(
        own.slice(0, 1),
        new Date("2026-01-10T00:00:00Z"),
        new Date("2026-02-20T00:00:00Z"),
        5_001,
    );
    assert.ok(band.length > 10);
    const select = selectFor("movements");
    assert.match(select.query, /"date" ASC/);
    const plan = await explain(select);
    assert.doesNotMatch(plan, NO_SEQ_SCAN);
    assert.match(plan, /ix_movements_(account_date|account_id|destination_date|destination_account_id)/);
});

void test("la franja del estado cerrado con varias cuentas y hasta el ultimo instante registrable no recorre movements en secuencia", async () => {
    const userIds = await seedSyntheticRows();
    const own = await seedMovements();
    await seedOtherUsersMovements(userIds);
    const repos = createPostgresRepositories(observed);
    captured = [];
    const band = await repos.movementRepository.findByAccountsInBand(
        own,
        new Date("2026-01-10T00:00:00Z"),
        new Date("9999-12-31T23:59:59.999Z"),
        10_001,
    );
    assert.ok(band.length > 10);
    const select = selectFor("movements");
    assert.match(select.query, /ANY\(/);
    const plan = await explain(select);
    assert.doesNotMatch(plan, NO_SEQ_SCAN);
    assert.match(plan, /ix_movements_(account_date|account_id|destination_date|destination_account_id)/);
});
