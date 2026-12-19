import { randomUUID } from "node:crypto";
import { createChargeInstallment } from "../../src/application/installment-charge-wiring.js";
import { PreferencesTimeZoneResolver } from "../../src/application/time-zone-resolver.js";
import { Account } from "../../src/domain/entities/account.js";
import { UserPreferences } from "../../src/domain/entities/user-preferences.js";
import { AccountType, PurchaseCycle, UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp } from "./entities-support.js";
import { INSTALLMENT_PURCHASES } from "./installment-http.js";
import { accountPath, read } from "./own-vs-owed-world.js";

export const BOARD = "/api/v1/tablero";

export async function withCutoffHttp(
    start: string,
    run: (world: Awaited<ReturnType<typeof cutoffHttpWorld>>) => Promise<void>,
): Promise<void> {
    let current = new Date(start);
    const app = await startEntitiesApp({ now: () => current });
    try {
        await run(await cutoffHttpWorld(app, (iso) => (current = new Date(iso))));
    } finally {
        await app.close();
    }
}

export async function cutoffHttpWorld(app: EntitiesApp, setClock: (iso: string) => void) {
    const ana = await app.actor();
    const beto = await app.actor();
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const lector = await app.actor(UserRole.READER);
    const setZone = async (who: Actor, timeZone: string): Promise<void> => {
        await app.repos.userPreferencesRepository.save(
            UserPreferences.empty(who.user.id).apply({ timeZone }, new Date("2026-12-01T00:00:00Z")).preferences,
        );
    };
    const card = async (
        who: Actor,
        props: { cutOffDay?: number; cycle?: PurchaseCycle; name?: string } = {},
    ): Promise<Account> => {
        const account = Account.create({
            id: randomUUID(),
            userId: who.user.id,
            name: props.name ?? "Tarjeta",
            type: AccountType.CREDIT,
            creditLimitInCents: 10_000_000,
            cutOffDay: props.cutOffDay ?? 18,
            cutOffDayPurchaseCycle: props.cycle ?? PurchaseCycle.NEXT,
            paymentDueDays: 20,
        });
        await app.repos.accountRepository.save(account);
        return account;
    };
    const buy = (who: Actor | undefined, accountId: string, overrides: Body = {}) =>
        app.call("POST", INSTALLMENT_PURCHASES, who, {
            accountId,
            description: "Laptop",
            totalAmountInCents: 6_000,
            totalInstallments: 6,
            monthlyPaymentInCents: 1_000,
            ...overrides,
        });
    const purchase = async (who: Actor, accountId: string, overrides: Body = {}): Promise<Body> => {
        const reply = await buy(who, accountId, overrides);
        if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
        return reply.body;
    };
    const pay = (who: Actor | undefined, id: string) => app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/pagar`, who);
    const get = (who: Actor | undefined, id: string) => app.call("GET", `${INSTALLMENT_PURCHASES}/${id}`, who);

    const chargeUseCase = createChargeInstallment({
        zones: new PreferencesTimeZoneResolver(app.repos.userPreferencesRepository),
        purchases: app.repos.installmentPurchaseRepository,
        movements: app.repos.movementRepository,
        accounts: app.repos.accountRepository,
        events: app.repos.eventRepository,
        auditLogs: app.repos.auditLogRepository,
        unitOfWork: app.repos.unitOfWork,
        debts: app.repos.personalDebtRepository,
    });
    const charge = (purchaseId: string, installmentNumber: number, iso: string) =>
        chargeUseCase.execute({ purchaseId, installmentNumber, now: new Date(iso) });
    const advance = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("POST", `${INSTALLMENT_PURCHASES}/${id}/adelantar`, who, body);

    const snapshot = async (who: Actor, accountId: string, cutOffDates: string[]) => {
        const cycles: Record<string, Body> = {};
        for (const date of cutOffDates) {
            cycles[date] = await read(app, who, `${accountPath(accountId, "ciclos")}?cutOffDate=${date}`);
        }
        return {
            account: await read(app, who, `/api/v1/accounts/${accountId}`),
            summary: await read(app, who, accountPath(accountId, "resumen")),
            cycles,
            board: await read(app, who, BOARD),
        };
    };

    return {
        app,
        ana,
        beto,
        lector,
        admin,
        setZone,
        card,
        buy,
        purchase,
        pay,
        get,
        charge,
        advance,
        snapshot,
        setClock,
    };
}

export type CutoffHttpWorld = Awaited<ReturnType<typeof cutoffHttpWorld>>;
