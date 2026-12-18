import assert from "node:assert/strict";
import { UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, Body, EntitiesApp } from "./entities-support.js";

export const MEXICO_CITY = "America/Mexico_City";
export const MAZATLAN = "America/Mazatlan";
export const PHOENIX = "America/Phoenix";

export interface ZoneClock {
    now: Date;
    set(iso: string): void;
}

export async function timeZoneHttpWorld(app: EntitiesApp, clock: ZoneClock) {
    const ana = await app.actor();
    const beto = await app.actor();
    const lector = await app.actor(UserRole.READER);
    const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
    const preferences = (who: Actor): string => `/api/v1/usuarios/${who.user.id}/preferencias`;
    const setZone = async (who: Actor, timeZone: string | null): Promise<Body> => {
        const reply = await app.call("PATCH", preferences(who), who, { timeZone });
        assert.equal(reply.status, 200, JSON.stringify(reply.body));
        return reply.body;
    };
    const zoneOf = async (who: Actor): Promise<unknown> => (await app.call("GET", preferences(who), who)).body.timeZone;
    return { app, repos: app.repos, clock, ana, beto, lector, admin, preferences, setZone, zoneOf };
}

export type TimeZoneWorld = Awaited<ReturnType<typeof timeZoneHttpWorld>>;

export async function withTimeZoneWorld(
    run: (world: TimeZoneWorld) => Promise<void>,
    start = "2026-12-12T18:00:00.000Z",
): Promise<void> {
    const clock: ZoneClock = {
        now: new Date(start),
        set(iso) {
            clock.now = new Date(iso);
        },
    };
    const app = await startEntitiesApp({ now: () => clock.now });
    try {
        await run(await timeZoneHttpWorld(app, clock));
    } finally {
        await app.close();
    }
}
