import { test } from "node:test";
import assert from "node:assert/strict";
import { investmentSnapshot } from "../src/application/event-snapshots.js";
import { CreateInvestment } from "../src/application/use-cases/create-investment.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { InvestmentStatus, UserRole } from "../src/domain/enums.js";
import {
    DomainValidationError,
    ForbiddenError,
    UnauthorizedGroupActionError,
    UnprocessableEntityError,
} from "../src/domain/errors.js";
import {
    ADMIN_ID,
    GROUP_ID,
    MEMBER_ID,
    OUTSIDER_ID,
    READER_ID,
    around,
    ctx,
    investmentWorld,
} from "./support/investment-world.js";

void test("R1, R4, R14: el alta guarda la inversion ACTIVE en cero con createdBy y emite investment.created al final", async () => {
    const calls: string[] = [];
    const world = await investmentWorld({
        investments: (inner) =>
            around(inner, {
                save: (target, saved) => {
                    calls.push("investment.save");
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
    const investment = await world.create(ctx(ADMIN_ID), { name: "  Fondo  ", expectedReturn: 7.5 });
    assert.deepEqual(calls, ["investment.save", "event"]);
    assert.equal(investment.name, "Fondo");
    assert.equal(investment.currentStatus, InvestmentStatus.ACTIVE);
    assert.equal(investment.investedAmount.amountInCents, 0);
    assert.equal(investment.totalReturn, 0);
    assert.equal(investment.createdBy, ADMIN_ID);
    assert.equal(investment.groupId, GROUP_ID);
    assert.equal(investment.expectedReturn, 7.5);
    assert.deepEqual((await world.repos.investmentRepository.findById(investment.id))?.toProps(), investment.toProps());

    const [{ event }] = await world.events();
    assert.equal(event.type, DomainEventType.INVESTMENT_CREATED);
    assert.equal(event.groupId, GROUP_ID);
    assert.equal(event.actorId, ADMIN_ID);
    assert.equal(event.before, null);
    assert.deepEqual(event.after, investmentSnapshot(investment));
    assert.deepEqual(event.payload, { name: "Fondo", expectedReturn: 7.5 });
});

void test("R14: investmentSnapshot expone solo la lista blanca de campos", async () => {
    const world = await investmentWorld();
    const investment = await world.create(ctx(ADMIN_ID));
    assert.deepEqual(Object.keys(investmentSnapshot(investment)).sort(), [
        "createdAt",
        "createdBy",
        "date",
        "expectedReturn",
        "groupId",
        "id",
        "investedInCents",
        "name",
        "status",
        "totalReturnInCents",
        "updatedAt",
    ]);
});

void test("R2: el miembro sin rol de administrador, el lector y el ajeno reciben 403 sin escrituras", async () => {
    const world = await investmentWorld();
    for (const actor of [MEMBER_ID, READER_ID, OUTSIDER_ID]) {
        await assert.rejects(world.create(ctx(actor)), ForbiddenError, actor);
    }
    assert.deepEqual(await world.repos.investmentRepository.findByGroup(GROUP_ID), []);
    assert.equal((await world.events()).length, 0);
});

void test("R2: un hogar inexistente es 403 para ajenos y 422 para el administrador global", async () => {
    const world = await investmentWorld();
    const groupId = world.newId();
    await assert.rejects(world.create(ctx(OUTSIDER_ID), { groupId }), ForbiddenError);
    await assert.rejects(
        world.create(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN), { groupId }),
        UnprocessableEntityError,
    );
});

void test("R2: el administrador global no miembro puede crear", async () => {
    const world = await investmentWorld();
    const investment = await world.create(ctx(OUTSIDER_ID, UserRole.HOUSEHOLD_ADMIN));
    assert.equal(investment.createdBy, OUTSIDER_ID);
});

void test("R3: un nombre o rendimiento esperado invalido es DomainValidationError sin escrituras", async () => {
    const world = await investmentWorld();
    await assert.rejects(world.create(ctx(ADMIN_ID), { name: "  " }), DomainValidationError);
    await assert.rejects(world.create(ctx(ADMIN_ID), { expectedReturn: 1000.01 }), DomainValidationError);
    assert.deepEqual(await world.repos.investmentRepository.findByGroup(GROUP_ID), []);
});

void test("R4: si falla el guardado o el evento no queda inversion ni evento y se propaga el error original", async () => {
    const failingSave = await investmentWorld({
        investments: (inner) =>
            around(inner, {
                save: () => Promise.reject(new Error("save falla")),
            }),
    });
    await assert.rejects(failingSave.create(ctx(ADMIN_ID)), /save falla/);
    assert.deepEqual(await failingSave.repos.investmentRepository.findByGroup(GROUP_ID), []);

    const failingEvent = await investmentWorld({
        events: (inner) =>
            around(inner, {
                append: () => Promise.reject(new Error("evento falla")),
            }),
    });
    await assert.rejects(failingEvent.create(ctx(ADMIN_ID)), /evento falla/);
    assert.deepEqual(await failingEvent.repos.investmentRepository.findByGroup(GROUP_ID), []);
});

void test("R21: CreateInvestment heredado sigue exigiendo administrador y atribuye createdBy al actor", async () => {
    const world = await investmentWorld();
    const legacy = new CreateInvestment(world.repos.investmentRepository, world.repos.groupMembershipRepository);
    const investment = await legacy.execute({ groupId: GROUP_ID, actorId: ADMIN_ID, name: "Heredado" });
    assert.equal(investment.createdBy, ADMIN_ID);
    await assert.rejects(
        legacy.execute({ groupId: GROUP_ID, actorId: MEMBER_ID, name: "No" }),
        UnauthorizedGroupActionError,
    );
});
