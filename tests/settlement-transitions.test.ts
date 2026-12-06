import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { SettlementStatus } from "../src/domain/enums.js";
import { actorsFor } from "../src/domain/settlement-state-machine.js";
import { SETTLEMENT_TRANSITION_ROUTES } from "../src/presentation/routes/settlement-routes.js";
import { errorCode, withEntities } from "./support/entities-support.js";
import type { Actor } from "./support/entities-support.js";
import { PREFIXES, settlementWorld } from "./support/settlement-http.js";

const { CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW, VERIFIED_SETTLED, CANCELLED } = SettlementStatus;
const ALL = Object.values(SettlementStatus);

void test("R2: las cinco rutas del plan existen con los sufijos del smoke oficial", () => {
    assert.deepEqual(
        SETTLEMENT_TRANSITION_ROUTES.map(([suffix]) => suffix),
        ["calculada_pendiente", "notificada", "pagada_en_revision", "verificada_liquidada", "anulada"],
    );
});

void test("R2: las siete transiciones validas dan 200 con la liquidacion, por ambas rutas y con no-store", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app, 200);
        for (const prefix of PREFIXES) {
            const id = await world.create(40, prefix);
            const chain: [Actor, SettlementStatus][] = [
                [world.carla, NOTIFIED],
                [world.beto, PAID_UNDER_REVIEW],
                [world.carla, CALCULATED_PENDING],
                [world.carla, NOTIFIED],
                [world.beto, PAID_UNDER_REVIEW],
                [world.carla, VERIFIED_SETTLED],
            ];
            for (const [who, target] of chain) {
                const reply = await world.patch(who, id, target, undefined, prefix);
                assert.equal(reply.status, 200, `${prefix} ${target}`);
                assert.equal(reply.headers.get("cache-control"), "no-store");
                assert.equal(reply.body.status, target);
                assert.equal(reply.body.id, id);
            }
            const other = PREFIXES.find((candidate) => candidate !== prefix) ?? prefix;
            assert.equal((await world.get(id, other)).body.status, VERIFIED_SETTLED);
            for (const from of [CALCULATED_PENDING, NOTIFIED, PAID_UNDER_REVIEW]) {
                const doomed = await world.create(10, prefix);
                await world.advance(doomed, from);
                const reply = await world.patch(world.carla, doomed, CANCELLED, undefined, prefix);
                assert.equal(reply.status, 200, `${prefix} ${from} -> CANCELLED`);
                assert.equal(reply.body.status, CANCELLED);
            }
        }
    });
});

void test("R2/R1: las fechas del cuerpo siguen la maquina: paidAt al pagar, verifiedAt al verificar, rechazo las limpia", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        assert.equal((await world.patch(world.carla, id, NOTIFIED)).body.paidAt, null);
        const paid = await world.patch(world.beto, id, PAID_UNDER_REVIEW);
        assert.equal(typeof paid.body.paidAt, "string");
        assert.equal(paid.body.verifiedAt, null);
        const rejected = await world.patch(world.carla, id, CALCULATED_PENDING);
        assert.equal(rejected.body.paidAt, null);
        await world.patch(world.carla, id, NOTIFIED);
        await world.patch(world.beto, id, PAID_UNDER_REVIEW);
        const verified = await world.patch(world.carla, id, VERIFIED_SETTLED);
        assert.equal(typeof verified.body.verifiedAt, "string");
        assert.equal(typeof verified.body.paidAt, "string");
    });
});

void test("R2: otros metodos sobre las rutas de transicion responden 405 con Allow: PATCH", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        for (const prefix of PREFIXES) {
            for (const [suffix] of SETTLEMENT_TRANSITION_ROUTES) {
                for (const method of ["GET", "POST", "PUT", "DELETE"]) {
                    const reply = await app.call(method, `${prefix}/${id}/${suffix}`, world.ana);
                    assert.equal(reply.status, 405, `${method} ${prefix}/${suffix}`);
                    assert.equal(reply.headers.get("allow"), "PATCH");
                }
            }
        }
    });
});

void test("R2: el cuerpo es opcional: sin cuerpo, {} y { notes: null } dan 200", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        for (const body of [undefined, {}, { notes: null }]) {
            const id = await world.create();
            assert.equal((await world.patch(world.carla, id, NOTIFIED, body)).status, 200, JSON.stringify(body));
        }
    });
});

