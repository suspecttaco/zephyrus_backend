import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { forgeToken, validClaims, fakeClock, VALID_HEADER } from "./support/auth-support.js";
import { allRecords } from "./support/audit-log.js";
import { malformedIds, missingIds, operations, personalWorld } from "./support/personal-finance-world.js";
import type { Operation, PersonalWorld } from "./support/personal-finance-world.js";

async function withWorld(run: (world: PersonalWorld) => Promise<void>): Promise<void> {
    const world = await personalWorld();
    try {
        await run(world);
    } finally {
        await world.app.close();
    }
}

async function send(world: PersonalWorld, operation: Operation, token: string | null) {
    return world.app.api(operation.path, { method: operation.method, body: operation.body, token });
}

interface Fingerprint {
    status: number;
    body: string;
    length: string | null;
    headers: [string, string][];
}

async function fingerprint(response: Response): Promise<Fingerprint> {
    const body = await response.text();
    return {
        status: response.status,
        body,
        length: response.headers.get("content-length"),
        headers: [...response.headers.entries()].filter(([name]) => name !== "date" && name !== "x-request-id").sort(),
    };
}

function forged(world: PersonalWorld, cause: string): string | null {
    const clock = fakeClock();
    const sub = world.owner.user.id;
    switch (cause) {
        case "ausente":
            return null;
        case "malformado":
            return "esto-no-es-un-jwt";
        case "firma alterada":
            return `${world.owner.token.slice(0, -4)}AAAA`;
        case "firmado con otro secreto":
            return forgeToken(VALID_HEADER, validClaims(clock, { sub }), "otro-secreto-0123456789-abcdefghijklmnop");
        case "expirado":
            return forgeToken(VALID_HEADER, validClaims(clock, { sub, exp: clock.seconds() - 3600 }));
        case "alg none":
            return forgeToken({ alg: "none", typ: "at+jwt" }, validClaims(clock, { sub }), null);
        default:
            throw new Error(cause);
    }
}

const CAUSES = ["ausente", "malformado", "firma alterada", "firmado con otro secreto", "expirado", "alg none"];

void test("las once operaciones responden 401 con WWW-Authenticate a un token ausente, malformado, alterado, ajeno, expirado o alg none", async () => {
    await withWorld(async (world) => {
        for (const operation of operations(world.ids)) {
            for (const cause of CAUSES) {
                const response = await send(world, operation, forged(world, cause));
                assert.equal(response.status, 401, `${operation.name} ${cause}`);
                assert.equal(response.headers.get("www-authenticate"), "Bearer", `${operation.name} ${cause}`);
                await response.arrayBuffer();
            }
        }
        const kept = await world.app.api(`/accounts/${world.ids.account}`);
        assert.equal(kept.status, 200);
        assert.equal(((await kept.json()) as { name: string }).name, "Cartera");
    });
});

void test("un token revocado por el cierre de sesión ya no abre las cuentas de su dueño y uno nuevo sí", async () => {
    await withWorld(async (world) => {
        const login = await world.app.api("/accounts");
        assert.equal(login.status, 200);
        await login.arrayBuffer();
        const closed = await world.app.api("/auth/logout", { method: "POST", body: {} });
        assert.equal(closed.status, 204);
        for (const operation of operations(world.ids)) {
            const response = await send(world, operation, world.owner.token);
            assert.equal(response.status, 401, operation.name);
            await response.arrayBuffer();
        }
        const fresh = await world.app.tokenOf(world.owner.user);
        assert.equal((await world.app.api("/accounts", { token: fresh })).status, 200);
    });
});

void test("un READER recibe 403 forbidden en toda escritura, exista o no el recurso, y 200 en lecturas propias", async () => {
    await withWorld(async (world) => {
        const own = (await (
            await world.app.api("/accounts", { method: "GET", token: world.reader.token })
        ).json()) as unknown[];
        assert.deepEqual(own, []);
        for (const ids of [world.ids, missingIds(), malformedIds]) {
            for (const operation of operations(ids).filter((entry) => entry.write)) {
                const response = await send(world, operation, world.reader.token);
                const body = (await response.json()) as { error: { code: string } };
                assert.equal(response.status, 403, operation.name);
                assert.equal(body.error.code, "forbidden", operation.name);
            }
        }
        const stillThere = await world.app.api(`/accounts/${world.ids.account}`);
        assert.equal(stillThere.status, 200);
    });
});

