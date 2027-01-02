import { accountFlow } from "./support/account-flow.js";
import { RIG_PASSWORD } from "./support/account-rig.js";
import { withGoogleRig } from "./support/google-support.js";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { DomainEventType } from "../src/domain/domain-event-types.js";
import { GroupRole, SettlementStatus, UserRole } from "../src/domain/enums.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedAccount, seedInstallmentPurchase } from "./helpers.js";
import { AccountType, MovementCategory, MovementType } from "../src/domain/enums.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { openParityApi, runEntitiesScenario } from "./contracts/entities-http-parity.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { runReportsScenario } from "./contracts/reports-http-parity.js";
import { metricsFlow } from "./support/metrics-flow.js";
import { withAuthedApp } from "./support/authed-app.js";
import { withEntities } from "./support/entities-support.js";
import { INVESTMENTS, withInvestmentWorld } from "./support/investment-http.js";
import { LOANS, withLoanWorld } from "./support/loan-http.js";
import { seedCard, seedDebit } from "./support/card-payment-support.js";
import { INSTALLMENT_PURCHASES, withInstallmentWorld } from "./support/installment-http.js";
import { CONTACTS, withContactWorld } from "./support/contact-http.js";
import { withFeedbackWorld } from "./support/feedback-support.js";
import { withReleaseNoteWorld } from "./support/release-note-support.js";
import { RECURRING, paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";
import {
    CURRENCIES,
    LOCALES,
    TIME_ZONES,
    preferencesPath,
    withPreferencesWorld,
} from "./support/user-preferences-http.js";
import { withHouseholdDebtWorld } from "./support/household-debt-http.js";
import { withMyShareWorld } from "./support/my-share-http.js";
import { receivablePaths } from "./support/bulk-collection.js";
import { withDebtWorld } from "./support/personal-debt-http.js";
import { SHOPPING_LISTS, withShoppingListWorld } from "./support/shopping-list-http.js";
import { withNotifications } from "./support/notifications-support.js";
import { startRbacApp } from "./support/rbac-support.js";
import { allEntries, makeAuditEntry } from "./support/audit-log.js";
import { makeEvent } from "./support/domain-events.js";
import { ContractError, createContractValidator } from "./support/openapi-contract.js";
import { withProjection } from "./support/projection.js";
import { reportsHttpWorld } from "./support/reports-http.js";
import { addMovement } from "./support/report-facts.js";
import { recordResponses } from "./support/response-recorder.js";
import type { ResponseRecorder } from "./support/response-recorder.js";
import { PREFIXES, settlementWorld } from "./support/settlement-http.js";
import { summaryWorld } from "./support/summary-world.js";

const doc = buildOpenApiDocument();
const validator = createContractValidator(doc);
let recorder: ResponseRecorder;

const NO_JSON_SUCCESS = new Map<string, string>([
    ["GET /reportes/exportar/excel", "descarga binaria xlsx; se valida Content-Type"],
    ["GET /reportes/exportar/pdf", "descarga binaria pdf; se valida Content-Type"],
    ["GET /reportes/exportar/csv", "descarga csv; se valida el tipo base ignorando charset"],
    ["GET /reportes/exportar/csv", "descarga csv; se valida el tipo base ignorando charset"],
]);

async function memoryBackend() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    return { repos, dispose: () => Promise.resolve() };
}

