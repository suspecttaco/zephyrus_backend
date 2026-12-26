import { randomUUID } from "node:crypto";
import { AccountType, UserRole } from "../../src/domain/enums.js";
import { seedAccount, seedInstallmentPurchase } from "../helpers.js";
import { startAuthedApp } from "./authed-app.js";
import type { AuthedApp, Session } from "./authed-app.js";
import type { AppOverrides } from "./rbac-support.js";

export interface PersonalWorld {
    app: AuthedApp;
    owner: Session;
    stranger: Session;
    admin: Session;
    reader: Session;
    ids: { account: string; other: string; movement: string; card: string; purchase: string; strangerAccount: string };
}

async function created(response: Response): Promise<{ id: string }> {
    return (await response.json()) as { id: string };
}

export async function personalWorld(overrides: AppOverrides = {}): Promise<PersonalWorld> {
    const app = await startAuthedApp(overrides);
    const owner: Session = { user: app.user, token: app.token };
    const stranger = await app.session();
    const admin = await app.session(UserRole.HOUSEHOLD_ADMIN);
    const reader = await app.session(UserRole.READER);
    const account = await created(
        await app.api("/cuentas", { method: "POST", body: { name: "Cartera", type: "CASH" } }),
    );
    const other = await created(await app.api("/cuentas", { method: "POST", body: { name: "Ahorro", type: "DEBIT" } }));
    const movement = await created(
        await app.api(`/cuentas/${account.id}/movimientos`, {
            method: "POST",
            body: { type: "INCOME", amountInCents: 10_000, description: "Nomina" },
        }),
    );
    const card = await seedAccount(app.repos, {
        userId: owner.user.id,
        name: "Tarjeta",
        type: AccountType.CREDIT,
        creditLimitInCents: 100_000,
        cutOffDay: 10,
        paymentDueDays: 20,
    });
    const purchase = await seedInstallmentPurchase(app.repos, {
        accountId: card.id,
        description: "Laptop",
        totalAmountInCents: 12_000,
        totalInstallments: 12,
        monthlyPaymentInCents: 1_000,
    });
    const strangerAccount = await created(
        await app.api("/cuentas", {
            method: "POST",
            token: stranger.token,
            body: { name: "Ajena", type: "CASH" },
        }),
    );
    return {
        app,
        owner,
        stranger,
        admin,
        reader,
        ids: {
            account: account.id,
            other: other.id,
            movement: movement.id,
            card: card.id,
            purchase: purchase.id,
            strangerAccount: strangerAccount.id,
        },
    };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Un id citado en el cuerpo debe ser UUID: un id mal formado de la ruta no se arrastra al cuerpo.
const bodyAccount = (id: string): string => (UUID.test(id) ? id : randomUUID());

export interface Operation {
    name: string;
    method: string;
    path: string;
    body?: unknown;
    write: boolean;
}

// Las once operaciones migradas, apuntando a los ids indicados (propios, ajenos, inexistentes o mal formados).
export function operations(ids: { account: string; movement: string; purchase: string }): Operation[] {
    const movements = `/cuentas/${ids.account}/movimientos`;
    return [
        { name: "GET /cuentas", method: "GET", path: "/cuentas", write: false },
        {
            name: "POST /cuentas",
            method: "POST",
            path: "/cuentas",
            body: { name: "Nueva", type: "CASH" },
            write: true,
        },
        { name: "GET /cuentas/{id}", method: "GET", path: `/cuentas/${ids.account}`, write: false },
        {
            name: "PUT /cuentas/{id}",
            method: "PUT",
            path: `/cuentas/${ids.account}`,
            body: { name: "Renombrada" },
            write: true,
        },
        { name: "DELETE /cuentas/{id}", method: "DELETE", path: `/cuentas/${ids.account}`, write: true },
        { name: "GET movements", method: "GET", path: movements, write: false },
        {
            name: "POST movements",
            method: "POST",
            path: movements,
            body: { type: "INCOME", amountInCents: 100, description: "Extra" },
            write: true,
        },
        { name: "GET movement", method: "GET", path: `${movements}/${ids.movement}`, write: false },
        {
            name: "PUT movement",
            method: "PUT",
            path: `${movements}/${ids.movement}`,
            body: {
                type: "INCOME",
                amountInCents: 10_000,
                accountId: bodyAccount(ids.account),
                description: "Nomina",
                date: "2026-11-05T10:00:00.000Z",
            },
            write: true,
        },
        { name: "DELETE movement", method: "DELETE", path: `${movements}/${ids.movement}`, write: true },
        {
            name: "POST cancel",
            method: "POST",
            path: `/compras-plazos/${ids.purchase}/cancelar`,
            body: {},
            write: true,
        },
    ];
}

export const missingIds = (): { account: string; movement: string; purchase: string } => ({
    account: randomUUID(),
    movement: randomUUID(),
    purchase: randomUUID(),
});

export const malformedIds = { account: "no-es-uuid", movement: "tampoco", purchase: "nada" };
