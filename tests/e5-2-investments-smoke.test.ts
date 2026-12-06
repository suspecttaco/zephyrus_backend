import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { INVESTMENTS, withInvestmentWorld } from "./support/investment-http.js";
import { startEntitiesApp } from "./support/entities-support.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.resolve(root, "scripts", "official", "smoke_test.js");
const skip = existsSync(script) ? false : `no existe ${script}`;

async function runOfficialSmoke(
    baseURL: string,
    deliverable: string,
): Promise<{ code: number | null; lines: string[] }> {
    const url = new URL(baseURL);
    const output: string[] = [];
    const code = await new Promise<number | null>((resolve, reject) => {
        const child = spawn(process.execPath, [script, `--deliverable=${deliverable}`], {
            env: { ...process.env, HOST: url.hostname, PORT: url.port },
        });
        child.stdout.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.once("error", reject);
        child.once("close", resolve);
    });
    return { code, lines: output.join("").split("\n") };
}

void test("R19: el flujo completo de inversiones sobre el servidor real en memoria", async () => {
    await withInvestmentWorld(async (world, app) => {
        const created = await world.create(world.ana, { name: "Fondo de retiro", expectedReturn: 6.5 });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const id = String(created.body.id);
        assert.equal(created.body.status, "ACTIVE");
        assert.equal(created.body.investedInCents, 0);
        assert.equal(created.body.totalReturnInCents, 0);

        assert.equal((await world.create(world.beto)).status, 403);
        assert.equal((await world.create(world.lector)).status, 403);
        assert.equal((await world.create(world.ajeno)).status, 403);
        assert.equal((await world.create(world.ana, {})).status, 201);
        assert.equal((await app.call("POST", INVESTMENTS, world.ana, {})).status, 400);

        const account = await world.account(world.beto, 5000);
        const contributed = await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 1200 });
        assert.equal(contributed.status, 201, JSON.stringify(contributed.body));
        assert.equal(contributed.body.investedInCents, 1200);
        assert.equal("accountId" in contributed.body, false);
        assert.equal(await world.balance(world.beto, account.id), 3800);

        const rejected = await world.contribute(world.beto, id, { accountId: account.id, amountInCents: 9999 });
        assert.equal(rejected.status, 409);
        assert.equal(await world.balance(world.beto, account.id), 3800);

        const foreignAccount = await world.account(world.carla, 500);
        const foreign = await world.contribute(world.beto, id, { accountId: foreignAccount.id, amountInCents: 100 });
        assert.equal(foreign.status, 422);
        assert.equal(await world.balance(world.carla, foreignAccount.id), 500);
        assert.equal(
            (await world.contribute(world.lector, id, { accountId: account.id, amountInCents: 1 })).status,
            403,
        );

        const gained = await world.registerReturn(world.ana, id, { amountInCents: 300, description: "intereses" });
        assert.equal(gained.status, 201, JSON.stringify(gained.body));
        assert.equal(gained.body.totalReturnInCents, 300);
        assert.equal((await world.registerReturn(world.beto, id, { amountInCents: 1 })).status, 403);

        const detail = await world.get(world.carla, id);
        assert.equal(detail.status, 200);
        assert.equal(detail.body.investedInCents, 1200);
        assert.equal(detail.body.totalReturnInCents, 300);
        assert.equal((await world.get(world.ajeno, id)).status, 403);

        const contributions = await world.contributions(world.lector, id);
        assert.equal(contributions.body.total, 1);
        assert.equal((await world.returns(world.lector, id)).body.total, 1);
        assert.equal((await world.list(world.lector)).body.total, 2);
    });
});

void test("R19: el smoke oficial e5.2 sigue sin fallos con las inversiones montadas", { skip }, async () => {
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
