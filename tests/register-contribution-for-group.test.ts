import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { AccountType, MovementCategory, MovementType, UserRole } from "../src/domain/enums.js";
import {
    BusinessConflictError,
    CreditLimitExceededError,
    ForbiddenError,
    InvestmentNotActiveError,
    NegativeBalanceError,
    NotFoundError,
    UnprocessableEntityError,
} from "../src/domain/errors.js";
import { Account } from "../src/domain/entities/account.js";
import {
    ADMIN_ID,
    MEMBER2_ID,
    MEMBER_ID,
    OUTSIDER_ID,
    READER_ID,
    around,
    ctx,
    investmentWorld,
    type InvestmentWorld,
    type InvestmentWorldWraps,
} from "./support/investment-world.js";

async function withInvestment(balance = 10000, wraps: InvestmentWorldWraps = {}) {
    const world = await investmentWorld(wraps);
    const investment = await world.create(ctx(ADMIN_ID), { name: "Fondo" });
    const account = await world.accountFor(MEMBER_ID, balance);
    return { world, investment, account };
}

const contributeAs = (
    world: InvestmentWorld,
    actor: string,
    investmentId: string,
    accountId: string,
    amountInCents: number,
    role: UserRole = UserRole.MEMBER,
) => world.contribute.execute({ context: ctx(actor, role), investmentId, accountId, amountInCents });

async function totals(world: InvestmentWorld, investmentId: string) {
    const found = await world.repos.investmentRepository.findById(investmentId);
    const contributions = await world.repos.investmentContributionRepository.search({
        page: 1,
        limit: 100,
        investmentId,
    });
    return { invested: found?.investedAmount.amountInCents, contributions: contributions.total };
}

void test("R5, R8, R14: el aporte descuenta la cuenta, guarda movimiento EXPENSE OTHER, inversion, aporte y evento en ese orden", async () => {
    const calls: string[] = [];
    const { world, investment, account } = await withInvestment(10000, {
        movements: (inner) =>
            around(inner, {
                save: (target, movement) => {
                    calls.push("movement.save");
                    return target.save(movement);
                },
            }),
        accounts: (inner) =>
            around(inner, {
                findForUpdate: (target, ids) => {
                    calls.push("lockAccounts");
                    return target.findForUpdate(ids);
                },
                save: (target, saved) => {
                    calls.push("account.save");
                    return target.save(saved);
                },
            }),
        investments: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    calls.push("investment.save");
                    return target.save(saved);
                },
            }),
        contributions: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    calls.push("contribution.save");
                    return target.save(saved);
                },
            }),
        events: (inner) =>
            around(inner, {
                append: (target, event) => {
                    calls.push("event");
                    return target.append(event);
                },
            }),
    });
    calls.length = 0;
    const { contribution, investment: after } = await contributeAs(world, MEMBER_ID, investment.id, account.id, 2500);
    assert.deepEqual(calls, [
        "lockAccounts",
        "movement.save",
        "account.save",
        "investment.save",
        "contribution.save",
        "event",
    ]);
    assert.equal(after.investedAmount.amountInCents, 2500);
    assert.equal(contribution.userId, MEMBER_ID);
    assert.equal(contribution.amount.amountInCents, 2500);
    assert.equal(await world.balanceOf(account), 7500);

    const movements = await world.repos.movementRepository.findByAccount(account.id);
    assert.equal(movements.length, 1);
    assert.equal(movements[0].type, MovementType.EXPENSE);
    assert.equal(movements[0].category, MovementCategory.OTHER);
    assert.equal(movements[0].amount.amountInCents, 2500);
    assert.equal(movements[0].description, "Aporte a inversión: Fondo");

    const events = (await world.events()).map(({ event }) => event);
    const last = events[events.length - 1];
    assert.equal(last.type, DomainEventType.INVESTMENT_CONTRIBUTION_REGISTERED);
    assert.deepEqual(last.payload, { contributionId: contribution.id, amountInCents: 2500, investedInCents: 2500 });
    assert.equal(last.before?.investedInCents, 0);
    assert.equal(last.after?.investedInCents, 2500);
});