void test("R3: PATCH con { estado } es una transicion con el mismo resultado, por ambos prefijos", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        for (const prefix of PREFIXES) {
            const id = await world.create(10, prefix);
            const notified = await app.call("PATCH", `${prefix}/${id}`, world.carla, {
                estado: "NOTIFIED",
                notes: "aviso",
            });
            assert.equal(notified.status, 200);
            assert.equal(notified.body.status, NOTIFIED);
            assert.equal(notified.headers.get("cache-control"), "no-store");
            const entries = await world.history(id, world.ana, prefix);
            assert.equal(entries.at(-1)?.notes, "aviso");
            const paid = await app.call("PATCH", `${prefix}/${id}`, world.beto, { estado: "PAID_UNDER_REVIEW" });
            assert.equal(paid.body.status, PAID_UNDER_REVIEW);
        }
    });
});

void test("R3/R7: estado fuera del enum, de tipo erroneo, en minuscula o mezclado con edicion da 400", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const bodies: [string, unknown][] = [
            ["CONFIRMADO", { estado: "CONFIRMADO" }],
            ["numerico", { estado: 1 }],
            ["minuscula", { estado: "notified" }],
            ["nulo", { estado: null }],
            ["mezcla con amountInCents", { estado: "NOTIFIED", amountInCents: 5 }],
            ["status como sinonimo", { status: "NOTIFIED" }],
            ["estado y status", { estado: "NOTIFIED", status: "NOTIFIED" }],
            ["clave extra", { estado: "NOTIFIED", extra: true }],
            ["notes vacio", { estado: "NOTIFIED", notes: "" }],
        ];
        for (const [name, body] of bodies) {
            const reply = await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.carla, body);
            assert.equal(reply.status, 400, name);
            assert.equal(errorCode(reply), "invalid_request", name);
        }
        assert.equal((await world.get(id)).body.status, CALCULATED_PENDING);
        assert.equal((await world.history(id)).length, 1);
    });
});

void test("R3/R13: la edicion sin estado no cambia: { notes } da 200 y { amountInCents } actualiza; {} y status dan 400", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const edited = await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.beto, { notes: "x", amountInCents: 55 });
        assert.equal(edited.status, 200);
        assert.equal(edited.body.status, CALCULATED_PENDING);
        assert.equal(edited.body.amountInCents, 55);
        assert.equal((await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.beto, {})).status, 400);
        const asStatus = await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.beto, { status: "NOTIFIED" });
        assert.equal(asStatus.status, 400);
        assert.equal((await world.history(id)).length, 1);
    });
});

void test("R7: cuerpos mal formados en las rutas especificas dan 400 con details y no tocan la liquidacion", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const bodies: [string, unknown][] = [
            ["clave desconocida", { extra: 1 }],
            ["notes vacio", { notes: "" }],
            ["notes de 1001 caracteres", { notes: "x".repeat(1001) }],
            ["notes numerico", { notes: 5 }],
            ["arreglo", []],
        ];
        for (const [name, body] of bodies) {
            const reply = await world.patch(world.carla, id, NOTIFIED, body);
            assert.equal(reply.status, 400, name);
            assert.equal(errorCode(reply), "invalid_request", name);
            assert.ok(Array.isArray((reply.body.error as { details?: unknown[] }).details), name);
        }
        assert.equal((await world.get(id)).body.status, CALCULATED_PENDING);
        const long = await world.patch(world.carla, id, NOTIFIED, { notes: "x".repeat(1000) });
        assert.equal(long.status, 200);
    });
});

void test("R7: ninguna ruta de transicion emite 422", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const seen = new Set<number>();
        for (const status of ALL) {
            for (const body of [undefined, {}, { extra: 1 }]) {
                seen.add((await world.patch(world.ana, id, status, body)).status);
            }
        }
        assert.ok(!seen.has(422));
    });
});

