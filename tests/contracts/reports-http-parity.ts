import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../../src/domain/entities/account.js";
import { Movement } from "../../src/domain/entities/movement.js";
import { AccountType, MovementCategory, MovementType } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { normalizeTranscript, openParityApi } from "./entities-http-parity.js";
import type { ParityApi, Step } from "./entities-http-parity.js";
import type { ContractBackend } from "./repository-contract.js";
import { joinByInvitation } from "../support/invitations.js";

type Json = Record<string, unknown>;

const ID = (suffix: number): string => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const ANA = ID(2);
const BETO = ID(3);
const LECTOR = ID(4);

export const REPORT_ROUTES = ["balance", "distribucion-gastos", "gasto-vs-presupuesto", "analitica"] as const;

async function seedPersonal(api: ParityApi): Promise<void> {
    const { accountRepository, movementRepository } = api.backend.repos;
    const debit = Account.create({ id: randomUUID(), userId: BETO, name: "Nomina", type: AccountType.DEBIT });
    debit.applyMovement(MovementType.INCOME, Money.fromCents(90_000));
    const card = Account.create({
        id: randomUUID(),
        userId: BETO,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 200_000,
    });
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(40_000));
    const mine = Account.create({ id: randomUUID(), userId: ANA, name: "Ahorro de ana", type: AccountType.CASH });
    mine.applyMovement(MovementType.INCOME, Money.fromCents(5000));
    for (const account of [debit, card, mine]) await accountRepository.save(account);
    const spend = (accountId: string, amountInCents: number, category: MovementCategory | null, day: number) =>
        movementRepository.save(
            Movement.create({
                id: randomUUID(),
                accountId,
                type: MovementType.EXPENSE,
                amountInCents,
                category,
                description: "gasto personal",
                date: new Date(Date.UTC(2026, 10, day, 12)),
            }),
        );
    await spend(debit.id, 3000, MovementCategory.GROCERIES, 5);
    await spend(debit.id, 1500, null, 6);
    await spend(card.id, 2500, MovementCategory.ENTERTAINMENT, 7);
    await spend(card.id, 99, MovementCategory.RENT, 8);
}

// Mismo recorrido para memoria y Postgres: el transcript normalizado de ambos debe ser idéntico.
export async function runReportsScenario(api: ParityApi): Promise<void> {
    const groupReply = await api.call("POST", "/api/v1/grupohogares", "ana", { name: "Depa" });
    const groupId = String(groupReply.raw.id);
    for (const [who, role] of [
        ["beto", "MEMBER"],
        ["lector", "READER"],
    ] as const) {
        await joinByInvitation(
            (path, body) => api.call("POST", path, "ana", body),
            (path, body) => api.call("POST", path, who, body),
            groupId,
            role,
        );
    }
    const categories = await api.backend.repos.expenseCategoryRepository.list({ page: 1, limit: 2 });
    const categoryId = categories.items[0].id;
    const expense = async (who: "ana" | "beto", amountInCents: number, date: string, split: [string, number][]) => {
        const reply = await api.call("POST", "/api/v1/gastos", who, {
            groupId,
            categoryId,
            description: "Compra del hogar",
            amountInCents,
            date,
            split: split.map(([userId, cents]) => ({ userId, amountInCents: cents })),
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.raw));
    };
    await expense("ana", 9000, "2026-11-03T15:00:00Z", [
        [ANA, 5000],
        [BETO, 4000],
    ]);
    await expense("beto", 2000, "2026-11-20T15:00:00Z", [
        [BETO, 1500],
        [LECTOR, 500],
    ]);
    await expense("ana", 700, "2026-10-15T15:00:00Z", [[BETO, 700]]);
    const budget = await api.call("POST", "/api/v1/presupuestos", "ana", {
        groupId,
        categoryId,
        limitAmountInCents: 10_000,
        periodStart: "2026-11-01T06:00:00.000Z",
        periodEnd: "2026-12-01T06:00:00.000Z",
    });
    assert.equal(budget.status, 201, JSON.stringify(budget.raw));
    await seedPersonal(api);

    for (const report of REPORT_ROUTES) {
        const path = (query: string, group = groupId) => `/api/v1/reportes/${report}?grupo=${group}&${query}`;
        for (const who of ["ana", "beto", "lector"] as const) {
            const reply = await api.call("GET", path("mes=2026-11"), who);
            assert.equal(reply.status, 200, `${report} ${who}`);
        }
        const foreign = await api.call("GET", path("mes=2026-11"), "admin");
        assert.equal(foreign.status, 403, `${report} admin`);
        await api.call("GET", path("mes=2026-10"), "ana");
        await api.call("GET", path("from=2026-10-01T06:00:00Z&to=2026-12-01T06:00:00Z"), "beto");
        await api.call("GET", path("mes=2026-09"), "ana");
        await api.call("GET", path("mes=2026-11"), "carla");
        await api.call("GET", path("mes=2026-11", ID(999)), "carla");
        await api.call("GET", path("mes=2026-11", ID(999)), "admin");
        await api.call("GET", path("mes=2026-11&from=2026-01-01T00:00:00Z&to=2026-02-01T00:00:00Z"), "ana");
        await api.call("GET", path("mes=2026-11"));
        await api.call("POST", path("mes=2026-11"), "ana", {});
    }
}