void test("R14, R7: el evento y el aporte no contienen la cuenta ni el movimiento", async () => {
    const { world, investment, account } = await withInvestment();
    const { contribution } = await contributeAs(world, MEMBER_ID, investment.id, account.id, 100);
    const movement = (await world.repos.movementRepository.findByAccount(account.id))[0];
    const serialized = JSON.stringify([
        (await world.events()).map(({ event }) => event),
        { id: contribution.id, userId: contribution.userId, amount: contribution.amount.amountInCents },
    ]);
    assert.ok(!serialized.includes(account.id));
    assert.ok(!serialized.includes(movement.id));
    assert.ok(!serialized.includes("accountId"));
});

void test("R5: dos miembros distintos aportan y el total es la suma", async () => {
    const { world, investment, account } = await withInvestment(1000);
    const other = await world.accountFor(MEMBER2_ID, 1000);
    await contributeAs(world, MEMBER_ID, investment.id, account.id, 300);
    await contributeAs(world, MEMBER2_ID, investment.id, other.id, 400);
    await contributeAs(world, ADMIN_ID, investment.id, (await world.accountFor(ADMIN_ID, 50)).id, 50);
    assert.deepEqual(await totals(world, investment.id), { invested: 750, contributions: 3 });
});

void test("R6: una cuenta ajena y una inexistente dan la misma excepcion 422 sin escrituras", async () => {
    const { world, investment, account } = await withInvestment();
    const eventsBefore = (await world.events()).length;
    const errors: unknown[] = [];
    for (const accountId of [account.id, randomUUID(), "no-es-uuid"]) {
        try {
            await contributeAs(world, MEMBER2_ID, investment.id, accountId, 100);
            assert.fail("debia rechazar");
        } catch (error) {
            errors.push(error);
        }
    }
    for (const error of errors) {
        assert.ok(error instanceof UnprocessableEntityError);
        assert.equal(error.message, "the account does not exist");
    }
    assert.equal(await world.balanceOf(account), 10000);
    assert.deepEqual(await totals(world, investment.id), { invested: 0, contributions: 0 });
    assert.equal((await world.events()).length, eventsBefore);
});

void test("R6: saldo insuficiente y limite de credito excedido dan 409 sin escrituras", async () => {
    const { world, investment, account } = await withInvestment(100);
    const eventsBefore = (await world.events()).length;
    await assert.rejects(contributeAs(world, MEMBER_ID, investment.id, account.id, 101), NegativeBalanceError);

    const credit = Account.create({
        id: randomUUID(),
        userId: MEMBER_ID,
        name: "Credito",
        type: AccountType.CREDIT,
        creditLimitInCents: 500,
    });
    await world.repos.accountRepository.save(credit);
    await assert.rejects(contributeAs(world, MEMBER_ID, investment.id, credit.id, 501), CreditLimitExceededError);
    await contributeAs(world, MEMBER_ID, investment.id, credit.id, 500);

    assert.equal(await world.balanceOf(account), 100);
    assert.deepEqual(await totals(world, investment.id), { invested: 500, contributions: 1 });
    assert.equal((await world.events()).length, eventsBefore + 1);
    assert.ok(new NegativeBalanceError("x") instanceof Error);
});

void test("R6, R10: sobre una inversion LIQUIDATED el aporte es InvestmentNotActiveError (409) sin escrituras", async () => {
    const { world, investment, account } = await withInvestment();
    const stored = await world.repos.investmentRepository.findById(investment.id);
    stored?.liquidate();
    if (stored) await world.repos.investmentRepository.save(stored);
    const error = await contributeAs(world, MEMBER_ID, investment.id, account.id, 100).catch(
        (caught: unknown) => caught,
    );
    assert.ok(error instanceof InvestmentNotActiveError);
    assert.ok(error instanceof BusinessConflictError);
    assert.equal(await world.balanceOf(account), 10000);
    assert.equal((await world.repos.movementRepository.findByAccount(account.id)).length, 0);
});

void test("R7: lector, no miembro, administrador global no miembro e id inexistente se rechazan", async () => {
    const { world, investment, account } = await withInvestment();
    const readerAccount = await world.accountFor(READER_ID, 1000);
    await assert.rejects(contributeAs(world, READER_ID, investment.id, readerAccount.id, 1), ForbiddenError);
    const outsiderAccount = await world.accountFor(OUTSIDER_ID, 1000);
    await assert.rejects(contributeAs(world, OUTSIDER_ID, investment.id, outsiderAccount.id, 1), ForbiddenError);
    await assert.rejects(
        contributeAs(world, OUTSIDER_ID, investment.id, outsiderAccount.id, 1, UserRole.HOUSEHOLD_ADMIN),
        ForbiddenError,
    );
    for (const investmentId of [randomUUID(), "no-es-uuid"]) {
        await assert.rejects(contributeAs(world, MEMBER_ID, investmentId, account.id, 1), ForbiddenError);
        await assert.rejects(
            contributeAs(world, OUTSIDER_ID, investmentId, outsiderAccount.id, 1, UserRole.HOUSEHOLD_ADMIN),
            NotFoundError,
        );
    }
    assert.equal(await world.balanceOf(outsiderAccount), 1000);
    assert.deepEqual(await totals(world, investment.id), { invested: 0, contributions: 0 });
});

