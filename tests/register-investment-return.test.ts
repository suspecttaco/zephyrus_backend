import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { UserRole } from "../src/domain/enums.js";
import {
    DomainValidationError,
    ForbiddenError,
    InvestmentNotActiveError,
    NotFoundError,
} from "../src/domain/errors.js";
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

async function withInvestment(wraps: InvestmentWorldWraps = {}) {
    const world = await investmentWorld(wraps);
    const investment = await world.create(ctx(ADMIN_ID), { name: "Fondo" });
    return { world, investment };
}

const returnAs = (
    world: InvestmentWorld,
    actor: string,
    investmentId: string,
    amountInCents: number,
    role: UserRole = UserRole.MEMBER,
    description?: string,
) => world.registerReturn.execute({ context: ctx(actor, role), investmentId, amountInCents, description });

async function stored(world: InvestmentWorld, investmentId: string) {
    const found = await world.repos.investmentRepository.findById(investmentId);
    const returns = await world.repos.investmentReturnRepository.search({ page: 1, limit: 100, investmentId });
    return { total: found?.totalReturn, rows: returns.total };
}

void test("R9, R11, R14: el rendimiento se acumula con signo, guarda inversion y registro y emite el evento al final", async () => {
    const calls: string[] = [];
    const { world, investment } = await withInvestment({
        investments: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    calls.push("investment.save");
                    return target.save(saved);
                },
            }),
        returns: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    calls.push("return.save");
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
    const first = await returnAs(world, ADMIN_ID, investment.id, 1000, UserRole.MEMBER, "  intereses  ");
    assert.deepEqual(calls, ["investment.save", "return.save", "event"]);
    assert.equal(first.investmentReturn.amountInCents, 1000);
    assert.equal(first.investmentReturn.description, "  intereses  ");
    assert.equal(first.investmentReturn.registeredBy, ADMIN_ID);
    assert.equal(first.investment.totalReturn, 1000);

    const second = await returnAs(world, ADMIN_ID, investment.id, -2500);
    assert.equal(second.investmentReturn.description, null);
    assert.equal(second.investment.totalReturn, -1500);
    assert.deepEqual(await stored(world, investment.id), { total: -1500, rows: 2 });

    const events = (await world.events()).map(({ event }) => event);
    const last = events[events.length - 1];
    assert.equal(last.type, DomainEventType.INVESTMENT_RETURN_REGISTERED);
    assert.deepEqual(last.payload, {
        returnId: second.investmentReturn.id,
        amountInCents: -2500,
        totalReturnInCents: -1500,
    });
    assert.equal(last.before?.totalReturnInCents, 1000);
    assert.equal(last.after?.totalReturnInCents, -1500);
});

void test("R10: registran el administrador del hogar y el global; no el miembro, el lector ni ajenos", async () => {
    for (const [actor, role] of [
        [ADMIN_ID, UserRole.MEMBER],
        [OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN],
    ] as const) {
        const { world, investment } = await withInvestment();
        const { investment: after } = await returnAs(world, actor, investment.id, 100, role);
        assert.equal(after.totalReturn, 100);
    }
    const { world, investment } = await withInvestment();
    for (const actor of [MEMBER_ID, MEMBER2_ID, READER_ID, OUTSIDER_ID]) {
        await assert.rejects(returnAs(world, actor, investment.id, 100), ForbiddenError, actor);
    }
    assert.deepEqual(await stored(world, investment.id), { total: 0, rows: 0 });
});

void test("R10: un id inexistente o mal formado es 403 y para el administrador global 404", async () => {
    const { world } = await withInvestment();
    for (const investmentId of [randomUUID(), "no-es-uuid"]) {
        await assert.rejects(returnAs(world, ADMIN_ID, investmentId, 1), ForbiddenError);
        await assert.rejects(returnAs(world, OUTSIDER_ID, investmentId, 1, UserRole.HOUSEHOLD_ADMIN), NotFoundError);
    }
});

void test("R10: sobre LIQUIDATED es InvestmentNotActiveError sin escrituras", async () => {
    const { world, investment } = await withInvestment();
    const current = await world.repos.investmentRepository.findById(investment.id);
    current?.liquidate();
    if (current) await world.repos.investmentRepository.save(current);
    const eventsBefore = (await world.events()).length;
    await assert.rejects(returnAs(world, ADMIN_ID, investment.id, 100), InvestmentNotActiveError);
    assert.deepEqual(await stored(world, investment.id), { total: 0, rows: 0 });
    assert.equal((await world.events()).length, eventsBefore);
});

void test("R9: rendimiento cero o decimal es DomainValidationError sin escrituras", async () => {
    const { world, investment } = await withInvestment();
    for (const amount of [0, 0.5])
        await assert.rejects(returnAs(world, ADMIN_ID, investment.id, amount), DomainValidationError);
    assert.deepEqual(await stored(world, investment.id), { total: 0, rows: 0 });
});

void test("R11: la inversion se relee bajo el bloqueo del hogar y un rendimiento concurrente ya aplicado se respeta", async () => {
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
                        concurrent?.registerReturn(400);
                        if (concurrent) await target.save(concurrent);
                    }
                    return found;
                },
            }),
    });
    const investment = await world.create(ctx(ADMIN_ID));
    armed = true;
    const { investment: after } = await returnAs(world, ADMIN_ID, investment.id, 100);
    assert.equal(after.totalReturn, 500);
});

void test("R11: un fallo en cada paso revierte todo y se propaga el error original", async () => {
    const steps: [string, InvestmentWorldWraps][] = [
        [
            "investment.save",
            {
                investments: (inner) =>
                    around(inner, {
                        save: (target, saved) =>
                            saved.totalReturn !== 0
                                ? Promise.reject(new Error("falla investment.save"))
                                : target.save(saved),
                    }),
            },
        ],
        [
            "return.save",
            { returns: (inner) => around(inner, { save: () => Promise.reject(new Error("falla return.save")) }) },
        ],
        [
            "event",
            {
                events: (inner) =>
                    around(inner, {
                        append: (target, event) =>
                            event.type === DomainEventType.INVESTMENT_RETURN_REGISTERED
                                ? Promise.reject(new Error("falla event"))
                                : target.append(event),
                    }),
            },
        ],
    ];
    for (const [step, wraps] of steps) {
        const { world, investment } = await withInvestment(wraps);
        const eventsBefore = (await world.events()).length;
        await assert.rejects(returnAs(world, ADMIN_ID, investment.id, 100), /falla/, step);
        assert.deepEqual(await stored(world, investment.id), { total: 0, rows: 0 }, step);
        assert.equal((await world.events()).length, eventsBefore, step);
    }
});