void test("lo ajeno, lo inexistente y lo mal formado dan el mismo 404, también al administrador global", async () => {
    await withWorld(async (world) => {
        const upper = {
            account: world.ids.account.toUpperCase(),
            movement: world.ids.movement.toUpperCase(),
            purchase: world.ids.purchase.toUpperCase(),
        };
        const byName = (ids: Parameters<typeof operations>[0], name: string): Operation => {
            const found = operations(ids).find((entry) => entry.name === name);
            assert.ok(found, name);
            return found;
        };
        const collection = ["GET /accounts", "POST /accounts"];
        for (const actor of [world.stranger, world.admin]) {
            for (const expected of operations(missingIds()).filter((entry) => !collection.includes(entry.name))) {
                const baseline = await fingerprint(await send(world, expected, actor.token));
                assert.equal(baseline.status, 404, `${expected.name} inexistente`);
                assert.equal((JSON.parse(baseline.body) as { error: { code: string } }).error.code, "not_found");
                for (const ids of [world.ids, upper, malformedIds]) {
                    const probe = byName(ids, expected.name);
                    const seen = await fingerprint(await send(world, probe, actor.token));
                    assert.equal(seen.status, 404, `${probe.name} ${probe.path}`);
                    assert.equal(seen.body, baseline.body, probe.name);
                    assert.equal(seen.length, baseline.length, probe.name);
                    assert.deepEqual(seen.headers, baseline.headers, probe.name);
                }
            }
        }
        const intact = await world.app.api(`/accounts/${world.ids.account}/movements`);
        assert.equal(((await intact.json()) as { total: number }).total, 1);
        const account = (await (await world.app.api(`/accounts/${world.ids.account}`)).json()) as { name: string };
        assert.equal(account.name, "Cartera");
    });
});

void test("una transferencia hacia una cuenta ajena es 404 y no deja ningún efecto", async () => {
    await withWorld(async (world) => {
        const transfer = (destinationAccountId: string) => ({
            method: "POST",
            body: { type: "TRANSFER", amountInCents: 500, description: "Prestamo", destinationAccountId },
        });
        const path = `/accounts/${world.ids.account}/movements`;
        const toForeign = await world.app.api(path, transfer(world.ids.strangerAccount));
        const toMissing = await world.app.api(path, transfer(randomUUID()));
        assert.equal(toForeign.status, 404);
        assert.equal(await toForeign.text(), await toMissing.text());
        const account = (await (await world.app.api(`/accounts/${world.ids.account}`)).json()) as {
            balanceInCents: number;
        };
        assert.equal(account.balanceInCents, 10_000);
        const victim = (await (
            await world.app.api(`/accounts/${world.ids.strangerAccount}`, { token: world.stranger.token })
        ).json()) as { balanceInCents: number };
        assert.equal(victim.balanceInCents, 0);
        const own = await world.app.api(path, transfer(world.ids.other));
        assert.equal(own.status, 201);
    });
});

void test("el listado devuelve solo las cuentas del propio usuario, también al administrador global", async () => {
    await withWorld(async (world) => {
        const idsOf = async (token: string): Promise<string[]> =>
            ((await (await world.app.api("/accounts", { token })).json()) as { id: string }[])
                .map((item) => item.id)
                .sort();
        assert.deepEqual(await idsOf(world.owner.token), [world.ids.account, world.ids.other, world.ids.card].sort());
        assert.deepEqual(await idsOf(world.stranger.token), [world.ids.strangerAccount]);
        assert.deepEqual(await idsOf(world.admin.token), []);
    });
});

void test("un método no soportado responde 405 con Allow solo a quien tiene permiso y 401 al anónimo", async () => {
    await withWorld(async (world) => {
        const routes: [string, string, string][] = [
            ["/accounts", "PATCH", "GET, HEAD, POST"],
            [`/accounts/${world.ids.account}`, "POST", "GET, HEAD, PUT, DELETE"],
            [`/accounts/${world.ids.account}/movements`, "DELETE", "GET, HEAD, POST"],
            [`/accounts/${world.ids.account}/movements/${world.ids.movement}`, "PATCH", "GET, HEAD, PUT, DELETE"],
            [`/installment-purchases/${world.ids.purchase}/cancel`, "GET", "POST"],
        ];
        for (const [path, method, allow] of routes) {
            const allowed = await world.app.api(path, { method });
            assert.equal(allowed.status, 405, `${method} ${path}`);
            assert.equal(allowed.headers.get("allow"), allow, `${method} ${path}`);
            const anonymous = await world.app.api(path, { method, token: null });
            assert.equal(anonymous.status, 401, `${method} ${path}`);
            assert.equal(anonymous.headers.get("allow"), null, `${method} ${path}`);
        }
    });
});

void test("la cuenta creada pertenece al usuario del token y la bitácora registra a ese usuario", async () => {
    await withWorld(async (world) => {
        const created = await world.app.api("/accounts", {
            method: "POST",
            token: world.stranger.token,
            body: { name: "De la ajena", type: "CASH" },
        });
        const account = (await created.json()) as { id: string; userId: string };
        assert.equal(account.userId, world.stranger.user.id);
        const records = await allRecords(world.app.repos.auditLogRepository);
        const entry = records.find((record) => record.kind === "domain" && record.entry.entityId === account.id);
        assert.ok(entry);
        assert.equal(entry.entry.actorId, world.stranger.user.id);
        const forgedOwner = await world.app.api("/accounts", {
            method: "POST",
            body: { name: "Suplantada", type: "CASH", userId: world.stranger.user.id },
        });
        assert.equal(forgedOwner.status, 400);
    });
});
