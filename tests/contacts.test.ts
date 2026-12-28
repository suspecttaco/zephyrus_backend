import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ContactUsage } from "../src/application/contact-usage.js";
import { Contact } from "../src/domain/entities/contact.js";
import { ERROR_MESSAGES } from "../src/presentation/http.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Body, Reply } from "./support/entities-support.js";
import { CONTACTS, withContactWorld } from "./support/contact-http.js";

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const CONTACT_KEYS = ["archived", "archivedAt", "createdAt", "email", "id", "name", "updatedAt"];

const detailFields = (reply: Reply): string[] =>
    [...new Set(((reply.body.error as Body).details as { field: string }[]).map((detail) => detail.field))].sort();
const names = (reply: Reply): unknown[] => rows(reply.body).map((row) => row.name);

const busyUsage: ContactUsage = {
    hasOpenDebts: () => Promise.resolve(true),
    hasAnyDebt: () => Promise.resolve(true),
};

void test("R1: el 201 de alta trae la forma exacta, no-store y el contacto existe en detalle y listado", async () => {
    await withContactWorld(async (world) => {
        const reply = await world.create(world.ana, { name: "  Ana Lopez  ", email: "ana@example.com" });
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), CONTACT_KEYS);
        assert.equal(reply.body.name, "Ana Lopez");
        assert.equal(reply.body.email, "ana@example.com");
        assert.equal(reply.body.archived, false);
        assert.equal(reply.body.archivedAt, null);
        assert.match(String(reply.body.createdAt), ISO);
        assert.equal(reply.body.createdAt, reply.body.updatedAt);

        const id = String(reply.body.id);
        const detail = await world.get(world.ana, id);
        assert.equal(detail.status, 200);
        assert.equal(detail.headers.get("cache-control"), "no-store");
        assert.deepEqual(detail.body, reply.body);
        assert.deepEqual(
            rows((await world.list(world.ana)).body).map((row) => row.id),
            [id],
        );
    });
});

void test("R2: el correo se devuelve en minusculas y ausente o null significa sin correo", async () => {
    await withContactWorld(async (world) => {
        assert.equal(
            (await world.create(world.ana, { name: "A", email: "  ANA@Example.COM " })).body.email,
            "ana@example.com",
        );
        assert.equal((await world.create(world.ana, { name: "B" })).body.email, null);
        assert.equal((await world.create(world.ana, { name: "C", email: null })).body.email, null);
    });
});

void test("R2: si el correo coincide con el de un usuario registrado la respuesta no cambia ni revela cuentas", async () => {
    await withContactWorld(async (world) => {
        const registered = await world.create(world.ana, {
            name: "Registrado",
            email: world.beto.user.email.toString(),
        });
        const unknown = await world.create(world.ana, { name: "Desconocido", email: "nadie@example.test" });
        assert.equal(registered.status, 201);
        assert.deepEqual(Object.keys(registered.body).sort(), CONTACT_KEYS);
        assert.deepEqual(Object.keys(unknown.body).sort(), Object.keys(registered.body).sort());
        const detail = await world.get(world.ana, String(registered.body.id));
        assert.deepEqual(Object.keys(detail.body).sort(), CONTACT_KEYS);
        for (const row of rows((await world.list(world.ana)).body)) {
            assert.deepEqual(Object.keys(row).sort(), CONTACT_KEYS);
        }
    });
});

void test("R7: ningun contacto expone vinculo con usuarios, hasAccount ni sugerencias", async () => {
    await withContactWorld(async (world) => {
        const reply = await world.create(world.ana, { name: "Ana", email: world.beto.user.email.toString() });
        for (const key of ["hasAccount", "linkedUserId", "userId", "suggestedLink", "ownerUserId"]) {
            assert.equal(Object.hasOwn(reply.body, key), false, key);
        }
        const rejected = await world.create(world.ana, { name: "Otra", hasAccount: true });
        assert.equal(rejected.status, 400);
        assert.deepEqual(detailFields(rejected), ["hasAccount"]);
    });
});

