import { DEFAULT_REMINDER_SETTINGS } from "../src/domain/entities/user-preferences.js";
import { ChargeInstallment } from "../src/application/use-cases/installment-purchases/charge-installment.js";
import { ChargeNextInstallment } from "./support/charge-next-installment.js";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { AuditLogSink } from "../src/application/audit-log-sink.js";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { AdvanceInstallments } from "../src/application/use-cases/advance-installments.js";
import { CreateInstallmentPurchase } from "../src/application/use-cases/create-installment-purchase.js";
import { DEMO_FIXTURE_USER_ID } from "../src/application/request-context.js";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { AccountType, SettlementStatus, UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { EntitiesApp } from "./support/entities-support.js";
import { createMemoryRepositories, seedAccount, seedInstallmentPurchase } from "./helpers.js";
import type { TestApp } from "./helpers.js";
import { allEntries, allEvents, assertReconciled, keysDeep } from "./support/audit-log.js";
import { withInvestmentWorld } from "./support/investment-http.js";
import { withLoanWorld } from "./support/loan-http.js";
import { withContactWorld } from "./support/contact-http.js";
import { paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";
import { withPostingDateWorld } from "./support/posting-date-http.js";
import { withPreferencesWorld } from "./support/user-preferences-http.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import { DEBT_LIFECYCLE_TYPES, debtLifecycle } from "./support/personal-debt-lifecycle.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";
import { HOUSEHOLD_DEBT_LIFECYCLE_TYPES, householdDebtLifecycle } from "./support/household-debt-lifecycle.js";
import { withShoppingListWorld } from "./support/shopping-list-http.js";
import { supportLifecycle } from "./support/account-support-lifecycle.js";
import { settlementWorld } from "./support/settlement-http.js";

const SENSITIVE = /password|hash|token|secret|credential|authorization|email/i;
const observed = new Set<string>();

async function personal(app: Pick<TestApp, "api">, method: string, path: string, payload?: unknown, headers = {}) {
    const response = await app.api(path, {
        method,
        headers: { "content-type": "application/json", ...headers },
        body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const text = await response.text();
    return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
}

async function audited(app: EntitiesApp, label: string, action: () => Promise<unknown>) {
    const before = (await allEntries(app.repos.auditLogRepository)).at(-1)?.sequence ?? 0;
    await action();
    await assertReconciled(app.repos, label);
    const fresh = (await allEntries(app.repos.auditLogRepository)).filter((stored) => stored.sequence > before);
    for (const stored of fresh) observed.add(stored.entry.action);
    return fresh.map((stored) => stored.entry);
}

const actions = (entries: { action: string }[]): string[] => entries.map((entry) => entry.action);

async function house(app: EntitiesApp) {
    const world = await settlementWorld(app, 0);
    const categoryId = await app.firstCategoryId();
    const expenseBody = (amountInCents = 300) => ({
        groupId: world.group.id,
        categoryId,
        description: "Compra",
        amountInCents,
        split: [
            { userId: world.carla.user.id, amountInCents: amountInCents - 100 },
            { userId: world.beto.user.id, amountInCents: 100 },
        ],
    });
    return { ...world, categoryId, expenseBody };
}

void test("R4/R6: la app real, sin eventSinks, escribe una entrada por cada gasto con actor, IP, instante, hogar y estados", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        let id = "";
        const [created] = await audited(app, "expense.created", async () => {
            const reply = await app.call("POST", "/api/v1/gastos", h.carla, h.expenseBody());
            assert.equal(reply.status, 201);
            id = String(reply.body.id);
        });
        const [event] = (await allEvents(app.repos.eventRepository)).slice(-1).map((stored) => stored.event);
        assert.equal(created.action, "expense.created");
        assert.equal(created.entity, "expense");
        assert.equal(created.entityId, id);
        assert.equal(created.groupId, h.group.id);
        assert.equal(created.actorId, h.carla.user.id);
        assert.equal(created.ipAddress, "127.0.0.1");
        assert.equal(created.eventId, event.id);
        assert.equal(created.occurredAt.getTime(), event.occurredAt.getTime());
        assert.equal(created.before, null);
        assert.equal(created.after?.id, id);
        assert.equal(created.after.amountInCents, 300);

        const updated = await audited(app, "expense.updated", async () => {
            const reply = await app.call("PATCH", `/api/v1/gastos/${id}`, h.ana, { description: "Renombrada" });
            assert.equal(reply.status, 200);
        });
        assert.deepEqual(actions(updated), ["expense.updated"]);
        assert.equal(updated[0].actorId, h.ana.user.id);
        assert.equal(updated[0].before?.description, "Compra");
        assert.equal(updated[0].after?.description, "Renombrada");

        const deleted = await audited(app, "expense.deleted", async () => {
            assert.equal((await app.call("DELETE", `/api/v1/gastos/${id}`, h.carla)).status, 204);
        });
        assert.deepEqual(actions(deleted), ["expense.deleted"]);
        assert.equal(deleted[0].after, null);
        assert.equal(deleted[0].before?.id, id);
    });
});

void test("R6: POST /gastos/repartir deja una sola entrada", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const entries = await audited(app, "repartir", async () => {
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
        assert.deepEqual(actions(entries), ["expense.created"]);
        assert.equal(entries[0].groupId, h.group.id);
    });
});

