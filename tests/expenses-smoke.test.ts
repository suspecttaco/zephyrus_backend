import { test } from "node:test";
import assert from "node:assert/strict";
import { startAuthTestApp } from "./support/auth-app-support.js";
import { readJson } from "./helpers.js";

void test("R13: flujo de cuentas y gastos con folios consecutivos, aislamiento entre usuarios y rutas heredadas en 404", async () => {
    const app = await startAuthTestApp();
    try {
        const credentials = { email: "smoke-n4@example.com", password: "Clave1234", name: "Ana" };
        assert.equal((await app.register(credentials)).status, 201);
        const login = await app.login({ email: credentials.email, password: credentials.password });
        assert.equal(login.status, 200);
        const token = (await readJson(login)).accessToken as string;
        const as = (method: string, route: string, body?: unknown, bearer: string | null = token) =>
            fetch(`${app.baseURL}/api/v1${route}`, {
                method,
                headers: {
                    ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });

        const account = await readJson(await as("POST", "/accounts", { name: "Cartera", type: "CASH" }));
        const income = await as("POST", `/accounts/${String(account.id)}/movements`, {
            type: "INCOME",
            amountInCents: 5_000,
            description: "Nomina",
        });
        assert.equal(income.status, 201);
        assert.equal((await readJson(await as("GET", `/accounts/${String(account.id)}`))).balanceInCents, 5_000);

        const home = await readJson(await as("POST", "/grupohogares", { name: "Casa" }));
        const categories = await readJson(await as("GET", "/categoriagastos?limit=1"));
        const category = (categories.data as { id: string }[])[0].id;
        const base = { groupId: home.id, categoryId: category, description: "Compra", amountInCents: 100 };
        const me = (await readJson(await as("GET", "/auth/me"))).id;
        const split = [{ userId: me, amountInCents: 100 }];

        const first = await as("POST", "/expenses", { ...base, split });
        assert.equal(first.status, 201);
        const firstBody = await readJson(first);
        assert.equal(firstBody.folio, "GAS-000001");
        const list = await readJson(await as("GET", `/expenses?grupo=${String(home.id)}`));
        assert.equal(list.total, 1);
        const one = await readJson(await as("GET", `/expenses/${String(firstBody.id)}`));
        assert.equal(one.folio, "GAS-000001");
        const second = await readJson(await as("POST", "/gastos", { ...base, split }));
        assert.equal(second.folio, "GAS-000002");
        const cross = await readJson(await as("GET", `/gastos/${String(firstBody.id)}`));
        assert.equal(cross.folio, "GAS-000001");

        const stranger = await readJson(
            await app.register({ email: "otro-n4@example.com", password: "Clave1234", name: "Beto" }),
        );
        const strangerToken = stranger.accessToken as string;
        assert.equal((await as("GET", `/accounts/${String(account.id)}`, undefined, strangerToken)).status, 404);
        assert.equal((await as("GET", "/accounts", undefined, null)).status, 401);
        assert.equal((await fetch(`${app.baseURL}/api/accounts`)).status, 404);
    } finally {
        await app.close();
    }
});
