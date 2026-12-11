import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCivilIso, civilToIso, type CivilDate } from "../src/domain/civil-date.js";
import { CreateRecurringPayment } from "../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import type { RecurringPaymentInput } from "../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import { ListRecurringPaymentOccurrences } from "../src/application/use-cases/recurring-payments/list-recurring-payment-occurrences.js";
import { Account } from "../src/domain/entities/account.js";
import { Movement } from "../src/domain/entities/movement.js";
import { AccountType, MovementCategory, MovementType, PurchaseCycle, RecurringFrequency } from "../src/domain/enums.js";
import { DomainValidationError, NotFoundError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { RECURRING, paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
// Mediodia en la zona de negocio: hoy es 2026-12-10 sin importar cuando corra la prueba.
const NOW = new Date("2026-12-10T18:00:00.000Z");
const at = (iso: string): Date => new Date(`${iso}T18:00:00.000Z`);
const d = (iso: string): CivilDate => {
    const parsed = parseCivilIso(iso);
    if (!parsed) throw new Error(`bad date ${iso}`);
    return parsed;
};

async function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const card = Account.create({
        id: crypto.randomUUID(),
        userId: OWNER,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 1_000_000,
        cutOffDay: 15,
        paymentDueDays: 20,
        cutOffDayPurchaseCycle: PurchaseCycle.NEXT,
    });
    const debit = Account.create({ id: crypto.randomUUID(), userId: OWNER, name: "Debito", type: AccountType.DEBIT });
    const foreign = Account.create({ id: crypto.randomUUID(), userId: OTHER, name: "Ajena", type: AccountType.DEBIT });
    for (const account of [card, debit, foreign]) await repos.accountRepository.save(account);
    const create = new CreateRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        repos.unitOfWork,
        undefined,
        () => NOW,
    );
    const make = (owner: string, extra: Partial<RecurringPaymentInput>) =>
        create
            .execute({
                context: { ownerUserId: owner },
                payment: {
                    name: "Internet",
                    amountInCents: 59900,
                    frequency: RecurringFrequency.MONTHLY,
                    payDay: 12,
                    accountId: card.id,
                    startDate: d("2026-10-01"),
                    ...extra,
                },
            })
            .then((view) => view.payment);
    const list = new ListRecurringPaymentOccurrences(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        () => NOW,
    );
    const run = (extra: Partial<Parameters<typeof list.execute>[0]> = {}) =>
        list.execute({
            context: { ownerUserId: OWNER },
            from: d("2026-11-01"),
            to: d("2027-02-01"),
            page: 1,
            limit: 100,
            ...extra,
        });
    return { repos, card, debit, foreign, make, run };
}

void test("R6: el rango mezcla confirmadas, vencidas y futuras con su estado y monto", async () => {
    const world = await setup();
    const payment = await world.make(OWNER, {});
    const movement = Movement.create({
        id: crypto.randomUUID(),
        accountId: world.card.id,
        type: MovementType.EXPENSE,
        amountInCents: 61000,
        category: MovementCategory.UTILITIES,
        description: "Internet",
        date: new Date("2026-11-12T18:00:00.000Z"),
        postedDate: d("2026-11-16"),
        recurringPaymentId: payment.id,
        occurrenceDate: d("2026-11-12"),
    });
    await world.repos.movementRepository.save(movement);

    const page = await world.run();
    assert.equal(page.total, 3);
    assert.deepEqual(
        page.items.map((item) => [civilToIso(item.date), item.status]),
        [
            ["2026-11-12", "CONFIRMED"],
            ["2026-12-12", "UPCOMING"],
            ["2027-01-12", "UPCOMING"],
        ],
    );
    const [confirmed, upcoming] = page.items;
    assert.equal(confirmed.movementId, movement.id);
    assert.equal(confirmed.amountInCents, 61000);
    assert.equal(confirmed.posting?.status, "POSTED");
    assert.equal(confirmed.posting.postedDate, "2026-11-16");
    assert.equal(confirmed.posting.statement?.cutOffDate, "2026-12-15");
    assert.equal(confirmed.posting.statement.shiftedToNextCycle, true);
    assert.equal(upcoming.amountInCents, 59900);
    assert.equal(upcoming.movementId, null);
    assert.equal(upcoming.posting, null);
    assert.deepEqual(Object.keys(upcoming).sort(), [
        "accountId",
        "amountInCents",
        "category",
        "date",
        "movementId",
        "name",
        "paymentId",
        "posting",
        "status",
    ]);
});

