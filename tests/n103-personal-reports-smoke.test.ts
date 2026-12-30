import { test } from "node:test";
import assert from "node:assert/strict";
import { startTestApp } from "./helpers.js";

type Body = Record<string, unknown>;

void test("R1/R3/R9: quien se registra sin hogar consulta su balance y su distribucion por HTTP", async () => {
    const app = await startTestApp();
    try {
        let token = "";
        const call = async (path: string, body?: unknown): Promise<Body> => {
            const response = await fetch(`${app.baseURL}/api/v1${path}`, {
                method: body === undefined ? "GET" : "POST",
                headers: {
                    "content-type": "application/json",
                    ...(token === "" ? {} : { authorization: `Bearer ${token}` }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const reply = (await response.json()) as Body;
            assert.ok(response.ok, `${path}: ${JSON.stringify(reply)}`);
            return reply;
        };
        const credentials = { email: "sola@example.com", password: "Clave-Segura-1234" };
        await call("/auth/register", { name: "Sola", ...credentials });
        token = String((await call("/auth/login", credentials)).accessToken);
        const account = await call("/cuentas", { name: "Efectivo", type: "CASH" });
        const movements = `/cuentas/${String(account.id)}/movimientos`;
        await call(movements, { type: "INCOME", amountInCents: 10_000, description: "sueldo" });
        await call(movements, { type: "EXPENSE", amountInCents: 2_500, description: "super" });

        const balance = (await call("/reportes/personal/balance")).data as { personal: Body };
        assert.equal(balance.personal.netWorthInCents, 7_500);
        const spent = (await call("/reportes/personal/distribucion-gastos")).data as { personal: Body };
        assert.equal(spent.personal.totalInCents, 2_500);
    } finally {
        await app.close();
    }
});
