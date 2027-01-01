import { randomUUID } from "node:crypto";
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import { CrossBalanceLedger } from "../../src/application/cross-balance-ledger.js";
import { CreateExpense } from "../../src/application/use-cases/create-expense.js";
import { ForeignKeyViolationError } from "../../src/domain/errors.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { DEMO_GROUP_ID, DEMO_USER_ID, FIXTURE_CATEGORY_ID, OTHER_USER_ID } from "../contracts/fixtures.js";
import { schemaSnapshot } from "./schema-snapshot.js";
import { connectTestDataSource, createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

const open: DataSource[] = [];

afterEach(async () => {
    for (const dataSource of open.splice(0)) {
        if (dataSource.isInitialized) await dataSource.destroy();
    }
});

async function connect(overrides: Parameters<typeof connectTestDataSource>[0] = {}): Promise<DataSource> {
    const dataSource = await connectTestDataSource(overrides);
    open.push(dataSource);
    return dataSource;
}

const GROUP_A = "aaaaaaaa-0000-4000-8000-00000000000a";
const GROUP_B = "bbbbbbbb-0000-4000-8000-00000000000b";
const CATEGORY = "cccccccc-0000-4000-8000-00000000000c";
const PAYER = "dddddddd-0000-4000-8000-00000000000d";

async function seedPriorRows(dataSource: DataSource): Promise<void> {
    await dataSource.query(
        `INSERT INTO users (id, email, password_hash, name, role, created_at) VALUES ($1, 'folio@example.test', 'h', 'Folio', 'MEMBER', now())`,
        [PAYER],
    );
    await dataSource.query(
        `INSERT INTO categorias_gasto (id, nombre, creado_en, actualizado_en) VALUES ($1, 'Folio', now(), now())`,
        [CATEGORY],
    );
    for (const group of [GROUP_A, GROUP_B]) {
        await dataSource.query(
            `INSERT INTO grupos_hogar (id, nombre, creado_por, creado_en, actualizado_en) VALUES ($1, 'Casa', $2, now(), now())`,
            [group, PAYER],
        );
    }
    const insert = (id: string, group: string, createdAt: string, deletedAt: string | null) =>
        dataSource.query(
            `INSERT INTO gastos (id, grupo_id, pagado_por, categoria_id, descripcion, monto_centavos, fecha, creado_en, actualizado_en, eliminado_en)
             VALUES ($1, $2, $3, $4, 'Previo', 100, $5::timestamptz, $5::timestamptz, $5::timestamptz, $6::timestamptz)`,
            [id, group, PAYER, CATEGORY, createdAt, deletedAt],
        );
    const ids = Array.from({ length: 5 }, () => randomUUID());
    // El tercero comparte instante con el segundo: el desempate es la secuencia de inserción.
    await insert(ids[0], GROUP_A, "2026-01-01T00:00:00Z", null);
    await insert(ids[1], GROUP_A, "2026-01-02T00:00:00Z", "2026-02-01T00:00:00Z");
    await insert(ids[2], GROUP_A, "2026-01-02T00:00:00Z", null);
    await insert(ids[3], GROUP_B, "2026-01-05T00:00:00Z", null);
    await insert(ids[4], GROUP_A, "2026-01-03T00:00:00Z", null);
}

const foliosOf = async (dataSource: DataSource, group: string): Promise<number[]> =>
    (
        await dataSource.query<{ folio: number }[]>(
            `SELECT folio FROM gastos WHERE grupo_id = $1 ORDER BY creado_en, seq`,
            [group],
        )
    ).map((row) => row.folio);

void test("R4: la migración rellena los folios previos por hogar en orden de creación, borrados incluidos, y su down y up repiten el resultado", async () => {
    const previous = await connect({ dropSchema: true, migrations: migrations.slice(0, 16) });
    await migrateToLatest(previous);
    const expected = await schemaSnapshot(previous);
    await seedPriorRows(previous);
    await previous.destroy();

    const dataSource = await connect();
    assert.deepEqual(await migrateToLatest(dataSource), [
        "AddExpenseFolio1793787360000",
        "CreateLoans1793787420000",
        "CreateInvestments1793787480000",
        "CreateShoppingLists1793787540000",
        "CardCutoffNotifications1793787600000",
        "MovementsAccountDateIndexes1793787660000",
        "CardPaymentDueDays1793787720000",
        "InstallmentsAutoCharge1793787780000",
        "InstallmentPartialCredit1793787840000",
        "CreateContacts1793787900000",
        "CreatePersonalDebts1793787960000",
        "CreateHouseholdDebts1793788080000",
        "AddExpenseShoppingList1793788140000",
        "RecurringPayments1793788200000",
        "SessionRefresh1793788260000",
        "UserPreferences1793788320000",
        "CreateExpenseRequests1793788380000",
        "AccountRecovery1793788440000",
        "AccountChangeCode1793788500000",
        "AccountDeletion1793788560000",
        "SpanishMovementDescriptions1793788620000",
        "InstallmentsCycleStart1793788680000",
        "InstallmentPostingDate1793788740000",
        "GoogleSignIn1793788800000",
        "SystemAdminRole1793788860000",
        "CreateUserFeedback1793788920000",
        "AccountSupport1793788980000",
        "CreateHouseholdInvitations1793789040000",
        "PaymentReminders1793789100000",
        "EditableCategories1793789160000",
        "InstallmentPurchaseEdit1793789220000",
        "CreateReleaseNotes1793789280000",
        "LoadReleaseNotesHistory1793789340000",
        "ReleaseNoteNotifications1793789400000",
    ]);
    assert.deepEqual(await foliosOf(dataSource, GROUP_A), [1, 2, 3, 4]);
    assert.deepEqual(await foliosOf(dataSource, GROUP_B), [1]);

    await assert.rejects(
        dataSource.query(
            `INSERT INTO gastos (id, grupo_id, folio, pagado_por, categoria_id, descripcion, monto_centavos, fecha, creado_en, actualizado_en)
             VALUES ($1, $2, 1, $3, $4, 'Repetido', 1, now(), now(), now())`,
            [randomUUID(), GROUP_A, PAYER, CATEGORY],
        ),
        /ux_gastos_grupo_folio/,
    );
    await assert.rejects(
        dataSource.query(
            `INSERT INTO gastos (id, grupo_id, folio, pagado_por, categoria_id, descripcion, monto_centavos, fecha, creado_en, actualizado_en)
             VALUES ($1, $2, 0, $3, $4, 'Cero', 1, now(), now(), now())`,
            [randomUUID(), GROUP_B, PAYER, CATEGORY],
        ),
        /ck_gastos_folio/,
    );
    await assert.rejects(
        dataSource.query(
            `INSERT INTO gastos (id, grupo_id, pagado_por, categoria_id, descripcion, monto_centavos, fecha, creado_en, actualizado_en)
             VALUES ($1, $2, $3, $4, 'Sin folio', 1, now(), now(), now())`,
            [randomUUID(), GROUP_B, PAYER, CATEGORY],
        ),
        /folio/,
    );

    assert.equal(await revertLastMigration(dataSource), "ReleaseNoteNotifications1793789400000");
    assert.equal(await revertLastMigration(dataSource), "LoadReleaseNotesHistory1793789340000");
    assert.equal(await revertLastMigration(dataSource), "CreateReleaseNotes1793789280000");
    assert.equal(await revertLastMigration(dataSource), "InstallmentPurchaseEdit1793789220000");
    assert.equal(await revertLastMigration(dataSource), "EditableCategories1793789160000");
    assert.equal(await revertLastMigration(dataSource), "PaymentReminders1793789100000");
    assert.equal(await revertLastMigration(dataSource), "CreateHouseholdInvitations1793789040000");
    assert.equal(await revertLastMigration(dataSource), "AccountSupport1793788980000");
    assert.equal(await revertLastMigration(dataSource), "CreateUserFeedback1793788920000");
    assert.equal(await revertLastMigration(dataSource), "SystemAdminRole1793788860000");

    assert.equal(await revertLastMigration(dataSource), "GoogleSignIn1793788800000");
    assert.equal(await revertLastMigration(dataSource), "InstallmentPostingDate1793788740000");
    assert.equal(await revertLastMigration(dataSource), "InstallmentsCycleStart1793788680000");

    assert.equal(await revertLastMigration(dataSource), "SpanishMovementDescriptions1793788620000");
    assert.equal(await revertLastMigration(dataSource), "AccountDeletion1793788560000");

    assert.equal(await revertLastMigration(dataSource), "AccountChangeCode1793788500000");
    assert.equal(await revertLastMigration(dataSource), "AccountRecovery1793788440000");
    assert.equal(await revertLastMigration(dataSource), "CreateExpenseRequests1793788380000");
    assert.equal(await revertLastMigration(dataSource), "UserPreferences1793788320000");
    assert.equal(await revertLastMigration(dataSource), "SessionRefresh1793788260000");
    assert.equal(await revertLastMigration(dataSource), "RecurringPayments1793788200000");
    assert.equal(await revertLastMigration(dataSource), "AddExpenseShoppingList1793788140000");
    assert.equal(await revertLastMigration(dataSource), "CreateHouseholdDebts1793788080000");
    assert.equal(await revertLastMigration(dataSource), "CreatePersonalDebts1793787960000");
    assert.equal(await revertLastMigration(dataSource), "CreateContacts1793787900000");
    assert.equal(await revertLastMigration(dataSource), "InstallmentPartialCredit1793787840000");
    assert.equal(await revertLastMigration(dataSource), "InstallmentsAutoCharge1793787780000");
    assert.equal(await revertLastMigration(dataSource), "CardPaymentDueDays1793787720000");
    assert.equal(await revertLastMigration(dataSource), "MovementsAccountDateIndexes1793787660000");
    assert.equal(await revertLastMigration(dataSource), "CardCutoffNotifications1793787600000");
    assert.equal(await revertLastMigration(dataSource), "CreateShoppingLists1793787540000");
    assert.equal(await revertLastMigration(dataSource), "CreateInvestments1793787480000");
    assert.equal(await revertLastMigration(dataSource), "CreateLoans1793787420000");
    assert.equal(await revertLastMigration(dataSource), "AddExpenseFolio1793787360000");
    assert.deepEqual(await schemaSnapshot(dataSource), expected);
    assert.equal((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM gastos`))[0].total, "5");
    assert.deepEqual(await migrateToLatest(dataSource), [
        "AddExpenseFolio1793787360000",
        "CreateLoans1793787420000",
        "CreateInvestments1793787480000",
        "CreateShoppingLists1793787540000",
        "CardCutoffNotifications1793787600000",
        "MovementsAccountDateIndexes1793787660000",
        "CardPaymentDueDays1793787720000",
        "InstallmentsAutoCharge1793787780000",
        "InstallmentPartialCredit1793787840000",
        "CreateContacts1793787900000",
        "CreatePersonalDebts1793787960000",
        "CreateHouseholdDebts1793788080000",
        "AddExpenseShoppingList1793788140000",
        "RecurringPayments1793788200000",
        "SessionRefresh1793788260000",
        "UserPreferences1793788320000",
        "CreateExpenseRequests1793788380000",
        "AccountRecovery1793788440000",
        "AccountChangeCode1793788500000",
        "AccountDeletion1793788560000",
        "SpanishMovementDescriptions1793788620000",
        "InstallmentsCycleStart1793788680000",
        "InstallmentPostingDate1793788740000",
        "GoogleSignIn1793788800000",
        "SystemAdminRole1793788860000",
        "CreateUserFeedback1793788920000",
        "AccountSupport1793788980000",
        "CreateHouseholdInvitations1793789040000",
        "PaymentReminders1793789100000",
        "EditableCategories1793789160000",
        "InstallmentPurchaseEdit1793789220000",
        "CreateReleaseNotes1793789280000",
        "LoadReleaseNotesHistory1793789340000",
        "ReleaseNoteNotifications1793789400000",
    ]);
    assert.deepEqual(await foliosOf(dataSource, GROUP_A), [1, 2, 3, 4]);
});

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

async function counts(): Promise<{ expenses: number; shares: number; balances: number; next: number }> {
    const total = async (table: string): Promise<number> =>
        Number((await dataSource.query<{ total: string }[]>(`SELECT count(*) AS total FROM ${table}`))[0].total);
    const repos = createPostgresRepositories(dataSource);
    return {
        expenses: await total("gastos"),
        shares: await total("participaciones_gasto"),
        balances: await total("saldos_cruzados"),
        next: await repos.expenseRepository.nextFolio(DEMO_GROUP_ID),
    };
}

function useCaseWith(overrides: (repos: ReturnType<typeof createPostgresRepositories>) => Record<string, unknown>) {
    const real = createPostgresRepositories(dataSource);
    const repos = { ...real, ...overrides(real) };
    return new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
}

const input = (overrides: Record<string, unknown> = {}) => ({
    groupId: DEMO_GROUP_ID,
    paidBy: DEMO_USER_ID,
    categoryId: FIXTURE_CATEGORY_ID,
    amountInCents: 1_000,
    description: "Cena",
    split: [
        { userId: DEMO_USER_ID, amountInCents: 500 },
        { userId: OTHER_USER_ID, amountInCents: 500 },
    ],
    ...overrides,
});

function failing<T extends object>(target: T, method: string, error: Error, onCall = 1): T {
    let calls = 0;
    return new Proxy(target, {
        get(inner, property, receiver) {
            const value = Reflect.get(inner, property, receiver) as unknown;
            if (property !== method || typeof value !== "function") return value;
            return (...args: unknown[]) => {
                calls += 1;
                if (calls === onCall) return Promise.reject(error);
                return (value as (...rest: unknown[]) => unknown).apply(inner, args);
            };
        },
    });
}

void test("R3: una falla en cada paso del alta no deja gasto, participaciones ni saldos y el siguiente alta recibe el folio 1", async () => {
    const boom = new Error("falla inyectada");
    const steps: [string, () => CreateExpense, unknown][] = [
        ["categoría inexistente al guardar el gasto", () => useCaseWith(() => ({})), ForeignKeyViolationError],
        [
            "primera participación",
            () =>
                useCaseWith((r) => ({
                    expenseParticipationRepository: failing(r.expenseParticipationRepository, "save", boom, 1),
                })),
            boom,
        ],
        [
            "segunda participación",
            () =>
                useCaseWith((r) => ({
                    expenseParticipationRepository: failing(r.expenseParticipationRepository, "save", boom, 2),
                })),
            boom,
        ],
        [
            "saldos cruzados",
            () =>
                useCaseWith((r) => ({
                    crossBalanceRepository: failing(r.crossBalanceRepository, "applyDeltas", boom),
                })),
            boom,
        ],
    ];
    for (const [label, build, expected] of steps) {
        await createPostgresBackend(dataSource);
        const bad = label.startsWith("categoría") ? input({ categoryId: randomUUID() }) : input();
        await assert.rejects(build().execute(bad), expected as never, label);
        assert.deepEqual(await counts(), { expenses: 0, shares: 0, balances: 0, next: 1 }, label);
    }
    await createPostgresBackend(dataSource);
    const created = await useCaseWith(() => ({})).execute(input());
    assert.equal(created.expense.folio, 1);
});

void test("R3: doce altas en paralelo con el pool de cinco conexiones reciben los folios 1 a 12, sin huecos y sin reintentos", async () => {
    await createPostgresBackend(dataSource);
    let retries = 0;
    const repos = createPostgresRepositories(dataSource, {
        unitOfWork: {
            sleep: () => {
                retries += 1;
                return Promise.resolve();
            },
        },
    });
    const useCase = new CreateExpense(
        repos.expenseRepository,
        repos.expenseParticipationRepository,
        new CrossBalanceLedger(repos.crossBalanceRepository),
        repos.unitOfWork,
    );
    const started = process.hrtime.bigint();
    const created = await Promise.all(Array.from({ length: 12 }, () => useCase.execute(input())));
    console.log(`expense-folio: 12 altas en ${String(Number((process.hrtime.bigint() - started) / 1_000_000n))} ms`);
    assert.deepEqual(
        created.map((entry) => entry.expense.folio).sort((a, b) => a - b),
        Array.from({ length: 12 }, (_, index) => index + 1),
    );
    assert.equal(retries, 0);
    assert.equal((await counts()).next, 13);
});