void test("R6: participaciones created, updated y deleted con el hogar del gasto y sus estados", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const expense = await app.seedExpense({
            group: h.group,
            paidBy: h.carla.user,
            amountInCents: 300,
            split: [[h.carla.user, 100]],
        });
        let id = "";
        const created = await audited(app, "participation.created", async () => {
            const reply = await app.call("POST", "/api/v1/participaciongastos", h.carla, {
                expenseId: expense.id,
                userId: h.beto.user.id,
                amountInCents: 50,
            });
            assert.equal(reply.status, 201);
            id = String(reply.body.id);
        });
        assert.deepEqual(actions(created), ["participation.created"]);
        assert.equal(created[0].groupId, h.group.id);
        assert.equal(created[0].after?.amountInCents, 50);
        const updated = await audited(app, "participation.updated", async () => {
            assert.equal(
                (await app.call("PATCH", `/api/v1/participaciongastos/${id}`, h.carla, { amountInCents: 80 })).status,
                200,
            );
        });
        assert.equal(updated[0].before?.amountInCents, 50);
        assert.equal(updated[0].after?.amountInCents, 80);
        const deleted = await audited(app, "participation.deleted", async () => {
            assert.equal((await app.call("DELETE", `/api/v1/participaciongastos/${id}`, h.carla)).status, 204);
        });
        assert.deepEqual(actions(deleted), ["participation.deleted"]);
        assert.equal(deleted[0].after, null);
    });
});

void test("R6: liquidaciones created, updated, deleted, status_changed y settled", async () => {
    await withEntities(async (app) => {
        const h = await settlementWorld(app, 100);
        let id = "";
        const created = await audited(app, "settlement.created", async () => {
            id = await h.create(40);
        });
        assert.deepEqual(actions(created), ["settlement.created"]);
        assert.equal(created[0].groupId, h.group.id);
        assert.equal(created[0].after?.amountInCents, 40);

        const updated = await audited(app, "settlement.updated", async () => {
            assert.equal(
                (await app.call("PATCH", `/api/v1/liquidaciones/${id}`, h.ana, { notes: "efectivo" })).status,
                200,
            );
        });
        assert.equal(updated[0].before?.notes, null);
        assert.equal(updated[0].after?.notes, "efectivo");

        const changed = await audited(app, "settlement.status_changed", async () => {
            assert.equal((await h.patch(h.carla, id, SettlementStatus.NOTIFIED)).status, 200);
        });
        assert.deepEqual(actions(changed), ["settlement.status_changed"]);
        assert.equal(changed[0].before?.status, "CALCULATED_PENDING");
        assert.equal(changed[0].after?.status, "NOTIFIED");
        assert.equal(changed[0].actorId, h.carla.user.id);

        const deleted = await audited(app, "settlement.deleted", async () => {
            const other = await h.create(10);
            assert.equal((await app.call("DELETE", `/api/v1/liquidaciones/${other}`, h.ana)).status, 204);
        });
        assert.deepEqual(actions(deleted), ["settlement.created", "settlement.deleted"]);

        const settled = await audited(app, "settlement.settled", async () => {
            const reply = await app.call("POST", "/api/v1/liquidaciones/saldar", h.beto, {
                groupId: h.group.id,
                fromUserId: h.beto.user.id,
                toUserId: h.carla.user.id,
                amountInCents: 40,
            });
            assert.equal(reply.status, 201);
        });
        assert.deepEqual(actions(settled), ["settlement.settled"]);
        assert.equal(settled[0].after?.status, "VERIFIED_SETTLED");
    });
});

