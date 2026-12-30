import { test } from "node:test";
import assert from "node:assert/strict";
import type { DomainEventDraft, DomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { noopDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import type { RequestContext } from "../src/application/request-context.js";
import { CreateRecurringPayment } from "../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import type { RecurringPaymentInput } from "../src/application/use-cases/recurring-payments/create-recurring-payment.js";
import { DeleteRecurringPayment } from "../src/application/use-cases/recurring-payments/delete-recurring-payment.js";
import { GetRecurringPayment } from "../src/application/use-cases/recurring-payments/get-recurring-payment.js";
import { ListRecurringPayments } from "../src/application/use-cases/recurring-payments/list-recurring-payments.js";
import { MAX_RECURRING_PAYMENTS_PER_USER } from "../src/application/use-cases/recurring-payments/recurring-payment-rules.js";
import { UpdateRecurringPayment } from "../src/application/use-cases/recurring-payments/update-recurring-payment.js";
import { civilToIso } from "../src/domain/civil-date.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { Account } from "../src/domain/entities/account.js";
import { Movement } from "../src/domain/entities/movement.js";
import { RecurringPayment } from "../src/domain/entities/recurring-payment.js";
import { AccountType, MovementCategory, MovementType, RecurringFrequency } from "../src/domain/enums.js";
import { BusinessConflictError, DomainValidationError, NotFoundError } from "../src/domain/errors.js";
import type { IRecurringPaymentRepository } from "../src/domain/repositories/recurring-payment-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const OWNER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const ctx = (ownerUserId = OWNER): RequestContext => ({ ownerUserId });
// Mediodia en la zona de negocio: el dia civil es 2026-12-10 sin importar cuando corra la prueba.
const NOW = new Date("2026-12-10T18:00:00.000Z");

const body = (extra: Partial<RecurringPaymentInput> = {}, accountId = ""): RecurringPaymentInput => ({
    name: "Internet",
    amountInCents: 59900,
    frequency: RecurringFrequency.MONTHLY,
    payDay: 12,
    accountId,
    ...extra,
});

async function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const log: string[] = [];
    const drafts: DomainEventDraft[] = [];
    const payments: IRecurringPaymentRepository = new Proxy(repos.recurringPaymentRepository, {
        get(target, property: keyof IRecurringPaymentRepository) {
            const value = target[property].bind(target) as (...args: unknown[]) => unknown;
            return (...args: unknown[]) => {
                log.push(property);
                return value(...args);
            };
        },
    });
    const events: DomainEventRecorder = {
        record(draft) {
            log.push("event");
            drafts.push(draft);
            return noopDomainEventRecorder.record(draft);
        },
    };
    const owned = Account.create({ id: crypto.randomUUID(), userId: OWNER, name: "Mia", type: AccountType.DEBIT });
    const second = Account.create({ id: crypto.randomUUID(), userId: OWNER, name: "Otra", type: AccountType.CASH });
    const foreign = Account.create({ id: crypto.randomUUID(), userId: OTHER, name: "Ajena", type: AccountType.DEBIT });
    for (const account of [owned, second, foreign]) await repos.accountRepository.save(account);
    const uow = repos.unitOfWork;
    const accounts = repos.accountRepository;
    const now = () => NOW;
    return {
        repos,
        log,
        drafts,
        owned,
        second,
        foreign,
        create: new CreateRecurringPayment(payments, accounts, uow, events, now),
        update: new UpdateRecurringPayment(payments, accounts, uow, events, now),
        remove: new DeleteRecurringPayment(payments, uow, events),
        get: new GetRecurringPayment(payments, now),
        list: new ListRecurringPayments(payments, accounts, now),
    };
}

void test("R1: CreateRecurringPayment guarda el pago, no crea movimientos y emite recurring_payment.created", async () => {
    const world = await setup();
    const { payment, nextDueDate } = await world.create.execute({
        context: ctx(),
        payment: body({ name: " Internet " }, world.owned.id),
    });
    assert.equal(payment.name, "Internet");
    assert.equal(payment.userId, OWNER);
    assert.equal(payment.processingDays, 0);
    assert.equal(payment.category, null);
    assert.equal(civilToIso(payment.startDate), "2026-12-10");
    assert.equal(civilToIso(nextDueDate), "2026-12-12");
    assert.equal((await world.repos.recurringPaymentRepository.findById(payment.id))?.id, payment.id);
    assert.equal((await world.repos.movementRepository.findByAccount(world.owned.id)).length, 0);
    assert.equal(world.owned.currentBalance.amountInCents, 0);
    assert.equal(world.drafts.length, 1);
    assert.equal(world.drafts[0].type, DomainEventType.RECURRING_PAYMENT_CREATED);
    assert.equal(world.drafts[0].aggregateId, payment.id);
    assert.equal(world.drafts[0].groupId, null);
    assert.equal(world.drafts[0].after?.accountId, world.owned.id);
    assert.equal(world.drafts[0].before, undefined);
});

void test("R1: una cuenta ajena o inexistente da 404 y no guarda ni emite", async () => {
    const world = await setup();
    for (const accountId of [world.foreign.id, crypto.randomUUID(), "no-es-uuid"]) {
        await assert.rejects(
            () => world.create.execute({ context: ctx(), payment: body({}, accountId) }),
            (error: unknown) => error instanceof NotFoundError && error.message === "account not found",
        );
    }
    assert.equal(await world.repos.recurringPaymentRepository.countByUser(OWNER), 0);
    assert.equal(world.drafts.length, 0);
});

void test("R1: un calendario invalido lanza DomainValidationError", async () => {
    const world = await setup();
    await assert.rejects(
        () => world.create.execute({ context: ctx(), payment: body({ payDay: 40 }, world.owned.id) }),
        DomainValidationError,
    );
    assert.equal(world.drafts.length, 0);
});

void test("R1: el limite de 100 permite el 100 y rechaza el 101 sin emitir; otro usuario no cuenta", async () => {
    const world = await setup();
    for (let index = 0; index < MAX_RECURRING_PAYMENTS_PER_USER - 1; index += 1) {
        await world.repos.recurringPaymentRepository.save(
            RecurringPayment.create({
                id: crypto.randomUUID(),
                userId: OWNER,
                name: `Seed ${String(index)}`,
                amountInCents: 100,
                frequency: RecurringFrequency.MONTHLY,
                payDay: 5,
                payMonth: null,
                startDate: { year: 2026, month: 12, day: 1 },
                accountId: world.owned.id,
                category: null,
                processingDays: 0,
            }),
        );
    }
    await world.create.execute({ context: ctx(), payment: body({}, world.owned.id) });
    assert.equal(await world.repos.recurringPaymentRepository.countByUser(OWNER), MAX_RECURRING_PAYMENTS_PER_USER);
    await assert.rejects(
        () => world.create.execute({ context: ctx(), payment: body({}, world.owned.id) }),
        BusinessConflictError,
    );
    assert.equal(world.drafts.length, 1);
    await world.create.execute({ context: ctx(OTHER), payment: body({}, world.foreign.id) });
});

void test("R17: CreateRecurringPayment bloquea al dueno antes de contar y emite el evento al final", async () => {
    const world = await setup();
    await world.create.execute({ context: ctx(), payment: body({}, world.owned.id) });
    assert.deepEqual(world.log, ["lockOwner", "countByUser", "save", "event", "findConfirmedOccurrences"]);
});

void test("R17: si el evento falla se revierte el alta, la edicion y la baja", async () => {
    const world = await setup();
    const failing: DomainEventRecorder = { record: () => Promise.reject(new Error("evento caido")) };
    const repos = world.repos;
    const create = new CreateRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        repos.unitOfWork,
        failing,
        () => NOW,
    );
    await assert.rejects(() => create.execute({ context: ctx(), payment: body({}, world.owned.id) }), /evento caido/);
    assert.equal(await repos.recurringPaymentRepository.countByUser(OWNER), 0);

    const { payment } = await world.create.execute({ context: ctx(), payment: body({}, world.owned.id) });
    const update = new UpdateRecurringPayment(
        repos.recurringPaymentRepository,
        repos.accountRepository,
        repos.unitOfWork,
        failing,
        () => NOW,
    );
    await assert.rejects(
        () =>
            update.execute({
                context: ctx(),
                paymentId: payment.id,
                payment: body({ name: "Cambiado", amountInCents: 1 }, world.owned.id),
            }),
        /evento caido/,
    );
    assert.equal((await repos.recurringPaymentRepository.findById(payment.id))?.name, "Internet");

    const remove = new DeleteRecurringPayment(repos.recurringPaymentRepository, repos.unitOfWork, failing);
    await assert.rejects(() => remove.execute({ context: ctx(), paymentId: payment.id }), /evento caido/);
    assert.ok(await repos.recurringPaymentRepository.findById(payment.id));
});

