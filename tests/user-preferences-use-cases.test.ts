import { DEFAULT_REMINDER_SETTINGS } from "../src/domain/entities/user-preferences.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DomainEventBus } from "../src/application/domain-event-bus.js";
import { TransactionalDomainEventRecorder } from "../src/application/domain-event-recorder.js";
import type { DomainEventRecorder } from "../src/application/domain-event-recorder.js";
import { GetUserPreferences } from "../src/application/use-cases/preferences/get-user-preferences.js";
import { ListCurrencies } from "../src/application/use-cases/preferences/list-currencies.js";
import { ListLocales } from "../src/application/use-cases/preferences/list-locales.js";
import { UpdateUserPreferences } from "../src/application/use-cases/preferences/update-user-preferences.js";
import { SUPPORTED_CURRENCIES } from "../src/domain/currency-catalog.js";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import { UserRole } from "../src/domain/enums.js";
import { NotFoundError } from "../src/domain/errors.js";
import { SUPPORTED_LOCALES } from "../src/domain/locale-catalog.js";
import type { IUserPreferencesRepository } from "../src/domain/repositories/user-preferences-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { makeUser } from "./support/auth-support.js";

const T0 = new Date("2026-12-10T18:00:00.000Z");
const T1 = new Date("2026-12-11T09:30:00.000Z");

async function setup(role: UserRole = UserRole.MEMBER) {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const user = makeUser({ role });
    await repos.userRepository.save(user);
    let current = T0;
    const recorder = new TransactionalDomainEventRecorder({
        events: repos.eventRepository,
        unitOfWork: repos.unitOfWork,
        bus: new DomainEventBus(),
        clock: () => current,
    });
    const update = new UpdateUserPreferences(
        repos.userPreferencesRepository,
        repos.unitOfWork,
        recorder,
        () => current,
    );
    const get = new GetUserPreferences(repos.userPreferencesRepository);
    const context = { ownerUserId: user.id, role };
    return {
        repos,
        user,
        update,
        get,
        context,
        recorder,
        setNow: (value: Date) => {
            current = value;
        },
    };
}

function spyOn(repository: IUserPreferencesRepository) {
    const calls: string[] = [];
    const spy: IUserPreferencesRepository = {
        findByUser: (id) => {
            calls.push("findByUser");
            return repository.findByUser(id);
        },
        lockForUpdate: (id) => {
            calls.push("lockForUpdate");
            return repository.lockForUpdate(id);
        },
        findTimeZones: (ids) => repository.findTimeZones(ids),
        findReminderSettings: (ids) => repository.findReminderSettings(ids),
        save: (preferences) => {
            calls.push("save");
            return repository.save(preferences);
        },
        deleteByUser: (id) => {
            calls.push("deleteByUser");
            return repository.deleteByUser(id);
        },
    };
    return { spy, calls };
}

void test("R1: un usuario sin fila lee los valores por defecto y la lectura no persiste nada", async () => {
    const { get, context, user, repos } = await setup();
    const preferences = await get.execute({ context, userId: user.id });
    assert.deepEqual(preferences.effective(), {
        currency: "MXN",
        theme: "LIGHT",
        locale: "es-MX",
        timeZone: "America/Mexico_City",
        palette: "BOSQUE",
        ...DEFAULT_REMINDER_SETTINGS,
    });
    assert.equal(preferences.updatedAt, null);
    assert.equal((await repos.eventRepository.readAfter(0, 10)).length, 0);
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(user.id)).explicit, {});
});

void test("R4: el lector global puede leer y editar sus propias preferencias", async () => {
    const { get, update, user } = await setup(UserRole.READER);
    const context = { ownerUserId: user.id, role: UserRole.READER };
    const saved = await update.execute({ context, userId: user.id, changes: { theme: "DARK" } });
    assert.equal(saved.effective().theme, "DARK");
    assert.equal((await get.execute({ context, userId: user.id })).effective().theme, "DARK");
});

