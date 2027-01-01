import { randomUUID } from "node:crypto";
import { addDays, parseCivilIso } from "../../src/domain/civil-date.js";
import type { CivilDate } from "../../src/domain/civil-date.js";
import { ReleaseNote } from "../../src/domain/entities/release-note.js";
import type { NewReleaseNote } from "../../src/domain/entities/release-note.js";
import { User } from "../../src/domain/entities/user.js";
import { ReleaseNoteStatus, UserRole } from "../../src/domain/enums.js";
import { startEntitiesApp } from "./entities-support.js";
import type { Actor, EntitiesApp, Reply } from "./entities-support.js";
import type { AppOverrides } from "./rbac-support.js";

export const NOTES = "/api/v1/novedades";
export const MANAGED = `${NOTES}/gestion`;

export function day(iso: string): CivilDate {
    const parsed = parseCivilIso(iso);
    if (!parsed) throw new Error(`fecha inválida: ${iso}`);
    return parsed;
}

let issued = 0;

// La fecha es única: cada llamada entrega una distinta dentro del proceso.
export function nextReleaseNoteDate(): CivilDate {
    issued += 1;
    return addDays(day("2030-01-01"), issued);
}

export function newReleaseNote(overrides: Partial<NewReleaseNote> = {}): ReleaseNote {
    return ReleaseNote.create({
        id: randomUUID(),
        date: day("2027-01-05"),
        text: "Algo nuevo en la app",
        now: new Date("2027-01-05T18:00:00.000Z"),
        ...overrides,
    });
}

export function publishedNote(at: string, overrides: Partial<NewReleaseNote> = {}): ReleaseNote {
    return newReleaseNote(overrides).apply({ status: ReleaseNoteStatus.PUBLISHED }, new Date(at));
}

export async function releaseNoteHttpWorld(app: EntitiesApp, clock: { at: Date }) {
    // `User.create` fecha con la hora real: R10 compara contra el reloj inyectado de las novedades.
    const actorSince = async (createdAt: string, role: UserRole = UserRole.MEMBER): Promise<Actor> => {
        const actor = await app.actor(role);
        const { user } = actor;
        const restored = User.restore({
            id: user.id,
            email: user.email,
            passwordHash: user.passwordHash,
            name: user.name,
            role: user.role,
            createdAt: new Date(createdAt),
        });
        await app.repos.userRepository.save(restored);
        return { user: restored, token: actor.token };
    };
    const ana = await actorSince("2027-01-01T00:00:00.000Z");
    const admin = await actorSince("2027-01-01T00:00:00.000Z", UserRole.SYSTEM_ADMIN);

    const create = (who: Actor | undefined, body: unknown): Promise<Reply> => app.call("POST", MANAGED, who, body);
    const update = (who: Actor | undefined, id: string, body: unknown) =>
        app.call("PATCH", `${MANAGED}/${id}`, who, body);
    const remove = (who: Actor | undefined, id: string) => app.call("DELETE", `${MANAGED}/${id}`, who);
    const managed = (who: Actor | undefined, query = "") =>
        app.call("GET", `${MANAGED}${query === "" ? "" : `?${query}`}`, who);
    const history = (who: Actor | undefined, query = "") =>
        app.call("GET", `${NOTES}${query === "" ? "" : `?${query}`}`, who);
    const pending = (who: Actor | undefined) => app.call("GET", `${NOTES}/pendientes`, who);
    const seen = (who: Actor | undefined, body: unknown) => app.call("PUT", `${NOTES}/vista`, who, body);
    const publish = async (date: string, text: string, extra: Record<string, unknown> = {}): Promise<string> => {
        const created = await create(admin, { date, text, ...extra });
        const id = String(created.body.id);
        await update(admin, id, { status: "PUBLISHED" });
        return id;
    };

    return {
        app,
        clock,
        ana,
        admin,
        actorSince,
        create,
        update,
        remove,
        managed,
        history,
        pending,
        seen,
        publish,
    };
}

export type ReleaseNoteWorld = Awaited<ReturnType<typeof releaseNoteHttpWorld>>;

export async function withReleaseNoteWorld(
    run: (world: ReleaseNoteWorld, app: EntitiesApp) => Promise<void>,
    overrides: Exclude<AppOverrides, (...args: never[]) => unknown> = {},
): Promise<void> {
    const clock = { at: new Date("2027-01-10T12:00:00.000Z") };
    const app = await startEntitiesApp({ now: () => clock.at, ...overrides });
    try {
        await run(await releaseNoteHttpWorld(app, clock), app);
    } finally {
        await app.close();
    }
}
