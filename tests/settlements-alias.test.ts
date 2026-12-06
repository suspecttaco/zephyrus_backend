import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor, Body } from "./support/entities-support.js";

interface Observation {
    label: string;
    status: number;
    headers: Record<string, string | null>;
    body: unknown;
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;

function normalize(observations: Observation[]): Observation[] {
    const seen = new Map<string, string>();
    return observations.map((observation) => {
        const text = JSON.stringify(observation)
            .replace(UUID, (id) => {
                if (!seen.has(id)) seen.set(id, `<id${String(seen.size + 1)}>`);
                return seen.get(id) ?? id;
            })
            .replace(ISO, "<date>");
        return JSON.parse(text) as Observation;
    });
}

async function runScenario(path: string): Promise<Observation[]> {
    const observations: Observation[] = [];
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const lector = await app.actor(UserRole.READER);
        const ajeno = await app.actor();
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const group = await app.seedGroup(ana.user, [
            [beto.user, GroupRole.MEMBER],
            [lector.user, GroupRole.READER],
        ]);
        const seen = async (label: string, method: string, url: string, who?: Actor, body?: unknown): Promise<Body> => {
            const reply = await app.call(method, url, who, body);
            observations.push({
                label,
                status: reply.status,
                headers: { cache: reply.headers.get("cache-control"), allow: reply.headers.get("allow") },
                body: reply.body,
            });
            return reply.body;
        };
        const base = `/api/v1/${path}`;
        const payload = (overrides: Body = {}): Body => ({
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: ana.user.id,
            amountInCents: 400,
            notes: "n",
            ...overrides,
        });

        const created = await seen("alta", "POST", base, beto, payload());
        const item = `${base}/${String(created.id)}`;
        await seen(
            "alta a nombre de otro deudor",
            "POST",
            base,
            beto,
            payload({ fromUserId: ana.user.id, toUserId: beto.user.id }),
        );
        await seen("alta con los mismos usuarios", "POST", base, beto, payload({ toUserId: beto.user.id }));
        await seen("alta con cuerpo vacío", "POST", base, beto, {});
        await seen("alta como lector", "POST", base, lector, payload({ fromUserId: lector.user.id }));
        await seen("alta anónima", "POST", base, undefined, payload());
        await seen("lista", "GET", `${base}?grupo=${group.id}`, lector);
        await seen(
            "lista pendiente",
            "GET",
            `${base}?grupo=${group.id}&pendiente=true&sortBy=amountInCents&order=DESC`,
            ana,
        );
        await seen("lista cerrada", "GET", `${base}?grupo=${group.id}&pendiente=false`, ana);
        await seen("lista sin grupo", "GET", base, ana);
        await seen("lista con grupo inválido", "GET", `${base}?grupo=1`, ana);
        await seen("lista anónima", "GET", `${base}?grupo=${group.id}`);
        await seen("lista de un ajeno", "GET", `${base}?grupo=${group.id}`, ajeno);
        await seen("lista de un hogar inexistente", "GET", `${base}?grupo=${randomUUID()}`, admin);
        await seen("detalle", "GET", item, lector);
        await seen("detalle inexistente", "GET", `${base}/${randomUUID()}`, admin);
        await seen("detalle de un ajeno", "GET", item, ajeno);
        await seen("edición", "PATCH", item, beto, { notes: null, amountInCents: 450 });
        await seen("edición con estado", "PATCH", item, beto, { status: "NOTIFIED" });
        await seen("edición de un lector", "PATCH", item, lector, { notes: "x" });
        await seen("método no permitido en la colección", "PUT", base, ana, {});
        await seen("método no permitido en el recurso", "PUT", item, ana, {});
        await seen("método no permitido anónimo", "PUT", base, undefined, {});
        await seen("borrado", "DELETE", item, beto);
        await seen("detalle tras borrar", "GET", item, beto);
    });
    return normalize(observations);
}

void test("las rutas liquidaciones y liquidacionpagos responden igual en estado, cuerpo y cabeceras", async () => {
    const original = await runScenario("liquidacionpagos");
    const alias = await runScenario("liquidaciones");
    assert.equal(original.length, alias.length);
    for (const [index, step] of original.entries()) assert.deepEqual(alias[index], step, step.label);
    assert.deepEqual(
        original.map((step) => step.status),
        [
            201, 403, 422, 400, 403, 401, 200, 200, 200, 400, 400, 401, 403, 404, 200, 404, 403, 200, 400, 403, 405,
            405, 401, 204, 404,
        ],
    );
});

void test("un recurso creado por una ruta se lee, edita y borra por la otra", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
        const created = await app.call("POST", "/api/v1/liquidaciones", beto, {
            groupId: group.id,
            fromUserId: beto.user.id,
            toUserId: ana.user.id,
            amountInCents: 250,
        });
        assert.equal(created.status, 201);
        const id = String(created.body.id);
        const viaOriginal = await app.call("GET", `/api/v1/liquidacionpagos/${id}`, ana);
        assert.deepEqual(viaOriginal.body, created.body);
        const listed = await app.call("GET", `/api/v1/liquidacionpagos?grupo=${group.id}`, ana);
        assert.deepEqual(
            (listed.body.data as Body[]).map((row) => row.id),
            [id],
        );
        assert.equal(
            (await app.call("PATCH", `/api/v1/liquidacionpagos/${id}`, beto, { notes: "por la otra" })).status,
            200,
        );
        assert.equal((await app.call("GET", `/api/v1/liquidaciones/${id}`, ana)).body.notes, "por la otra");
        assert.equal((await app.call("DELETE", `/api/v1/liquidaciones/${id}`, beto)).status, 204);
        assert.equal((await app.call("GET", `/api/v1/liquidacionpagos/${id}`, beto)).status, 404);
    });
});

void test("el método no permitido en el alias anuncia los métodos autorizados en Allow", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const response = await app.send("PUT", "/api/v1/liquidaciones", { token: ana.token, body: {} });
        assert.equal(response.status, 405);
        assert.equal(response.headers.get("allow"), "GET, HEAD, POST");
        const item = await app.send("PUT", `/api/v1/liquidaciones/${randomUUID()}`, { token: ana.token, body: {} });
        assert.equal(item.headers.get("allow"), "GET, HEAD, PATCH, DELETE");
    });
});