void test("R4: sin token o con token invalido responde 401 antes de validar, tambien con cuerpo invalido", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const forged: Actor = { user: world.carla.user, token: "abc.def.ghi" };
        for (const [suffix] of SETTLEMENT_TRANSITION_ROUTES) {
            for (const who of [undefined, forged]) {
                for (const body of [undefined, {}, { extra: 1 }]) {
                    const reply = await app.call("PATCH", `${PREFIXES[0]}/${id}/${suffix}`, who, body);
                    assert.equal(reply.status, 401, suffix);
                }
            }
        }
        assert.equal(
            (await app.call("PATCH", `${PREFIXES[0]}/${id}`, undefined, { estado: "CONFIRMADO" })).status,
            401,
        );
        assert.equal((await world.get(id)).body.status, CALCULATED_PENDING);
    });
});

void test("R4: el rol global lector, quien no es del hogar, el lector del hogar y un tercero reciben 403", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        for (const who of [world.lectorGlobal, world.ajeno, world.lector, world.dani]) {
            for (const status of ALL) {
                const reply = await world.patch(who, id, status);
                assert.equal(reply.status, 403, `${who.user.id} ${status}`);
                assert.equal(errorCode(reply), "forbidden");
            }
            const general = await app.call("PATCH", `${PREFIXES[0]}/${id}`, who, { estado: "NOTIFIED" });
            assert.equal(general.status, 403);
        }
        assert.equal((await world.get(id)).body.status, CALCULATED_PENDING);
        assert.equal((await world.history(id)).length, 1);
    });
});

void test("R4: el actor equivocado recibe 403 (acreedor paga, deudor verifica o anula) y el correcto 200", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        await world.advance(id, NOTIFIED);
        assert.equal((await world.patch(world.carla, id, PAID_UNDER_REVIEW)).status, 403);
        assert.equal((await world.patch(world.beto, id, CANCELLED)).status, 403);
        assert.equal((await world.patch(world.beto, id, NOTIFIED)).status, 409);
        await world.patch(world.beto, id, PAID_UNDER_REVIEW);
        assert.equal((await world.patch(world.beto, id, VERIFIED_SETTLED)).status, 403);
        assert.equal((await world.patch(world.beto, id, CANCELLED)).status, 403);
        assert.equal((await world.patch(world.carla, id, VERIFIED_SETTLED)).status, 200);
    });
});

void test("R4: el administrador del hogar y HOUSEHOLD_ADMIN global ejecutan cualquier transicion valida y quedan como autores", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        assert.equal((await world.patch(world.ana, id, NOTIFIED)).status, 200);
        assert.equal((await world.patch(world.adminGlobal, id, PAID_UNDER_REVIEW)).status, 200);
        assert.equal((await world.patch(world.ana, id, VERIFIED_SETTLED)).status, 200);
        const authors = (await world.history(id)).map((entry) => entry.actorUserId);
        assert.deepEqual(authors, [world.ana.user.id, world.ana.user.id, world.adminGlobal.user.id, world.ana.user.id]);
    });
});

void test("R4: un 403 por actor gana a un 409 por transicion invalida", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        assert.equal((await world.patch(world.dani, id, VERIFIED_SETTLED)).status, 403);
        assert.equal((await world.patch(world.ana, id, VERIFIED_SETTLED)).status, 409);
    });
});

void test("R5: id inexistente o mal formado da 403 al miembro y 404 al administrador global, en ambas formas", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        for (const id of [randomUUID(), "1"]) {
            for (const status of ALL) {
                const member = await world.patch(world.carla, id, status);
                assert.equal(member.status, 403, `${id} ${status}`);
                const admin = await world.patch(world.adminGlobal, id, status);
                assert.equal(admin.status, 404, `${id} ${status}`);
            }
            assert.equal(
                (await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.carla, { estado: "NOTIFIED" })).status,
                403,
            );
            assert.equal(
                (await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.adminGlobal, { estado: "NOTIFIED" })).status,
                404,
            );
        }
    });
});

void test("R5: una liquidacion eliminada da 404 a los miembros y 403 a quien no pertenece al hogar", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        assert.equal((await app.call("DELETE", `${PREFIXES[0]}/${id}`, world.beto)).status, 204);
        for (const status of ALL) {
            assert.equal((await world.patch(world.carla, id, status)).status, 404, status);
        }
        assert.equal(
            (await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.carla, { estado: "NOTIFIED" })).status,
            404,
        );
        assert.equal((await world.patch(world.ajeno, id, NOTIFIED)).status, 403);
    });
});

