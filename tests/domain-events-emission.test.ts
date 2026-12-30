import { DEFAULT_REMINDER_SETTINGS } from "../src/domain/entities/user-preferences.js";
import { ChargeInstallment } from "../src/application/use-cases/installment-purchases/charge-installment.js";
import { ChargeNextInstallment } from "./support/charge-next-installment.js";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { AdvanceInstallments } from "../src/application/use-cases/advance-installments.js";
import { CreateInstallmentPurchase } from "../src/application/use-cases/create-installment-purchase.js";
import { DEMO_FIXTURE_USER_ID } from "../src/application/request-context.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import type { DomainEvent } from "../src/domain/entities/domain-event.js";
import { AccountType, MovementType, SettlementStatus, UserRole } from "../src/domain/enums.js";
import { NotFoundError } from "../src/domain/errors.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor, EntitiesApp } from "./support/entities-support.js";
import { createMemoryRepositories, seedAccount, seedInstallmentPurchase, startTestAppWith } from "./helpers.js";
import type { TestApp } from "./helpers.js";
import { withInvestmentWorld } from "./support/investment-http.js";
import { withLoanWorld } from "./support/loan-http.js";
import { withContactWorld } from "./support/contact-http.js";
import { paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import { DEBT_LIFECYCLE_TYPES, debtLifecycle } from "./support/personal-debt-lifecycle.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";
import { HOUSEHOLD_DEBT_LIFECYCLE_TYPES, householdDebtLifecycle } from "./support/household-debt-lifecycle.js";
import { withShoppingListWorld } from "./support/shopping-list-http.js";
import { settlementWorld } from "./support/settlement-http.js";
import { withPostingDateWorld } from "./support/posting-date-http.js";
import { supportLifecycle } from "./support/account-support-lifecycle.js";
import { withPreferencesWorld } from "./support/user-preferences-http.js";

const observedTypes = new Set<string>();
const LOCAL_IPS = ["127.0.0.1", "::1"];

async function emitted(app: { repos: ReturnType<typeof createMemoryRepositories> }, action: () => Promise<unknown>) {
    const before = await app.repos.eventRepository.readAfter(0, 100_000);
    const last = before.at(-1)?.sequence ?? 0;
    await action();
    const events = (await app.repos.eventRepository.readAfter(last, 100_000)).map((stored) => stored.event);
    for (const event of events) observedTypes.add(event.type);
    return events;
}

const typesOf = (events: DomainEvent[]): string[] => events.map((event) => event.type);

async function house(app: EntitiesApp) {
    const world = await settlementWorld(app, 0);
    const categoryId = await app.firstCategoryId();
    const expenseBody = (amountInCents = 300, split?: { userId: string; amountInCents: number }[]) => ({
        groupId: world.group.id,
        categoryId,
        description: "Compra",
        amountInCents,
        split: split ?? [
            { userId: world.carla.user.id, amountInCents: amountInCents - 100 },
            { userId: world.beto.user.id, amountInCents: 100 },
        ],
    });
    const createExpense = async (who: Actor = world.carla, payload = expenseBody()): Promise<string> => {
        const reply = await app.call("POST", "/api/v1/gastos", who, payload);
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    return { ...world, categoryId, expenseBody, createExpense };
}

void test("R8: crear un gasto registra expense.created con hogar, actor, IP, payload y after", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        let id = "";
        const events = await emitted(app, async () => {
            id = await h.createExpense(h.carla);
        });
        assert.deepEqual(typesOf(events), ["expense.created"]);
        const [event] = events;
        assert.equal(event.aggregate, "expense");
        assert.equal(event.aggregateId, id);
        assert.equal(event.groupId, h.group.id);
        assert.equal(event.actorId, h.carla.user.id);
        assert.ok(LOCAL_IPS.includes(event.ipAddress ?? ""), String(event.ipAddress));
        assert.deepEqual(event.payload, { amountInCents: 300, paidBy: h.carla.user.id, participantCount: 2 });
        assert.equal(event.before, null);
        assert.equal(event.after?.id, id);
        assert.equal(event.after.amountInCents, 300);
        assert.equal(event.after.description, "Compra");
    });
});

void test("R8: POST /gastos/repartir registra un unico expense.created", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const events = await emitted(app, async () => {
            const reply = await app.call("POST", "/api/v1/gastos/repartir", h.ana, {
                groupId: h.group.id,
                categoryId: h.categoryId,
                description: "Cena",
                amountInCents: 300,
                splitType: "equal",
                participants: [{ userId: h.ana.user.id }, { userId: h.beto.user.id }, { userId: h.carla.user.id }],
            });
            assert.equal(reply.status, 201);
        });
        assert.deepEqual(typesOf(events), ["expense.created"]);
        assert.equal(events[0].payload.participantCount, 3);
        assert.equal(events[0].groupId, h.group.id);
    });
});

void test("R8/R15: crear con reparto invalido, grupo ajeno o rol lector no deja evento", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const events = await emitted(app, async () => {
            const mismatch = await app.call(
                "POST",
                "/api/v1/gastos",
                h.carla,
                h.expenseBody(300, [{ userId: h.carla.user.id, amountInCents: 10 }]),
            );
            assert.ok(mismatch.status >= 400 && mismatch.status < 500);
            const outsider = await app.call("POST", "/api/v1/gastos", h.ajeno, h.expenseBody());
            assert.equal(outsider.status, 403);
            const reader = await app.call("POST", "/api/v1/gastos", h.lector, h.expenseBody());
            assert.equal(reader.status, 403);
            const unauthenticated = await app.call("POST", "/api/v1/gastos", undefined, h.expenseBody());
            assert.equal(unauthenticated.status, 401);
            const bad = await app.call("POST", "/api/v1/gastos", h.carla, { groupId: "x" });
            assert.equal(bad.status, 400);
        });
        assert.deepEqual(events, []);
    });
});