async function identityFlow(): Promise<void> {
    const app = await startRbacApp();
    try {
        const admin = await app.addUser(UserRole.SYSTEM_ADMIN, "admin@example.com");
        const adminToken = await app.tokenOf(admin);
        await app.send("GET", "/api/v1/health");
        await app.send("GET", "/api/v1/items");
        await app.send("GET", "/api/v1/items?page=0");
        const registered = await app.send("POST", "/api/v1/auth/register", {
            body: { email: "nuevo@example.com", password: "ejemplo-1234", name: "Nuevo" },
        });
        const session = (await registered.json()) as {
            accessToken: string;
            refreshToken: string;
            user: { id: string };
        };
        await app.send("POST", "/api/v1/auth/register", { body: {} });
        await app.send("POST", "/api/v1/auth/register", {
            body: { email: "nuevo@example.com", password: "ejemplo-1234", name: "Nuevo" },
        });
        await app.send("POST", "/api/v1/auth/login", {
            body: { email: "nuevo@example.com", password: "ejemplo-1234" },
        });
        await app.send("POST", "/api/v1/auth/login", { body: { email: "x@example.com", password: "ejemplo-1234" } });
        await app.send("GET", "/api/v1/auth/me", { token: session.accessToken });
        await app.send("GET", "/api/v1/auth/me");
        const closing = (await (
            await app.send("POST", "/api/v1/auth/login", {
                body: { email: "nuevo@example.com", password: "ejemplo-1234" },
            })
        ).json()) as { accessToken: string };
        await app.send("POST", "/api/v1/auth/logout", { token: closing.accessToken });
        await app.send("POST", "/api/v1/auth/logout", { token: closing.accessToken });
        await app.send("GET", "/api/v1/auth/me", { token: closing.accessToken });
        await app.send("POST", "/api/v1/auth/logout", { token: session.accessToken, body: { jti: "x" } });
        await app.send("POST", "/api/v1/auth/logout");
        await app.send("POST", "/api/v1/auth/refresh-token", { body: { refreshToken: session.refreshToken } });
        await app.send("POST", "/api/v1/auth/refresh-token", { body: { refreshToken: session.refreshToken } });
        await app.send("POST", "/api/v1/auth/refresh-token", { body: { refreshToken: "z".repeat(43) } });
        await app.send("POST", "/api/v1/auth/refresh-token", { body: { refreshToken: "corto" } });
        await app.send("PUT", "/api/v1/auth/refresh-token");
        await app.send("POST", "/api/v1/auth/refresh-token/revoke", { body: { refreshToken: "y".repeat(43) } });
        await app.send("POST", "/api/v1/auth/refresh-token/revoke", { body: { refreshToken: 7 } });
        await app.send("PUT", "/api/v1/auth/refresh-token/revoke");
        await app.send("GET", "/api/v1/usuarios", { token: adminToken });
        await app.send("GET", "/api/v1/usuarios?page=0", { token: adminToken });
        await app.send("GET", "/api/v1/usuarios", { token: session.accessToken });
        await app.send("GET", `/api/v1/usuarios/${session.user.id}`, { token: adminToken });
        await app.send("GET", `/api/v1/usuarios/${crypto.randomUUID()}`, { token: adminToken });
        await app.send("POST", "/api/v1/usuarios", {
            token: adminToken,
            body: { email: "creado@example.com", password: "ejemplo-1234", name: "Creado" },
        });
        await app.send("PATCH", `/api/v1/usuarios/${session.user.id}`, { token: adminToken, body: { name: "Otro" } });
        await app.send("PATCH", `/api/v1/usuarios/${session.user.id}/rol`, {
            token: adminToken,
            body: { role: UserRole.READER },
        });
        await app.send("PATCH", `/api/v1/usuarios/${session.user.id}/rol`, { token: adminToken, body: { role: "x" } });
        await app.send("PUT", "/api/v1/health");
        await app.send("PUT", "/api/v1/auth/login");
        await app.send("POST", "/api/v1/health");
        await app.send("PUT", "/api/v1/items");
        await app.send("POST", "/api/v1/usuarios", { token: adminToken, rawBody: "{no-json" });
        await accountFlow((method, path, token, body) => app.send(method, path, { token, body }), app.repos);
    } finally {
        await app.close();
    }
}

async function settlementFlow(): Promise<void> {
    await withNotifications(async (app) => {
        const house = await settlementWorld(app);
        for (const prefix of PREFIXES) {
            const id = await house.create(40, prefix);
            await app.settle();
            await house.get(id, prefix);
            await house.history(id, house.ana, prefix);
            await house.patch(house.carla, id, SettlementStatus.NOTIFIED, undefined, prefix);
            await house.patch(house.beto, id, SettlementStatus.PAID_UNDER_REVIEW, undefined, prefix);
            await house.patch(house.carla, id, SettlementStatus.VERIFIED_SETTLED, undefined, prefix);
            await app.settle();
            const other = await house.create(10, prefix);
            await house.patch(house.carla, other, SettlementStatus.NOTIFIED, undefined, prefix);
            await house.patch(house.beto, other, SettlementStatus.PAID_UNDER_REVIEW, undefined, prefix);
            await house.patch(house.carla, other, SettlementStatus.CALCULATED_PENDING, undefined, prefix);
            await house.patch(house.carla, other, SettlementStatus.CANCELLED, undefined, prefix);
        }
        await app.settle();
        const listed = await app.call("GET", "/api/v1/notificaciones", house.beto);
        await app.call("GET", "/api/v1/notificaciones?page=0", house.beto);
        await app.call("GET", "/api/v1/notificaciones/no-leidas", house.beto);
        await app.call("GET", "/api/v1/notificaciones");
        const first = (listed.body.data as { id: string }[])[0];
        await app.call("GET", `/api/v1/notificaciones/${first.id}`, house.beto);
        await app.call("GET", `/api/v1/notificaciones/${crypto.randomUUID()}`, house.beto);
        await app.call("PATCH", `/api/v1/notificaciones/${first.id}/leida`, house.beto);
        await app.call("PATCH", "/api/v1/notificaciones/leidas", house.carla);
        await app.call("PATCH", "/api/v1/notificaciones/leidas", house.beto);
    });
}

async function eventsAndAuditFlow(): Promise<void> {
    await withEntities(async (app) => {
        const who = await app.actor(UserRole.SYSTEM_ADMIN);
        const reader = await app.actor(UserRole.READER);
        await app.repos.eventRepository.append(makeEvent({ type: DomainEventType.EXPENSE_CREATED }));
        await app.repos.auditLogRepository.append(makeAuditEntry());
        assert.ok((await allEntries(app.repos.auditLogRepository)).length > 0);
        for (const path of ["/api/v1/eventos", "/api/v1/bitacora"]) {
            await app.call("GET", path, who);
            await app.call("GET", `${path}?page=0`, who);
            await app.call("GET", path, reader);
            await app.call("GET", path);
        }
    });
}

