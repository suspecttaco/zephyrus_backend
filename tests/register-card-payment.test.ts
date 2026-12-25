import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { RegisterCardPayment } from "../src/application/use-cases/register-card-payment.js";
import type { DomainEventDraft, DomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { MovementType } from "../src/domain/enums.js";
import { BusinessConflictError, NegativeBalanceError, NotFoundError } from "../src/domain/errors.js";
import { createMemoryRepositories } from "./helpers.js";
import { balanceOf, seedCard, seedCash, seedDebit } from "./support/card-payment-support.js";

const owner = randomUUID();
const context = { ownerUserId: owner };

function world() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const log: string[] = [];
    const spy = <T extends object>(name: string, repository: T): T =>
        new Proxy(repository, {
            get(target, property, receiver) {
                const value = Reflect.get(target, property, receiver) as unknown;
                if (typeof value !== "function" || typeof property !== "string") return value;
                return (...args: unknown[]) => {
                    log.push(`${name}.${property}`);
                    return (value as (...rest: unknown[]) => unknown).apply(target, args);
                };
            },
        });
    const events: DomainEventDraft[] = [];
    const recorder: DomainEventRecorder = {
        record: (draft) => {
            log.push("events.record");
            events.push(draft);
            return Promise.resolve(undefined as never);
        },
    };
    const useCase = (domainEvents: DomainEventRecorder = recorder) =>
        new RegisterCardPayment(
            spy("movements", repos.movementRepository),
            spy("accounts", repos.accountRepository),
            repos.unitOfWork,
            domainEvents,
        );
    return { repos, log, events, useCase };
}

async function movementCount(repos: ReturnType<typeof createMemoryRepositories>, accountId: string): Promise<number> {
    return (await repos.movementRepository.findByAccount(accountId)).length;
}

void test("R2/R10: bloquea ambas cuentas antes de escribir y el evento es la ultima escritura", async () => {
    const { repos, log, events, useCase } = world();
    const card = await seedCard(repos, owner, { debtInCents: 50_000 });
    const source = await seedDebit(repos, owner, 80_000);
    log.length = 0;

    const result = await useCase().execute({
        cardAccountId: card.id,
        sourceAccountId: source.id,
        amountInCents: 20_000,
        context,
    });

    assert.deepEqual(
        log.filter((entry) => !entry.endsWith("findById")),
        ["accounts.findForUpdate", "movements.save", "accounts.save", "accounts.save", "events.record"],
    );
    assert.equal(result.movement.type, MovementType.TRANSFER);
    assert.equal(result.movement.accountId, source.id);
    assert.equal(result.movement.destinationAccountId, card.id);
    assert.equal(result.movement.category, null);
    assert.equal(result.movement.description, "Pago de tarjeta: Visa");
    assert.equal(result.card.currentBalance.amountInCents, 30_000);
    assert.equal(result.source.currentBalance.amountInCents, 60_000);
    assert.equal(events.length, 1);
    assert.equal(events[0].type, DomainEventType.MOVEMENT_CREATED);
    assert.equal(events[0].payload?.destinationAccountId, card.id);
});

void test("R2: acepta origen en efectivo y descripcion propia", async () => {
    const { repos, useCase } = world();
    const card = await seedCard(repos, owner, { debtInCents: 10_000 });
    const cash = await seedCash(repos, owner, 10_000);
    const { movement } = await useCase().execute({
        cardAccountId: card.id,
        sourceAccountId: cash.id,
        amountInCents: 10_000,
        description: "Pago total",
        context,
    });
    assert.equal(movement.description, "Pago total");
    assert.equal(await balanceOf(repos, card.id), 0);
    assert.equal(await balanceOf(repos, cash.id), 0);
});