export async function recordReportsTranscript(createBackend: () => Promise<ContractBackend>): Promise<Step[]> {
    const api = await openParityApi(await createBackend());
    try {
        await runReportsScenario(api);
        return normalizeTranscript(api.steps).map((step) => ({
            ...step,
            body: dropVolatile(step.body),
        }));
    } finally {
        await api.close();
    }
}

// asOf es el instante de la consulta y por eso cambia entre corridas.
function dropVolatile(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(dropVolatile);
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
        Object.entries(value as Json)
            .filter(([key]) => key !== "asOf")
            .map(([key, entry]) => [key, dropVolatile(entry)]),
    );
}

export function assertReportsTranscript(transcript: Step[]): void {
    const reports = transcript.filter((step) => step.label.includes("/reportes/"));
    assert.equal(reports.length, REPORT_ROUTES.length * 13);
    const statuses = reports.slice(0, 13).map((step) => step.status);
    assert.deepEqual(statuses, [200, 200, 200, 403, 200, 200, 200, 403, 403, 403, 400, 401, 405]);

    const balance = reports.find((step) => step.label.includes("balance?") && step.label.endsWith("mes=2026-11"));
    const data = (balance?.body as Json).data as Json;
    assert.deepEqual((data.period as Json).expensesInCents, 11_000);
    assert.equal((data.household as Json).totalOwedInCents, 4700);

    const asBeto = reports[1].body as Json;
    const personal = (asBeto.data as Json).personal as Json;
    assert.deepEqual(
        (personal.accounts as Json[]).map((account) => account.name),
        ["Nomina", "Tarjeta"],
    );
    assert.equal(personal.netWorthInCents, 50_000);
    const asAna = (reports[0].body as Json).data as Json;
    assert.deepEqual(
        ((asAna.personal as Json).accounts as Json[]).map((account) => account.name),
        ["Ahorro de ana"],
    );
    assert.doesNotMatch(JSON.stringify(reports[0].body), /Nomina|Tarjeta/);
    assert.doesNotMatch(JSON.stringify(reports[1].body), /Ahorro de ana/);
    assertAnalytics(reports.slice(3 * 13, 4 * 13));
}

function assertAnalytics(steps: Step[]): void {
    assert.deepEqual(
        steps.map((step) => step.status),
        [200, 200, 200, 403, 200, 200, 200, 403, 403, 403, 400, 401, 405],
    );
    const november = (steps[0].body as Json).data as Json;
    assert.equal((november.summary as Json).totalInCents, 11_000);
    assert.equal((november.summary as Json).expenseCount, 2);
    assert.deepEqual(
        (november.series as Json[]).map((row) => [row.month, row.totalInCents]),
        [["2026-11", 11_000]],
    );
    assert.deepEqual(
        (november.members as Json[]).map((member) => [member.userId, member.paidInCents, member.owedInCents]),
        [
            [ANA, 9000, 5000],
            [BETO, 2000, 5500],
            [LECTOR, 0, 500],
        ],
    );
    const debts = november.debts as Json;
    assert.deepEqual(debts.edges, [
        { debtorId: BETO, creditorId: ANA, amountInCents: 4200 },
        { debtorId: LECTOR, creditorId: ANA, amountInCents: 500 },
    ]);
    assert.equal(debts.totalTransferInCents, 4700);
    assert.equal(debts.settled, false);
    const range = (steps[5].body as Json).data as Json;
    assert.deepEqual(
        (range.series as Json[]).map((row) => [row.month, row.totalInCents]),
        [
            ["2026-10", 700],
            ["2026-11", 11_000],
        ],
    );
    assert.doesNotMatch(JSON.stringify(steps.map((step) => step.body)), /Nomina|Tarjeta|Ahorro de ana/);
}