void test("R6: los 18 pares invalidos dan 409 con un actor autorizado y no cambian liquidacion, saldo ni historial", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        let checked = 0;
        for (const from of ALL) {
            const id = await world.create(40);
            await world.advance(id, from);
            const before = JSON.stringify([(await world.get(id)).body, await world.history(id), await world.balance()]);
            for (const to of ALL) {
                if (actorsFor(from, to) !== null) continue;
                const reply = await world.patch(world.ana, id, to);
                assert.equal(reply.status, 409, `${from} -> ${to}`);
                assert.equal(errorCode(reply), "conflict");
                const general = await app.call("PATCH", `${PREFIXES[0]}/${id}`, world.ana, { estado: to });
                assert.equal(general.status, 409, `${from} -> ${to} (general)`);
                checked += 1;
            }
            const after = JSON.stringify([(await world.get(id)).body, await world.history(id), await world.balance()]);
            assert.equal(after, before, from);
        }
        assert.equal(checked, 18);
    });
});

void test("R6: el 409 no revela estados internos mas alla del mensaje fijo", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        const reply = await world.patch(world.ana, id, VERIFIED_SETTLED);
        const text = JSON.stringify(reply.body);
        for (const status of ALL) assert.ok(!text.includes(status), status);
    });
});

void test("R8: llevar a VERIFIED_SETTLED una liquidacion del CRUD reduce el saldo; intermedias y anulacion no", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        assert.deepEqual(await world.balance(), [100]);
        const id = await world.create(40);
        await world.advance(id, PAID_UNDER_REVIEW);
        assert.deepEqual(await world.balance(), [100]);
        const doomed = await world.create(40);
        await world.advance(doomed, PAID_UNDER_REVIEW);
        assert.equal((await world.patch(world.carla, doomed, CANCELLED)).status, 200);
        assert.deepEqual(await world.balance(), [100]);
        assert.equal((await world.patch(world.carla, id, VERIFIED_SETTLED)).status, 200);
        assert.deepEqual(await world.balance(), [60]);
    });
});

void test("R8: verificar 100 sobre una deuda de 60 da 409, sigue en PAID_UNDER_REVIEW y solo puede anularse", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const paid = await world.create(40);
        await world.advance(paid, VERIFIED_SETTLED);
        assert.deepEqual(await world.balance(), [60]);
        const big = await world.create(100);
        await world.advance(big, PAID_UNDER_REVIEW);
        const refused = await world.patch(world.carla, big, VERIFIED_SETTLED);
        assert.equal(refused.status, 409);
        assert.equal((await world.get(big)).body.status, PAID_UNDER_REVIEW);
        assert.deepEqual(await world.balance(), [60]);
        assert.equal((await world.history(big)).at(-1)?.toStatus, PAID_UNDER_REVIEW);
        assert.equal((await world.patch(world.carla, big, CANCELLED)).status, 200);
    });
});

void test("R8: verificar sin ninguna deuda da 409 y deja la liquidacion pendiente de revision", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app, 0);
        const id = await world.create(40);
        await world.advance(id, PAID_UNDER_REVIEW);
        assert.equal((await world.patch(world.carla, id, VERIFIED_SETTLED)).status, 409);
        assert.equal((await world.get(id)).body.status, PAID_UNDER_REVIEW);
    });
});

void test("R12: cada transicion exitosa agrega una entrada con la nota y el autor; los rechazos no agregan", async () => {
    await withEntities(async (app) => {
        const world = await settlementWorld(app);
        const id = await world.create();
        await world.patch(world.carla, id, NOTIFIED, { notes: "  aviso por chat  " });
        await world.patch(world.beto, id, PAID_UNDER_REVIEW);
        const entries = await world.history(id);
        assert.deepEqual(
            entries.map((entry) => [entry.fromStatus, entry.toStatus, entry.actorUserId, entry.notes]),
            [
                [null, CALCULATED_PENDING, world.ana.user.id, null],
                [CALCULATED_PENDING, NOTIFIED, world.carla.user.id, "aviso por chat"],
                [NOTIFIED, PAID_UNDER_REVIEW, world.beto.user.id, null],
            ],
        );
        assert.equal((await world.get(id)).body.notes, null);
        await world.patch(world.dani, id, CANCELLED);
        await world.patch(world.ana, id, NOTIFIED);
        await world.patch(world.carla, id, PAID_UNDER_REVIEW, { notes: "" });
        assert.equal((await world.history(id)).length, 3);
    });
});
