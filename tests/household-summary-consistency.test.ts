import { test } from "node:test";
import assert from "node:assert/strict";
import type { HouseholdProjectionRunner } from "../src/application/projections/household-projection-runner.js";
import { GroupRole } from "../src/domain/enums.js";
import { oracleSummary } from "./support/household-summary-oracle.js";
import { withProjection } from "./support/projection.js";
import {
    WINDOW,
    assertSummariesMatch,
    createExpense,
    day,
    runDeterministicScenario,
    runRandomSequence,
} from "./support/summary-scenario.js";
import type { Household, ScenarioEnv } from "./support/summary-scenario.js";
import type { EntitiesApp } from "./support/entities-support.js";

async function household(app: EntitiesApp): Promise<Household> {
    const [ana, beto, carla, dani] = [await app.actor(), await app.actor(), await app.actor(), await app.actor()];
    const group = await app.seedGroup(ana.user, [
        [beto.user, GroupRole.MEMBER],
        [carla.user, GroupRole.MEMBER],
        [dani.user, GroupRole.MEMBER],
    ]);
    const person = (actor: typeof ana) => ({ id: actor.user.id, token: actor.token });
    return {
        groupId: group.id,
        ana: person(ana),
        beto: person(beto),
        carla: person(carla),
        dani: person(dani),
    };
}

async function environment(app: EntitiesApp, runner: HouseholdProjectionRunner): Promise<ScenarioEnv> {
    const page = await app.repos.expenseCategoryRepository.list({ page: 1, limit: 3 });
    return {
        call: async (method, path, who, body) => {
            const response = await app.send(method, path, { token: who?.token, body });
            const text = await response.text();
            return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
        },
        categories: page.items.map((category) => category.id),
        settle: () => runner.idle(),
        rebuild: async () => {
            await runner.rebuild();
        },
        repos: app.repos,
    };
}

void test("R9: escenario determinista con varios hogares: la proyeccion es igual al oraculo tras cada fase y tras rebuild", async () => {
    await withProjection(async (app, runner) => {
        const env = await environment(app, runner);
        await runDeterministicScenario(env, [await household(app), await household(app)]);
    });
});

void test("R9: el filtro from/to del oraculo y del endpoint coinciden con gastos dentro y fuera de la ventana", async () => {
    await withProjection(async (app, runner) => {
        const env = await environment(app, runner);
        const h = await household(app);
        const [c0] = env.categories;
        await createExpense(env, h, h.carla, 100, c0, WINDOW.from);
        await createExpense(env, h, h.carla, 200, c0, day(14));
        await createExpense(env, h, h.carla, 400, c0, WINDOW.to);
        await createExpense(env, h, h.carla, 800, c0, day(2));
        await env.settle();
        const inside = await oracleSummary(env.repos, h.groupId, {
            from: new Date(WINDOW.from),
            to: new Date(WINDOW.to),
        });
        assert.equal(inside.expenses.totalInCents, 300);
        await assertSummariesMatch(env, [h], "ventana");
    });
});

void test("R9: una secuencia pseudoaleatoria con semilla fija mantiene la igualdad con el oraculo y con rebuild", async () => {
    await withProjection(async (app, runner) => {
        const env = await environment(app, runner);
        const households = [await household(app), await household(app)];
        const run = await runRandomSequence(env, households, { seed: 20_261_120, operations: 90, checkEvery: 15 });
        assert.ok(run.created >= 20, JSON.stringify(run));
        assert.ok(run.updated >= 3, JSON.stringify(run));
        assert.ok(run.deleted >= 3, JSON.stringify(run));
        assert.ok(run.settlements >= 5, JSON.stringify(run));
        assert.ok(run.transitions >= 3, JSON.stringify(run));
        await env.rebuild();
        await assertSummariesMatch(env, households, "tras rebuild de la secuencia");
    });
});

void test("R9: la misma semilla produce la misma secuencia y semillas distintas producen otra", async () => {
    const outcomes: string[] = [];
    for (const seed of [7, 7, 8]) {
        await withProjection(async (app, runner) => {
            const env = await environment(app, runner);
            const households = [await household(app)];
            outcomes.push(
                JSON.stringify(await runRandomSequence(env, households, { seed, operations: 30, checkEvery: 30 })),
            );
        });
    }
    assert.equal(outcomes[0], outcomes[1]);
    assert.notEqual(outcomes[0], outcomes[2]);
});