void test("R2: Get y List devuelven solo los pagos propios y nextDueDate; ajeno e inexistente dan el mismo 404", async () => {
    const world = await setup();
    const mine = await world.create.execute({ context: ctx(), payment: body({ name: "Mio" }, world.owned.id) });
    const theirs = await world.create.execute({
        context: ctx(OTHER),
        payment: body({ name: "Suyo" }, world.foreign.id),
    });
    assert.equal(
        civilToIso((await world.get.execute({ context: ctx(), paymentId: mine.payment.id })).nextDueDate),
        "2026-12-12",
    );
    const page = await world.list.execute({ context: ctx(), query: { page: 1, limit: 20 } });
    assert.deepEqual(
        page.items.map((view) => view.payment.id),
        [mine.payment.id],
    );
    assert.equal(page.total, 1);
    for (const paymentId of [theirs.payment.id, crypto.randomUUID(), "no-es-uuid"]) {
        await assert.rejects(
            () => world.get.execute({ context: ctx(), paymentId }),
            (error: unknown) => error instanceof NotFoundError && error.message === "recurring payment not found",
        );
    }
    const empty = await world.list.execute({ context: ctx(crypto.randomUUID()), query: { page: 1, limit: 20 } });
    assert.deepEqual(empty, { items: [], total: 0 });
});

