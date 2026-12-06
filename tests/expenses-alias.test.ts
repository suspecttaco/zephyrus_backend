import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupRole } from "../src/domain/enums.js";
import { TransactionRetriesExhaustedError } from "../src/domain/errors.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";

interface Step {
    label: string;
    status: number;
    allow: string | null;
    body: string;
}

const PREFIXES = [
    { path: "/api/v1/gastos", split: "repartir" },
    { path: "/api/v1/expenses", split: "split" },
] as const;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g;

function normalizer(): (text: string) => string {
    const seen = new Map<string, string>();
    return (text) =>
        text.replace(ISO, "<date>").replace(UUID, (id) => {
            if (!seen.has(id)) seen.set(id, `<id${String(seen.size)}>`);
            return seen.get(id) ?? id;
        });
}

async function scenario(prefix: (typeof PREFIXES)[number], crash: { on: boolean }): Promise<Step[]> {
    const steps: Step[] = [];
    const normalize = normalizer();
    await withEntities(
        async (app: EntitiesApp) => {
            const ana = await app.actor();
            const beto = await app.actor();
            const lector = await app.actor();
            const ajeno = await app.actor();
            const group = await app.seedGroup(ana.user, [
                [beto.user, GroupRole.MEMBER],
                [lector.user, GroupRole.READER],
            ]);
            const categoryId = await app.firstCategoryId();
            const expense = (extra: Body = {}): Body => ({
                groupId: group.id,
                categoryId,
                description: "Super",
                amountInCents: 1000,
                split: [
                    { userId: ana.user.id, amountInCents: 600 },
                    { userId: beto.user.id, amountInCents: 400 },
                ],
                ...extra,
            });
            const split = (extra: Body = {}): Body => ({
                groupId: group.id,
                categoryId,
                description: "Reparto",
                amountInCents: 1000,
                splitType: "equal",
                participants: [{ userId: ana.user.id }, { userId: beto.user.id }],
                ...extra,
            });
            const call = async (label: string, method: string, path: string, who?: Actor, body?: unknown) => {
                const reply = await app.call(method, `${prefix.path}${path}`, who, body);
                steps.push({
                    label,
                    status: reply.status,
                    allow: reply.headers.get("allow"),
                    body: normalize(JSON.stringify(reply.body)),
                });
                return reply;
            };
            const created = await call("crear", "POST", "", beto, expense());
            const id = String(created.body.id);
            await call("crear 2", "POST", "", ana, expense({ description: "Luz", amountInCents: 500, split: [] }));
            await call("repartir", "POST", `/${prefix.split}`, ana, split());
            await call("listar", "GET", `?grupo=${group.id}`, lector);
            await call("listar filtrado", "GET", `?grupo=${group.id}&categoria=${categoryId}&limit=1&page=2`, ana);
            await call("listar ordenado", "GET", `?grupo=${group.id}&sortBy=amountInCents&order=asc`, ana);
            await call("leer", "GET", `/${id}`, lector);
            await call("parchear", "PATCH", `/${id}`, ana, { description: "Editado" });
            await call("parchear folio", "PATCH", `/${id}`, ana, { folio: "GAS-000009" });
            await call("clave desconocida", "POST", "", beto, expense({ extra: 1 }));
            await call("sin token", "GET", `/${id}`);
            await call("lector escribe", "POST", "", lector, expense());
            await call("ajeno lee", "GET", `/${id}`, ajeno);
            await call("ajeno lista", "GET", `?grupo=${group.id}`, ajeno);
            await call("inexistente", "GET", `/${randomUUID()}`, ana);
            await call("mal formado", "GET", "/no-es-uuid", ana);
            await call("categoria inexistente", "POST", "", beto, expense({ categoryId: randomUUID() }));
            await call(
                "reparto invalido",
                "POST",
                `/${prefix.split}`,
                ana,
                split({ splitType: "percentage", participants: [{ userId: ana.user.id, basisPoints: 9000 }] }),
            );
            crash.on = true;
            await call("conflicto alta", "POST", "", beto, expense());
            await call("conflicto reparto", "POST", `/${prefix.split}`, ana, split());
            await call("conflicto edicion", "PATCH", `/${id}`, ana, { description: "Otra" });
            crash.on = false;
            await call("metodo no soportado coleccion", "PUT", "", ana, {});
            await call("metodo no soportado item", "PUT", `/${id}`, ana, {});
            await call("metodo no soportado reparto", "GET", `/${prefix.split}`, ana);
            await call("metodo no soportado anonimo", "PUT", "", undefined, {});
            await call("borrar", "DELETE", `/${id}`, ana);
            await call("leer borrado", "GET", `/${id}`, ana);
            await call("crear tras borrar", "POST", "", beto, expense());
        },
        (repos) => ({
            unitOfWork: {
                run: (operation) =>
                    crash.on
                        ? Promise.reject(new TransactionRetriesExhaustedError(3, "40001"))
                        : repos.unitOfWork.run(operation),
                afterCommit: (hook) => {
                    repos.unitOfWork.afterCommit(hook);
                },
            },
        }),
    );
    return steps;
}