void test("R8: actualizar registra expense.updated con changed, before y after; los rechazos no dejan evento", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const id = await h.createExpense();
        const events = await emitted(app, async () => {
            const reply = await app.call("PATCH", `/api/v1/gastos/${id}`, h.ana, { description: "Renombrada" });
            assert.equal(reply.status, 200);
        });
        assert.deepEqual(typesOf(events), ["expense.updated"]);
        const [event] = events;
        assert.deepEqual(event.payload, { changed: ["description"] });
        assert.equal(event.actorId, h.ana.user.id);
        assert.equal(event.before?.description, "Compra");
        assert.equal(event.after?.description, "Renombrada");
        assert.equal(event.groupId, h.group.id);

        const rejected = await emitted(app, async () => {
            assert.equal((await app.call("PATCH", `/api/v1/gastos/${id}`, h.dani, { description: "x" })).status, 403);
            assert.equal((await app.call("PATCH", `/api/v1/gastos/${id}`, h.lector, { description: "x" })).status, 403);
            assert.equal((await app.call("PATCH", `/api/v1/gastos/${id}`, h.ana, { amountInCents: 999 })).status, 422);
            assert.equal((await app.call("PATCH", `/api/v1/gastos/${id}`, h.ana, {})).status, 400);
            assert.equal(
                (await app.call("PATCH", `/api/v1/gastos/${randomUUID()}`, h.adminGlobal, { description: "x" })).status,
                403,
            );
        });
        assert.deepEqual(rejected, []);
    });
});

void test("R8: cambiar monto y reparto marca amountInCents y split en changed", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const id = await h.createExpense();
        const events = await emitted(app, async () => {
            const reply = await app.call("PATCH", `/api/v1/gastos/${id}`, h.carla, {
                amountInCents: 400,
                split: [
                    { userId: h.carla.user.id, amountInCents: 150 },
                    { userId: h.beto.user.id, amountInCents: 250 },
                ],
            });
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
        });
        assert.deepEqual(events[0].payload, { changed: ["amountInCents", "split"] });
        assert.equal(events[0].after?.amountInCents, 400);
    });
});

void test("R8: eliminar registra expense.deleted con before y after null; un borrado denegado no deja evento", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const id = await h.createExpense();
        const denied = await emitted(app, async () => {
            assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, h.dani)).status, 403);
            assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, h.ajeno)).status, 403);
        });
        assert.deepEqual(denied, []);
        const events = await emitted(app, async () => {
            assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, h.carla)).status, 204);
        });
        assert.deepEqual(typesOf(events), ["expense.deleted"]);
        assert.equal(events[0].after, null);
        assert.equal(events[0].before?.id, id);
        assert.deepEqual(events[0].payload, {});
        assert.equal(events[0].actorId, h.carla.user.id);
        const again = await emitted(app, async () => {
            assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, h.carla)).status, 404);
        });
        assert.deepEqual(again, []);
    });
});

void test("R15: las lecturas no registran eventos", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const id = await h.createExpense();
        const events = await emitted(app, async () => {
            await app.call("GET", `/api/v1/gastos/${id}`, h.carla);
            await app.call("GET", `/api/v1/gastos?grupo=${h.group.id}`, h.carla);
            await app.call("GET", `/api/v1/eventos`, h.carla);
            await app.call("GET", `/api/v1/grupos/${h.group.id}/balance`, h.carla);
        });
        assert.deepEqual(events, []);
    });
});

async function participationScenario(app: EntitiesApp) {
    const h = await house(app);
    const expense = await app.seedExpense({
        group: h.group,
        paidBy: h.carla.user,
        amountInCents: 300,
        split: [[h.carla.user, 100]],
    });
    return { ...h, expenseId: expense.id };
}

void test("R9: crear, actualizar y eliminar una participacion registra su evento con el hogar del gasto", async () => {
    await withEntities(async (app) => {
        const h = await participationScenario(app);
        let id = "";
        const created = await emitted(app, async () => {
            const reply = await app.call("POST", "/api/v1/participaciongastos", h.carla, {
                expenseId: h.expenseId,
                userId: h.beto.user.id,
                amountInCents: 50,
            });
            assert.equal(reply.status, 201, JSON.stringify(reply.body));
            id = String(reply.body.id);
        });
        assert.deepEqual(typesOf(created), ["participation.created"]);
        assert.equal(created[0].aggregateId, id);
        assert.equal(created[0].groupId, h.group.id);
        assert.deepEqual(created[0].payload, { expenseId: h.expenseId, userId: h.beto.user.id, amountInCents: 50 });
        assert.equal(created[0].before, null);
        assert.equal(created[0].after?.amountInCents, 50);

        const updated = await emitted(app, async () => {
            const reply = await app.call("PATCH", `/api/v1/participaciongastos/${id}`, h.carla, { amountInCents: 80 });
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
        });
        assert.deepEqual(typesOf(updated), ["participation.updated"]);
        assert.equal(updated[0].before?.amountInCents, 50);
        assert.equal(updated[0].after?.amountInCents, 80);
        assert.equal(updated[0].groupId, h.group.id);

        const deleted = await emitted(app, async () => {
            assert.equal((await app.call("DELETE", `/api/v1/participaciongastos/${id}`, h.carla)).status, 204);
        });
        assert.deepEqual(typesOf(deleted), ["participation.deleted"]);
        assert.equal(deleted[0].after, null);
        assert.equal(deleted[0].before?.id, id);
    });
});

void test("R9/R15: duplicadas, excesos, ajenos y lectores no dejan evento de participacion", async () => {
    await withEntities(async (app) => {
        const h = await participationScenario(app);
        const events = await emitted(app, async () => {
            const own = { expenseId: h.expenseId, userId: h.carla.user.id, amountInCents: 10 };
            assert.equal((await app.call("POST", "/api/v1/participaciongastos", h.carla, own)).status, 409);
            const excess = { expenseId: h.expenseId, userId: h.beto.user.id, amountInCents: 999 };
            assert.equal((await app.call("POST", "/api/v1/participaciongastos", h.carla, excess)).status, 409);
            const valid = { expenseId: h.expenseId, userId: h.beto.user.id, amountInCents: 10 };
            assert.equal((await app.call("POST", "/api/v1/participaciongastos", h.ajeno, valid)).status, 403);
            assert.equal((await app.call("POST", "/api/v1/participaciongastos", h.lector, valid)).status, 403);
        });
        assert.deepEqual(events, []);
    });
});

