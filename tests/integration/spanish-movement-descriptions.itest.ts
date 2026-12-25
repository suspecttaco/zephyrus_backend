import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { DataSource } from "typeorm";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { migrations } from "../../src/infrastructure/postgres/migrations/index.js";
import { migrateToLatest, revertLastMigration } from "../../src/infrastructure/postgres/migrator.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fetchApi, signUp } from "../support/account-deletion-world.js";
import { serve, testJwtConfig } from "../support/auth-support.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import { connectTestDataSource } from "./postgres-test-support.js";

const NAME = "SpanishMovementDescriptions1793788620000";

type Row = Record<string, unknown> & { id: string; description: string };
type Snapshot = Record<string, Record<string, unknown>[]>;

let previous: DataSource;
let current: DataSource;

before(async () => {
    // La app actual necesita las migraciones posteriores para escribir: la que se prueba queda como unica pendiente.
    previous = await connectTestDataSource({
        dropSchema: true,
        migrations: migrations.filter((migration) => new migration().name !== NAME),
    });
    await migrateToLatest(previous);
    current = await connectTestDataSource({ migrations });
});

after(async () => {
    await current.destroy();
    await previous.destroy();
});

async function snapshot(): Promise<Snapshot> {
    const tables = await previous.query<{ tablename: string }[]>(
        `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations'
         ORDER BY tablename`,
    );
    const found: Snapshot = {};
    for (const { tablename } of tables) {
        const rows = await previous.query<{ row: Record<string, unknown> }[]>(
            `SELECT to_jsonb(t) AS row FROM "${tablename}" t ORDER BY to_jsonb(t)::text`,
        );
        found[tablename] = rows.map((entry) => entry.row);
    }
    return found;
}

// Las demás tablas completas y los movimientos por id, para que el orden no dependa del texto que cambia.
function comparable(all: Snapshot): Snapshot {
    const movements = [...(all.movements as Row[])].sort((a, b) => a.id.localeCompare(b.id));
    return { ...all, movements };
}

function withDescriptions(all: Snapshot, descriptions: Map<string, string>): Snapshot {
    return comparable({
        ...all,
        movements: (all.movements as Row[]).map((row) => ({
            ...row,
            description: descriptions.get(row.id) ?? row.description,
        })),
    });
}

async function immutableEvents(run: () => Promise<unknown>): Promise<void> {
    await previous.query(`ALTER TABLE eventos_dominio DISABLE TRIGGER tr_eventos_dominio_inmutable`);
    try {
        await run();
    } finally {
        await previous.query(`ALTER TABLE eventos_dominio ENABLE TRIGGER tr_eventos_dominio_inmutable`);
    }
}