async function summaryFlow(): Promise<void> {
    await withProjection(async (app, runner) => {
        const world = await summaryWorld(app);
        await world.spend(world.carla, 1000);
        await runner.idle();
        const path = `/api/v1/grupos/${world.group.id}/resumen`;
        await app.call("GET", path, world.ana);
        await app.call("GET", `${path}?x=1`, world.ana);
        await app.call("GET", path, world.ajeno);
        await app.call("GET", path);
        const ledger = `/api/v1/grupos/${world.group.id}/libreta`;
        await app.call("GET", ledger, world.ana);
        await app.call("GET", `${ledger}?limit=0`, world.ana);
        await app.call("GET", ledger, world.ajeno);
        await app.call("GET", ledger);
        await app.call("POST", ledger, world.ana, {});
        await app.call("GET", "/api/v1/limites", world.ana);
        const limits = `/api/v1/grupos/${world.group.id}/limites`;
        await app.call("GET", limits, world.ana);
        await app.call("GET", limits, world.ajeno);
    });
}

async function exportsFlow(): Promise<void> {
    await withEntities(async (app) => {
        const world = await reportsHttpWorld(app);
        await world.spend({ amountInCents: 3000, shares: [[world.beto, 1000]] });
        await world.budget({ limitAmountInCents: 2000 });
        for (const format of ["excel", "pdf", "csv"] as const) {
            await world.download(format, world.ana);
            await world.download(format, world.lector);
            await world.download(format, world.ajeno);
            await world.download(format);
            await world.download(format, world.ana, "mes=2026-13");
        }
        for (const report of ["balance", "distribucion-gastos?mes=2026-11"]) {
            const path = `/api/v1/reportes/personal/${report}`;
            await app.call("GET", path, world.ana);
            await app.call("GET", path, world.lector);
            await app.call("GET", path);
            await app.call("POST", path, world.ana, {});
        }
        await app.call("GET", "/api/v1/reportes/personal/distribucion-gastos?mes=2026-13", world.ana);
        const monthly = "/api/v1/reportes/mensual";
        const debit = await world.account(world.ana, { name: "Nomina", balanceInCents: 5_000 });
        const card = await world.account(world.ana, { name: "Visa", type: AccountType.CREDIT, balanceInCents: 700 });
        await addMovement(app.repos, debit.id, { type: MovementType.INCOME, amountInCents: 900 });
        await addMovement(app.repos, debit.id, { amountInCents: 300, category: MovementCategory.GROCERIES });
        await addMovement(app.repos, card.id, { amountInCents: 700 });
        await addMovement(app.repos, debit.id, { type: MovementType.TRANSFER, amountInCents: 200, to: card.id });
        const thisMonth = "2026-11";
        await app.call("GET", `${monthly}?mes=${thisMonth}`, world.ana);
        await app.call("GET", `${monthly}?mes=${thisMonth}&grupo=${world.group.id}`, world.ana);
        await app.call("GET", monthly, world.ajeno);
        await app.call("GET", `${monthly}?grupo=${world.group.id}`, world.ajeno);
        await app.call("GET", `${monthly}?grupo=${crypto.randomUUID()}`, world.adminGlobal);
        await app.call("GET", `${monthly}?mes=2026-13`, world.ana);
        await app.call("GET", monthly);
        await app.call("POST", monthly, world.ana, {});
    });
}

async function aliasesFlow(): Promise<void> {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        const member = await app.actor();
        const group = await app.seedGroup(admin.user, [[member.user, GroupRole.MEMBER]]);
        await app.call("GET", `/api/v1/categoriagastos/${await app.firstCategoryId()}`, member);
        const categories = `/api/v1/grupos/${group.id}/categorias`;
        const added = await app.call("POST", categories, admin, { name: "Mascotas" });
        const one = `${categories}/${String(added.body.id)}`;
        await app.call("GET", categories, member);
        await app.call("POST", categories, admin, { name: "mascotas" });
        await app.call("PATCH", one, admin, { name: "Animales" });
        await app.call("DELETE", `${categories}/${await app.firstCategoryId()}`, admin);
        await app.call("POST", `${categories}/${await app.firstCategoryId()}/restaurar`, admin);
        await app.call("DELETE", one, admin);
        const own = "/api/v1/categorias";
        const personal = await app.call("POST", own, member, { name: "Gimnasio" });
        const item = `${own}/${String(personal.body.id)}`;
        await app.call("GET", own, member);
        await app.call("POST", own, member, { name: "renta" });
        await app.call("PATCH", item, member, { name: "Deporte" });
        await app.call("DELETE", `${own}/RENT`, member);
        await app.call("POST", `${own}/RENT/restaurar`, member);
        await app.call("DELETE", item, member);
        const household = await app.seedGroup(admin.user, [[member.user, GroupRole.MEMBER]]);
        const categoryId = await app.firstCategoryId();
        const split = [{ userId: admin.user.id, amountInCents: 900 }];
        const expenseBody = { groupId: household.id, categoryId, description: "Compra", amountInCents: 900, split };
        const spent = await app.call("POST", "/api/v1/gastos", admin, expenseBody);
        const expenseId = String(spent.body.id);
        await app.call("GET", `/api/v1/gastos?grupo=${household.id}`, member);
        await app.call("GET", `/api/v1/gastos/${expenseId}`, member);
        await app.call("PATCH", `/api/v1/gastos/${expenseId}`, admin, { description: "Compra editada" });
        await app.call("POST", "/api/v1/gastos/repartir", admin, {
            groupId: household.id,
            categoryId,
            description: "Reparto",
            amountInCents: 900,
            splitType: "equal",
            participants: [{ userId: admin.user.id }, { userId: member.user.id }],
        });
        await app.call("DELETE", `/api/v1/gastos/${expenseId}`, admin);
        await app.call("PATCH", `/api/v1/grupohogares/${group.id}/miembros/${member.user.id}`, admin, {
            role: GroupRole.GROUP_ADMIN,
        });
        await app.call("DELETE", `/api/v1/grupohogares/${group.id}`, admin);
    });
}

