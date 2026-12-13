import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AccountType, MovementType, UserRole } from "../../src/domain/enums.js";
import { Account } from "../../src/domain/entities/account.js";
import { Money } from "../../src/domain/value-objects/money.js";
import type { MemoryRepositories } from "../helpers.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import { myShareWorld } from "./my-share-http.js";
import type { MyShareWorld } from "./my-share-http.js";
import type { AppOverrides } from "./rbac-support.js";
import { CYCLE_NOW, seedCard, seedDebit, seedInstallments } from "./statement-cycle-world.js";

export { CYCLE_NOW as DASHBOARD_NOW };
export const TABLERO = "/api/v1/tablero";

export const DASHBOARD_KEYS = [
    "accounts",
    "generatedAt",
    "month",
    "monthMovements",
    "netInCents",
    "owed",
    "owes",
    "reconciled",
    "recentMovements",
    "today",
    "upcoming",
].sort();

export async function fund(repos: MemoryRepositories, account: Account, cents: number): Promise<Account> {
    account.applyMovement(MovementType.INCOME, Money.fromCents(cents));
    await repos.accountRepository.save(account);
    return account;
}

export async function owe(repos: MemoryRepositories, card: Account, cents: number): Promise<Account> {
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(cents));
    await repos.accountRepository.save(card);
    return card;
}

// Hogar de my-share-http (ana, beto, carla...) mas lo personal de ana con el reloj fijo del 12 dic 2026.
export async function dashboardWorld(app: EntitiesApp) {
    const share: MyShareWorld = await myShareWorld(app);
    const { repos } = app;
    for (const [actor, name] of [
        [share.ana, "Ana"],
        [share.beto, "Beto"],
        [share.carla, "Carla"],
        [share.dora, "Dora"],
        [share.ajeno, "Ajeno"],
    ] as const) {
        actor.user = actor.user.withProfile({ name });
        await repos.userRepository.save(actor.user);
    }

    const get = (who: Actor | undefined, query = ""): Promise<Reply> =>
        app.call("GET", `${TABLERO}${query === "" ? "" : `?${query}`}`, who);
    const board = async (who: Actor, query = ""): Promise<Body> => {
        const reply = await get(who, query);
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        return reply.body;
    };
    const debit = async (who: Actor, cents = 0, name = "Debito"): Promise<Account> =>
        fund(repos, await seedDebit(repos, who.user.id, name), cents);
    const card = async (
        who: Actor,
        props: { name?: string; cutOffDay?: number | null; paymentDueDays?: number | null; debtInCents?: number } = {},
    ): Promise<Account> => {
        const { cutOffDay, ...rest } = props;
        const created =
            cutOffDay === null
                ? Account.create({
                      id: randomUUID(),
                      userId: who.user.id,
                      name: props.name ?? "Sin corte",
                      type: AccountType.CREDIT,
                      creditLimitInCents: 1_000_000,
                  })
                : await seedCard(repos, who.user.id, { ...rest, cutOffDay });
        await repos.accountRepository.save(created);
        return props.debtInCents ? owe(repos, created, props.debtInCents) : created;
    };
    // Compra de 6 mensualidades con dos cargadas: la proxima cae el 15 dic 2026 (hoy es 12).
    const purchase = async (who: Actor, cardAccount: Account, monthly = 40_000, description = "Laptop") => {
        const created = await seedInstallments(repos, cardAccount, {
            total: 6,
            charged: 2,
            monthly,
            today: { year: 2026, month: 10, day: 1 },
            description,
        });
        cardAccount.reserveCredit(created.remainingDebt);
        await repos.accountRepository.save(cardAccount);
        return created;
    };
    const contact = async (who: Actor, name: string): Promise<string> => {
        const reply = await app.call("POST", "/api/v1/contactos", who, { name });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    const personalDebt = async (
        who: Actor,
        contactId: string,
        accountId: string,
        amountInCents: number,
        concept = "Prestamo",
    ): Promise<string> => {
        const reply = await app.call("POST", "/api/v1/deudas-personales", who, {
            contactId,
            concept,
            amountInCents,
            source: { type: "CASH_LOAN", accountId },
        });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        return String(reply.body.id);
    };
    const charge = async (who: Actor, debtId: string, amountInCents: number): Promise<void> => {
        const reply = await app.call("POST", `/api/v1/deudas-personales/${debtId}/cobros`, who, { amountInCents });
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
    };

    // Ejemplo de design.md con los nombres de my-share-http: ana debe 80000 a carla y beto le debe 120000; Carlos 110000.
    const designExample = async () => {
        const wallet = await debit(share.ana, 500_000);
        const azul = await card(share.ana, { name: "Tarjeta Azul", debtInCents: 350_000 });
        const roja = await card(share.ana, { name: "Tarjeta Roja", cutOffDay: null });
        const msi = await purchase(share.ana, azul);
        await share.expense(share.carla, [
            [share.ana, 80_000],
            [share.carla, 80_000],
        ]);
        await share.loan(share.ana, share.beto, 120_000);
        const cash = await debit(share.ana, 1_000_000, "Efectivo personal");
        const carlos = await contact(share.ana, "Carlos");
        const first = await personalDebt(share.ana, carlos, cash.id, 90_000, "Cena");
        await personalDebt(share.ana, carlos, cash.id, 30_000, "Taxi");
        await charge(share.ana, first, 10_000);
        return { wallet, azul, roja, msi, cash, carlos };
    };

    const reader = await app.actor(UserRole.READER);

    return {
        ...share,
        reader,
        app,
        repos,
        get,
        board,
        debit,
        card,
        purchase,
        contact,
        personalDebt,
        charge,
        designExample,
    };
}

export type DashboardWorld = Awaited<ReturnType<typeof dashboardWorld>>;

export async function withDashboardWorld(
    run: (world: DashboardWorld, app: EntitiesApp) => Promise<void>,
    options: { now?: Date; overrides?: AppOverrides } = {},
): Promise<void> {
    const now = options.now ?? CYCLE_NOW;
    const extra = options.overrides ?? {};
    const app = await startEntitiesApp((repos) => ({
        now: () => now,
        ...(typeof extra === "function" ? extra(repos) : extra),
    }));
    try {
        await run(await dashboardWorld(app), app);
    } finally {
        await app.close();
    }
}