void test("R6: una ocurrencia anterior a hoy sin confirmar es OVERDUE y hoy mismo es UPCOMING", async () => {
    const world = await setup();
    await world.make(OWNER, { payDay: 10 });
    const items = (await world.run({ from: d("2026-11-01"), to: d("2027-01-01") })).items;
    assert.deepEqual(
        items.map((item) => [civilToIso(item.date), item.status]),
        [
            ["2026-11-10", "OVERDUE"],
            ["2026-12-10", "UPCOMING"],
        ],
    );
});

void test("R6: una confirmada cuya fecha ya no esta en el calendario vigente sigue listada", async () => {
    const world = await setup();
    const payment = await world.make(OWNER, {});
    await world.repos.movementRepository.save(
        Movement.create({
            id: crypto.randomUUID(),
            accountId: world.card.id,
            type: MovementType.EXPENSE,
            amountInCents: 59900,
            description: "Internet",
            recurringPaymentId: payment.id,
            occurrenceDate: d("2026-11-12"),
        }),
    );
    await world.repos.recurringPaymentRepository.save(
        payment.update({
            name: payment.name,
            amountInCents: 59900,
            frequency: RecurringFrequency.MONTHLY,
            payDay: 20,
            payMonth: null,
            startDate: payment.startDate,
            accountId: world.card.id,
            category: null,
            processingDays: 0,
        }),
    );
    const items = (await world.run({ from: d("2026-11-01"), to: d("2026-12-31") })).items;
    assert.deepEqual(
        items.map((item) => [civilToIso(item.date), item.status]),
        [
            ["2026-11-12", "CONFIRMED"],
            ["2026-11-20", "OVERDUE"],
            ["2026-12-20", "UPCOMING"],
        ],
    );
});

void test("R6: solo salen los pagos del usuario y los filtros accountId y paymentId acotan", async () => {
    const world = await setup();
    const internet = await world.make(OWNER, {});
    const gym = await world.make(OWNER, { name: "Gimnasio", payDay: 3, accountId: world.debit.id });
    const alien = await world.make(OTHER, { accountId: world.foreign.id });
    const all = await world.run({ from: d("2026-12-01"), to: d("2027-01-01") });
    assert.deepEqual(
        all.items.map((item) => item.name),
        ["Gimnasio", "Internet"],
    );
    assert.deepEqual(
        (await world.run({ from: d("2026-12-01"), to: d("2027-01-01"), accountId: world.debit.id })).items.map(
            (item) => item.paymentId,
        ),
        [gym.id],
    );
    assert.deepEqual(
        (await world.run({ from: d("2026-12-01"), to: d("2027-01-01"), paymentId: internet.id })).items.map(
            (item) => item.paymentId,
        ),
        [internet.id],
    );
    await assert.rejects(world.run({ paymentId: crypto.randomUUID() }), NotFoundError);
    await assert.rejects(world.run({ paymentId: alien.id }), NotFoundError);
    await assert.rejects(world.run({ accountId: world.foreign.id }), NotFoundError);
});

void test("R6: la paginacion es estable y total cuenta todo el rango", async () => {
    const world = await setup();
    await world.make(OWNER, {});
    await world.make(OWNER, { name: "Agua", payDay: 12 });
    const first = await world.run({ page: 1, limit: 2 });
    const second = await world.run({ page: 2, limit: 2 });
    assert.equal(first.total, 6);
    assert.equal(first.items.length, 2);
    assert.equal(second.items.length, 2);
    const keys = [...first.items, ...second.items, ...(await world.run({ page: 3, limit: 2 })).items].map(
        (item) => `${civilToIso(item.date)}|${item.paymentId}`,
    );
    assert.deepEqual(keys, [...keys].sort());
    assert.equal(new Set(keys).size, 6);
    assert.deepEqual((await world.run({ page: 4, limit: 2 })).items, []);
});