async function personalFinanceFlow(): Promise<void> {
    await withAuthedApp(async (app) => {
        const created = await app.api("/cuentas", { method: "POST", body: { name: "Cartera", type: "CASH" } });
        const account = (await created.json()) as { id: string };
        const target = (await (
            await app.api("/cuentas", { method: "POST", body: { name: "Ahorro", type: "DEBIT" } })
        ).json()) as { id: string };
        await app.api("/cuentas");
        await app.api(`/cuentas/${account.id}`);
        await app.api(`/cuentas/${account.id}`, { method: "PUT", body: { name: "Cartera chica" } });
        const movement = (await (
            await app.api(`/cuentas/${account.id}/movimientos`, {
                method: "POST",
                body: { type: "INCOME", amountInCents: 5000, description: "Nomina", category: "OTHER" },
            })
        ).json()) as { id: string };
        await app.api(`/cuentas/${account.id}/movimientos`, {
            method: "POST",
            body: { type: "TRANSFER", amountInCents: 1000, description: "Ahorro", destinationAccountId: target.id },
        });
        await app.api(`/cuentas/${account.id}/movimientos`);
        await app.api(`/cuentas/${account.id}/movimientos/${movement.id}`);
        const spare = (await (
            await app.api("/cuentas", { method: "POST", body: { name: "Aparte", type: "CASH" } })
        ).json()) as { id: string };
        const extra = (await (
            await app.api(`/cuentas/${spare.id}/movimientos`, {
                method: "POST",
                body: { type: "INCOME", amountInCents: 700, description: "Regalo" },
            })
        ).json()) as { id: string };
        await app.api(`/cuentas/${spare.id}/movimientos/${extra.id}`, {
            method: "PUT",
            body: {
                type: "INCOME",
                amountInCents: 900,
                accountId: spare.id,
                description: "Regalo corregido",
                date: "2026-11-05T10:00:00.000Z",
            },
        });
        await app.api(`/cuentas/${spare.id}/movimientos/${extra.id}`, { method: "DELETE" });
        const card = await seedAccount(app.repos, {
            userId: app.user.id,
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 100_000,
            cutOffDay: 10,
        });
        const purchase = await seedInstallmentPurchase(app.repos, {
            accountId: card.id,
            description: "Laptop",
            totalAmountInCents: 12_000,
            totalInstallments: 12,
            monthlyPaymentInCents: 1_000,
        });
        await app.api(`/compras-plazos/${purchase.id}/cancelar`, { method: "POST", body: {} });
        const empty = (await (
            await app.api("/cuentas", { method: "POST", body: { name: "Vacia", type: "CASH" } })
        ).json()) as { id: string };
        await app.api(`/cuentas/${empty.id}`, { method: "DELETE" });
    });
}

async function loansFlow(): Promise<void> {
    await withLoanWorld(async (world, app) => {
        const id = String((await world.loan({ amountInCents: 1000 })).id);
        await world.list(world.ana);
        await app.call("GET", `${LOANS}?grupo=${world.group.id}&page=0`, world.ana);
        await world.list(world.ajeno);
        await world.get(world.beto, id);
        await world.get(world.ajeno, id);
        await world.pay(world.carla, id, 300);
        await world.pay(world.carla, id, 5000);
        await world.pay(world.carla, id, 0);
        await world.payments(world.beto, id);
        await app.call("GET", `${LOANS}/${id}/abonos?page=0`, world.beto);
        await world.create(world.beto, { borrowerId: world.beto.user.id });
        await world.create(world.beto, {});
        await world.liquidate(world.beto, id);
        await world.liquidate(world.beto, id);
        await world.liquidate(world.carla, id);
        await world.liquidate(world.admin, crypto.randomUUID());
        await app.call("GET", `${LOANS}/${crypto.randomUUID()}/abonos`, world.admin);
        await app.call("GET", `${LOANS}/${id}`);
    });
}