void test("R3/R4: cada rechazo deja saldos y movimientos intactos", async () => {
    const { repos, log, useCase } = world();
    const stranger = randomUUID();
    const card = await seedCard(repos, owner, { debtInCents: 50_000 });
    const otherCard = await seedCard(repos, owner, { debtInCents: 1_000, name: "Otra" });
    const debit = await seedDebit(repos, owner, 5_000);
    const foreignDebit = await seedDebit(repos, stranger, 99_000);
    const foreignCard = await seedCard(repos, stranger, { debtInCents: 9_000 });
    const noDebt = await seedCard(repos, owner, { reservedInCents: 10_000, name: "Reservada" });

    const cases: { name: string; input: Parameters<RegisterCardPayment["execute"]>[0]; error: unknown }[] = [
        {
            name: "tarjeta ajena",
            input: { cardAccountId: foreignCard.id, sourceAccountId: debit.id, amountInCents: 1, context },
            error: NotFoundError,
        },
        {
            name: "origen ajeno",
            input: { cardAccountId: card.id, sourceAccountId: foreignDebit.id, amountInCents: 1, context },
            error: NotFoundError,
        },
        {
            name: "tarjeta inexistente",
            input: { cardAccountId: randomUUID(), sourceAccountId: debit.id, amountInCents: 1, context },
            error: NotFoundError,
        },
        {
            name: "destino no CREDIT",
            input: { cardAccountId: debit.id, sourceAccountId: debit.id, amountInCents: 1, context },
            error: BusinessConflictError,
        },
        {
            name: "origen CREDIT",
            input: { cardAccountId: card.id, sourceAccountId: otherCard.id, amountInCents: 1, context },
            error: BusinessConflictError,
        },
        {
            name: "origen igual a la tarjeta",
            input: { cardAccountId: card.id, sourceAccountId: card.id, amountInCents: 1, context },
            error: BusinessConflictError,
        },
        {
            name: "saldo del origen insuficiente",
            input: { cardAccountId: card.id, sourceAccountId: debit.id, amountInCents: 5_001, context },
            error: NegativeBalanceError,
        },
        {
            name: "mas que la deuda",
            input: { cardAccountId: otherCard.id, sourceAccountId: debit.id, amountInCents: 1_001, context },
            error: BusinessConflictError,
        },
        {
            name: "sin deuda con reserva",
            input: { cardAccountId: noDebt.id, sourceAccountId: debit.id, amountInCents: 1, context },
            error: BusinessConflictError,
        },
    ];
    const watched = [card, otherCard, debit, foreignDebit, foreignCard, noDebt];
    const before = await Promise.all(watched.map((account) => balanceOf(repos, account.id)));
    for (const { name, input, error } of cases) {
        log.length = 0;
        await assert.rejects(() => useCase().execute(input), error as typeof Error, name);
        assert.ok(!log.includes("movements.save"), `${name}: no guarda movimiento`);
        assert.ok(!log.includes("events.record"), `${name}: no emite evento`);
    }
    assert.deepEqual(await Promise.all(watched.map((account) => balanceOf(repos, account.id))), before);
    for (const account of watched) assert.equal(await movementCount(repos, account.id), 0);
});

void test("R6: 404 de tarjeta y de origen con mensajes fijos distintos", async () => {
    const { repos, useCase } = world();
    const debit = await seedDebit(repos, owner, 100);
    const card = await seedCard(repos, owner, { debtInCents: 100 });
    await assert.rejects(
        () => useCase().execute({ cardAccountId: randomUUID(), sourceAccountId: debit.id, amountInCents: 1, context }),
        { message: "account not found" },
    );
    await assert.rejects(
        () => useCase().execute({ cardAccountId: card.id, sourceAccountId: randomUUID(), amountInCents: 1, context }),
        { message: "source account not found" },
    );
});

void test("R12: si el evento falla se revierten saldos y movimiento", async () => {
    const { repos, useCase } = world();
    const card = await seedCard(repos, owner, { debtInCents: 50_000 });
    const source = await seedDebit(repos, owner, 80_000);
    const failing: DomainEventRecorder = { record: () => Promise.reject(new Error("event store down")) };

    await assert.rejects(
        () =>
            useCase(failing).execute({
                cardAccountId: card.id,
                sourceAccountId: source.id,
                amountInCents: 20_000,
                context,
            }),
        { message: "event store down" },
    );

    assert.equal(await balanceOf(repos, card.id), 50_000);
    assert.equal(await balanceOf(repos, source.id), 80_000);
    assert.equal(await movementCount(repos, card.id), 0);
});