void test("R2/R6: user.role_changed guarda solo {id, role} y ningun correo, hash ni token", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const target = await app.actor(UserRole.MEMBER, "objetivo@example.test");
        const entries = await audited(app, "user.role_changed", async () => {
            const reply = await app.call("PATCH", `/api/v1/usuarios/${target.user.id}/rol`, admin, { role: "READER" });
            assert.equal(reply.status, 200);
        });
        assert.deepEqual(actions(entries), ["user.role_changed"]);
        const [entry] = entries;
        assert.equal(entry.entity, "user");
        assert.equal(entry.entityId, target.user.id);
        assert.equal(entry.actorId, admin.user.id);
        assert.equal(entry.groupId, null);
        assert.deepEqual(entry.before, { id: target.user.id, role: "MEMBER" });
        assert.deepEqual(entry.after, { id: target.user.id, role: "READER" });
        assert.doesNotMatch(JSON.stringify(entry.toProps()), /objetivo@example|passwordHash|not-a-real-hash/);
    });
});

void test("R15: cuentas, movimientos y cancelacion MSI por HTTP guardan la IP del socket con actor demo en evento y entrada", async () => {
    await withEntities(async (app) => {
        let accountId = "";
        const account = await audited(app, "account.created", async () => {
            const reply = await personal(app, "POST", "/cuentas", { name: "Ahorro", type: "DEBIT" });
            assert.equal(reply.status, 201);
            accountId = String(reply.body.id);
        });
        assert.equal(account[0].ipAddress, "127.0.0.1");
        assert.equal(account[0].actorId, DEMO_FIXTURE_USER_ID);
        assert.equal(account[0].groupId, null);
        assert.equal(account[0].before, null);
        assert.equal(account[0].after?.name, "Ahorro");

        const updated = await audited(app, "account.updated", async () => {
            assert.equal((await personal(app, "PUT", `/cuentas/${accountId}`, { name: "Ahorro 2" })).status, 200);
        });
        assert.equal(updated[0].before?.name, "Ahorro");
        assert.equal(updated[0].after?.name, "Ahorro 2");

        let movementId = "";
        const movement = await audited(app, "movement.created", async () => {
            const reply = await personal(app, "POST", `/cuentas/${accountId}/movimientos`, {
                type: "INCOME",
                amountInCents: 1000,
                description: "sueldo",
            });
            assert.equal(reply.status, 201);
            movementId = String(reply.body.id);
        });
        assert.deepEqual(actions(movement), ["movement.created"]);
        assert.equal(movement[0].after?.description, "sueldo");

        const movementUpdated = await audited(app, "movement.updated", async () => {
            const reply = await personal(app, "PUT", `/cuentas/${accountId}/movimientos/${movementId}`, {
                amountInCents: 1200,
                type: "INCOME",
                accountId,
                description: "sueldo+",
                date: "2026-11-20T10:00:00.000Z",
            });
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
        });
        assert.deepEqual(actions(movementUpdated), ["movement.updated"]);

        const movementDeleted = await audited(app, "movement.deleted", async () => {
            assert.equal(
                (await personal(app, "DELETE", `/cuentas/${accountId}/movimientos/${movementId}`)).status,
                204,
            );
        });
        assert.deepEqual(actions(movementDeleted), ["movement.deleted"]);

        const card = await personal(app, "POST", "/cuentas", {
            name: "Tarjeta MSI",
            type: "CREDIT",
            creditLimitInCents: 100_000,
        });
        const purchase = await seedInstallmentPurchase(app.repos, {
            accountId: String(card.body.id),
            description: "Cancelable",
            totalAmountInCents: 1200,
            totalInstallments: 12,
            monthlyPaymentInCents: 100,
        });
        const cancelled = await audited(app, "installment_purchase.cancelled", async () => {
            assert.equal((await personal(app, "POST", `/compras-plazos/${purchase.id}/cancelar`)).status, 200);
        });
        assert.deepEqual(actions(cancelled), ["installment_purchase.cancelled"]);
        assert.equal(cancelled[0].before?.active, true);
        assert.equal(cancelled[0].after?.active, false);

        const deleted = await audited(app, "account.deleted", async () => {
            const spare = await personal(app, "POST", "/cuentas", { name: "Sobrante", type: "DEBIT" });
            assert.equal((await personal(app, "DELETE", `/cuentas/${String(spare.body.id)}`)).status, 204);
        });
        assert.deepEqual(actions(deleted), ["account.created", "account.deleted"]);

        for (const stored of await allEntries(app.repos.auditLogRepository)) {
            assert.equal(stored.entry.ipAddress, "127.0.0.1", stored.entry.action);
            assert.equal(stored.entry.actorId, DEMO_FIXTURE_USER_ID, stored.entry.action);
        }
        for (const { event } of await allEvents(app.repos.eventRepository)) {
            assert.equal(event.ipAddress, "127.0.0.1", event.type);
        }
    });
});