async function installmentPurchasesFlow(): Promise<void> {
    await withInstallmentWorld(async (world, app) => {
        const card = await world.card();
        const id = String((await world.purchase(card.id)).id);
        await world.list(world.ana, card.id);
        await app.call("GET", `${INSTALLMENT_PURCHASES}?cuenta=${card.id}&page=0`, world.ana);
        await world.list(world.beto, card.id);
        await world.listAll(world.ana);
        await world.summary(world.ana);
        await world.summary(world.ana, "zzExtra=1");
        await world.summary(undefined);
        await world.get(world.ana, id);
        await world.get(world.beto, id);
        await world.create(world.ana, card.id, { totalInstallments: 0 });
        await world.create(world.beto, card.id);
        await world.create(world.lector, card.id);
        await app.call("POST", `${INSTALLMENT_PURCHASES}/simular`, world.ana, world.purchaseBody(card.id));
        await app.call("PUT", `${INSTALLMENT_PURCHASES}/${id}/fecha-asiento`, world.ana, { postedDate: null });
        await app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/fecha-asiento/simular`, world.ana, { postedDate: null });
        const change = { description: "Portatil", category: "RENT" };
        await app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/simular`, world.ana, change);
        await app.call("PATCH", `${INSTALLMENT_PURCHASES}/${id}`, world.ana, change);
        await world.advance(world.ana, id, { count: 2 });
        await world.advance(world.ana, id, { count: 99 });
        await world.advance(world.ana, id, { count: 0 });
        await world.advance(world.beto, id, { count: 1 });
        await world.cancel(world.ana, id, {});
        await world.cancel(world.ana, id, {});
        await world.cancel(world.beto, id, {});
        await world.cancel(world.lector, id, {});
        await app.call("GET", `${INSTALLMENT_PURCHASES}/${id}`);
        const summary = `/api/v1/cuentas/${card.id}/resumen`;
        await app.call("GET", summary, world.ana);
        await app.call("GET", summary, world.beto);
        await app.call("GET", `${summary}?x=1`, world.ana);
        await app.call("GET", summary);
        await app.call("POST", summary, world.ana, {});
        const everything = "/api/v1/movimientos";
        await app.call("GET", everything, world.ana);
        await app.call("GET", `${everything}?accountIds=${crypto.randomUUID()}`, world.ana);
        await app.call("GET", `${everything}?limit=0`, world.ana);
        await app.call("GET", everything);
        const cycle = `/api/v1/cuentas/${card.id}/ciclos`;
        await app.call("GET", cycle, world.ana);
        await app.call("GET", `${cycle}?cutOffDate=2026-01-02`, world.ana);
        await app.call("GET", `/api/v1/cuentas/${crypto.randomUUID()}/ciclos`, world.ana);
        await app.call(
            "GET",
            `/api/v1/cuentas/${(await seedDebit(app.repos, world.ana.user.id)).id}/ciclos`,
            world.ana,
        );
        await app.call("GET", cycle);
        await app.call("POST", cycle, world.ana, {});
        const debt = await seedCard(app.repos, world.ana.user.id, { debtInCents: 50_000 });
        const source = await seedDebit(app.repos, world.ana.user.id, 100_000);
        const payments = `/api/v1/cuentas/${debt.id}/pagos`;
        await app.call("POST", payments, world.ana, { sourceAccountId: source.id, amountInCents: 20_000 });
        await app.call("POST", payments, world.ana, { sourceAccountId: source.id, amountInCents: 30_001 });
        await app.call("POST", payments, world.beto, { sourceAccountId: source.id, amountInCents: 1 });
        await app.call("POST", payments, world.ana, { sourceAccountId: source.id });
        await app.call("POST", payments, world.lector, { sourceAccountId: source.id, amountInCents: 1 });
        await app.call("POST", payments, undefined, { sourceAccountId: source.id, amountInCents: 1 });
        await app.call("GET", payments, world.ana);
        await app.call("GET", `${payments}?page=0`, world.ana);
        await app.call("GET", payments, world.beto);
        await app.call("GET", `/api/v1/cuentas/${source.id}/pagos`, world.ana);
        await app.call("GET", payments);
        await app.call("DELETE", payments, world.ana);
        const cutoffs = "/api/v1/cuentas/cortes";
        await app.call("GET", cutoffs, world.ana);
        await app.call("GET", `${cutoffs}?dias=7`, world.ana);
        await app.call("GET", `${cutoffs}?dias=-1`, world.ana);
        await app.call("GET", cutoffs);
        await app.call("POST", cutoffs, world.ana, {});
        const dashboard = "/api/v1/tablero";
        await app.call("GET", dashboard, world.ana);
        await app.call("GET", `${dashboard}?recentLimit=0`, world.ana);
        await app.call("GET", dashboard);
        await app.call("POST", dashboard, world.ana, {});
    });
}

async function shoppingListsFlow(): Promise<void> {
    await withShoppingListWorld(async (world, app) => {
        const id = String((await world.shoppingList()).id);
        const item = String((await world.item(id, { name: "Leche", quantity: 2, estimatedPriceInCents: 900 })).id);
        await world.list(world.ana);
        await app.call("GET", `${SHOPPING_LISTS}?grupo=${world.group.id}&page=0`, world.ana);
        await world.list(world.ajeno);
        await world.get(world.beto, id);
        await world.get(world.ajeno, id);
        await world.create(world.ana, {});
        await world.create(world.lector);
        await world.addItem(world.beto, id, { name: "Pan" });
        await world.addItem(world.beto, id, { name: "" });
        await world.addItem(world.lector, id, { name: "Pan" });
        await world.items(world.beto, id);
        await app.call("GET", `${SHOPPING_LISTS}/${id}/items?page=0`, world.beto);
        await world.purchase(world.beto, id, item, { priceInCents: 1800 });
        await world.purchase(world.beto, id, item, { priceInCents: 1800 });
        await world.purchase(world.beto, id, item, { priceInCents: 0 });
        await world.purchase(world.beto, id, crypto.randomUUID(), { priceInCents: 1 });
        await world.purchase(world.lector, id, item, { priceInCents: 1 });
        await app.call("GET", `${SHOPPING_LISTS}/${crypto.randomUUID()}/items`, world.admin);
        await app.call("GET", `${SHOPPING_LISTS}/${id}`);
    });
}