void test("/expenses responde igual que /gastos en alta, lectura, listado, edición, borrado, reparto y errores", async () => {
    const [gastos, expenses] = await Promise.all(PREFIXES.map((prefix) => scenario(prefix, { on: false })));
    assert.deepEqual(expenses, gastos);
    const byLabel = new Map(gastos.map((step) => [step.label, step]));
    const statusOf = (label: string): number | undefined => byLabel.get(label)?.status;
    assert.deepEqual(
        [
            "crear",
            "repartir",
            "listar",
            "leer",
            "parchear",
            "clave desconocida",
            "sin token",
            "lector escribe",
            "ajeno lee",
            "inexistente",
            "mal formado",
            "categoria inexistente",
            "reparto invalido",
            "conflicto alta",
            "conflicto reparto",
            "conflicto edicion",
            "metodo no soportado coleccion",
            "borrar",
            "leer borrado",
        ].map(statusOf),
        [201, 201, 200, 200, 200, 400, 401, 403, 403, 403, 403, 422, 422, 409, 409, 409, 405, 204, 404],
    );
    assert.equal(byLabel.get("metodo no soportado coleccion")?.allow, "GET, HEAD, POST");
    assert.equal(byLabel.get("metodo no soportado item")?.allow, "GET, HEAD, PATCH, DELETE");
    assert.equal(byLabel.get("metodo no soportado reparto")?.allow, "POST");
    assert.equal(byLabel.get("metodo no soportado anonimo")?.status, 401);
});

void test("un gasto creado por un prefijo se lee, edita y borra por el otro", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const group = await app.seedGroup(ana.user);
        const categoryId = await app.firstCategoryId();
        const body = {
            groupId: group.id,
            categoryId,
            description: "Cruzado",
            amountInCents: 700,
            split: [{ userId: ana.user.id, amountInCents: 700 }],
        };
        const viaGastos = await app.call("POST", "/api/v1/gastos", ana, body);
        const viaExpenses = await app.call("POST", "/api/v1/expenses", ana, body);
        assert.deepEqual([viaGastos.status, viaExpenses.status], [201, 201]);
        const readCross = await app.call("GET", `/api/v1/expenses/${String(viaGastos.body.id)}`, ana);
        assert.deepEqual(readCross.body, viaGastos.body);
        const readBack = await app.call("GET", `/api/v1/gastos/${String(viaExpenses.body.id)}`, ana);
        assert.deepEqual(readBack.body, viaExpenses.body);
        const edited = await app.call("PATCH", `/api/v1/gastos/${String(viaExpenses.body.id)}`, ana, {
            description: "Editado",
        });
        assert.equal(edited.status, 200);
        assert.equal(
            (await app.call("GET", `/api/v1/expenses/${String(viaExpenses.body.id)}`, ana)).body.description,
            "Editado",
        );
        assert.equal((await app.call("DELETE", `/api/v1/expenses/${String(viaGastos.body.id)}`, ana)).status, 204);
        assert.equal((await app.call("GET", `/api/v1/gastos/${String(viaGastos.body.id)}`, ana)).status, 404);
        const listed = await app.call("GET", `/api/v1/expenses?grupo=${group.id}`, ana);
        assert.deepEqual(
            (listed.body.data as Body[]).map((row) => row.folio),
            ["GAS-000002"],
        );
    });
});