void test("R6: un rango invertido, vacio o mayor a 366 dias es 400 y 366 dias se acepta", async () => {
    const world = await setup();
    await assert.rejects(() => world.run({ from: d("2026-12-01"), to: d("2026-11-01") }), DomainValidationError);
    await assert.rejects(() => world.run({ from: d("2026-12-01"), to: d("2026-12-01") }), DomainValidationError);
    await assert.rejects(() => world.run({ from: d("2026-01-01"), to: d("2027-01-03") }), DomainValidationError);
    assert.equal((await world.run({ from: d("2026-01-01"), to: d("2027-01-02") })).total, 0);
});

void test("R6: listar es solo lectura: no crea movimientos ni toca saldos", async () => {
    const world = await setup();
    await world.make(OWNER, {});
    await world.run();
    assert.equal((await world.repos.movementRepository.findByAccount(world.card.id)).length, 0);
    assert.equal((await world.repos.accountRepository.findById(world.card.id))?.currentBalance.amountInCents, 0);
});

void test("R6: HTTP, ocurrencias con confirmadas, vencidas y futuras, dos usuarios, filtros y paginacion", async () => {
    await withRecurringWorld(
        async (world) => {
            const cardId = await world.card(world.ana);
            const debit = await world.account(world.ana);
            await world.fund(world.ana, debit);
            const internet = await world.payment(
                world.ana,
                paymentBody(cardId, { startDate: "2026-10-01", processingDays: 4 }),
            );
            await world.payment(
                world.ana,
                paymentBody(debit, { name: "Gimnasio", payDay: 3, startDate: "2026-10-01" }),
            );
            await world.payment(world.beto, paymentBody(await world.account(world.beto), { name: "Ajeno" }));
            assert.equal(
                (await world.confirm(world.ana, String(internet.id), { occurrenceDate: "2026-12-12" })).status,
                201,
            );

            const reply = await world.occurrences(world.ana, "from=2026-12-01&to=2027-01-01");
            assert.equal(reply.status, 200);
            assert.equal(reply.headers.get("cache-control"), "no-store");
            assert.deepEqual(Object.keys(reply.body).sort(), ["data", "limit", "page", "total", "totalPages"]);
            const data = reply.body.data as Record<string, unknown>[];
            assert.deepEqual(
                data.map((item) => [item.date, item.name, item.status]),
                [
                    ["2026-12-03", "Gimnasio", "OVERDUE"],
                    ["2026-12-12", "Internet", "CONFIRMED"],
                ],
            );
            const confirmed = data[1];
            assert.equal(typeof confirmed.movementId, "string");
            assert.equal((confirmed.posting as Record<string, unknown>).status, "IN_PROCESS");
            assert.equal(data[0].movementId, null);
            assert.equal(data[0].posting, null);

            const filtered = await world.occurrences(
                world.ana,
                `from=2026-12-01&to=2027-02-01&accountId=${debit}&limit=1&page=2`,
            );
            assert.equal(filtered.body.total, 2);
            assert.deepEqual(
                (filtered.body.data as Record<string, unknown>[]).map((item) => item.date),
                ["2027-01-03"],
            );
        },
        {},
        at("2026-12-10"),
    );
});

void test("R6: HTTP, los rangos invalidos responden 400, los metodos ajenos 405 con Allow y sin token 401", async () => {
    await withRecurringWorld(async (world, app) => {
        for (const query of [
            "",
            "from=2026-12-01",
            "from=2026-12-01&to=2026-12-01",
            "from=2026-12-02&to=2026-12-01",
            "from=2026-01-01&to=2027-01-03",
            "from=2026-12-01&to=2027-01-01&foo=1",
            "from=2026-12-01T00:00:00Z&to=2027-01-01",
        ]) {
            assert.equal((await world.occurrences(world.ana, query)).status, 400, query);
        }
        assert.equal((await world.occurrences(world.ana, "from=2026-01-01&to=2027-01-02")).status, 200);
        const wrong = await app.call("POST", `${RECURRING}/ocurrencias`, world.ana, {});
        assert.equal(wrong.status, 405);
        assert.equal(wrong.headers.get("allow"), "GET, HEAD");
        assert.equal((await world.occurrences(undefined, "from=2026-12-01&to=2027-01-01")).status, 401);
    });
});