void test("R15: un X-Forwarded-For falsificado se ignora en las rutas de cuentas y en las de gastos", async () => {
    await withEntities(async (app) => {
        assert.equal(app.app.get("trust proxy"), false);
        const forged = { "x-forwarded-for": "203.0.113.77" };
        const reply = await personal(app, "POST", "/cuentas", { name: "Falsa", type: "DEBIT" }, forged);
        assert.equal(reply.status, 201);
        const h = await house(app);
        const expense = await fetch(`${app.baseURL}/api/v1/gastos`, {
            method: "POST",
            headers: {
                authorization: `Bearer ${h.carla.token}`,
                "content-type": "application/json",
                ...forged,
            },
            body: JSON.stringify(h.expenseBody()),
        });
        assert.equal(expense.status, 201);
        const entries = await allEntries(app.repos.auditLogRepository);
        assert.equal(entries.length, 2);
        for (const stored of entries) assert.equal(stored.entry.ipAddress, "127.0.0.1");
        assert.doesNotMatch(JSON.stringify(entries), /203\.0\.113\.77/);
        await assertReconciled(app.repos);
    });
});

void test("R15: las lecturas de cuentas no escriben entradas", async () => {
    await withEntities(async (app) => {
        const account = await seedAccount(app.repos, { name: "Debito", type: AccountType.DEBIT });
        const before = (await allEntries(app.repos.auditLogRepository)).length;
        assert.equal((await personal(app, "GET", "/cuentas")).status, 200);
        assert.equal((await personal(app, "GET", `/cuentas/${account.id}`)).status, 200);
        assert.equal((await personal(app, "GET", `/cuentas/${account.id}/movimientos`)).status, 200);
        assert.equal((await allEntries(app.repos.auditLogRepository)).length, before);
    });
});

void test("R5/R6: los intentos denegados, invalidos o de lectura no dejan evento ni entrada y los conteos coinciden", async () => {
    await withEntities(async (app) => {
        const h = await house(app);
        const id = String((await app.call("POST", "/api/v1/gastos", h.carla, h.expenseBody())).body.id);
        const entries = await audited(app, "4xx", async () => {
            const bad = h.expenseBody();
            assert.equal((await app.call("POST", "/api/v1/gastos", h.ajeno, bad)).status, 403);
            assert.equal((await app.call("POST", "/api/v1/gastos", h.lector, bad)).status, 403);
            assert.equal((await app.call("POST", "/api/v1/gastos", undefined, bad)).status, 401);
            assert.equal((await app.call("POST", "/api/v1/gastos", h.carla, { groupId: "x" })).status, 400);
            assert.equal((await app.call("PATCH", `/api/v1/gastos/${id}`, h.dani, { description: "x" })).status, 403);
            assert.equal((await app.call("DELETE", `/api/v1/gastos/${randomUUID()}`, h.adminGlobal)).status, 403);
            assert.equal((await app.call("GET", `/api/v1/gastos/${id}`, h.carla)).status, 200);
            assert.equal((await app.call("GET", `/api/v1/gastos?grupo=${h.group.id}`, h.carla)).status, 200);
            assert.equal((await app.call("GET", "/api/v1/bitacora", h.adminGlobal)).status, 200);
            assert.equal((await app.call("GET", "/api/v1/eventos", h.carla)).status, 200);
            assert.equal((await personal(app, "POST", "/cuentas", { name: "" })).status, 400);
        });
        assert.deepEqual(entries, []);
    });
});