async function personalDebtsFlow(): Promise<void> {
    await withDebtWorld(async (w) => {
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const contact = await w.contact(w.ana);
        const debt = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "p",
                amountInCents: 300,
                source: { type: "CASH_LOAN", accountId: cash },
            }),
        );
        const id = String(debt.id);
        await w.create(w.ana, {});
        await w.list(w.ana, "estado=ACTIVE&sortBy=amountInCents&order=asc");
        await w.summary(w.ana);
        await w.get(w.ana, id);
        await w.get(w.beto, id);
        await w.collect(w.ana, id, { amountInCents: 100 });
        await w.collections(w.ana, id);
        await w.collect(w.ana, id, { amountInCents: 9_999 });
        await w.call("PATCH", `/api/v1/deudas-personales/${id}/vencimiento`, w.ana, { dueDate: null });
        await w.cancel(w.ana, id);
        const other = await w.ok(
            w.create(w.ana, {
                contactId: contact,
                concept: "q",
                amountInCents: 50,
                source: { type: "NEW_EXPENSE", accountId: cash, spentInCents: 50, description: "g" },
            }),
        );
        await w.cancel(w.ana, String(other.id));

        const pending = await w.contact(w.ana, "Pendiente");
        await w.ok(
            w.create(w.ana, {
                contactId: pending,
                concept: "r",
                amountInCents: 20,
                source: { type: "CASH_LOAN", accountId: cash },
            }),
        );
        const { view, collect } = receivablePaths(pending);
        const { snapshot } = await w.ok(w.call("GET", view, w.ana), 200);
        await w.ok(w.call("POST", collect, w.ana, { accountId: cash, amountInCents: 20, snapshot }));
    });
}

async function householdDebtsFlow(): Promise<void> {
    await withHouseholdDebtWorld(async (w) => {
        const debt = await w.debt();
        const id = String(debt.id);
        await w.create(w.beto, {});
        await w.create(w.beto, w.newExpenseBody(), { "Idempotency-Key": "contrato-clave-1" });
        await w.create(w.beto, w.newExpenseBody(), { "Idempotency-Key": "contrato-clave-1" });
        await w.list(w.beto, "estado=ACTIVE&sortBy=amountInCents&order=asc");
        await w.summary(w.beto);
        await w.get(w.beto, id);
        await w.get(w.dora, id);
        await w.collect(w.beto, id, 100, { "Idempotency-Key": "contrato-cobro-1" });
        await w.collect(w.beto, id, 100, { "Idempotency-Key": "contrato-cobro-1" });
        await w.collect(w.beto, id, 99_999);
        await w.collections(w.beto, id);
        await w.dispute(w.carla, id);
        await w.withdraw(w.carla, id);
        await w.app.call("PATCH", `/api/v1/deudas-hogar/${id}/vencimiento`, w.beto, { dueDate: null });
        await w.dispute(w.carla, id);
        await w.resolve(w.beto, id, "KEEP");
        await w.cancel(w.carla, id);
        const other = await w.debt();
        await w.cancel(w.beto, String(other.id));
        const third = await w.debt();
        await w.dispute(w.carla, String(third.id));
        await w.resolve(w.beto, String(third.id), "CANCEL");
    });
}

async function myShareFlow(): Promise<void> {
    await withMyShareWorld(async (w, app) => {
        await w.designScenario();
        await w.summary(w.ana);
        await w.summary(w.dora);
        await w.detail(w.ana);
        await w.detail(w.ana, `origin=SHOPPING_LIST&direction=i_owe&counterpartyId=${w.beto.user.id}&page=1&limit=5`);
        await w.detail(w.ana, "origin=NOPE");
        await app.call("GET", `${w.path()}?x=1`, w.ana);
        await w.summary(undefined);
        await w.detail(undefined);
        await w.summary(w.ajeno);
        await w.detail(w.admin);
        await app.call("POST", w.path(), w.ana, {});
        await app.call("DELETE", w.path("/detalle"), w.ana);
        await app.call("DELETE", `/api/v1/grupohogares/${w.group.id}`, w.ana);
        await w.summary(w.beto);
        await w.detail(w.beto);
    });
}