void test("R10: crear una liquidacion registra settlement.created con el hogar y el estado", async () => {
    await withEntities(async (app) => {
        const h = await settlementWorld(app, 0);
        let id = "";
        const events = await emitted(app, async () => {
            id = await h.create(40);
        });
        assert.deepEqual(typesOf(events), ["settlement.created"]);
        assert.equal(events[0].aggregateId, id);
        assert.equal(events[0].groupId, h.group.id);
        assert.equal(events[0].actorId, h.ana.user.id);
        assert.deepEqual(events[0].payload, { status: SettlementStatus.CALCULATED_PENDING });
        assert.equal(events[0].after?.amountInCents, 40);
        assert.equal(events[0].before, null);
    });
});

void test("R10: editar notas o monto registra settlement.updated; eliminar registra settlement.deleted", async () => {
    await withEntities(async (app) => {
        const h = await settlementWorld(app, 0);
        const id = await h.create(40);
        const updated = await emitted(app, async () => {
            const reply = await app.call("PATCH", `/api/v1/liquidaciones/${id}`, h.ana, { notes: "efectivo" });
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
        });
        assert.deepEqual(typesOf(updated), ["settlement.updated"]);
        assert.deepEqual(updated[0].payload, { changed: ["notes"] });
        assert.equal(updated[0].before?.notes, null);
        assert.equal(updated[0].after?.notes, "efectivo");

        const amount = await emitted(app, async () => {
            await app.call("PATCH", `/api/v1/liquidaciones/${id}`, h.ana, { amountInCents: 55 });
        });
        assert.deepEqual(amount[0].payload, { changed: ["amountInCents"] });

        const denied = await emitted(app, async () => {
            assert.equal((await app.call("PATCH", `/api/v1/liquidaciones/${id}`, h.dani, { notes: "x" })).status, 403);
            assert.equal((await app.call("DELETE", `/api/v1/liquidaciones/${id}`, h.lector)).status, 403);
        });
        assert.deepEqual(denied, []);

        const deleted = await emitted(app, async () => {
            assert.equal((await app.call("DELETE", `/api/v1/liquidaciones/${id}`, h.ana)).status, 204);
        });
        assert.deepEqual(typesOf(deleted), ["settlement.deleted"]);
        assert.equal(deleted[0].after, null);
        assert.equal(deleted[0].before?.id, id);
    });
});

void test("R10: cada transicion registra settlement.status_changed con fromStatus, toStatus e historyEntryId", async () => {
    await withEntities(async (app) => {
        const h = await settlementWorld(app, 0);
        const id = await h.create(40);
        const events = await emitted(app, async () => {
            assert.equal((await h.patch(h.carla, id, SettlementStatus.NOTIFIED)).status, 200);
            assert.equal((await h.patch(h.beto, id, SettlementStatus.PAID_UNDER_REVIEW)).status, 200);
        });
        assert.deepEqual(typesOf(events), ["settlement.status_changed", "settlement.status_changed"]);
        const history = await h.history(id);
        assert.deepEqual(events[0].payload, {
            fromStatus: "CALCULATED_PENDING",
            toStatus: "NOTIFIED",
            historyEntryId: history[1].id,
        });
        assert.deepEqual(events[1].payload, {
            fromStatus: "NOTIFIED",
            toStatus: "PAID_UNDER_REVIEW",
            historyEntryId: history[2].id,
        });
        assert.equal(events[0].before?.status, "CALCULATED_PENDING");
        assert.equal(events[0].after?.status, "NOTIFIED");
        assert.equal(events[0].actorId, h.carla.user.id);
        assert.equal(events[1].actorId, h.beto.user.id);
    });
});

void test("R10/R15: una transicion invalida (409) o denegada no deja evento", async () => {
    await withEntities(async (app) => {
        const h = await settlementWorld(app, 0);
        const id = await h.create(40);
        const events = await emitted(app, async () => {
            assert.equal((await h.patch(h.carla, id, SettlementStatus.VERIFIED_SETTLED)).status, 409);
            assert.equal((await h.patch(h.dani, id, SettlementStatus.NOTIFIED)).status, 403);
            assert.equal((await h.patch(h.lector, id, SettlementStatus.NOTIFIED)).status, 403);
            assert.equal((await h.patch(undefined, id, SettlementStatus.NOTIFIED)).status, 401);
        });
        assert.deepEqual(events, []);
    });
});

void test("R10: saldar registra settlement.settled con remainingInCents; un saldo excedido no deja evento", async () => {
    await withEntities(async (app) => {
        const h = await settlementWorld(app, 100);
        const pay = (who: Actor, amountInCents: number) =>
            app.call("POST", "/api/v1/liquidaciones/saldar", who, {
                groupId: h.group.id,
                fromUserId: h.beto.user.id,
                toUserId: h.carla.user.id,
                amountInCents,
            });
        let id = "";
        const events = await emitted(app, async () => {
            const reply = await pay(h.beto, 40);
            assert.equal(reply.status, 201, JSON.stringify(reply.body));
            id = String((reply.body.settlement as { id: string } | undefined)?.id ?? reply.body.id);
        });
        assert.deepEqual(typesOf(events), ["settlement.settled"]);
        assert.equal(events[0].aggregateId, id);
        assert.equal(events[0].payload.amountInCents, 40);
        assert.equal(events[0].payload.remainingInCents, 60);
        assert.equal(events[0].groupId, h.group.id);
        assert.equal(events[0].after?.status, "VERIFIED_SETTLED");
        const [entry] = await h.history(id);
        assert.equal(events[0].payload.historyEntryId, entry.id);

        const rejected = await emitted(app, async () => {
            assert.equal((await pay(h.beto, 1000)).status, 409);
            assert.equal((await pay(h.lector, 10)).status, 403);
        });
        assert.deepEqual(rejected, []);
    });
});