void test("R6: las operaciones MSI creadas, pagadas y adelantadas con el recorder y el sink producen una entrada cada una", async () => {
    const repos = createMemoryRepositories();
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
        sinks: [new AuditLogSink(repos.auditLogRepository)],
    });
    const account = await seedAccount(repos, { name: "Nu", type: AccountType.CREDIT, creditLimitInCents: 1_000_000 });
    const args = [repos.installmentPurchaseRepository, repos.movementRepository, repos.accountRepository] as const;
    const purchase = await new CreateInstallmentPurchase(
        repos.installmentPurchaseRepository,
        repos.unitOfWork,
        recorder,
        repos.accountRepository,
    ).execute({
        accountId: account.id,
        description: "TV",
        totalAmountInCents: 120_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 10_000,
    });
    const later = () => new Date(Date.now() + 35 * 86_400_000);
    await new ChargeNextInstallment(...args, repos.unitOfWork, recorder, later).execute({ purchaseId: purchase.id });
    await new AdvanceInstallments(...args, repos.unitOfWork, recorder).execute({ purchaseId: purchase.id, count: 3 });
    await new ChargeInstallment(...args, repos.unitOfWork, recorder).execute({
        purchaseId: purchase.id,
        installmentNumber: 2,
        now: new Date(Date.now() + 70 * 86_400_000),
    });
    assert.equal(await assertReconciled(repos), 4);
    const entries = (await allEntries(repos.auditLogRepository)).map((stored) => stored.entry);
    assert.deepEqual(actions(entries), [
        "installment_purchase.created",
        "installment_purchase.charged",
        "installment_purchase.advanced",
        "installment_purchase.charged",
    ]);
    assert.equal(entries[1].before?.paidInstallments, 0);
    assert.equal(entries[1].after?.paidInstallments, 1);
    assert.equal(entries[2].after?.advancedInstallments, 3);
    for (const entry of entries) {
        observed.add(entry.action);
        assert.equal(entry.actorId, account.userId);
    }
});

void test("R14: registrar, abonar y liquidar un prestamo escriben una entrada de auditoria por evento con actor y estados", async () => {
    await withLoanWorld(async (world, app) => {
        const entries = await audited(app, "loan", async () => {
            const id = String((await world.loan({ amountInCents: 1000 })).id);
            assert.equal((await world.pay(world.carla, id, 400)).status, 201);
            assert.equal((await world.liquidate(world.beto, id)).status, 200);
        });
        assert.deepEqual(actions(entries), ["loan.registered", "loan.payment_registered", "loan.liquidated"]);
        assert.deepEqual(
            entries.map((entry) => entry.actorId),
            [world.beto.user.id, world.carla.user.id, world.beto.user.id],
        );
        assert.equal(entries[1].before?.remainingInCents, 1000);
        assert.equal(entries[1].after?.remainingInCents, 600);
        assert.equal(entries[2].after?.status, "PAID");
        for (const entry of entries) {
            assert.equal(entry.entity, "loan");
            assert.equal(entry.groupId, world.group.id);
        }
    });
});

void test("R14: crear, aportar y registrar un rendimiento escriben una entrada de auditoria por evento con actor y estados", async () => {
    await withInvestmentWorld(async (world, app) => {
        const entries = await audited(app, "investment", async () => {
            const id = String((await world.investment()).id);
            const account = await world.account(world.beto, 1000);
            assert.equal(
                (await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 400 })).status,
                201,
            );
            assert.equal((await world.registerReturn(world.ana, id, { amountInCents: 60 })).status, 201);
        });
        assert.deepEqual(actions(entries), [
            "investment.created",
            "investment.contribution_registered",
            "investment.return_registered",
        ]);
        assert.deepEqual(
            entries.map((entry) => entry.actorId),
            [world.ana.user.id, world.beto.user.id, world.ana.user.id],
        );
        assert.equal(entries[1].before?.investedInCents, 0);
        assert.equal(entries[1].after?.investedInCents, 400);
        assert.equal(entries[2].after?.totalReturnInCents, 60);
        for (const entry of entries) {
            assert.equal(entry.entity, "investment");
            assert.equal(entry.groupId, world.group.id);
        }
    });
});