async function contactsFlow(): Promise<void> {
    await withContactWorld(async (world, app) => {
        const id = String((await world.contact(world.ana, { name: "Ana", email: "ana@example.com" })).id);
        await world.contact(world.ana, { name: "Otra" });
        await world.create(world.ana, { name: "Ana" });
        await world.create(world.ana, {});
        await world.list(world.ana, "buscar=ana&sortBy=createdAt&order=desc");
        await world.list(world.ana, "page=0");
        await world.get(world.ana, id);
        await world.get(world.beto, id);
        await world.patch(world.ana, id, { name: "Ana M" });
        await world.patch(world.ana, id, {});
        await world.archive(world.ana, id);
        await world.archive(world.ana, id);
        await world.patch(world.ana, id, { name: "Otra vez" });
        await world.list(world.ana, "estado=ARCHIVED");
        await world.restore(world.ana, id);
        await world.restore(world.ana, id);
        await world.remove(world.ana, id);
        await world.remove(world.ana, id);
        await app.call("GET", CONTACTS);
        await app.call("GET", `${CONTACTS}/not-a-uuid`, world.ana);
    });
}

async function feedbackFlow(): Promise<void> {
    await withFeedbackWorld(async ({ ana, admin, send, list, mark }) => {
        const body = { type: "IDEA", message: "Un modo oscuro estaría bien" };
        const id = String((await send(ana, body)).body.id);
        await list(admin);
        await mark(admin, id, { status: "READ" });
    });
}

async function releaseNotesFlow(): Promise<void> {
    await withReleaseNoteWorld(
        async ({ ana, admin, create, update, remove, managed, history, pending, seen, publish }) => {
            await publish("2027-01-05", "Con aviso");
            const draft = String((await create(admin, { date: "2027-01-06", text: "Borrador" })).body.id);
            await create(admin, { date: "2027-01-06", text: "Repetida" });
            await update(admin, draft, { announce: false });
            await managed(admin, "estado=DRAFT");
            await history(ana);
            const waiting = (await pending(ana)).body;
            await seen(ana, { through: waiting.through });
            await pending(ana);
            await remove(admin, draft);
            await remove(admin, draft);
        },
    );
}

async function recurringPaymentsFlow(): Promise<void> {
    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        const card = await world.card(world.ana);
        await world.fund(world.ana, accountId);
        const created = await world.payment(world.ana, paymentBody(accountId, { startDate: "2026-10-01" }));
        const id = String(created.id);
        const onCard = String(
            (
                await world.payment(
                    world.ana,
                    paymentBody(card, { name: "Tarjeta", startDate: "2026-10-01", processingDays: 4 }),
                )
            ).id,
        );
        await world.create(world.ana, {});
        await world.create(world.ana, paymentBody(crypto.randomUUID()));
        await world.list(world.ana, "sortBy=amountInCents&order=desc");
        await world.list(world.ana, "page=0");
        await world.get(world.ana, id);
        await world.get(world.beto, id);
        await world.put(world.ana, id, paymentBody(accountId, { name: "Fibra", startDate: "2026-10-01" }));
        await world.put(world.ana, id, {});
        await world.occurrences(world.ana, "from=2026-12-01&to=2027-01-01");
        await world.occurrences(world.ana, "from=2026-12-01");
        await world.confirm(world.ana, onCard, { occurrenceDate: "2026-12-12" });
        await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12", amountInCents: 1_000_000_000 });
        await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12" });
        await world.confirm(world.ana, id, { occurrenceDate: "2026-12-12" });
        await world.confirm(world.ana, id, {});
        await world.confirm(world.beto, id, { occurrenceDate: "2026-12-12" });
        await world.occurrences(world.ana, "from=2026-12-01&to=2027-01-01");
        await world.remove(world.ana, id);
        await world.remove(world.ana, id);
        await app.call("GET", RECURRING);
        await app.call("GET", `${RECURRING}/not-a-uuid`, world.ana);
    });
}

async function userPreferencesFlow(): Promise<void> {
    await withPreferencesWorld(async (world, app) => {
        const id = world.ana.user.id;
        await world.mine(world.ana);
        await world.patch(world.ana, id, { currency: "USD", theme: "DARK", locale: "en-US" });
        await world.patch(world.ana, id, { currency: null });
        await world.patch(world.ana, id, { palette: "ARCILLA" });
        await world.patch(world.ana, id, { palette: null });
        await world.patch(world.ana, id, { palette: "ROJO" });
        await world.patch(world.ana, id, {});
        await world.patch(world.ana, id, { currency: "JPY" });
        await world.get(world.beto, id);
        await world.patch(world.beto, id, { theme: "DARK" });
        await world.get(world.ana, "not-a-uuid");
        await world.get(world.ana, id, "?x=1");
        await app.call("GET", CURRENCIES, world.ana);
        await app.call("GET", LOCALES, world.ana);
        await app.call("GET", TIME_ZONES, world.ana);
        await app.call("GET", TIME_ZONES);
        await app.call("GET", CURRENCIES);
        await app.call("GET", preferencesPath(id));
    });
}

