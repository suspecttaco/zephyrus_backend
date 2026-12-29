import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { UserPreferences } from "../../src/domain/entities/user-preferences.js";
import { DEMO_USER_ID, OTHER_USER_ID } from "./fixtures.js";
import type { ContractBackend, ContractRepositories } from "./repository-contract.js";

const T0 = new Date("2026-12-10T18:00:00.123Z");
const T1 = new Date("2026-12-11T09:30:00.456Z");
const GHOST = "99999999-9999-4999-8999-999999999999";

const stored = (userId: string, patch: Parameters<UserPreferences["apply"]>[0], now: Date = T0): UserPreferences =>
    UserPreferences.empty(userId).apply(patch, now).preferences;

export function defineUserPreferencesRepositoryContract(
    label: string,
    createBackend: () => Promise<ContractBackend>,
): void {
    void describe(`user preferences repository contract: ${label}`, () => {
        async function withRepos(body: (repos: ContractRepositories) => Promise<void>): Promise<void> {
            const backend = await createBackend();
            try {
                await body(backend.repos);
            } finally {
                await backend.dispose();
            }
        }

        void test("R1: sin fila, findByUser devuelve preferencias vacías con updatedAt null y nunca null", () =>
            withRepos(async (repos) => {
                const found = await repos.userPreferencesRepository.findByUser(DEMO_USER_ID);
                assert.deepEqual(found.explicit, {});
                assert.equal(found.updatedAt, null);
                assert.equal(found.userId, DEMO_USER_ID);
                const ghost = await repos.userPreferencesRepository.findByUser(GHOST);
                assert.deepEqual(ghost.explicit, {});
                assert.deepEqual((await repos.userPreferencesRepository.findByUser("not-a-uuid")).explicit, {});
            }));

        void test("R9: save y findByUser conservan las claves explícitas y la hora al milisegundo", () =>
            withRepos(async (repos) => {
                const preferences = stored(DEMO_USER_ID, { currency: "USD", theme: "DARK", locale: "pt-BR" });
                await repos.userPreferencesRepository.save(preferences);
                const found = await repos.userPreferencesRepository.findByUser(DEMO_USER_ID);
                assert.deepEqual(found.explicit, { currency: "USD", theme: "DARK", locale: "pt-BR" });
                assert.equal(found.updatedAt?.toISOString(), T0.toISOString());
                assert.deepEqual(found.effective(), preferences.effective());
                assert.deepEqual((await repos.userPreferencesRepository.findByUser(OTHER_USER_ID)).explicit, {});
            }));

        void test("N94 R11: la paleta se guarda, se reemplaza y se elimina al restablecerla", () =>
            withRepos(async (repos) => {
                const preferences = repos.userPreferencesRepository;
                const first = stored(DEMO_USER_ID, { palette: "MARINO", theme: "DARK" });
                await preferences.save(first);
                assert.deepEqual((await preferences.findByUser(DEMO_USER_ID)).explicit, {
                    palette: "MARINO",
                    theme: "DARK",
                });
                const second = first.apply({ palette: "CIRUELA" }, T1).preferences;
                await preferences.save(second);
                assert.equal((await preferences.findByUser(DEMO_USER_ID)).effective().palette, "CIRUELA");
                await preferences.save(second.apply({ palette: null }, T1).preferences);
                assert.deepEqual((await preferences.findByUser(DEMO_USER_ID)).explicit, { theme: "DARK" });
            }));

        void test("R9: save sobre una fila existente la reemplaza (upsert) y elimina las claves reiniciadas", () =>
            withRepos(async (repos) => {
                const first = stored(DEMO_USER_ID, { currency: "USD", theme: "DARK" });
                await repos.userPreferencesRepository.save(first);
                const second = first.apply({ currency: null, locale: "es-ES" }, T1).preferences;
                await repos.userPreferencesRepository.save(second);
                const found = await repos.userPreferencesRepository.findByUser(DEMO_USER_ID);
                assert.deepEqual(found.explicit, { theme: "DARK", locale: "es-ES" });
                assert.equal(found.updatedAt?.toISOString(), T1.toISOString());
            }));

        void test("R14: lockForUpdate devuelve vacío para un usuario sin fila, la fila guardada, y null si el usuario no existe", () =>
            withRepos(async (repos) => {
                const lock = (id: string) =>
                    repos.unitOfWork.run(() => repos.userPreferencesRepository.lockForUpdate(id));
                const empty = await lock(DEMO_USER_ID);
                assert.ok(empty);
                assert.deepEqual(empty.explicit, {});
                await repos.userPreferencesRepository.save(stored(DEMO_USER_ID, { theme: "SYSTEM" }));
                assert.deepEqual((await lock(DEMO_USER_ID))?.explicit, { theme: "SYSTEM" });
                assert.equal(await lock(GHOST), null);
                assert.equal(await lock("not-a-uuid"), null);
            }));

        void test("N81 R11: findTimeZones devuelve solo la zona explicita de cada usuario, ignora ids inexistentes o no UUID y no consulta con lista vacia", () =>
            withRepos(async (repos) => {
                const { userPreferencesRepository: preferences } = repos;
                await preferences.save(stored(DEMO_USER_ID, { timeZone: "America/Mazatlan" }));
                await preferences.save(stored(OTHER_USER_ID, { theme: "DARK" }));
                const found = await preferences.findTimeZones([DEMO_USER_ID, OTHER_USER_ID, GHOST, "not-a-uuid"]);
                assert.deepEqual([...found.entries()], [[DEMO_USER_ID, "America/Mazatlan"]]);
                assert.equal((await preferences.findTimeZones([])).size, 0);
            }));

        void test("N65 R1, R19: findReminderSettings trae por lote solo a quien guardó algo, con sus defectos", () =>
            withRepos(async (repos) => {
                const preferences = repos.userPreferencesRepository;
                await preferences.save(stored(DEMO_USER_ID, { reminderLeadDays: 0, debtReminders: false }));
                const found = await preferences.findReminderSettings([
                    DEMO_USER_ID.toUpperCase(),
                    OTHER_USER_ID,
                    GHOST,
                    "not-a-uuid",
                ]);
                assert.deepEqual([...found.keys()], [DEMO_USER_ID]);
                assert.deepEqual(found.get(DEMO_USER_ID), {
                    reminderLeadDays: 0,
                    cardCutOffReminders: true,
                    cardPaymentReminders: true,
                    installmentChargeReminders: true,
                    recurringPaymentReminders: true,
                    debtReminders: false,
                });
                assert.equal((await preferences.findReminderSettings([])).size, 0);
            }));

        void test("R13: deleteByUser borra solo la fila de ese usuario y es idempotente", () =>
            withRepos(async (repos) => {
                const preferences = repos.userPreferencesRepository;
                await preferences.save(stored(DEMO_USER_ID, { currency: "USD" }));
                await preferences.save(stored(OTHER_USER_ID, { currency: "EUR" }));
                await preferences.deleteByUser(DEMO_USER_ID);
                await preferences.deleteByUser(DEMO_USER_ID);
                await preferences.deleteByUser(GHOST);
                assert.deepEqual((await preferences.findByUser(DEMO_USER_ID)).explicit, {});
                assert.deepEqual((await preferences.findByUser(OTHER_USER_ID)).explicit, { currency: "EUR" });
            }));

        void test("R9: el rollback de la unidad de trabajo descarta el guardado", () =>
            withRepos(async (repos) => {
                const preferences = repos.userPreferencesRepository;
                await preferences.save(stored(DEMO_USER_ID, { currency: "USD" }));
                await assert.rejects(() =>
                    repos.unitOfWork.run(async () => {
                        await preferences.save(stored(DEMO_USER_ID, { currency: "EUR", theme: "DARK" }, T1));
                        await preferences.save(stored(OTHER_USER_ID, { currency: "GBP" }, T1));
                        throw new Error("rollback");
                    }),
                );
                assert.deepEqual((await preferences.findByUser(DEMO_USER_ID)).explicit, { currency: "USD" });
                assert.deepEqual((await preferences.findByUser(OTHER_USER_ID)).explicit, {});
            }));

        void test("R10: una fila con valores ya inválidos se lee tolerante, sin error", () =>
            withRepos(async (repos) => {
                await repos.userPreferencesRepository.save(
                    UserPreferences.restore({
                        userId: DEMO_USER_ID,
                        raw: { currency: "USD", theme: "DARK" },
                        updatedAt: T0,
                    }),
                );
                const found = await repos.userPreferencesRepository.findByUser(DEMO_USER_ID);
                assert.equal(found.effective().currency, "USD");
            }));
    });
}
