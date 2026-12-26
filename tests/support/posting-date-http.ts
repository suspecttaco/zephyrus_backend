import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../../src/domain/entities/account.js";
import { AccountType, PurchaseCycle } from "../../src/domain/enums.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import { INSTALLMENT_PURCHASES, installmentHttpWorld, withInstallmentWorld } from "./installment-http.js";

export const TODAY = new Date("2026-12-25T18:00:00Z");

export async function postingDateWorld(app: EntitiesApp, clock: { now: Date }) {
    const base = await installmentHttpWorld(app);

    async function cycleCard(
        owner: Actor = base.ana,
        cycle: PurchaseCycle = PurchaseCycle.NEXT,
        cutOffDay: number | null = 18,
    ) {
        const account = Account.create({
            id: randomUUID(),
            userId: owner.user.id,
            name: "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 1_000_000,
            cutOffDay,
            cutOffDayPurchaseCycle: cutOffDay === null ? undefined : cycle,
            paymentDueDays: cutOffDay === null ? undefined : 10,
        });
        await app.repos.accountRepository.save(account);
        return account;
    }

    const at = async <T>(iso: string, run: () => Promise<T>): Promise<T> => {
        const previous = clock.now;
        clock.now = new Date(`${iso}T18:00:00Z`);
        try {
            return await run();
        } finally {
            clock.now = previous;
        }
    };

    const change = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("PUT", `${INSTALLMENT_PURCHASES}/${id}/fecha-asiento`, who, body);
    const preview = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/fecha-asiento/simular`, who, body);
    const previewNew = (who: Actor | undefined, accountId: string, overrides: Body = {}): Promise<Reply> =>
        app.call("POST", `${INSTALLMENT_PURCHASES}/simular`, who, base.purchaseBody(accountId, overrides));
    const changed = async (id: string, postedDate: string | null, who: Actor = base.ana): Promise<Body> => {
        const reply = await change(who, id, { postedDate });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        return reply.body;
    };

    const charges = async (accountId: string) =>
        (await app.repos.movementRepository.findByAccount(accountId))
            .filter((movement) => movement.installmentPurchaseId !== null)
            .sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0));
    const money = async (accountId: string): Promise<number[]> => {
        const account = await app.repos.accountRepository.findById(accountId);
        assert.ok(account);
        return [account.currentBalance.amountInCents, account.installmentReserved.amountInCents];
    };
    const events = async () =>
        (await app.repos.eventRepository.search({ page: 1, limit: 100, order: "asc", visibility: { kind: "all" } }))
            .items;

    return { ...base, cycleCard, at, change, preview, previewNew, changed, charges, money, events };
}

export type PostingDateWorld = Awaited<ReturnType<typeof postingDateWorld>>;

export async function withPostingDateWorld(
    run: (world: PostingDateWorld, app: EntitiesApp) => Promise<void>,
): Promise<void> {
    const clock = { now: TODAY };
    await withInstallmentWorld(async (_, app) => run(await postingDateWorld(app, clock), app), {
        now: () => clock.now,
    });
}