void test("R14: crear una lista, agregar un item y comprarlo escriben una entrada de auditoria por evento con actor", async () => {
    await withShoppingListWorld(async (world, app) => {
        const entries = await audited(app, "shopping_list", async () => {
            const id = String((await world.shoppingList({}, world.beto)).id);
            const item = await world.item(id, { name: "Leche" }, world.carla);
            assert.equal((await world.purchase(world.beto, id, String(item.id), { priceInCents: 800 })).status, 200);
        });
        assert.deepEqual(actions(entries), [
            "shopping_list.created",
            "shopping_list.item_added",
            "shopping_list.item_purchased",
        ]);
        assert.deepEqual(
            entries.map((entry) => entry.actorId),
            [world.beto.user.id, world.carla.user.id, world.beto.user.id],
        );
        for (const entry of entries) {
            assert.equal(entry.entity, "shopping_list");
            assert.equal(entry.groupId, world.group.id);
        }
    });
});

void test("R20: el ciclo de una deuda personal escribe una entrada de auditoria por evento, personal, sin grupo y sin el concepto", async () => {
    await withDebtWorld(async (w, app) => {
        const entries = await audited(app, "personal_debt", () => debtLifecycle(w));
        assert.deepEqual(
            actions(entries).filter((action) => action.startsWith("personal_debt.")),
            DEBT_LIFECYCLE_TYPES,
        );
        for (const entry of entries.filter((item) => item.entity === "personal_debt")) {
            assert.equal(entry.groupId, null);
            assert.equal(entry.actorId, w.ana.user.id);
            assert.deepEqual(
                keysDeep([entry.before, entry.after]).filter((key) => SENSITIVE.test(key) || key === "concept"),
                [],
            );
        }
    });
});

void test("R18: el ciclo de una deuda del hogar escribe una entrada por evento, con grupo y sin concepto, notas ni motivo", async () => {
    await withHouseholdDebtWorld(async (w, app) => {
        const entries = await audited(app, "household_debt", () => householdDebtLifecycle(w));
        assert.deepEqual(
            actions(entries).filter((action) => action.startsWith("household_debt.")),
            HOUSEHOLD_DEBT_LIFECYCLE_TYPES,
        );
        for (const entry of entries.filter((item) => item.entity === "household_debt")) {
            assert.equal(entry.groupId, w.group.id);
            assert.deepEqual(
                keysDeep([entry.before, entry.after]).filter(
                    (key) => SENSITIVE.test(key) || ["concept", "notes", "reason", "disputeReason"].includes(key),
                ),
                [],
            );
        }
    });
});

void test("R12: el ciclo de vida de un contacto escribe una entrada de auditoria por evento, personal y sin grupo", async () => {
    await withContactWorld(async (world, app) => {
        const entries = await audited(app, "contact", async () => {
            const id = String((await world.contact(world.ana, { name: "Ana", email: "ana@example.com" })).id);
            assert.equal((await world.patch(world.ana, id, { email: null })).status, 200);
            assert.equal((await world.archive(world.ana, id)).status, 200);
            assert.equal((await world.restore(world.ana, id)).status, 200);
            assert.equal((await world.remove(world.ana, id)).status, 204);
        });
        assert.deepEqual(actions(entries), [
            "contact.created",
            "contact.updated",
            "contact.archived",
            "contact.restored",
            "contact.deleted",
        ]);
        for (const entry of entries) {
            assert.equal(entry.entity, "contact");
            assert.equal(entry.groupId, null);
            assert.equal(entry.actorId, world.ana.user.id);
            assert.deepEqual(
                keysDeep([entry.before, entry.after]).filter((key) => SENSITIVE.test(key)),
                [],
            );
        }
        assert.equal(entries[0].before, null);
        assert.equal(entries[4].after, null);
    });
});