void test("R2: nextDueDate salta la ocurrencia ya confirmada y el calendario semanal y anual avanzan", async () => {
    const world = await setup();
    const { payment } = await world.create.execute({
        context: ctx(),
        payment: body({}, world.owned.id),
    });
    await world.repos.movementRepository.save(
        Movement.create({
            id: crypto.randomUUID(),
            accountId: world.owned.id,
            type: MovementType.EXPENSE,
            amountInCents: 59900,
            description: "Internet",
            recurringPaymentId: payment.id,
            occurrenceDate: { year: 2026, month: 12, day: 12 },
        }),
    );
    assert.equal(
        civilToIso((await world.get.execute({ context: ctx(), paymentId: payment.id })).nextDueDate),
        "2027-01-12",
    );
    const weekly = await world.create.execute({
        context: ctx(),
        payment: body({ frequency: RecurringFrequency.WEEKLY, payDay: 4 }, world.owned.id),
    });
    assert.equal(civilToIso(weekly.nextDueDate), "2026-12-10");
    const yearly = await world.create.execute({
        context: ctx(),
        payment: body({ frequency: RecurringFrequency.YEARLY, payDay: 1, payMonth: 3 }, world.owned.id),
    });
    assert.equal(civilToIso(yearly.nextDueDate), "2027-03-01");
});

