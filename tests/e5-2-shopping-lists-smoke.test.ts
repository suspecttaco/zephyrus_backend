import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startEntitiesApp } from "./support/entities-support.js";
import { SHOPPING_LISTS, withShoppingListWorld } from "./support/shopping-list-http.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;
const SMOKE_TIMEOUT_MS = 120_000;

// El hijo se mata siempre en finally y la espera tiene plazo: un smoke colgado no deja un proceso huérfano.
async function runOfficialSmoke(
    baseURL: string,
    deliverable: string,
): Promise<{ code: number | null; lines: string[] }> {
    const url = new URL(baseURL);
    const output: string[] = [];
    const child = spawn(process.execPath, [script, `--deliverable=${deliverable}`], {
        env: { ...process.env, HOST: url.hostname, PORT: url.port },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        const code = await Promise.race([
            new Promise<number | null>((resolve, reject) => {
                child.once("error", reject);
                child.once("close", resolve);
            }),
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`el smoke oficial superó ${String(SMOKE_TIMEOUT_MS)} ms`));
                }, SMOKE_TIMEOUT_MS);
            }),
        ]);
        return { code, lines: output.join("").split("\n") };
    } finally {
        clearTimeout(timer);
        if (child.exitCode === null) {
            const closed = new Promise<void>((resolve) =>
                child.once("close", () => {
                    resolve();
                }),
            );
            child.kill("SIGKILL");
            await closed;
        }
    }
}

void test("R18: el flujo completo de listas de compras sobre el servidor real en memoria", async () => {
    await withShoppingListWorld(async (world, app) => {
        const created = await world.create(world.beto, { name: "Súper de la semana" });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const id = String(created.body.id);
        assert.equal(created.body.status, "OPEN");
        assert.equal(created.body.itemCount, 0);

        assert.equal((await world.create(world.lector)).status, 403);
        assert.equal((await world.create(world.ajeno)).status, 403);
        assert.equal((await app.call("POST", SHOPPING_LISTS, world.beto, {})).status, 400);

        const milk = await world.addItem(world.carla, id, { name: "Leche", quantity: 2, estimatedPriceInCents: 900 });
        assert.equal(milk.status, 201, JSON.stringify(milk.body));
        assert.equal(milk.body.quantity, 2);
        assert.equal(milk.body.status, "PENDING");
        const bread = await world.addItem(world.beto, id, { name: "Pan" });
        assert.equal(bread.body.quantity, 1);
        assert.equal((await world.addItem(world.lector, id, { name: "Sal" })).status, 403);
        assert.equal((await world.addItem(world.beto, id, {})).status, 400);

        const bought = await world.purchase(world.carla, id, String(milk.body.id), { priceInCents: 1800 });
        assert.equal(bought.status, 200, JSON.stringify(bought.body));
        assert.equal(bought.body.status, "PURCHASED");
        assert.equal(bought.body.purchasedPriceInCents, 1800);
        assert.equal(bought.body.purchasedBy, world.carla.user.id);
        const again = await world.purchase(world.beto, id, String(milk.body.id), { priceInCents: 1 });
        assert.equal(again.status, 409);

        const otherList = String((await world.shoppingList({ name: "Otra" })).id);
        const foreignItem = await world.item(otherList, { name: "Ajeno" });
        assert.equal((await world.purchase(world.beto, id, String(foreignItem.id), { priceInCents: 5 })).status, 404);

        const detail = await world.get(world.lector, id);
        assert.equal(detail.status, 200);
        assert.deepEqual([detail.body.itemCount, detail.body.purchasedCount, detail.body.spentInCents], [2, 1, 1800]);
        assert.equal((await world.get(world.ajeno, id)).status, 403);
        assert.equal((await world.items(world.lector, id)).body.total, 2);
        assert.equal((await world.list(world.lector)).body.total, 2);
    });
});

void test("R18: el smoke oficial e5.2 sigue sin fallos con las listas de compras montadas", { skip }, async () => {
    const app = await startEntitiesApp();
    try {
        const { code, lines } = await runOfficialSmoke(app.baseURL, "e5.2");
        assert.deepEqual(
            lines.filter((line) => line.includes("[✗ FALLO]")),
            [],
            lines.join("\n"),
        );
        assert.equal(code, 0);
    } finally {
        await app.close();
    }
});