async function investmentsFlow(): Promise<void> {
    await withInvestmentWorld(async (world, app) => {
        const id = String((await world.investment({ expectedReturn: 4.5 })).id);
        const account = await world.account(world.beto, 1000);
        await world.list(world.ana);
        await app.call("GET", `${INVESTMENTS}?grupo=${world.group.id}&page=0`, world.ana);
        await world.list(world.ajeno);
        await world.get(world.beto, id);
        await world.get(world.ajeno, id);
        await world.create(world.ana, {});
        await world.create(world.beto);
        await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 300 });
        await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 50_000 });
        await world.contribute(world.beto, id, { accountId: crypto.randomUUID(), amountInCents: 1 });
        await world.contribute(world.beto, id, { amountInCents: 0 });
        await world.contributions(world.beto, id);
        await app.call("GET", `${INVESTMENTS}/${id}/aportes?page=0`, world.beto);
        await world.registerReturn(world.ana, id, { amountInCents: -40, description: "comision" });
        await world.registerReturn(world.ana, id, { amountInCents: 0 });
        await world.registerReturn(world.beto, id, { amountInCents: 1 });
        await world.registerReturn(world.admin, crypto.randomUUID(), { amountInCents: 1 });
        await world.returns(world.beto, id);
        await app.call("GET", `${INVESTMENTS}/${id}/rendimientos?page=0`, world.beto);
        await app.call("GET", `${INVESTMENTS}/${crypto.randomUUID()}/aportes`, world.admin);
        await app.call("GET", `${INVESTMENTS}/${id}`);
    });
}

async function googleFlow(): Promise<void> {
    await withGoogleRig(async (rig) => {
        await fetch(`${rig.app.baseURL}/api/v1/auth/providers`);
        const { token } = await rig.signUp();
        await rig.call("GET", "/auth/methods", undefined, token);
        await rig.call("POST", "/auth/google/unlink", {}, token);
        await rig.addAccount("contrato@gmail.com");
        const member = String((await rig.login("contrato@gmail.com")).body.accessToken);
        const started = await rig.startLink(member);
        await rig.finishLink(started, { sub: "s-contrato" });
        await rig.call("POST", "/auth/google/link", { currentPassword: "x" }, member);
        await rig.call("POST", "/auth/google/unlink", { currentPassword: RIG_PASSWORD }, member);
    });
}

before(async () => {
    recorder = recordResponses();
    for (const scenario of [runEntitiesScenario, runReportsScenario]) {
        const api = await openParityApi(await memoryBackend());
        try {
            await scenario(api);
        } finally {
            await api.close();
        }
    }
    await identityFlow();
    await metricsFlow();
    await settlementFlow();
    await eventsAndAuditFlow();
    await summaryFlow();
    await exportsFlow();
    await aliasesFlow();
    await personalFinanceFlow();
    await loansFlow();
    await investmentsFlow();
    await shoppingListsFlow();
    await contactsFlow();
    await feedbackFlow();
    await releaseNotesFlow();
    await recurringPaymentsFlow();
    await userPreferencesFlow();
    await personalDebtsFlow();
    await householdDebtsFlow();
    await myShareFlow();
    await installmentPurchasesFlow();
    await googleFlow();
    await supportHttpFlow();
});
after(() => {
    recorder.stop();
});

function validateAll(): { failures: string[]; successes: Set<string>; statuses: Set<string> } {
    const failures: string[] = [];
    const successes = new Set<string>();
    const statuses = new Set<string>();
    for (const response of recorder.responses) {
        try {
            const result = validator.validate(response);
            statuses.add(`${result.key} ${result.status}`);
            // Las dos rutas de Google son navegaciones: su respuesta correcta es la redirección.
            if (result.status.startsWith("2") || result.status === "303") successes.add(result.key);
        } catch (error) {
            failures.push(error instanceof ContractError ? error.message : String(error));
        }
    }
    return { failures, successes, statuses };
}

void test("R5: every recorded response matches the documented status, headers and body schema", () => {
    assert.ok(recorder.responses.length > 300, `solo ${String(recorder.responses.length)} respuestas registradas`);
    assert.deepEqual(validateAll().failures, []);
});

void test("R6: every documented operation has a validated 2xx response", () => {
    const { successes } = validateAll();
    const missing = OPENAPI_OPERATIONS.map((op) => `${op.method.toUpperCase()} ${op.path}`).filter(
        (key) => !successes.has(key),
    );
    assert.deepEqual(missing, [], `operaciones sin respuesta 2xx validada:\n${missing.join("\n")}`);
});

void test("R6: the non-JSON exception list matches the binary operations and names no unknown operation", () => {
    const known = new Set(OPENAPI_OPERATIONS.map((op) => `${op.method.toUpperCase()} ${op.path}`));
    for (const key of NO_JSON_SUCCESS.keys()) assert.ok(known.has(key), `${key} no existe`);
    const binary = OPENAPI_OPERATIONS.filter((op) => op.success.binary ?? op.success.text).map(
        (op) => `${op.method.toUpperCase()} ${op.path}`,
    );
    assert.deepEqual([...NO_JSON_SUCCESS.keys()].sort(), binary.sort());
    const exported = recorder.responses.filter((response) => response.path.includes("/reportes/exportar/"));
    assert.ok(exported.some((response) => response.status === 200 && response.body === null));
});

void test("R6: every error status the walk observed is declared and validated", () => {
    const { statuses } = validateAll();
    for (const code of ["400", "401", "403", "404", "405", "409"]) {
        assert.ok(
            [...statuses].some((entry) => entry.endsWith(` ${code}`)),
            `no se observó ningún ${code}`,
        );
    }
});
import { supportHttpFlow } from "./support/account-support-http-flow.js";