void test("R3: UpdateRecurringPayment reemplaza los campos, conserva alta y startDate omitida, y emite antes y despues", async () => {
    const world = await setup();
    const { payment } = await world.create.execute({
        context: ctx(),
        payment: body(
            { startDate: { year: 2026, month: 12, day: 1 }, category: MovementCategory.UTILITIES },
            world.owned.id,
        ),
    });
    const view = await world.update.execute({
        context: ctx(),
        paymentId: payment.id,
        payment: body({ name: "Fibra", amountInCents: 70000, payDay: 20 }, world.second.id),
    });
    assert.equal(view.payment.name, "Fibra");
    assert.equal(view.payment.amount.amountInCents, 70000);
    assert.equal(view.payment.accountId, world.second.id);
    assert.equal(view.payment.category, null);
    assert.equal(civilToIso(view.payment.startDate), "2026-12-01");
    assert.equal(view.payment.createdAt.getTime(), payment.createdAt.getTime());
    assert.equal(civilToIso(view.nextDueDate), "2026-12-20");
    const event = world.drafts.at(-1);
    assert.equal(event?.type, DomainEventType.RECURRING_PAYMENT_UPDATED);
    assert.equal(event.before?.name, "Internet");
    assert.equal(event.after?.name, "Fibra");
});

void test("R3: editar con cuenta ajena o un pago ajeno da 404 y deja el pago intacto", async () => {
    const world = await setup();
    const { payment } = await world.create.execute({ context: ctx(), payment: body({}, world.owned.id) });
    await assert.rejects(
        () =>
            world.update.execute({
                context: ctx(),
                paymentId: payment.id,
                payment: body({ name: "Robado" }, world.foreign.id),
            }),
        (error: unknown) => error instanceof NotFoundError && error.message === "account not found",
    );
    await assert.rejects(
        () =>
            world.update.execute({
                context: ctx(OTHER),
                paymentId: payment.id,
                payment: body({ name: "Robado" }, world.foreign.id),
            }),
        (error: unknown) => error instanceof NotFoundError && error.message === "recurring payment not found",
    );
    assert.equal((await world.repos.recurringPaymentRepository.findById(payment.id))?.name, "Internet");
    assert.equal(world.drafts.length, 1);
});

void test("R3: UpdateRecurringPayment bloquea el pago antes que la cuenta y emite el evento al final", async () => {
    const world = await setup();
    const { payment } = await world.create.execute({ context: ctx(), payment: body({}, world.owned.id) });
    world.log.length = 0;
    await world.update.execute({ context: ctx(), paymentId: payment.id, payment: body({}, world.owned.id) });
    assert.deepEqual(world.log, [
        "findById",
        "lockOwner",
        "findByIdForUpdate",
        "save",
        "event",
        "findConfirmedOccurrences",
    ]);
});

void test("R4: DeleteRecurringPayment borra el pago, desvincula y conserva sus movimientos y emite el evento", async () => {
    const world = await setup();
    const { payment } = await world.create.execute({ context: ctx(), payment: body({}, world.owned.id) });
    const movement = Movement.create({
        id: crypto.randomUUID(),
        accountId: world.owned.id,
        type: MovementType.EXPENSE,
        amountInCents: 59900,
        description: "Internet",
        recurringPaymentId: payment.id,
        occurrenceDate: { year: 2026, month: 12, day: 12 },
    });
    await world.repos.movementRepository.save(movement);

    await world.remove.execute({ context: ctx(), paymentId: payment.id });
    assert.equal(await world.repos.recurringPaymentRepository.findById(payment.id), null);
    const kept = await world.repos.movementRepository.findById(movement.id);
    assert.equal(kept?.amount.amountInCents, 59900);
    assert.equal(kept.recurringPaymentId, null);
    assert.equal(kept.occurrenceDate, null);
    const event = world.drafts.at(-1);
    assert.equal(event?.type, DomainEventType.RECURRING_PAYMENT_DELETED);
    assert.equal(event.before?.id, payment.id);
    assert.equal(event.after, undefined);
    await assert.rejects(() => world.remove.execute({ context: ctx(), paymentId: payment.id }), NotFoundError);
});

void test("R4: borrar un pago ajeno da 404 y el pago sigue", async () => {
    const world = await setup();
    const { payment } = await world.create.execute({ context: ctx(), payment: body({}, world.owned.id) });
    await assert.rejects(() => world.remove.execute({ context: ctx(OTHER), paymentId: payment.id }), NotFoundError);
    assert.ok(await world.repos.recurringPaymentRepository.findById(payment.id));
});