void test("R4: ajeno, inexistente y mal formado dan 404 sin consultar el repositorio, tambien al administrador", async () => {
    const { repos, user } = await setup();
    const { spy, calls } = spyOn(repos.userPreferencesRepository);
    const get = new GetUserPreferences(spy);
    const update = new UpdateUserPreferences(spy, repos.unitOfWork);
    const other = makeUser({ role: UserRole.SYSTEM_ADMIN });
    await repos.userRepository.save(other);
    for (const role of [UserRole.MEMBER, UserRole.READER, UserRole.SYSTEM_ADMIN]) {
        const context = { ownerUserId: other.id, role };
        for (const target of [user.id, randomUUID(), "no-es-uuid", ""]) {
            await assert.rejects(() => get.execute({ context, userId: target }), NotFoundError, target);
            await assert.rejects(
                () => update.execute({ context, userId: target, changes: { currency: "USD" } }),
                NotFoundError,
                target,
            );
        }
    }
    assert.deepEqual(calls, []);
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(user.id)).explicit, {});
});

void test("R4: la comparación del id ignora mayúsculas", async () => {
    const { get, context, user } = await setup();
    const preferences = await get.execute({ context, userId: user.id.toUpperCase() });
    assert.equal(preferences.userId, user.id);
});

void test("R11: el updatedAt guardado es el del reloj inyectado, no el real", async () => {
    const { update, context, user, setNow } = await setup();
    const first = await update.execute({ context, userId: user.id, changes: { currency: "USD" } });
    assert.equal(first.updatedAt?.toISOString(), T0.toISOString());
    setNow(T1);
    const second = await update.execute({ context, userId: user.id, changes: { locale: "pt-BR" } });
    assert.equal(second.updatedAt?.toISOString(), T1.toISOString());
});

void test("R11: un cambio sin efecto responde lo guardado sin escribir, sin evento y sin tocar updatedAt", async () => {
    const { repos, user, context, setNow, recorder } = await setup();
    await new UpdateUserPreferences(repos.userPreferencesRepository, repos.unitOfWork, recorder, () => T0).execute({
        context,
        userId: user.id,
        changes: { currency: "USD" },
    });
    const { spy, calls } = spyOn(repos.userPreferencesRepository);
    setNow(T1);
    const update = new UpdateUserPreferences(spy, repos.unitOfWork, recorder, () => T1);
    const result = await update.execute({ context, userId: user.id, changes: { currency: "USD", theme: null } });
    assert.equal(result.updatedAt?.toISOString(), T0.toISOString());
    assert.deepEqual(calls, ["lockForUpdate"]);
    assert.equal((await repos.eventRepository.readAfter(0, 10)).length, 1);
});

void test("R12: el cambio registra user_preferences.updated como último efecto con before/after efectivos y changed ordenado", async () => {
    const { update, context, user, repos } = await setup();
    await update.execute({ context, userId: user.id, changes: { theme: "DARK", currency: "USD" } });
    const stored = await repos.eventRepository.readAfter(0, 10);
    assert.equal(stored.length, 1);
    const { event } = stored[0];
    assert.equal(event.type, "user_preferences.updated");
    assert.equal(event.aggregate, "user_preferences");
    assert.equal(event.aggregateId, user.id);
    assert.equal(event.groupId, null);
    assert.equal(event.actorId, user.id);
    assert.deepEqual(event.payload, { changed: ["currency", "theme"] });
    assert.deepEqual(event.before, {
        userId: user.id,
        currency: "MXN",
        theme: "LIGHT",
        locale: "es-MX",
        timeZone: "America/Mexico_City",
        palette: "BOSQUE",
        ...DEFAULT_REMINDER_SETTINGS,
    });
    assert.deepEqual(event.after, {
        userId: user.id,
        currency: "USD",
        theme: "DARK",
        locale: "es-MX",
        timeZone: "America/Mexico_City",
        palette: "BOSQUE",
        ...DEFAULT_REMINDER_SETTINGS,
    });
});