void test("R8: el hogar se bloquea antes que las cuentas", async () => {
    const calls: string[] = [];
    const world = await investmentWorld({
        accounts: (inner) =>
            around(inner, {
                findForUpdate: (target, ids) => {
                    calls.push("lockAccounts");
                    return target.findForUpdate(ids);
                },
            }),
    });
    const groups = world.repos.groupRepository;
    const original = groups.lockForUpdate.bind(groups);
    groups.lockForUpdate = (id: string) => {
        calls.push("lockGroup");
        return original(id);
    };
    const investment = await world.create(ctx(ADMIN_ID));
    const account = await world.accountFor(MEMBER_ID, 100);
    calls.length = 0;
    await contributeAs(world, MEMBER_ID, investment.id, account.id, 10);
    assert.deepEqual(calls, ["lockGroup", "lockAccounts"]);
});

void test("R8: un fallo en cualquier paso revierte todo y se propaga el error original", async () => {
    const steps: [string, InvestmentWorldWraps][] = [
        [
            "movement.save",
            { movements: (inner) => around(inner, { save: () => Promise.reject(new Error("falla movement.save")) }) },
        ],
        [
            "account.save",
            {
                accounts: (inner) =>
                    around(inner, {
                        save: (target, saved) =>
                            saved.userId === MEMBER_ID
                                ? Promise.reject(new Error("falla account.save"))
                                : target.save(saved),
                    }),
            },
        ],
        [
            "investment.save",
            {
                investments: (inner) =>
                    around(inner, {
                        save: (target, saved) =>
                            saved.investedAmount.amountInCents > 0
                                ? Promise.reject(new Error("falla investment.save"))
                                : target.save(saved),
                    }),
            },
        ],
        [
            "contribution.save",
            {
                contributions: (inner) =>
                    around(inner, { save: () => Promise.reject(new Error("falla contribution.save")) }),
            },
        ],
        [
            "event",
            {
                events: (inner) =>
                    around(inner, {
                        append: (target, event) =>
                            event.type === DomainEventType.INVESTMENT_CONTRIBUTION_REGISTERED
                                ? Promise.reject(new Error("falla event"))
                                : target.append(event),
                    }),
            },
        ],
    ];
    for (const [step, wraps] of steps) {
        const { world, investment, account } = await withInvestment(1000, wraps);
        const eventsBefore = (await world.events()).length;
        await assert.rejects(contributeAs(world, MEMBER_ID, investment.id, account.id, 100), /falla/, step);
        assert.equal(await world.balanceOf(account), 1000, step);
        assert.equal((await world.repos.movementRepository.findByAccount(account.id)).length, 0, step);
        assert.deepEqual(await totals(world, investment.id), { invested: 0, contributions: 0 }, step);
        assert.equal((await world.events()).length, eventsBefore, step);
    }
});

void test("R8: la inversion se relee bajo el bloqueo del hogar y un aporte concurrente ya aplicado se respeta", async () => {
    let armed = false;
    let fired = false;
    const world = await investmentWorld({
        investments: (inner) =>
            around(inner, {
                findById: async (target, id) => {
                    const found = await target.findById(id);
                    if (armed && !fired && found) {
                        fired = true;
                        const concurrent = await target.findById(id);
                        concurrent?.registerContribution(MEMBER2_ID, 700);
                        if (concurrent) await target.save(concurrent);
                    }
                    return found;
                },
            }),
    });
    const investment = await world.create(ctx(ADMIN_ID));
    const account = await world.accountFor(MEMBER_ID, 1000);
    armed = true;
    const { investment: after } = await contributeAs(world, MEMBER_ID, investment.id, account.id, 100);
    assert.equal(after.investedAmount.amountInCents, 800);
    assert.equal((await world.repos.investmentRepository.findById(investment.id))?.investedAmount.amountInCents, 800);
});
