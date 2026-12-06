import type { Body, Actor, EntitiesApp, Reply } from "./entities-support.js";
import { installmentHttpWorld, DEFAULT_NOW } from "./installment-http.js";
import type { InstallmentHttpWorld } from "./installment-http.js";
import { startEntitiesApp } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";
import { seedCard, seedCash, seedDebit } from "./card-payment-support.js";

export const cardPaymentsPath = (cardId: string, query = ""): string =>
    `/api/v1/cuentas/${cardId}/pagos${query === "" ? "" : `?${query}`}`;

export async function cardPaymentWorld(app: EntitiesApp) {
    const base = await installmentHttpWorld(app);
    const debit = (owner: Actor = base.ana, funds = 500_000) => seedDebit(app.repos, owner.user.id, funds);
    const cash = (owner: Actor = base.ana, funds = 500_000) => seedCash(app.repos, owner.user.id, funds);
    const card = (owner: Actor = base.ana, debtInCents = 100_000, reservedInCents = 0) =>
        seedCard(app.repos, owner.user.id, { debtInCents, reservedInCents });
    const pay = (who: Actor | undefined, cardId: string, body: unknown): Promise<Reply> =>
        app.call("POST", cardPaymentsPath(cardId), who, body);
    const payments = (who: Actor | undefined, cardId: string, query = ""): Promise<Reply> =>
        app.call("GET", cardPaymentsPath(cardId, query), who);
    const balances = async (who: Actor, ids: string[]): Promise<number[]> => {
        const out: number[] = [];
        for (const id of ids) out.push((await base.account(who, id)).body.balanceInCents as number);
        return out;
    };
    const movementIds = async (who: Actor, id: string): Promise<string[]> =>
        (await base.movements(who, id)).map((movement) => movement.id as string);
    return { ...base, debit, cash, card, pay, payments, balances, movementIds };
}

export type CardPaymentWorld = Awaited<ReturnType<typeof cardPaymentWorld>>;

export async function withCardPaymentWorld(
    run: (world: CardPaymentWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
): Promise<void> {
    const withClock = typeof overrides === "function" ? overrides : { now: () => DEFAULT_NOW, ...overrides };
    const app = await startEntitiesApp(withClock);
    try {
        await run(await cardPaymentWorld(app), app);
    } finally {
        await app.close();
    }
}

export type { Body, InstallmentHttpWorld };
