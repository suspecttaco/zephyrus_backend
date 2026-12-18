import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../../src/domain/entities/account.js";
import { InstallmentPurchase } from "../../src/domain/entities/installment-purchase.js";
import { addDays } from "../../src/domain/civil-date.js";
import { todayIn } from "../../src/application/business-date.js";
import { AccountType, PurchaseCycle, UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";

// Reloj de negocio por defecto de estos mundos: 11 de diciembre de 2026 a mediodia en Ciudad de Mexico.
export const DEFAULT_NOW = new Date("2026-12-11T18:00:00Z");

export const INSTALLMENT_PURCHASES = "/api/v1/compras-plazos";

// ana y beto son usuarios corrientes, lector tiene rol global lector y admin es administrador global.
export async function installmentHttpWorld(app: EntitiesApp) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lector = await app.actor(UserRole.READER);
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);

    async function card(
        owner: Actor = ana,
        creditLimitInCents = 1_000_000,
        type = AccountType.CREDIT,
        paymentDueDays?: number,
    ) {
        const account = Account.create({
            id: randomUUID(),
            userId: owner.user.id,
            name: "Tarjeta",
            type,
            creditLimitInCents: type === AccountType.CREDIT ? creditLimitInCents : undefined,
            cutOffDay: type === AccountType.CREDIT ? 15 : undefined,
            paymentDueDays: type === AccountType.CREDIT ? paymentDueDays : undefined,
        });
        await app.repos.accountRepository.save(account);
        return account;
    }

    // Directo al repositorio: no pasa por el alta ni emite eventos, pero reserva el crédito como el alta.
    async function seedPurchase(
        accountId: string,
        totalInstallments = 6,
        monthlyPaymentInCents = 1_000,
        at: Date = DEFAULT_NOW,
    ) {
        const card = await app.repos.accountRepository.findById(accountId);
        // Comprada «ayer» respecto del reloj de la app: el primer cargo cae en el corte en curso.
        const today = addDays(todayIn(at, DEFAULT_TIME_ZONE), -1);
        const seeded = InstallmentPurchase.create({
            id: randomUUID(),
            accountId,
            description: "Laptop",
            totalAmountInCents: totalInstallments * monthlyPaymentInCents,
            totalInstallments,
            monthlyPaymentInCents,
            schedule: {
                chargeDay: card?.cutOffDay ?? today.day,
                today,
                cycle: card?.cutOffDayPurchaseCycle ?? PurchaseCycle.NEXT,
            },
        });
        if (card?.type === AccountType.CREDIT) {
            card.reserveCredit(seeded.remainingDebt);
            await app.repos.accountRepository.save(card);
        }
        await app.repos.installmentPurchaseRepository.save(seeded);
        return seeded;
    }

    const purchaseBody = (accountId: string, overrides: Body = {}): Body => ({
        accountId,
        description: "Laptop",
        totalAmountInCents: 6_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 1_000,
        ...overrides,
    });
    const create = (who: Actor | undefined, accountId: string, overrides: Body = {}): Promise<Reply> =>
        app.call("POST", INSTALLMENT_PURCHASES, who, purchaseBody(accountId, overrides));
    const purchase = async (accountId: string, overrides: Body = {}, who: Actor = ana): Promise<Body> => {
        const reply = await create(who, accountId, overrides);
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return reply.body;
    };
    const get = (who: Actor | undefined, id: string) => app.call("GET", `${INSTALLMENT_PURCHASES}/${id}`, who);
    const list = (who: Actor | undefined, accountId: string, query = "") =>
        app.call("GET", `${INSTALLMENT_PURCHASES}?cuenta=${accountId}${query === "" ? "" : `&${query}`}`, who);
    const pay = (who: Actor | undefined, id: string, body?: unknown) =>
        app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/pagar`, who, body);
    const advance = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/adelantar`, who, body);
    const cancel = (who: Actor | undefined, id: string, body?: unknown) =>
        app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/cancelar`, who, body);
    const account = (who: Actor, id: string) => app.call("GET", `/api/v1/accounts/${id}`, who);
    // Devuelve solo la primera página (hasta 100 filas).
    const movements = async (who: Actor, id: string): Promise<Body[]> => {
        const reply = await app.call("GET", `/api/v1/accounts/${id}/movements?limit=100`, who);
        assert.equal(reply.status, 200);
        return (reply.body as unknown as { data: Body[] }).data;
    };

    return {
        app,
        ana,
        beto,
        lector,
        admin,
        card,
        seedPurchase,
        purchaseBody,
        create,
        purchase,
        get,
        list,
        pay,
        advance,
        cancel,
        account,
        movements,
    };
}

export type InstallmentHttpWorld = Awaited<ReturnType<typeof installmentHttpWorld>>;

export async function withInstallmentWorld(
    run: (world: InstallmentHttpWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const withClock = typeof overrides === "function" ? overrides : { now: () => DEFAULT_NOW, ...overrides };
    const app = await startEntitiesApp(withClock);
    try {
        await run(await installmentHttpWorld(app), app);
    } finally {
        await app.close();
    }
}