void test("R12: el ciclo de vida de un pago recurrente escribe una entrada de auditoria por evento, personal y sin grupo", async () => {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const entries = await audited(app, "recurring_payment", async () => {
            const id = String((await world.payment(world.ana, paymentBody(accountId))).id);
            assert.equal((await world.put(world.ana, id, paymentBody(accountId, { name: "Fibra" }))).status, 200);
            assert.equal((await world.remove(world.ana, id)).status, 204);
        });
        assert.deepEqual(actions(entries), [
            "recurring_payment.created",
            "recurring_payment.updated",
            "recurring_payment.deleted",
        ]);
        for (const entry of entries) {
            assert.equal(entry.entity, "recurring_payment");
            assert.equal(entry.groupId, null);
            assert.equal(entry.actorId, world.ana.user.id);
        }
        assert.equal(entries[0].before, null);
        assert.equal(entries[2].after, null);
    });
});

void test("R12: guardar preferencias escribe una entrada de auditoria personal, sin grupo y solo con valores efectivos", async () => {
    await withPreferencesWorld(async (world, app) => {
        const entries = await audited(app, "user_preferences", async () => {
            await world.set(world.ana, { currency: "USD", theme: "DARK" });
        });
        assert.deepEqual(actions(entries), ["user_preferences.updated"]);
        const [entry] = entries;
        assert.equal(entry.entity, "user_preferences");
        assert.equal(entry.entityId, world.ana.user.id);
        assert.equal(entry.groupId, null);
        assert.equal(entry.actorId, world.ana.user.id);
        assert.deepEqual(entry.after, {
            userId: world.ana.user.id,
            currency: "USD",
            theme: "DARK",
            locale: "es-MX",
            timeZone: "America/Mexico_City",
            palette: "BOSQUE",
            ...DEFAULT_REMINDER_SETTINGS,
        });
        assert.deepEqual(
            keysDeep([entry.before, entry.after]).filter((key) => SENSITIVE.test(key)),
            [],
        );
    });
});

void test("N93 R14: cambiar la fecha de asiento deja su entrada de auditoria", async () => {
    await withPostingDateWorld(async (world, app) => {
        const card = await world.cycleCard();
        const purchase = await world.purchase(card.id);
        const entries = await audited(app, "installment_purchase.rescheduled", () =>
            world.changed(String(purchase.id), "2026-12-20"),
        );
        assert.deepEqual(actions(entries), ["installment_purchase.rescheduled"]);
        assert.equal(entries[0].actorId, world.ana.user.id);
    });
});

void test("N102 R24: editar una compra deja su entrada de auditoria", async () => {
    await withPostingDateWorld(async (world, app) => {
        const card = await world.cycleCard();
        const purchase = await world.purchase(card.id);
        const path = `/api/v1/compras-plazos/${String(purchase.id)}`;
        const entries = await audited(app, "installment_purchase.updated", () =>
            app.call("PATCH", path, world.ana, { description: "Portatil" }),
        );
        assert.deepEqual(actions(entries), ["installment_purchase.updated"]);
        assert.equal(entries[0].actorId, world.ana.user.id);
    });
});

void test("N98 R24: cada paso de una solicitud de soporte deja su entrada de auditoria", async () => {
    const entries = await supportLifecycle();
    for (const entry of entries) observed.add(entry.action);
    assert.deepEqual(
        [...new Set(actions(entries))].sort(),
        Object.values(DomainEventType)
            .filter((type) => type.startsWith("user.support_"))
            .sort(),
    );
    assert.deepEqual(
        keysDeep(entries.map((entry) => [entry.before, entry.after])).filter((key) => SENSITIVE.test(key)),
        [],
    );
});

// Va al final: los tests de un archivo corren en orden y acumulan las acciones observadas.
void test("R2/R6: las acciones emitibles del catalogo quedaron auditadas y ninguna clave de ninguna entrada es sensible", () => {
    // Pagar a mano ya no escribe nada: el tipo solo queda en el historico.
    const emittable = Object.values(DomainEventType).filter(
        (type) => type !== DomainEventType.INSTALLMENT_PURCHASE_PAID,
    );
    assert.deepEqual([...observed].sort(), emittable.sort());
    assert.equal(SENSITIVE.test("passwordHash"), true);
    assert.deepEqual(
        keysDeep({ ok: { id: 1 } }).filter((key) => SENSITIVE.test(key)),
        [],
    );
});