void test("R13: cambiar el rol registra user.role_changed con before y after solo de id y rol", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const target = await app.actor(UserRole.MEMBER, "objetivo@example.test");
        const events = await emitted(app, async () => {
            const reply = await app.call("PATCH", `/api/v1/usuarios/${target.user.id}/rol`, admin, { role: "READER" });
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
        });
        assert.deepEqual(typesOf(events), ["user.role_changed"]);
        const [event] = events;
        assert.equal(event.aggregateId, target.user.id);
        assert.equal(event.actorId, admin.user.id);
        assert.equal(event.groupId, null);
        assert.deepEqual(event.payload, { previousRole: "MEMBER", role: "READER" });
        assert.deepEqual(event.before, { id: target.user.id, role: "MEMBER" });
        assert.deepEqual(event.after, { id: target.user.id, role: "READER" });
        assert.doesNotMatch(JSON.stringify(event.toProps()), /objetivo@example|passwordHash|not-a-real-hash/);
    });
});

void test("R13/R15: mismo rol, auto-modificacion, no administrador y usuario inexistente no dejan evento", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const member = await app.actor(UserRole.MEMBER);
        const events = await emitted(app, async () => {
            const same = await app.call("PATCH", `/api/v1/usuarios/${member.user.id}/rol`, admin, { role: "MEMBER" });
            assert.equal(same.status, 200);
            assert.equal(
                (await app.call("PATCH", `/api/v1/usuarios/${admin.user.id}/rol`, admin, { role: "MEMBER" })).status,
                409,
            );
            assert.equal(
                (await app.call("PATCH", `/api/v1/usuarios/${admin.user.id}/rol`, member, { role: "MEMBER" })).status,
                403,
            );
            assert.equal(
                (await app.call("PATCH", `/api/v1/usuarios/${randomUUID()}/rol`, admin, { role: "READER" })).status,
                404,
            );
        });
        assert.deepEqual(events, []);
    });
});

const json = { "content-type": "application/json" };

