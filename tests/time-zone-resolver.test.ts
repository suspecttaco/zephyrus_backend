import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { PreferencesTimeZoneResolver, fixedTimeZoneResolver } from "../src/application/time-zone-resolver.js";
import { UserPreferences } from "../src/domain/entities/user-preferences.js";
import type { IUserPreferencesRepository } from "../src/domain/repositories/user-preferences-repository.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";

const NOW = new Date("2026-12-12T18:00:00Z");

function setup() {
    const repos = createMemoryRepositories({ seedCatalog: false });
    const calls: string[] = [];
    const counting: Pick<IUserPreferencesRepository, "findByUser" | "findTimeZones"> = {
        findByUser: (id) => {
            calls.push("findByUser");
            return repos.userPreferencesRepository.findByUser(id);
        },
        findTimeZones: (ids) => {
            calls.push("findTimeZones");
            return repos.userPreferencesRepository.findTimeZones(ids);
        },
    };
    const store = async (userId: string, timeZone: string): Promise<void> => {
        const { preferences } = UserPreferences.empty(userId).apply({ timeZone }, NOW);
        await repos.userPreferencesRepository.save(preferences);
    };
    return { repos, calls, resolver: new PreferencesTimeZoneResolver(counting), store };
}

void test("N81 R17: forUser cuesta una lectura por clave y devuelve el defecto sin preferencias", async () => {
    const { resolver, calls, store } = setup();
    const withZone = randomUUID();
    await store(withZone, "America/Mazatlan");
    assert.equal(await resolver.forUser(withZone), "America/Mazatlan");
    assert.deepEqual(calls, ["findByUser"]);
    calls.length = 0;
    assert.equal(await resolver.forUser(randomUUID()), "America/Mexico_City");
    assert.deepEqual(calls, ["findByUser"]);
});

void test("N81 R17: forUsers resuelve toda la tanda con una sola consulta y trae todos los ids pedidos", async () => {
    const { resolver, calls, store } = setup();
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    await store(a, "America/Mazatlan");
    await store(b, "UTC");
    const zones = await resolver.forUsers([a, b, c, a.toUpperCase()]);
    assert.deepEqual(calls, ["findTimeZones"]);
    assert.equal(zones.size, 3);
    assert.equal(zones.get(a), "America/Mazatlan");
    assert.equal(zones.get(b), "UTC");
    assert.equal(zones.get(c), "America/Mexico_City");
});

void test("N81 R11: forUsers vacio no consulta nada", async () => {
    const { resolver, calls } = setup();
    assert.equal((await resolver.forUsers([])).size, 0);
    assert.deepEqual(calls, []);
});

void test("N81 R16: la zona retirada del catalogo o una clave ajena en el JSONB vuelven al defecto", async () => {
    const { repos, resolver } = setup();
    const id = randomUUID();
    const restored = UserPreferences.restore({
        userId: id,
        raw: { timeZone: "Mars/Olympus", extra: 1 },
        updatedAt: NOW,
    });
    await repos.userPreferencesRepository.save(restored);
    assert.equal(await resolver.forUser(id), "America/Mexico_City");
    assert.equal((await resolver.forUsers([id])).get(id), "America/Mexico_City");
});

void test("N81 R15: el resolutor fijo responde la misma zona a todos", async () => {
    const fixed = fixedTimeZoneResolver("America/Phoenix");
    assert.equal(await fixed.forUser(randomUUID()), "America/Phoenix");
    const a = randomUUID();
    assert.equal((await fixed.forUsers([a])).get(a), "America/Phoenix");
    assert.equal(await fixedTimeZoneResolver().forUser(a), "America/Mexico_City");
});
