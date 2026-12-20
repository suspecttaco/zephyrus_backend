import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Account } from "../src/domain/entities/account.js";
import { AccountType } from "../src/domain/enums.js";
import { errorCode } from "./support/entities-support.js";
import type { Actor, Body } from "./support/entities-support.js";
import { withInstallmentWorld, type InstallmentHttpWorld } from "./support/installment-http.js";

const CUTOFFS = "/api/v1/cuentas/cortes";
// 10 de abril de 2026 a mediodia en Ciudad de Mexico.
const NOW = new Date("2026-04-10T18:00:00Z");
const clock = { now: () => NOW };
const ROW_KEYS = [
    "accountId",
    "availableCreditInCents",
    "balanceInCents",
    "creditLimitInCents",
    "currentPaymentDueDate",
    "cutOffDay",
    "daysUntilCutOff",
    "daysUntilPaymentDue",
    "daysUntilStatementDue",
    "installmentsDueAtCutOffInCents",
    "name",
    "nextCutOffDate",
    "nextPaymentDueDate",
    "payableInCents",
    "paymentDueDays",
    "statementBalanceInCents",
    "statementCutOffDate",
    "statementDueDate",
    "statementPaidInCents",
    "type",
    "unbilledInCents",
];

async function seed(
    world: InstallmentHttpWorld,
    owner: Actor,
    name: string,
    type: AccountType,
    cutOffDay: number | null,
    paymentDueDays?: number,
): Promise<Account> {
    const account = Account.create({
        id: randomUUID(),
        userId: owner.user.id,
        name,
        type,
        creditLimitInCents: type === AccountType.CREDIT ? 100_000 : undefined,
        cutOffDay,
        paymentDueDays,
    });
    await world.app.repos.accountRepository.save(account);
    return account;
}

const rows = (body: unknown): Body[] => body as Body[];

void test("R3: responde 200 con arreglo sin envelope, no-store, forma exacta y orden por fecha", async () => {
    await withInstallmentWorld(async (world, app) => {
        const visa = await seed(world, world.ana, "Visa", AccountType.CREDIT, 31);
        const nomina = await seed(world, world.ana, "Nomina", AccountType.DEBIT, 12);
        await seed(world, world.ana, "Efectivo", AccountType.CASH, null);
        const reply = await app.call("GET", CUTOFFS, world.ana);
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.ok(Array.isArray(reply.body));
        const list = rows(reply.body);
        for (const row of list) assert.deepEqual(Object.keys(row).sort(), ROW_KEYS);
        assert.deepEqual(
            list.map((row) => [row.accountId, row.nextCutOffDate, row.daysUntilCutOff]),
            [
                [nomina.id, "2026-04-12", 2],
                [visa.id, "2026-04-30", 20],
            ],
        );
        assert.deepEqual(list[0], {
            accountId: nomina.id,
            name: "Nomina",
            type: "DEBIT",
            cutOffDay: 12,
            nextCutOffDate: "2026-04-12",
            daysUntilCutOff: 2,
            balanceInCents: 0,
            creditLimitInCents: null,
            availableCreditInCents: null,
            installmentsDueAtCutOffInCents: 0,
            paymentDueDays: null,
            nextPaymentDueDate: null,
            currentPaymentDueDate: null,
            daysUntilPaymentDue: null,
            statementCutOffDate: null,
            statementDueDate: null,
            daysUntilStatementDue: null,
            statementBalanceInCents: null,
            statementPaidInCents: null,
            payableInCents: null,
            unbilledInCents: null,
        });
        assert.equal(list[1].creditLimitInCents, 100_000);
    }, clock);
});

void test("R3: sin cuentas con corte responde []", async () => {
    await withInstallmentWorld(async (world, app) => {
        await seed(world, world.ana, "Efectivo", AccountType.CASH, null);
        const reply = await app.call("GET", CUTOFFS, world.ana);
        assert.equal(reply.status, 200);
        assert.deepEqual(reply.body, []);
        assert.deepEqual((await app.call("GET", CUTOFFS, world.beto)).body, []);
    }, clock);
});

void test("R4: dias filtra por horizonte y acepta 0 y 366", async () => {
    await withInstallmentWorld(async (world, app) => {
        const today = await seed(world, world.ana, "Hoy", AccountType.CREDIT, 10);
        const week = await seed(world, world.ana, "Semana", AccountType.CREDIT, 17);
        const far = await seed(world, world.ana, "Lejos", AccountType.CREDIT, 28);
        const ids = async (query: string) =>
            rows((await app.call("GET", `${CUTOFFS}${query}`, world.ana)).body).map((row) => row.accountId);
        assert.deepEqual(await ids("?dias=0"), [today.id]);
        assert.deepEqual(await ids("?dias=7"), [today.id, week.id]);
        assert.deepEqual(await ids("?dias=17"), [today.id, week.id]);
        assert.deepEqual(await ids("?dias=18"), [today.id, week.id, far.id]);
        assert.deepEqual(await ids("?dias=366"), [today.id, week.id, far.id]);
        assert.deepEqual(await ids(""), [today.id, week.id, far.id]);
    }, clock);
});