async function personal(app: Pick<TestApp, "api">, method: string, path: string, payload?: unknown) {
    const response = await app.api(path, {
        method,
        headers: json,
        body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

void test("R11: cuentas registran created, updated y deleted con groupId null, actor demo, IP del socket y before/after", async () => {
    const app = await startTestAppWith(createMemoryRepositories());
    try {
        let id = "";
        const created = await emitted(app, async () => {
            const reply = await personal(app, "POST", "/cuentas", { name: "Ahorro", type: "DEBIT" });
            assert.equal(reply.status, 201);
            id = String(reply.body.id);
        });
        assert.deepEqual(typesOf(created), ["account.created"]);
        assert.equal(created[0].groupId, null);
        assert.equal(created[0].actorId, DEMO_FIXTURE_USER_ID);
        assert.equal(created[0].ipAddress, "127.0.0.1");
        assert.deepEqual(created[0].payload, { type: "DEBIT" });
        assert.equal(created[0].before, null);
        assert.equal(created[0].after?.name, "Ahorro");

        const updated = await emitted(app, async () => {
            assert.equal((await personal(app, "PUT", `/cuentas/${id}`, { name: "Ahorro 2" })).status, 200);
        });
        assert.deepEqual(typesOf(updated), ["account.updated"]);
        assert.equal(updated[0].before?.name, "Ahorro");
        assert.equal(updated[0].after?.name, "Ahorro 2");

        const rejected = await emitted(app, async () => {
            assert.equal((await personal(app, "PUT", `/cuentas/${id}`, { name: "x", type: "CASH" })).status, 409);
            assert.equal((await personal(app, "PUT", `/cuentas/${randomUUID()}`, { name: "x" })).status, 404);
            assert.equal((await personal(app, "POST", "/cuentas", { name: "", type: "DEBIT" })).status, 400);
        });
        assert.deepEqual(rejected, []);

        const deleted = await emitted(app, async () => {
            assert.equal((await personal(app, "DELETE", `/cuentas/${id}`)).status, 204);
        });
        assert.deepEqual(typesOf(deleted), ["account.deleted"]);
        assert.equal(deleted[0].after, null);
        assert.equal(deleted[0].before?.id, id);
    } finally {
        await app.close();
    }
});

void test("R11: un borrado de cuenta rechazado por tener saldo no deja evento", async () => {
    const app = await startTestAppWith(createMemoryRepositories());
    try {
        const account = await seedAccount(app.repos, { name: "Con saldo", type: AccountType.DEBIT });
        const income = await personal(app, "POST", `/cuentas/${account.id}/movimientos`, {
            type: "INCOME",
            amountInCents: 100,
            description: "x",
        });
        assert.equal(income.status, 201);
        const events = await emitted(app, async () => {
            assert.equal((await personal(app, "DELETE", `/cuentas/${account.id}`)).status, 409);
        });
        assert.deepEqual(events, []);
    } finally {
        await app.close();
    }
});

void test("R11: movimientos registran created, updated y deleted; la transferencia es un solo movement.created", async () => {
    const app = await startTestAppWith(createMemoryRepositories());
    try {
        const source = await seedAccount(app.repos, { name: "Origen", type: AccountType.DEBIT });
        const destination = await seedAccount(app.repos, { name: "Destino", type: AccountType.DEBIT });
        const created = await emitted(app, async () => {
            const reply = await personal(app, "POST", `/cuentas/${source.id}/movimientos`, {
                type: "INCOME",
                amountInCents: 1000,
                description: "sueldo",
            });
            assert.equal(reply.status, 201);
        });
        assert.deepEqual(typesOf(created), ["movement.created"]);
        assert.equal(created[0].groupId, null);
        assert.equal(created[0].actorId, DEMO_FIXTURE_USER_ID);
        assert.deepEqual(created[0].payload, { accountId: source.id, type: "INCOME", amountInCents: 1000 });
        assert.equal(created[0].after?.description, "sueldo");

        const transfer = await emitted(app, async () => {
            const reply = await personal(app, "POST", `/cuentas/${source.id}/movimientos`, {
                type: MovementType.TRANSFER,
                amountInCents: 400,
                description: "traspaso",
                destinationAccountId: destination.id,
            });
            assert.equal(reply.status, 201, JSON.stringify(reply.body));
        });
        assert.deepEqual(typesOf(transfer), ["movement.created"]);
        assert.equal(transfer[0].payload.destinationAccountId, destination.id);

        const insufficient = await emitted(app, async () => {
            const reply = await personal(app, "POST", `/cuentas/${source.id}/movimientos`, {
                type: MovementType.TRANSFER,
                amountInCents: 999_999,
                description: "demasiado",
                destinationAccountId: destination.id,
            });
            assert.ok(reply.status >= 400);
        });
        assert.deepEqual(insufficient, []);

        const extra = await personal(app, "POST", `/cuentas/${source.id}/movimientos`, {
            type: "INCOME",
            amountInCents: 200,
            description: "bono",
        });
        const incomeId = String(extra.body.id);
        const updated = await emitted(app, async () => {
            const reply = await personal(app, "PUT", `/cuentas/${source.id}/movimientos/${incomeId}`, {
                type: "INCOME",
                amountInCents: 300,
                accountId: source.id,
                description: "bono corregido",
                date: new Date().toISOString(),
            });
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
        });
        assert.deepEqual(typesOf(updated), ["movement.updated"]);
        assert.equal(updated[0].before?.amountInCents, 200);
        assert.equal(updated[0].after?.amountInCents, 300);

        const deleted = await emitted(app, async () => {
            assert.equal((await personal(app, "DELETE", `/cuentas/${source.id}/movimientos/${incomeId}`)).status, 204);
        });
        assert.deepEqual(typesOf(deleted), ["movement.deleted"]);
        assert.equal(deleted[0].after, null);
        assert.equal(deleted[0].before?.id, incomeId);

        const missing = await emitted(app, async () => {
            assert.equal(
                (await personal(app, "DELETE", `/cuentas/${source.id}/movimientos/${randomUUID()}`)).status,
                404,
            );
        });
        assert.deepEqual(missing, []);
    } finally {
        await app.close();
    }
});

function msiKit(repos: ReturnType<typeof createMemoryRepositories>) {
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
    });
    const args = [repos.installmentPurchaseRepository, repos.movementRepository, repos.accountRepository] as const;
    return {
        create: new CreateInstallmentPurchase(
            repos.installmentPurchaseRepository,
            repos.unitOfWork,
            recorder,
            repos.accountRepository,
        ),
        pay: new ChargeNextInstallment(
            ...args,
            repos.unitOfWork,
            recorder,
            () => new Date(Date.now() + 35 * 86_400_000),
        ),
        charge: new ChargeInstallment(...args, repos.unitOfWork, recorder),
        advance: new AdvanceInstallments(...args, repos.unitOfWork, recorder),
    };
}

void test("R12: crear, cargar y adelantar una compra MSI registran sus eventos con el propietario como actor", async () => {
    const repos = createMemoryRepositories();
    const app = { repos };
    const account = await seedAccount(repos, { name: "Nu", type: AccountType.CREDIT, creditLimitInCents: 1_000_000 });
    const kit = msiKit(repos);
    let purchaseId = "";
    const created = await emitted(app, async () => {
        const purchase = await kit.create.execute({
            accountId: account.id,
            description: "TV",
            totalAmountInCents: 120_000,
            totalInstallments: 12,
            monthlyPaymentInCents: 10_000,
        });
        purchaseId = purchase.id;
    });
    assert.deepEqual(typesOf(created), ["installment_purchase.created"]);
    assert.equal(created[0].aggregateId, purchaseId);
    assert.equal(created[0].groupId, null);
    assert.equal(created[0].actorId, account.userId);
    assert.deepEqual(created[0].payload, { accountId: account.id });
    assert.equal(created[0].before, null);
    assert.equal(created[0].after?.paidInstallments, 0);

    const paid = await emitted(app, async () => {
        await kit.pay.execute({ purchaseId });
    });
    assert.deepEqual(typesOf(paid), ["installment_purchase.charged"]);
    assert.equal(paid[0].before?.paidInstallments, 0);
    assert.equal(paid[0].after?.paidInstallments, 1);
    assert.equal(paid[0].actorId, account.userId);

    const advanced = await emitted(app, async () => {
        await kit.advance.execute({ purchaseId, count: 3 });
    });
    assert.deepEqual(typesOf(advanced), ["installment_purchase.advanced"]);
    assert.deepEqual(advanced[0].payload, { accountId: account.id, count: 3, amountInCents: 30_000 });
    assert.equal(advanced[0].before?.advancedInstallments, 0);
    assert.equal(advanced[0].after?.advancedInstallments, 3);

    const charged = await emitted(app, async () => {
        await kit.charge.execute({
            purchaseId,
            installmentNumber: 2,
            now: new Date(Date.now() + 70 * 86_400_000),
        });
    });
    assert.deepEqual(typesOf(charged), ["installment_purchase.charged"]);
    assert.deepEqual(charged[0].payload, { accountId: account.id, installmentNumber: 2, automatic: true });
    assert.equal(charged[0].actorId, account.userId);

    const rejected = await emitted(app, async () => {
        await assert.rejects(() => kit.advance.execute({ purchaseId, count: 99 }));
        await assert.rejects(() => kit.advance.execute({ purchaseId, count: 0 }));
        await assert.rejects(() => kit.pay.execute({ purchaseId: randomUUID() }), NotFoundError);
    });
    assert.deepEqual(rejected, []);
});

void test("R12: el contexto explicito fija actor e IP del evento de MSI", async () => {
    const repos = createMemoryRepositories();
    const account = await seedAccount(repos, { name: "Nu", type: AccountType.CREDIT, creditLimitInCents: 100_000 });
    const kit = msiKit(repos);
    const actor = randomUUID();
    const events = await emitted({ repos }, async () => {
        await kit.create.execute({
            accountId: account.id,
            description: "Radio",
            totalAmountInCents: 1200,
            totalInstallments: 12,
            monthlyPaymentInCents: 100,
            context: { ownerUserId: actor, ipAddress: "203.0.113.5" },
        });
    });
    assert.equal(events[0].actorId, actor);
    assert.equal(events[0].ipAddress, "203.0.113.5");
});

void test("R12: crear una compra sobre una cuenta inexistente lanza NotFoundError y no deja compra ni evento", async () => {
    const repos = createMemoryRepositories();
    const kit = msiKit(repos);
    const events = await emitted({ repos }, async () => {
        await assert.rejects(
            () =>
                kit.create.execute({
                    accountId: randomUUID(),
                    description: "Fantasma",
                    totalAmountInCents: 1200,
                    totalInstallments: 12,
                    monthlyPaymentInCents: 100,
                }),
            NotFoundError,
        );
    });
    assert.deepEqual(events, []);
});

void test("R12: cancelar por HTTP registra installment_purchase.cancelled con before y after", async () => {
    const app = await startTestAppWith(createMemoryRepositories());
    try {
        const account = await seedAccount(app.repos, {
            name: "Nu",
            type: AccountType.CREDIT,
            creditLimitInCents: 100_000,
        });
        const purchase = await seedInstallmentPurchase(app.repos, {
            accountId: account.id,
            description: "Cancelable",
            totalAmountInCents: 1200,
            totalInstallments: 12,
            monthlyPaymentInCents: 100,
        });
        const events = await emitted(app, async () => {
            assert.equal((await personal(app, "POST", `/compras-plazos/${purchase.id}/cancelar`)).status, 200);
        });
        assert.deepEqual(typesOf(events), ["installment_purchase.cancelled"]);
        assert.equal(events[0].groupId, null);
        assert.equal(events[0].actorId, DEMO_FIXTURE_USER_ID);
        assert.deepEqual(events[0].payload, { accountId: account.id, refundedInCents: 0 });
        assert.equal(events[0].before?.active, true);
        assert.equal(events[0].after?.active, false);

        const again = await emitted(app, async () => {
            assert.equal((await personal(app, "POST", `/compras-plazos/${purchase.id}/cancelar`)).status, 409);
            assert.equal((await personal(app, "POST", `/compras-plazos/${randomUUID()}/cancelar`)).status, 404);
        });
        assert.deepEqual(again, []);
    } finally {
        await app.close();
    }
});

void test("R7: el evento de un gasto guarda la IP normalizada y el DTO de /eventos no la expone", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        await h.createExpense(h.carla);
        const [stored] = (await app.repos.eventRepository.readAfter(0, 10)).slice(-1);
        assert.ok(LOCAL_IPS.includes(stored.event.ipAddress ?? ""));
        assert.doesNotMatch(stored.event.ipAddress ?? "", /ffff/i);
        const reply = await app.call("GET", "/api/v1/eventos", h.carla);
        assert.equal(reply.status, 200);
        const text = JSON.stringify(reply.body);
        assert.doesNotMatch(text, /ipAddress|127\.0\.0\.1|"before"|"after"/);
    });
});

