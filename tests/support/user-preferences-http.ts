import assert from "node:assert/strict";
import { UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const USERS = "/api/v1/usuarios";
export const CURRENCIES = "/api/v1/monedas";
export const LOCALES = "/api/v1/locales";
export const TIME_ZONES = "/api/v1/zonas-horarias";
// Mediodía en la zona de negocio: hoy es 2026-12-10 sin importar cuándo corra la prueba.
export const FIXED_NOW = new Date("2026-12-10T18:00:00.000Z");

export const preferencesPath = (userId: string): string => `${USERS}/${userId}/preferencias`;

export const DEFAULT_BODY = {
    currency: "MXN",
    theme: "LIGHT",
    locale: "es-MX",
    timeZone: "America/Mexico_City",
    palette: "BOSQUE",
    reminderLeadDays: 3,
    cardCutOffReminders: true,
    cardPaymentReminders: true,
    installmentChargeReminders: true,
    recurringPaymentReminders: true,
    debtReminders: true,
    updatedAt: null,
} as const;

export interface PreferencesClock {
    now: Date;
}

export async function preferencesHttpWorld(app: EntitiesApp, clock: PreferencesClock) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lector = await app.actor(UserRole.READER);
    const admin = await app.actor(UserRole.SYSTEM_ADMIN);

    const get = (who: Actor | undefined, userId: string, query = ""): Promise<Reply> =>
        app.call("GET", `${preferencesPath(userId)}${query}`, who);
    const patch = (who: Actor | undefined, userId: string, body: unknown, query = ""): Promise<Reply> =>
        app.call("PATCH", `${preferencesPath(userId)}${query}`, who, body);
    const mine = (who: Actor) => get(who, who.user.id);
    const set = async (who: Actor, body: Body): Promise<Body> => {
        const reply = await patch(who, who.user.id, body);
        assert.equal(reply.status, 200);
        return reply.body;
    };
    const advance = (ms: number): void => {
        clock.now = new Date(clock.now.getTime() + ms);
    };

    return { app, ana, beto, lector, admin, get, patch, mine, set, advance, clock };
}

export type PreferencesWorld = Awaited<ReturnType<typeof preferencesHttpWorld>>;

export async function withPreferencesWorld(
    run: (world: PreferencesWorld, app: EntitiesApp) => Promise<void>,
    overrides: AppOverrides = {},
    now: Date = FIXED_NOW,
): Promise<void> {
    const clock: PreferencesClock = { now };
    const extra = typeof overrides === "function" ? overrides : () => overrides;
    const app = await startEntitiesApp((repos) => ({ now: () => clock.now, ...extra(repos) }));
    try {
        await run(await preferencesHttpWorld(app, clock), app);
    } finally {
        await app.close();
    }
}
