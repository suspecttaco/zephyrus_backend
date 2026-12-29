import { test } from "node:test";
import assert from "node:assert/strict";
import { startEntitiesApp } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { joinByInvitation } from "./support/invitations.js";

const PASSWORD = "Clave-Prestamos-1234";

void test("R18: el flujo completo de prestamos sobre el servidor real en memoria", async () => {
    const app = await startEntitiesApp();
    try {
        const call = async (method: string, route: string, token?: string, body?: unknown) => {
            const response = await app.send(method, route, { token, body });
            const text = await response.text();
            return { status: response.status, body: (text ? JSON.parse(text) : {}) as Body };
        };
        const join = async (name: string) => {
            const email = `${name}-prestamos@example.test`;
            const registered = await call("POST", "/api/v1/auth/register", undefined, {
                email,
                password: PASSWORD,
                name,
            });
            assert.equal(registered.status, 201, JSON.stringify(registered.body));
            const login = await call("POST", "/api/v1/auth/login", undefined, { email, password: PASSWORD });
            const token = String(login.body.accessToken);
            const me = await call("GET", "/api/v1/auth/me", token);
            return { token, id: ((me.body.data ?? me.body) as { id: string }).id };
        };
        const ana = await join("ana");
        const beto = await join("beto");
        const lector = await join("lector");
        const ajeno = await join("ajeno");
        const group = String((await call("POST", "/api/v1/grupohogares", ana.token, { name: "Casa" })).body.id);
        for (const [who, role] of [
            [beto, "MEMBER"],
            [lector, "READER"],
        ] as const) {
            await joinByInvitation(
                (path, body) => call("POST", path, ana.token, body),
                (path, body) => call("POST", path, who.token, body),
                group,
                role,
            );
        }
        const balance = async () =>
            (await call("GET", `/api/v1/grupos/${group}/balance`, ana.token)).body.data as Body[];
        const body = (amountInCents: number, extra: Body = {}) => ({
            groupId: group,
            lenderId: ana.id,
            borrowerId: beto.id,
            amountInCents,
            description: "Prestamo",
            ...extra,
        });

        const created = await call("POST", "/api/v1/prestamos", ana.token, body(10000));
        assert.equal(created.status, 201, JSON.stringify(created.body));
        const id = String(created.body.id);
        assert.equal(created.body.status, "ACTIVE");
        assert.equal(created.body.remainingInCents, 10000);
        assert.deepEqual(await balance(), [{ debtorId: beto.id, creditorId: ana.id, amountInCents: 10000 }]);

        assert.equal(
            (await call("POST", "/api/v1/prestamos", ana.token, body(100, { borrowerId: ana.id }))).status,
            422,
        );
        assert.equal((await call("POST", "/api/v1/prestamos", ana.token, {})).status, 400);
        assert.equal((await call("POST", "/api/v1/prestamos", ajeno.token, body(100))).status, 403);
        assert.equal((await call("POST", "/api/v1/prestamos", lector.token, body(100))).status, 403);
        assert.equal((await call("GET", `/api/v1/prestamos/${id}`, ajeno.token)).status, 403);

        const partial = await call("POST", `/api/v1/prestamos/${id}/abonos`, beto.token, { amountInCents: 4000 });
        assert.equal(partial.status, 201, JSON.stringify(partial.body));
        assert.equal(partial.body.remainingInCents, 6000);
        assert.deepEqual(await balance(), [{ debtorId: beto.id, creditorId: ana.id, amountInCents: 6000 }]);
        assert.equal(
            (await call("POST", `/api/v1/prestamos/${id}/abonos`, beto.token, { amountInCents: 6001 })).status,
            409,
        );

        const liquidated = await call("POST", `/api/v1/prestamos/${id}/liquidar`, ana.token, {});
        assert.equal(liquidated.status, 200, JSON.stringify(liquidated.body));
        assert.equal(liquidated.body.status, "PAID");
        assert.deepEqual(await balance(), []);
        assert.equal((await call("POST", `/api/v1/prestamos/${id}/liquidar`, ana.token, {})).status, 409);
        assert.equal(
            (await call("POST", `/api/v1/prestamos/${id}/abonos`, beto.token, { amountInCents: 1 })).status,
            409,
        );
        const payments = await call("GET", `/api/v1/prestamos/${id}/abonos`, ana.token);
        assert.equal(payments.body.total, 2);
    } finally {
        await app.close();
    }
});