void test("R7/D9: la app no activa trust proxy y un X-Forwarded-For falsificado no cambia la IP registrada", async () => {
    await withEntities(async (app) => {
        assert.equal(app.app.get("trust proxy"), false);
        const h = await house(app);
        const response = await fetch(`${app.baseURL}/api/v1/gastos`, {
            method: "POST",
            headers: {
                authorization: `Bearer ${h.carla.token}`,
                "content-type": "application/json",
                "x-forwarded-for": "203.0.113.77",
            },
            body: JSON.stringify(h.expenseBody()),
        });
        assert.equal(response.status, 201);
        const [stored] = (await app.repos.eventRepository.readAfter(0, 10)).slice(-1);
        assert.ok(LOCAL_IPS.includes(stored.event.ipAddress ?? ""), String(stored.event.ipAddress));
    });
});

void test("R15: una operacion registra exactamente los eventos de su fila del catalogo", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const events = await emitted(app, async () => {
            const id = await h.createExpense(h.carla);
            await app.call("PATCH", `/api/v1/gastos/${id}`, h.carla, { description: "x" });
            await app.call("DELETE", `/api/v1/gastos/${id}`, h.carla);
        });
        assert.deepEqual(typesOf(events), ["expense.created", "expense.updated", "expense.deleted"]);
        const sequences = (await app.repos.eventRepository.readAfter(0, 100)).map((item) => item.sequence);
        assert.deepEqual(
            sequences,
            [...sequences].sort((a, b) => a - b),
        );
    });
});

void test("R14: registrar, abonar y liquidar un prestamo emiten un evento loan.* cada uno, ninguno si se rechaza", async () => {
    await withLoanWorld(async (world, app) => {
        let id = "";
        const created = await emitted(app, async () => {
            id = String((await world.loan({ amountInCents: 1000 })).id);
        });
        assert.deepEqual(typesOf(created), ["loan.registered"]);
        const paid = await emitted(app, async () => {
            await world.pay(world.carla, id, 400);
        });
        assert.deepEqual(typesOf(paid), ["loan.payment_registered"]);
        const rejected = await emitted(app, async () => {
            await world.pay(world.carla, id, 5000);
            await world.pay(world.lector, id, 10);
            await world.liquidate(world.carla, id);
        });
        assert.deepEqual(rejected, []);
        const liquidated = await emitted(app, async () => {
            await world.liquidate(world.beto, id);
        });
        assert.deepEqual(typesOf(liquidated), ["loan.liquidated"]);
        assert.equal(liquidated[0].groupId, world.group.id);
    });
});

void test("R14: crear, aportar y registrar un rendimiento emiten un evento investment.* cada uno, ninguno si se rechaza", async () => {
    await withInvestmentWorld(async (world, app) => {
        let id = "";
        const created = await emitted(app, async () => {
            id = String((await world.investment()).id);
        });
        assert.deepEqual(typesOf(created), ["investment.created"]);
        const account = await world.account(world.beto, 1000);
        const contributed = await emitted(app, async () => {
            await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 400 });
        });
        assert.deepEqual(typesOf(contributed), ["investment.contribution_registered"]);
        const returned = await emitted(app, async () => {
            await world.registerReturn(world.ana, id, { amountInCents: -50 });
        });
        assert.deepEqual(typesOf(returned), ["investment.return_registered"]);
        const rejected = await emitted(app, async () => {
            await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 5000 });
            await world.contribute(world.lector, id, { accountId: account.id, amountInCents: 1 });
            await world.registerReturn(world.beto, id, { amountInCents: 1 });
            await world.registerReturn(world.ana, id, { amountInCents: 0 });
            await world.create(world.beto);
        });
        assert.deepEqual(rejected, []);
        assert.equal(created[0].groupId, world.group.id);
    });
});