void test("R4: dias invalido, repetido o un parametro desconocido es 400 invalid_request", async () => {
    await withInstallmentWorld(async (world, app) => {
        for (const query of [
            "?dias=-1",
            "?dias=367",
            "?dias=1.5",
            "?dias=abc",
            "?dias=",
            "?dias=1e2",
            "?dias=1&dias=2",
            "?x=1",
            "?dias=1&x=1",
            "?page=1",
        ]) {
            const reply = await app.call("GET", `${CUTOFFS}${query}`, world.ana);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
    });
});

void test("R12: 401 sin token y 200 para lector y administrador global solo con sus propias cuentas", async () => {
    await withInstallmentWorld(async (world, app) => {
        const mine = await seed(world, world.ana, "Mia", AccountType.CREDIT, 15);
        const readers = await seed(world, world.lector, "Del lector", AccountType.CREDIT, 15);
        assert.equal((await app.call("GET", CUTOFFS)).status, 401);
        const asReader = await app.call("GET", CUTOFFS, world.lector);
        assert.deepEqual(
            rows(asReader.body).map((row) => row.accountId),
            [readers.id],
        );
        const asAdmin = await app.call("GET", CUTOFFS, world.admin);
        assert.equal(asAdmin.status, 200);
        assert.deepEqual(asAdmin.body, []);
        const asOwner = await app.call("GET", CUTOFFS, world.ana);
        assert.deepEqual(
            rows(asOwner.body).map((row) => row.accountId),
            [mine.id],
        );
    }, clock);
});

void test("R13: otros metodos son 405 con Allow, HEAD no trae cuerpo y no existen rutas vecinas", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await seed(world, world.ana, "Visa", AccountType.CREDIT, 15);
        for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
            const reply = await app.call(method, CUTOFFS, world.ana, {});
            assert.equal(reply.status, 405, method);
            assert.equal(reply.headers.get("allow"), "GET, HEAD");
            assert.equal(errorCode(reply), "method_not_allowed");
        }
        const head = await app.send("HEAD", CUTOFFS, { token: world.ana.token });
        assert.equal(head.status, 200);
        assert.equal(await head.text(), "");
        assert.equal((await app.call("POST", CUTOFFS)).status, 401);
        assert.equal((await app.call("GET", "/api/v1/accounts/cortes", world.ana)).status, 404);
        assert.equal((await app.call("GET", `${CUTOFFS}/${card.id}`, world.ana)).status, 404);
        assert.equal((await app.call("GET", `/api/v1/cuentas/${card.id}/cortes`, world.ana)).status, 404);
    });
});

void test("R13: cortes no choca con /cuentas/:id/resumen", async () => {
    await withInstallmentWorld(async (world, app) => {
        const card = await seed(world, world.ana, "Visa", AccountType.CREDIT, 15);
        assert.equal((await app.call("GET", `/api/v1/cuentas/${card.id}/resumen`, world.ana)).status, 200);
        assert.equal((await app.call("GET", CUTOFFS, world.ana)).status, 200);
    });
});

void test("R7/R9: la fila trae la ventana de pago abierta, el ultimo dia y cerrada; debito y sin dias en null", async () => {
    const pick = (row: Body) => [
        row.paymentDueDays,
        row.nextPaymentDueDate,
        row.currentPaymentDueDate,
        row.daysUntilPaymentDue,
    ];
    const rowOf = async (world: InstallmentHttpWorld, id: string) => {
        const reply = await world.app.call("GET", CUTOFFS, world.ana);
        const row = rows(reply.body).find((candidate) => candidate.accountId === id);
        assert.ok(row);
        return row;
    };
    const cases: [string, unknown[]][] = [
        ["2026-04-10T18:00:00Z", [20, "2026-05-25", "2026-04-25", 15]],
        ["2026-04-25T18:00:00Z", [20, "2026-05-25", "2026-04-25", 0]],
        ["2026-04-26T18:00:00Z", [20, "2026-05-25", null, null]],
    ];
    for (const [iso, expected] of cases) {
        await withInstallmentWorld(
            async (world) => {
                const visa = await seed(world, world.ana, "Visa", AccountType.CREDIT, 5, 20);
                const bare = await seed(world, world.ana, "Sin plazo", AccountType.CREDIT, 5);
                const debit = await seed(world, world.ana, "Nomina", AccountType.DEBIT, 5);
                assert.deepEqual(pick(await rowOf(world, visa.id)), expected, iso);
                assert.deepEqual(pick(await rowOf(world, bare.id)), [null, null, null, null]);
                assert.deepEqual(pick(await rowOf(world, debit.id)), [null, null, null, null]);
            },
            { now: () => new Date(iso) },
        );
    }
});

void test("R11: editar paymentDueDays se ve de inmediato en cortes y resumen", async () => {
    await withInstallmentWorld(async (world, app) => {
        const visa = await seed(world, world.ana, "Visa", AccountType.CREDIT, 5);
        const days = async (): Promise<unknown[]> => {
            const cut = rows((await app.call("GET", CUTOFFS, world.ana)).body)[0];
            const summary = (await app.call("GET", `/api/v1/cuentas/${visa.id}/resumen`, world.ana)).body;
            return [cut.paymentDueDays, cut.daysUntilPaymentDue, summary.paymentDueDays, summary.daysUntilPaymentDue];
        };
        assert.deepEqual(await days(), [null, null, null, null]);
        const put = (body: Body) => app.call("PUT", `/api/v1/accounts/${visa.id}`, world.ana, body);
        const base = { name: "Visa", creditLimitInCents: 100_000, cutOffDay: 5 };
        assert.equal((await put({ ...base, paymentDueDays: 20 })).status, 200);
        assert.deepEqual(await days(), [20, 15, 20, 15]);
        assert.equal((await put({ ...base, paymentDueDays: 10 })).status, 200);
        assert.deepEqual(await days(), [10, 5, 10, 5]);
        assert.equal((await put({ ...base, paymentDueDays: null })).status, 200);
        assert.deepEqual(await days(), [null, null, null, null]);
    }, clock);
});