void test("R1: cada tipo de error del alta nombra su campo y no escribe nada", async () => {
    await withContactWorld(async (world) => {
        const cases: [unknown, string][] = [
            [{}, "name"],
            [{ name: "" }, "name"],
            [{ name: "   " }, "name"],
            [{ name: "x".repeat(101) }, "name"],
            [{ name: 5 }, "name"],
            [{ name: "A", email: "no-es-correo" }, "email"],
            [{ name: "A", email: `${"a".repeat(250)}@x.co` }, "email"],
            [{ name: "A", email: 7 }, "email"],
            [{ name: "A", extra: 1 }, "extra"],
        ];
        for (const [body, field] of cases) {
            const reply = await world.create(world.ana, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.equal(errorCode(reply), "invalid_request");
            assert.deepEqual(detailFields(reply), [field], JSON.stringify(body));
        }
        assert.equal((await world.create(world.ana, { name: "x".repeat(100) })).status, 201);
        assert.equal((await world.list(world.ana)).body.total, 1);
    });
});

void test("R1: un cuerpo no objeto, JSON roto o vacio responde 400", async () => {
    await withContactWorld(async (world, app) => {
        for (const body of [[], "texto", 5, null]) {
            assert.equal((await world.create(world.ana, body)).status, 400, JSON.stringify(body));
        }
        const broken = await app.send("POST", CONTACTS, { token: world.ana.token, rawBody: "{ no json" });
        assert.equal(broken.status, 400);
        assert.equal((await world.app.call("POST", CONTACTS, world.ana)).status, 400);
    });
});

void test("R3: duplicados de correo y de nombre responden 409 con mensaje fijo y sin datos ajenos", async () => {
    await withContactWorld(async (world) => {
        const first = await world.contact(world.ana, { name: "Ana Lopez", email: "ana@example.com" });
        const byEmail = await world.create(world.ana, { name: "Otra", email: "ANA@example.com" });
        const byName = await world.create(world.ana, { name: "  ana   LOPEZ " });
        for (const reply of [byEmail, byName]) {
            assert.equal(reply.status, 409);
            assert.equal(errorCode(reply), "conflict");
            assert.equal((reply.body.error as Body).message, ERROR_MESSAGES.conflict);
            assert.equal(JSON.stringify(reply.body).includes(String(first.id)), false);
        }
        assert.equal((await world.list(world.ana)).body.total, 1);
    });
});

void test("R3: el correo de un archivado sigue ocupado, su nombre se libera y otro dueno puede repetir ambos", async () => {
    await withContactWorld(async (world) => {
        const first = await world.contact(world.ana, { name: "Ana", email: "ana@example.com" });
        assert.equal((await world.archive(world.ana, String(first.id))).status, 200);
        assert.equal((await world.create(world.ana, { name: "Nueva", email: "ana@example.com" })).status, 409);
        assert.equal((await world.create(world.ana, { name: "Ana" })).status, 201);
        assert.equal((await world.restore(world.ana, String(first.id))).status, 409);
        assert.equal((await world.create(world.beto, { name: "Ana", email: "ana@example.com" })).status, 201);
    });
});

void test("R4: el listado filtra por estado, busca en nombre y correo, ordena y pagina con el total", async () => {
    await withContactWorld(async (world) => {
        const ana = await world.contact(world.ana, { name: "Ana", email: "ana@example.com" });
        await world.contact(world.ana, { name: "beto" });
        const carlos = await world.contact(world.ana, { name: "Carlos", email: "c@corp.test" });
        await world.archive(world.ana, String(carlos.id));
        await world.contact(world.beto, { name: "Ajeno" });

        const active = await world.list(world.ana);
        assert.equal(active.status, 200);
        assert.equal(active.headers.get("cache-control"), "no-store");
        assert.deepEqual(names(active), ["Ana", "beto"]);
        assert.deepEqual(
            { page: active.body.page, limit: active.body.limit, total: active.body.total },
            { page: 1, limit: 20, total: 2 },
        );
        assert.deepEqual(names(await world.list(world.ana, "estado=ARCHIVED")), ["Carlos"]);
        assert.deepEqual(names(await world.list(world.ana, "buscar=EXAMPLE")), ["Ana"]);
        assert.deepEqual(names(await world.list(world.ana, "buscar=BET")), ["beto"]);
        assert.deepEqual(names(await world.list(world.ana, "sortBy=name&order=desc")), ["beto", "Ana"]);
        assert.deepEqual(names(await world.list(world.ana, "sortBy=createdAt&order=desc")), ["beto", "Ana"]);
        const second = await world.list(world.ana, "page=2&limit=1");
        assert.deepEqual(names(second), ["beto"]);
        assert.equal(second.body.total, 2);
        assert.equal(rows(active.body)[0].id, ana.id);
        assert.deepEqual(names(await world.list(world.beto)), ["Ajeno"]);
    });
});

void test("N91: buscar ignora acentos sin alterar lo guardado ni la unicidad", async () => {
    await withContactWorld(async (world) => {
        await world.contact(world.ana, { name: "José Núñez", email: "jose@example.com" });
        assert.equal((await world.create(world.ana, { name: "Ana" })).status, 201);
        assert.equal((await world.create(world.ana, { name: "Aná" })).status, 201);
        assert.equal((await world.create(world.ana, { name: "josé   núñez" })).status, 409);

        for (const text of ["jose", "JÓSÉ", "nuñez"]) {
            const reply = await world.list(world.ana, `buscar=${encodeURIComponent(text)}`);
            assert.deepEqual(names(reply), ["José Núñez"], text);
            assert.equal(rows(reply.body)[0].email, "jose@example.com", text);
        }
        assert.deepEqual(names(await world.list(world.ana, "buscar=nunez")), []);
        assert.equal((await world.list(world.ana, "buscar=ana")).body.total, 2);
    });
});

void test("R4: una query desconocida o invalida responde 400 con el campo", async () => {
    await withContactWorld(async (world) => {
        const cases: [string, string][] = [
            ["foo=1", "foo"],
            ["estado=ALL", "estado"],
            ["page=0", "page"],
            ["limit=101", "limit"],
            ["sortBy=email", "sortBy"],
            ["buscar=", "buscar"],
            ["buscar=" + "x".repeat(101), "buscar"],
        ];
        for (const [query, field] of cases) {
            const reply = await world.list(world.ana, query);
            assert.equal(reply.status, 400, query);
            assert.deepEqual(detailFields(reply), [field], query);
        }
    });
});

void test("R5: PATCH cambia nombre y correo, null quita el correo y la respuesta es el contacto actualizado", async () => {
    await withContactWorld(async (world) => {
        const created = await world.contact(world.ana, { name: "Ana", email: "ana@example.com" });
        const id = String(created.id);
        const renamed = await world.patch(world.ana, id, { name: " Ana Maria ", email: "Nueva@Example.com" });
        assert.equal(renamed.status, 200);
        assert.equal(renamed.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(renamed.body).sort(), CONTACT_KEYS);
        assert.equal(renamed.body.name, "Ana Maria");
        assert.equal(renamed.body.email, "nueva@example.com");
        assert.equal(renamed.body.createdAt, created.createdAt);
        const cleared = await world.patch(world.ana, id, { email: null });
        assert.equal(cleared.body.email, null);
        assert.equal(cleared.body.name, "Ana Maria");
        assert.deepEqual((await world.get(world.ana, id)).body, cleared.body);
    });
});

void test("R5: PATCH vacio, con campos ajenos o invalidos responde 400 y duplicados 409", async () => {
    await withContactWorld(async (world) => {
        await world.contact(world.ana, { name: "Luis", email: "luis@example.com" });
        const ana = await world.contact(world.ana, { name: "Ana" });
        const id = String(ana.id);
        // atLeastOneField reporta "body" ademas del campo desconocido: es el comportamiento comun de los PATCH.
        const bad: [unknown, string[]][] = [
            [{}, ["body"]],
            [{ extra: 1 }, ["body", "extra"]],
            [{ name: "" }, ["name"]],
            [{ email: "x" }, ["email"]],
        ];
        for (const [body, fields] of bad) {
            const reply = await world.patch(world.ana, id, body);
            assert.equal(reply.status, 400, JSON.stringify(body));
            assert.deepEqual(detailFields(reply), fields, JSON.stringify(body));
        }
        assert.equal((await world.patch(world.ana, id, { email: "LUIS@example.com" })).status, 409);
        assert.equal((await world.patch(world.ana, id, { name: "luis" })).status, 409);
        assert.equal((await world.get(world.ana, id)).body.name, "Ana");
    });
});

void test("R5: editar un contacto archivado responde 409", async () => {
    await withContactWorld(async (world) => {
        const id = String((await world.contact(world.ana)).id);
        await world.archive(world.ana, id);
        const reply = await world.patch(world.ana, id, { name: "Otro" });
        assert.equal(reply.status, 409);
        assert.equal(errorCode(reply), "conflict");
    });
});

void test("R5: con deudas abiertas cambiar el correo responde 409 y el nombre procede", async () => {
    await withContactWorld(
        async (world) => {
            const id = String((await world.contact(world.ana, { name: "Ana", email: "ana@example.com" })).id);
            assert.equal((await world.patch(world.ana, id, { email: "otro@example.com" })).status, 409);
            assert.equal((await world.patch(world.ana, id, { email: null })).status, 409);
            assert.equal((await world.patch(world.ana, id, { name: "Ana Maria" })).status, 200);
            assert.equal((await world.get(world.ana, id)).body.email, "ana@example.com");
        },
        { contactUsage: busyUsage },
    );
});

void test("R6: archivar y restaurar alternan archived, salen del listado por defecto y repetir es 409", async () => {
    await withContactWorld(async (world) => {
        const id = String((await world.contact(world.ana, { name: "Ana" })).id);
        const archived = await world.archive(world.ana, id);
        assert.equal(archived.status, 200);
        assert.equal(archived.headers.get("cache-control"), "no-store");
        assert.equal(archived.body.archived, true);
        assert.match(String(archived.body.archivedAt), ISO);
        assert.equal((await world.archive(world.ana, id)).status, 409);
        assert.equal((await world.list(world.ana)).body.total, 0);
        assert.deepEqual(names(await world.list(world.ana, "estado=ARCHIVED")), ["Ana"]);

        const restored = await world.restore(world.ana, id);
        assert.equal(restored.status, 200);
        assert.equal(restored.body.archived, false);
        assert.equal(restored.body.archivedAt, null);
        assert.equal((await world.restore(world.ana, id)).status, 409);
        assert.deepEqual(names(await world.list(world.ana)), ["Ana"]);
    });
});

void test("R14: archivar y restaurar rechazan un cuerpo con campos", async () => {
    await withContactWorld(async (world) => {
        const id = String((await world.contact(world.ana)).id);
        const archive = await world.archive(world.ana, id, { reason: "x" });
        assert.equal(archive.status, 400);
        assert.deepEqual(detailFields(archive), ["reason"]);
        assert.equal((await world.get(world.ana, id)).body.archived, false);
        await world.archive(world.ana, id);
        assert.equal((await world.restore(world.ana, id, { x: 1 })).status, 400);
        assert.equal((await world.get(world.ana, id)).body.archived, true);
    });
});

void test("R6: con deudas abiertas archivar responde 409 y el contacto sigue activo", async () => {
    await withContactWorld(
        async (world) => {
            const id = String((await world.contact(world.ana)).id);
            assert.equal((await world.archive(world.ana, id)).status, 409);
            assert.equal((await world.get(world.ana, id)).body.archived, false);
        },
        { contactUsage: busyUsage },
    );
});

void test("R6: DELETE borra fisicamente con 204 sin cuerpo y despues el contacto es 404", async () => {
    await withContactWorld(async (world, app) => {
        const id = String((await world.contact(world.ana)).id);
        const response = await app.send("DELETE", `${CONTACTS}/${id}`, { token: world.ana.token });
        assert.equal(response.status, 204);
        assert.equal(await response.text(), "");
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal((await world.get(world.ana, id)).status, 404);
        assert.equal((await world.remove(world.ana, id)).status, 404);
        assert.equal((await world.list(world.ana)).body.total, 0);
    });
});

void test("R6: un contacto usado en una deuda no se borra (409)", async () => {
    await withContactWorld(
        async (world) => {
            const id = String((await world.contact(world.ana)).id);
            const reply = await world.remove(world.ana, id);
            assert.equal(reply.status, 409);
            assert.equal((await world.get(world.ana, id)).status, 200);
        },
        { contactUsage: { hasOpenDebts: () => Promise.resolve(false), hasAnyDebt: () => Promise.resolve(true) } },
    );
});

void test("R8: un contacto ajeno, inexistente o mal formado es 404 igual en todas las operaciones, tambien al administrador", async () => {
    await withContactWorld(async (world) => {
        const own = String((await world.contact(world.ana, { name: "Privado" })).id);
        for (const who of [world.beto, world.admin]) {
            for (const id of [own, randomUUID(), "no-es-uuid"]) {
                const replies = [
                    await world.get(who, id),
                    await world.patch(who, id, { name: "Robo" }),
                    await world.archive(who, id),
                    await world.restore(who, id),
                    await world.remove(who, id),
                ];
                for (const reply of replies) {
                    assert.equal(reply.status, 404);
                    assert.equal(errorCode(reply), "not_found");
                    assert.equal((reply.body.error as Body).message, ERROR_MESSAGES.not_found);
                }
            }
            assert.equal((await world.list(who)).body.total, 0);
        }
        const intact = await world.get(world.ana, own);
        assert.equal(intact.body.name, "Privado");
        assert.equal(intact.body.archived, false);
    });
});

void test("R11: sin token 401; el lector global lee su coleccion pero no escribe (403)", async () => {
    await withContactWorld(async (world) => {
        const id = String((await world.contact(world.ana)).id);
        const anonymous = [
            await world.create(undefined, { name: "X" }),
            await world.list(undefined),
            await world.get(undefined, id),
            await world.patch(undefined, id, { name: "X" }),
            await world.archive(undefined, id),
            await world.restore(undefined, id),
            await world.remove(undefined, id),
        ];
        for (const reply of anonymous) assert.equal(reply.status, 401);

        assert.equal((await world.list(world.lectorGlobal)).status, 200);
        assert.equal((await world.get(world.lectorGlobal, id)).status, 404);
        const writes = [
            await world.create(world.lectorGlobal, { name: "X" }),
            await world.patch(world.lectorGlobal, id, { name: "X" }),
            await world.archive(world.lectorGlobal, id),
            await world.restore(world.lectorGlobal, id),
            await world.remove(world.lectorGlobal, id),
        ];
        for (const reply of writes) {
            assert.equal(reply.status, 403);
            assert.equal(errorCode(reply), "forbidden");
        }
        assert.equal((await world.create(world.lectorGlobal, {})).status, 403);
    });
});

void test("R14: los metodos no permitidos responden 405 con Allow correcto", async () => {
    await withContactWorld(async (world, app) => {
        const id = String((await world.contact(world.ana)).id);
        const cases: [string, string, string][] = [
            ["PUT", CONTACTS, "GET, HEAD, POST"],
            ["DELETE", CONTACTS, "GET, HEAD, POST"],
            ["PATCH", CONTACTS, "GET, HEAD, POST"],
            ["PUT", `${CONTACTS}/${id}`, "GET, HEAD, PATCH, DELETE"],
            ["POST", `${CONTACTS}/${id}`, "GET, HEAD, PATCH, DELETE"],
            ["GET", `${CONTACTS}/${id}/archivar`, "POST"],
            ["PATCH", `${CONTACTS}/${id}/restaurar`, "POST"],
            ["DELETE", `${CONTACTS}/${id}/archivar`, "POST"],
        ];
        for (const [method, path, allow] of cases) {
            const reply = await app.call(method, path, world.ana, method === "GET" ? undefined : {});
            assert.equal(reply.status, 405, `${method} ${path}`);
            assert.equal(errorCode(reply), "method_not_allowed");
            assert.equal(reply.headers.get("allow"), allow, `${method} ${path}`);
        }
    });
});

void test("R14: cuerpo demasiado grande 413 y codificacion no soportada 415, sin crear nada", async () => {
    await withContactWorld(async (world, app) => {
        const large = await app.send("POST", CONTACTS, {
            token: world.ana.token,
            body: { name: "A", email: `${"a".repeat(110_000)}@x.co` },
        });
        assert.equal(large.status, 413);
        const encoded = await fetch(`${app.baseURL}${CONTACTS}`, {
            method: "POST",
            headers: {
                authorization: `Bearer ${world.ana.token}`,
                "content-type": "application/json",
                "content-encoding": "rot13",
            },
            body: JSON.stringify({ name: "A" }),
        });
        assert.equal(encoded.status, 415);
        assert.equal((await world.list(world.ana)).body.total, 0);
    });
});

void test("R10: con 199 activos el alta 200 responde 201 y el 201 responde 409; otro dueno no se afecta", async () => {
    await withContactWorld(async (world, app) => {
        for (let index = 0; index < 199; index += 1) {
            await app.repos.contactRepository.save(
                Contact.create({ id: randomUUID(), ownerUserId: world.ana.user.id, name: `Seed ${String(index)}` }),
            );
        }
        assert.equal((await world.create(world.ana, { name: "Doscientos" })).status, 201);
        const over = await world.create(world.ana, { name: "Sobra" });
        assert.equal(over.status, 409);
        assert.equal(errorCode(over), "limit_reached");
        assert.equal((await world.list(world.ana, "limit=1")).body.total, 200);
        assert.equal((await world.create(world.beto, { name: "Sobra" })).status, 201);
    });
});

void test("R10: restaurar con 200 activos responde 409 y el contacto sigue archivado", async () => {
    await withContactWorld(async (world, app) => {
        const id = String((await world.contact(world.ana, { name: "Primero" })).id);
        await world.archive(world.ana, id);
        for (let index = 0; index < 200; index += 1) {
            await app.repos.contactRepository.save(
                Contact.create({ id: randomUUID(), ownerUserId: world.ana.user.id, name: `Seed ${String(index)}` }),
            );
        }
        assert.equal((await world.restore(world.ana, id)).status, 409);
        assert.equal((await world.get(world.ana, id)).body.archived, true);
    });
});

void test("R14: archivar y restaurar aceptan un cuerpo ausente y rechazan uno con campos", async () => {
    await withContactWorld(async (world, app) => {
        const id = String((await world.contact(world.ana)).id);
        assert.equal((await app.call("POST", `${CONTACTS}/${id}/archivar`, world.ana)).status, 200);
        assert.equal((await app.call("POST", `${CONTACTS}/${id}/restaurar`, world.ana)).status, 200);
        assert.equal((await world.archive(world.ana, id, { extra: 1 })).status, 400);
        assert.equal((await world.restore(world.ana, id, { extra: 1 })).status, 400);
    });
});