void test("R12: fijar el valor que ya era el defecto cuenta como cambio y reiniciar lo quita de changed solo si ya estaba ausente", async () => {
    const { update, context, user, repos } = await setup();
    await update.execute({ context, userId: user.id, changes: { currency: "MXN" } });
    await update.execute({ context, userId: user.id, changes: { currency: null } });
    await update.execute({ context, userId: user.id, changes: { currency: null } });
    const payloads = (await repos.eventRepository.readAfter(0, 10)).map(({ event }) => event.payload);
    assert.deepEqual(payloads, [{ changed: ["currency"] }, { changed: ["currency"] }]);
});

void test("R12: si falla el registro del evento la operación se revierte y no queda la fila", async () => {
    const { repos, context, user } = await setup();
    const failing: DomainEventRecorder = {
        record: () => Promise.reject(new Error("event store down")),
    };
    const update = new UpdateUserPreferences(repos.userPreferencesRepository, repos.unitOfWork, failing, () => T0);
    await assert.rejects(
        () => update.execute({ context, userId: user.id, changes: { currency: "USD" } }),
        /event store down/,
    );
    const stored = await repos.userPreferencesRepository.findByUser(user.id);
    assert.deepEqual(stored.explicit, {});
    assert.equal(stored.updatedAt, null);
});

void test("R12: el evento es lo último que ocurre dentro de la unidad de trabajo", async () => {
    const { repos, context, user } = await setup();
    const order: string[] = [];
    const { spy } = spyOn(repos.userPreferencesRepository);
    const ordered: IUserPreferencesRepository = {
        ...spy,
        save: async (preferences) => {
            order.push("save");
            await spy.save(preferences);
        },
    };
    const recorder: DomainEventRecorder = {
        record: () => {
            order.push("record");
            return Promise.reject(new Error("stop"));
        },
    };
    await assert.rejects(() =>
        new UpdateUserPreferences(ordered, repos.unitOfWork, recorder, () => T0).execute({
            context,
            userId: user.id,
            changes: { theme: "SYSTEM" },
        }),
    );
    assert.deepEqual(order, ["save", "record"]);
});

void test("R14: un usuario que ya no existe da 404 en la escritura", async () => {
    const { repos, update } = await setup();
    const ghost = makeUser();
    await assert.rejects(
        () =>
            update.execute({
                context: { ownerUserId: ghost.id, role: UserRole.MEMBER },
                userId: ghost.id,
                changes: { theme: "DARK" },
            }),
        NotFoundError,
    );
    assert.deepEqual((await repos.userPreferencesRepository.findByUser(ghost.id)).explicit, {});
});

void test("R10: un valor guardado que ya no es válido se lee como el defecto y el siguiente cambio lo depura", async () => {
    const { repos, update, get, context, user } = await setup();
    await repos.userPreferencesRepository.save(
        UserPreferences.restore({ userId: user.id, raw: { currency: "JPY", theme: "DARK" }, updatedAt: T0 }),
    );
    const read = await get.execute({ context, userId: user.id });
    assert.deepEqual(read.effective(), {
        currency: "MXN",
        theme: "DARK",
        locale: "es-MX",
        timeZone: "America/Mexico_City",
        palette: "BOSQUE",
        ...DEFAULT_REMINDER_SETTINGS,
    });
    const saved = await update.execute({ context, userId: user.id, changes: { locale: "en-US" } });
    assert.deepEqual(saved.explicit, { theme: "DARK", locale: "en-US" });
});

void test("R6, R7, R21: los catálogos se entregan completos y como copia, a cualquier rol", () => {
    const currencies = new ListCurrencies();
    const locales = new ListLocales();
    for (const role of Object.values(UserRole)) {
        const context = { ownerUserId: randomUUID(), role };
        assert.deepEqual(currencies.execute({ context }), SUPPORTED_CURRENCIES);
        assert.deepEqual(locales.execute({ context }), SUPPORTED_LOCALES);
    }
    const context = { ownerUserId: randomUUID(), role: UserRole.MEMBER };
    currencies.execute({ context })[0].code = "ZZZ";
    locales.execute({ context })[0].code = "zz-ZZ";
    assert.equal(currencies.execute({ context })[0].code, "ARS");
    assert.equal(locales.execute({ context })[0].code, "en-GB");
});