void test("R13: crear una lista, agregar un item y comprarlo emiten un evento shopping_list.* cada uno, ninguno si se rechaza", async () => {
    await withShoppingListWorld(async (world, app) => {
        let id = "";
        let itemId = "";
        const created = await emitted(app, async () => {
            id = String((await world.shoppingList()).id);
        });
        assert.deepEqual(typesOf(created), ["shopping_list.created"]);
        const added = await emitted(app, async () => {
            itemId = String((await world.item(id)).id);
        });
        assert.deepEqual(typesOf(added), ["shopping_list.item_added"]);
        const bought = await emitted(app, async () => {
            await world.purchase(world.beto, id, itemId, { priceInCents: 400 });
        });
        assert.deepEqual(typesOf(bought), ["shopping_list.item_purchased"]);
        const rejected = await emitted(app, async () => {
            await world.purchase(world.beto, id, itemId, { priceInCents: 5 });
            await world.purchase(world.lector, id, itemId, { priceInCents: 1 });
            await world.addItem(world.lector, id, { name: "x" });
            await world.addItem(world.ana, id, { name: "" });
            await world.create(world.lector);
        });
        assert.deepEqual(rejected, []);
        assert.equal(created[0].groupId, world.group.id);
    });
});

void test("R20: crear, cobrar, liquidar, anular y sincronizar cuotas de deudas emiten sus eventos personal_debt.*, personales y sin grupo", async () => {
    await withDebtWorld(async (w, app) => {
        const events = await emitted(app, () => debtLifecycle(w));
        const debtEvents = events.filter((event) => event.aggregate === "personal_debt");
        assert.deepEqual(typesOf(debtEvents), DEBT_LIFECYCLE_TYPES);
        for (const event of debtEvents) {
            assert.equal(event.groupId, null);
            assert.equal(event.actorId, w.ana.user.id);
            assert.ok(LOCAL_IPS.includes(event.ipAddress ?? ""), String(event.ipAddress));
        }
        const rejected = await emitted(app, async () => {
            await w.create(w.ana, {});
            await w.collect(w.beto, debtEvents[0].aggregateId, { amountInCents: 1 });
            await w.cancel(w.beto, debtEvents[0].aggregateId);
        });
        assert.deepEqual(rejected, []);
    });
});

void test("R18: crear, disputar, resolver, cobrar, liquidar y anular deudas del hogar emiten household_debt.* con grupo y sin eventos si se rechaza", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const events = await emitted(app, () => householdDebtLifecycle(w));
        const debtEvents = events.filter((event) => event.aggregate === "household_debt");
        assert.deepEqual(typesOf(debtEvents), HOUSEHOLD_DEBT_LIFECYCLE_TYPES);
        for (const event of debtEvents) {
            assert.equal(event.groupId, w.group.id);
            assert.ok(LOCAL_IPS.includes(event.ipAddress ?? ""), String(event.ipAddress));
        }
        assert.equal(debtEvents[0].actorId, w.beto.user.id);
        assert.equal(debtEvents[2].actorId, w.carla.user.id);
        const rejected = await emitted(app, async () => {
            await w.create(w.beto, {});
            await w.collect(w.carla, debtEvents[0].aggregateId, 1);
            await w.cancel(w.ajeno, debtEvents[0].aggregateId);
            await w.dispute(w.lector, debtEvents[0].aggregateId);
        });
        assert.deepEqual(rejected, []);
    });
});

void test("R12: alta, edicion y borrado de un pago recurrente emiten un evento recurring_payment.* cada uno, personal y sin grupo; ninguno si se rechaza", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        let id = "";
        const created = await emitted(app, async () => {
            id = String((await world.payment(world.ana, paymentBody(accountId))).id);
        });
        assert.deepEqual(typesOf(created), ["recurring_payment.created"]);
        assert.equal(created[0].aggregate, "recurring_payment");
        assert.equal(created[0].aggregateId, id);
        assert.equal(created[0].groupId, null);
        assert.equal(created[0].actorId, world.ana.user.id);
        assert.ok(LOCAL_IPS.includes(created[0].ipAddress ?? ""), String(created[0].ipAddress));
        assert.equal(created[0].before, null);
        assert.equal(created[0].after?.id, id);
        assert.equal(created[0].after.amountInCents, 59900);

        const updated = await emitted(app, async () => {
            await world.put(world.ana, id, paymentBody(accountId, { name: "Fibra", amountInCents: 70000 }));
        });
        assert.deepEqual(typesOf(updated), ["recurring_payment.updated"]);
        assert.equal(updated[0].before?.amountInCents, 59900);
        assert.equal(updated[0].after?.amountInCents, 70000);
        assert.equal(updated[0].after.name, "Fibra");

        const deleted = await emitted(app, async () => {
            await world.remove(world.ana, id);
        });
        assert.deepEqual(typesOf(deleted), ["recurring_payment.deleted"]);
        assert.equal(deleted[0].before?.id, id);
        assert.equal(deleted[0].after, null);

        const other = String((await world.payment(world.ana, paymentBody(accountId))).id);
        const rejected = await emitted(app, async () => {
            await world.create(world.ana, paymentBody(accountId, { amountInCents: 0 }));
            await world.create(world.ana, paymentBody(crypto.randomUUID()));
            await world.put(world.beto, other, paymentBody(accountId));
            await world.remove(world.beto, other);
            await world.remove(world.lectorGlobal, other);
            await world.create(world.lectorGlobal, paymentBody(accountId));
        });
        assert.deepEqual(rejected, []);
    });
});