void test("R6, R7, R8, R9, R12: la migración traduce solo el texto del sistema, sube, baja y vuelve a subir", async () => {
    const repos = createPostgresRepositories(previous);
    const app = await serve(
        createApp({
            computePool: new InlineComputePool(),
            ...repos,
            ...dormantProjection(repos),
            requestLogging: false,
            auth: {
                userRepository: repos.userRepository,
                passwordHasher: fastPasswordHasher(),
                tokenService: createJwtTokenService(testJwtConfig(), { now: () => new Date() }),
            },
        }),
    );
    try {
        const api = fetchApi(app.baseURL);
        const { token } = await signUp(api, "Ana");
        const send = async (method: string, path: string, body: unknown): Promise<Record<string, unknown>> => {
            const reply = await api(method, path, token, body, { "Idempotency-Key": randomUUID() });
            assert.ok(reply.status < 300, `${method} ${path}: ${JSON.stringify(reply.body)}`);
            return reply.body;
        };
        const create = async (path: string, body: unknown): Promise<string> =>
            String((await send("POST", path, body)).id);
        const movementId = (body: unknown): string => (body as { id: string }).id;

        const debit = await create("/accounts", { name: "Débito", type: "DEBIT" });
        const card = await create("/accounts", {
            name: "Tarjeta",
            type: "CREDIT",
            creditLimitInCents: 500_000,
            cutOffDay: 15,
        });
        const renamed = await create("/accounts", { name: "Vieja", type: "CREDIT", creditLimitInCents: 500_000 });
        const movement = async (accountId: string, body: Record<string, unknown>): Promise<string> =>
            create(`/accounts/${accountId}/movements`, { amountInCents: 100, ...body });
        await movement(debit, { type: "INCOME", amountInCents: 100_000, description: "nómina" });

        await create("/compras-plazos", {
            accountId: card,
            description: "Prepayment: Tele",
            totalAmountInCents: 24_000,
            totalInstallments: 12,
            monthlyPaymentInCents: 2_000,
        });
        const charged = await api("GET", `/accounts/${card}/movements`, token);
        const paid = movementId((charged.body as unknown as { data: unknown[] }).data[0]);
        const cardPayment = movementId(
            (await send("POST", `/cuentas/${card}/pagos`, { sourceAccountId: debit, amountInCents: 500 })).payment,
        );

        const contactId = await create("/contactos", { name: "Eva" });
        const debt = async (concept: string, source: Record<string, unknown>) => {
            const body = await send("POST", "/deudas-personales", {
                contactId,
                concept,
                amountInCents: 400,
                source,
            });
            return { id: String(body.id), movement: (body.source as { movementId: string }).movementId };
        };
        const cashLoan = { type: "CASH_LOAN", accountId: debit };
        const loan = await debt("Taxi", cashLoan);
        const editedLoan = await debt("Cena", cashLoan);
        const orphanLoan = await debt("Cine", cashLoan);
        const expense = await debt("Libro", {
            type: "NEW_EXPENSE",
            accountId: debit,
            spentInCents: 800,
            description: "Libro",
        });
        const collect = async (id: string): Promise<string> => {
            const body = await send("POST", `/deudas-personales/${id}/cobros`, {
                amountInCents: 100,
                accountId: debit,
            });
            return (body.collection as { movementId: string }).movementId;
        };
        const returned = await collect(loan.id);
        const collected = await collect(expense.id);

        const loanRow = (
            await previous.query<Row[]>(`SELECT * FROM movements WHERE id = $1`, [editedLoan.movement])
        )[0];
        await send("PUT", `/accounts/${debit}/movements/${editedLoan.movement}`, {
            type: "EXPENSE",
            amountInCents: 400,
            accountId: debit,
            description: "Préstamo: Cena editada",
            date: (loanRow.date as Date).toISOString(),
        });

        let sequence = 100_000;
        const clone = async (from: string, patch: Record<string, unknown>): Promise<string> => {
            const id = randomUUID();
            sequence += 1;
            await previous.query(
                `INSERT INTO movements OVERRIDING SYSTEM VALUE
                 SELECT (jsonb_populate_record(NULL::movements, to_jsonb(m) || $1::jsonb)).*
                 FROM movements m WHERE m.id = $2`,
                [JSON.stringify({ id, seq: sequence, installment_number: null, ...patch }), from],
            );
            return id;
        };

        // [id, texto anterior, texto esperado tras migrar]
        const translated: [string, string, string][] = [];
        const system = async (id: string, english: string, spanish: string): Promise<void> => {
            translated.push([id, english, spanish]);
            await previous.query(`UPDATE movements SET description = $1 WHERE id = $2`, [english, id]);
        };
        const untouched = async (id: string, description: string): Promise<void> => {
            await system(id, description, description);
        };

        await system(paid, "Installment payment: Prepayment: Tele", "Pago de mensualidad: Prepayment: Tele");
        for (const [english, spanish] of [
            ["Installment charge 1/6: Tele", "Cargo de mensualidad 1/6: Tele"],
            ["Installment charge 12/24: Tele", "Cargo de mensualidad 12/24: Tele"],
            ["Advance of 1 installment(s): Tele", "Adelanto de 1 mensualidad: Tele"],
            ["Advance of 2 installment(s): Tele", "Adelanto de 2 mensualidades: Tele"],
            ["Advance of 12 installment(s): Tele", "Adelanto de 12 mensualidades: Tele"],
            ["Prepayment: Tele", "Adelanto por monto: Tele"],
        ]) {
            await system(await clone(paid, {}), english, spanish);
        }
        await untouched(await clone(paid, { type: "INCOME" }), "Prepayment: Tele");
        await untouched(await clone(paid, {}), "Reembolso: Prepayment: Tele");

        await system(cardPayment, "Card payment: Tarjeta", "Pago de tarjeta: Tarjeta");
        const toCard = (destination: string, description: string) =>
            movement(debit, { type: "TRANSFER", destinationAccountId: destination, description });
        await untouched(await toCard(card, "x"), "Card payment: Tarjeta y algo más");
        await untouched(await toCard(renamed, "x"), "Card payment: Vieja");
        await send("PUT", `/accounts/${renamed}`, { name: "Nueva", creditLimitInCents: 500_000 });
        const other = await create("/accounts", { name: "Ahorro", type: "DEBIT" });
        await untouched(await toCard(other, "x"), "Card payment: Ahorro");

        const plain = async (type: string, description: string): Promise<void> => {
            await untouched(await movement(debit, { type, description: "x" }), description);
        };
        await plain("EXPENSE", "Installment payment: a mano");
        await plain("EXPENSE", "Advance of 2 installment(s): a mano");
        await plain("EXPENSE", "Prepayment: a mano");
        await plain("EXPENSE", "Prestamo: a mano");
        await plain("INCOME", "Devolucion: a mano");

        await system(loan.movement, "Prestamo: Taxi (Eva)", "Préstamo: Taxi (Eva)");
        await system(returned, "Devolucion: Taxi (Eva)", "Devolución: Taxi (Eva)");
        await untouched(editedLoan.movement, "Prestamo: Cena editada");
        await untouched(orphanLoan.movement, "Prestamo: Cine (Eva)");
        await untouched(collected, "Cobro: Libro (Eva)");

        await immutableEvents(async () => {
            await previous.query(
                `UPDATE eventos_dominio
                 SET despues = jsonb_set(despues, '{description}',
                     to_jsonb(replace(despues->>'description', 'Préstamo: ', 'Prestamo: ')))
                 WHERE tipo = 'movement.created' AND despues->>'description' LIKE 'Préstamo: %'`,
            );
            await previous.query(`DELETE FROM eventos_dominio WHERE agregado_id = $1 AND tipo = 'movement.created'`, [
                orphanLoan.movement,
            ]);
        });

        const seeded = await snapshot();
        assert.ok(seeded.eventos_dominio.length > 0);
        assert.ok(seeded.audit_logs.length > 0);
        assert.deepEqual(await migrateToLatest(current), [NAME]);
        const expected = new Map(translated.map(([id, , spanish]) => [id, spanish]));
        assert.deepEqual(comparable(await snapshot()), withDescriptions(seeded, expected));

        const recent = await debt("Bus", cashLoan);
        const migrated = comparable(await snapshot());
        const reverted = new Map(translated.map(([id, english]) => [id, english]));
        reverted.set(recent.movement, "Prestamo: Bus (Eva)");

        assert.equal(await revertLastMigration(current), NAME);
        assert.deepEqual(comparable(await snapshot()), withDescriptions(migrated, reverted));

        assert.deepEqual(await migrateToLatest(current), [NAME]);
        assert.deepEqual(comparable(await snapshot()), migrated);
    } finally {
        await app.close();
    }
});