void test("R12: alta, edicion, archivado, restauracion y borrado de un contacto emiten un evento contact.* cada uno, personal y sin grupo; ninguno si se rechaza", async () => {
    await withContactWorld(async (world, app) => {
        let id = "";
        const created = await emitted(app, async () => {
            id = String((await world.contact(world.ana, { name: "Ana", email: "ana@example.com" })).id);
        });
        assert.deepEqual(typesOf(created), ["contact.created"]);
        assert.equal(created[0].aggregate, "contact");
        assert.equal(created[0].aggregateId, id);
        assert.equal(created[0].groupId, null);
        assert.equal(created[0].actorId, world.ana.user.id);
        assert.ok(LOCAL_IPS.includes(created[0].ipAddress ?? ""), String(created[0].ipAddress));
        assert.equal(created[0].before, null);
        assert.deepEqual(created[0].after, { id, name: "Ana", archived: false });

        const updated = await emitted(app, async () => {
            await world.patch(world.ana, id, { name: "Ana Maria" });
        });
        assert.deepEqual(typesOf(updated), ["contact.updated"]);
        assert.deepEqual(updated[0].before, { id, name: "Ana", archived: false });
        assert.deepEqual(updated[0].after, { id, name: "Ana Maria", archived: false });

        const archived = await emitted(app, async () => {
            await world.archive(world.ana, id);
        });
        assert.deepEqual(typesOf(archived), ["contact.archived"]);
        assert.equal(archived[0].after?.archived, true);

        const restored = await emitted(app, async () => {
            await world.restore(world.ana, id);
        });
        assert.deepEqual(typesOf(restored), ["contact.restored"]);
        assert.equal(restored[0].before?.archived, true);
        assert.equal(restored[0].after?.archived, false);

        const deleted = await emitted(app, async () => {
            await world.remove(world.ana, id);
        });
        assert.deepEqual(typesOf(deleted), ["contact.deleted"]);
        assert.deepEqual(deleted[0].before, { id, name: "Ana Maria", archived: false });
        assert.equal(deleted[0].after, null);

        const other = String((await world.contact(world.ana, { name: "Otro" })).id);
        const rejected = await emitted(app, async () => {
            await world.create(world.ana, { name: "Otro" });
            await world.create(world.ana, { name: "" });
            await world.patch(world.beto, other, { name: "Robo" });
            await world.archive(world.beto, other);
            await world.restore(world.ana, other);
            await world.remove(world.lectorGlobal, other);
            await world.create(world.lectorGlobal, { name: "X" });
        });
        assert.deepEqual(rejected, []);
    });
});

void test("R12: guardar preferencias emite un evento user_preferences.updated personal con valores efectivos; un no-op o un rechazo no emiten", async () => {
    await withPreferencesWorld(async (world, app) => {
        const saved = await emitted(app, async () => {
            await world.set(world.ana, { currency: "USD" });
        });
        assert.deepEqual(typesOf(saved), ["user_preferences.updated"]);
        const [event] = saved;
        assert.equal(event.aggregate, "user_preferences");
        assert.equal(event.aggregateId, world.ana.user.id);
        assert.equal(event.groupId, null);
        assert.equal(event.actorId, world.ana.user.id);
        assert.deepEqual(event.payload, { changed: ["currency"] });
        assert.deepEqual(event.before, {
            userId: world.ana.user.id,
            currency: "MXN",
            theme: "LIGHT",
            locale: "es-MX",
            timeZone: "America/Mexico_City",
            palette: "BOSQUE",
            ...DEFAULT_REMINDER_SETTINGS,
        });
        assert.deepEqual(event.after, {
            userId: world.ana.user.id,
            currency: "USD",
            theme: "LIGHT",
            locale: "es-MX",
            timeZone: "America/Mexico_City",
            palette: "BOSQUE",
            ...DEFAULT_REMINDER_SETTINGS,
        });

        const rejected = await emitted(app, async () => {
            await world.patch(world.ana, world.ana.user.id, { currency: "USD" });
            await world.patch(world.ana, world.ana.user.id, { currency: "JPY" });
            await world.patch(world.beto, world.ana.user.id, { currency: "EUR" });
        });
        assert.deepEqual(rejected, []);
    });
});

void test("N93 R14: cambiar la fecha de asiento registra installment_purchase.rescheduled personal y sin grupo", async () => {
    await withPostingDateWorld(async (world, app) => {
        const card = await world.cycleCard();
        const purchase = await world.purchase(card.id);
        const events = await emitted(app, () => world.changed(String(purchase.id), "2026-12-20"));
        assert.deepEqual(typesOf(events), ["installment_purchase.rescheduled"]);
        assert.equal(events[0].groupId, null);
        assert.equal(events[0].actorId, world.ana.user.id);
    });
});

void test("N102 R24: editar una compra registra installment_purchase.updated personal y sin grupo", async () => {
    await withPostingDateWorld(async (world, app) => {
        const card = await world.cycleCard();
        const purchase = await world.purchase(card.id);
        const path = `/api/v1/compras-plazos/${String(purchase.id)}`;
        const events = await emitted(app, async () => {
            await app.call("PATCH", path, world.ana, { description: "Portatil" });
        });
        assert.deepEqual(typesOf(events), ["installment_purchase.updated"]);
        assert.equal(events[0].groupId, null);
        assert.equal(events[0].actorId, world.ana.user.id);
    });
});

void test("N98 R24: cada paso de una solicitud de soporte emite su evento", async () => {
    const entries = await supportLifecycle();
    for (const entry of entries) observedTypes.add(entry.action);
    assert.equal(new Set(entries.map((entry) => entry.action)).size, 7);
});

// Va al final: los tests de un archivo corren en orden y acumulan los tipos observados.
void test("R2/R15: cada tipo del catalogo se emitio al menos una vez en esta suite", () => {
    // Pagar a mano ya no escribe nada: el tipo solo queda en el historico.
    const emittable = Object.values(DomainEventType).filter(
        (type) => type !== DomainEventType.INSTALLMENT_PURCHASE_PAID,
    );
    assert.deepEqual([...observedTypes].sort(), emittable.sort());
});
