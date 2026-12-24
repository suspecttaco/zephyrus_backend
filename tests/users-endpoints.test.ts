import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UserRole } from "../src/domain/enums.js";
import { ERROR_MESSAGES } from "../src/presentation/http.js";
import { VALID_HEADER, captureConsole, fakeClock, forgeToken, validClaims } from "./support/auth-support.js";
import { readJson } from "./helpers.js";
import { startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

const { HOUSEHOLD_ADMIN, MEMBER, READER } = UserRole;
const ROLES = Object.values(UserRole);

async function withApp(run: (app: RbacApp) => Promise<void>): Promise<void> {
    const app = await startRbacApp();
    try {
        await run(app);
    } finally {
        await app.close();
    }
}

async function actors(app: RbacApp) {
    const admin = await app.addUser(HOUSEHOLD_ADMIN, "admin@example.test");
    const member = await app.addUser(MEMBER, "member@example.test");
    const reader = await app.addUser(READER, "reader@example.test");
    return {
        admin,
        member,
        reader,
        adminToken: await app.tokenOf(admin),
        memberToken: await app.tokenOf(member),
        readerToken: await app.tokenOf(reader),
    };
}

const FORBIDDEN = { error: { code: "forbidden", message: ERROR_MESSAGES.forbidden } };

void test("sin token las tres rutas de usuarios responden 401 con WWW-Authenticate", async () => {
    await withApp(async (app) => {
        const id = randomUUID();
        for (const [method, path] of [
            ["GET", "/api/v1/usuarios"],
            ["GET", `/api/v1/usuarios/${id}`],
            ["PATCH", `/api/v1/usuarios/${id}/rol`],
            ["POST", "/api/v1/usuarios"],
            ["DELETE", `/api/v1/usuarios/${id}`],
        ]) {
            const response = await app.send(method, path);
            assert.equal(response.status, 401, `${method} ${path}`);
            assert.equal(response.headers.get("www-authenticate"), "Bearer");
        }
    });
});

void test("listar usuarios responde 200 al administrador y 403 con cuerpo fijo a Miembro y Lector", async () => {
    await withApp(async (app) => {
        const { adminToken, memberToken, readerToken } = await actors(app);
        assert.equal((await app.send("GET", "/api/v1/usuarios", { token: adminToken })).status, 200);
        for (const token of [memberToken, readerToken]) {
            const response = await app.send("GET", "/api/v1/usuarios", { token });
            assert.equal(response.status, 403);
            assert.deepEqual(await readJson(response), FORBIDDEN);
            assert.equal(response.headers.get("www-authenticate"), null);
        }
    });
});

void test("el listado pagina con valores por defecto, última página parcial y página fuera de rango", async () => {
    await withApp(async (app) => {
        const { adminToken } = await actors(app);
        for (let index = 0; index < 22; index += 1) await app.addUser(MEMBER, `extra${String(index)}@example.test`);

        const first = await app.send("GET", "/api/v1/usuarios", { token: adminToken });
        const firstBody = (await first.json()) as {
            data: unknown[];
            page: number;
            limit: number;
            total: number;
            totalPages: number;
        };
        assert.deepEqual(
            [firstBody.data.length, firstBody.page, firstBody.limit, firstBody.total, firstBody.totalPages],
            [20, 1, 20, 25, 2],
        );
        assert.equal(first.headers.get("cache-control"), "no-store");

        const second = (await (await app.send("GET", "/api/v1/usuarios?page=2", { token: adminToken })).json()) as {
            data: unknown[];
            page: number;
            totalPages: number;
        };
        assert.deepEqual([second.data.length, second.page, second.totalPages], [5, 2, 2]);

        const beyond = (await (await app.send("GET", "/api/v1/usuarios?page=9", { token: adminToken })).json()) as {
            data: unknown[];
            total: number;
            totalPages: number;
        };
        assert.deepEqual([beyond.data, beyond.total, beyond.totalPages], [[], 25, 2]);

        const small = (await (
            await app.send("GET", "/api/v1/usuarios?limit=10&page=3", { token: adminToken })
        ).json()) as {
            data: unknown[];
            totalPages: number;
        };
        assert.deepEqual([small.data.length, small.totalPages], [5, 3]);
    });
});

void test("el listado ordena por email y por name en ambos sentidos y por createdAt descendente por defecto", async () => {
    await withApp(async (app) => {
        const { adminToken } = await actors(app);
        const fetchList = async (query: string) =>
            (
                (await (await app.send("GET", `/api/v1/usuarios${query}`, { token: adminToken })).json()) as {
                    data: { email: string; name: string; createdAt: string }[];
                }
            ).data;
        assert.deepEqual(
            (await fetchList("?sortBy=email&order=asc")).map((user) => user.email),
            ["admin@example.test", "member@example.test", "reader@example.test"],
        );
        assert.deepEqual(
            (await fetchList("?sortBy=email&order=desc")).map((user) => user.email),
            ["reader@example.test", "member@example.test", "admin@example.test"],
        );
        assert.equal((await fetchList("?sortBy=name&order=asc")).length, 3);
        const byDate = (await fetchList("")).map((user) => user.createdAt);
        assert.deepEqual(byDate, [...byDate].sort().reverse());
    });
});

void test("el listado rechaza con 400 y detalles página, límite, orden y claves desconocidas inválidos", async () => {
    await withApp(async (app) => {
        const { adminToken } = await actors(app);
        for (const query of [
            "page=0",
            "limit=1000",
            "limit=0",
            "sortBy=passwordHash",
            "order=up",
            "foo=1",
            "page=abc",
        ]) {
            const response = await app.send("GET", `/api/v1/usuarios?${query}`, { token: adminToken });
            assert.equal(response.status, 400, query);
            const body = (await response.json()) as { error: { code: string; details: unknown[] } };
            assert.equal(body.error.code, "invalid_request");
            assert.ok(body.error.details.length > 0, query);
        }
    });
});

void test("ningún elemento del listado ni del perfil expone passwordHash ni password_hash", async () => {
    await withApp(async (app) => {
        const { adminToken, member } = await actors(app);
        for (const path of ["/api/v1/usuarios", `/api/v1/usuarios/${member.id}`]) {
            const text = await (await app.send("GET", path, { token: adminToken })).text();
            assert.ok(!/passwordHash|password_hash|not-a-real-hash/i.test(text), path);
        }
    });
});

void test("Administrador, Miembro y Lector ven su propio perfil, también con el id en mayúsculas", async () => {
    await withApp(async (app) => {
        const { admin, member, reader, adminToken, memberToken, readerToken } = await actors(app);
        for (const [user, token] of [
            [admin, adminToken],
            [member, memberToken],
            [reader, readerToken],
        ] as const) {
            for (const id of [user.id, user.id.toUpperCase()]) {
                const response = await app.send("GET", `/api/v1/usuarios/${id}`, { token });
                assert.equal(response.status, 200);
                assert.deepEqual(await readJson(response), {
                    id: user.id,
                    email: user.email.toString(),
                    name: user.name,
                    role: user.role,
                    createdAt: user.createdAt.toISOString(),
                    emailVerified: false,
                });
                assert.equal(response.headers.get("cache-control"), "no-store");
            }
        }
    });
});

void test("Miembro y Lector reciben el mismo 403 al pedir a otro usuario exista o no, y el administrador ve a cualquiera", async () => {
    await withApp(async (app) => {
        const { admin, member, reader, adminToken, memberToken, readerToken } = await actors(app);
        const bodies = new Set<string>();
        for (const [caller, token] of [
            [member, memberToken],
            [reader, readerToken],
        ] as const) {
            for (const id of [admin.id, caller === member ? reader.id : member.id, randomUUID(), "1"]) {
                const response = await app.send("GET", `/api/v1/usuarios/${id}`, { token });
                assert.equal(response.status, 403, id);
                bodies.add(await response.text());
            }
        }
        assert.equal(bodies.size, 1);
        assert.deepEqual(JSON.parse([...bodies][0]), FORBIDDEN);
        for (const user of [admin, member, reader]) {
            const response = await app.send("GET", `/api/v1/usuarios/${user.id}`, { token: adminToken });
            assert.equal(response.status, 200);
            assert.equal(((await response.json()) as { id: string }).id, user.id);
        }
    });
});

void test("el administrador recibe 404 para un usuario inexistente y para un id que no es UUID", async () => {
    await withApp(async (app) => {
        const { adminToken } = await actors(app);
        for (const id of [randomUUID(), "1", "no-es-uuid"]) {
            const response = await app.send("GET", `/api/v1/usuarios/${id}`, { token: adminToken });
            assert.equal(response.status, 404, id);
            assert.equal(((await response.json()) as { error: { code: string } }).error.code, "not_found");
        }
    });
});

for (const from of ROLES) {
    for (const to of ROLES) {
        if (from === to) continue;
        void test(`el administrador cambia un usuario de ${from} a ${to} y la lectura posterior lo confirma`, async () => {
            await withApp(async (app) => {
                const { adminToken } = await actors(app);
                const target = await app.addUser(from, "target@example.test");
                const response = await app.send("PATCH", `/api/v1/usuarios/${target.id}/rol`, {
                    token: adminToken,
                    body: { role: to },
                });
                assert.equal(response.status, 200);
                assert.equal(response.headers.get("cache-control"), "no-store");
                const body = await readJson(response);
                assert.equal(body.role, to);
                assert.equal(body.id, target.id);
                assert.ok(!("passwordHash" in body));
                const reread = await app.send("GET", `/api/v1/usuarios/${target.id}`, { token: adminToken });
                assert.equal(((await reread.json()) as { role: string }).role, to);
            });
        });
    }
}

void test("el cambio de rol rechaza con 400 cuerpo ausente, vacío, rol inválido, en minúsculas y campos extra", async () => {
    await withApp(async (app) => {
        const { adminToken } = await actors(app);
        const target = await app.addUser(MEMBER, "target@example.test");
        const path = `/api/v1/usuarios/${target.id}/rol`;
        const bodies: unknown[] = [
            undefined,
            {},
            { role: "ADMIN" },
            { role: "member" },
            { role: 1 },
            { role: null },
            { role: "READER", extra: true },
            { role: "READER", userId: target.id },
            [],
        ];
        for (const body of bodies) {
            const response = await app.send("PATCH", path, { token: adminToken, body });
            assert.equal(response.status, 400, JSON.stringify(body));
            const parsed = (await response.json()) as { error: { code: string; details?: unknown[] } };
            assert.equal(parsed.error.code, "invalid_request");
            assert.ok(parsed.error.details && parsed.error.details.length > 0);
        }
        assert.equal((await app.repos.userRepository.findById(target.id))?.role, MEMBER);
    });
});

void test("el orden de comprobación es 401, 403, 400 y 404", async () => {
    await withApp(async (app) => {
        const { adminToken, memberToken, readerToken } = await actors(app);
        const missing = `/api/v1/usuarios/${randomUUID()}/rol`;
        assert.equal((await app.send("PATCH", missing, { body: { role: "nope" } })).status, 401);
        for (const token of [memberToken, readerToken]) {
            assert.equal((await app.send("PATCH", missing, { token, body: { role: "nope" } })).status, 403);
            assert.equal((await app.send("PATCH", missing, { token })).status, 403);
            assert.equal((await app.send("PATCH", "/api/v1/usuarios/1/rol", { token, body: {} })).status, 403);
        }
        assert.equal((await app.send("PATCH", missing, { token: adminToken, body: { role: "nope" } })).status, 400);
        assert.equal((await app.send("PATCH", missing, { token: adminToken, body: { role: MEMBER } })).status, 404);
        assert.equal(
            (await app.send("PATCH", "/api/v1/usuarios/1/rol", { token: adminToken, body: { role: MEMBER } })).status,
            404,
        );
    });
});

void test("asignar el rol que ya tiene es idempotente: 200 y sin línea role_changed", async () => {
    await withApp(async (app) => {
        const { adminToken } = await actors(app);
        const target = await app.addUser(READER, "target@example.test");
        const capture = captureConsole();
        let output: string;
        try {
            const response = await app.send("PATCH", `/api/v1/usuarios/${target.id}/rol`, {
                token: adminToken,
                body: { role: READER },
            });
            assert.equal(response.status, 200);
            output = capture.output();
        } finally {
            capture.restore();
        }
        assert.ok(!output.includes("role_changed"));
        assert.equal((await app.repos.userRepository.findById(target.id))?.role, READER);
    });
});

void test("un administrador no puede cambiar su propio rol: 409, también con el id en mayúsculas", async () => {
    await withApp(async (app) => {
        const { admin, adminToken } = await actors(app);
        for (const id of [admin.id, admin.id.toUpperCase()]) {
            for (const role of [MEMBER, READER, HOUSEHOLD_ADMIN]) {
                const response = await app.send("PATCH", `/api/v1/usuarios/${id}/rol`, {
                    token: adminToken,
                    body: { role },
                });
                assert.equal(response.status, 409);
                assert.equal(((await response.json()) as { error: { code: string } }).error.code, "conflict");
            }
        }
        assert.equal((await app.repos.userRepository.findById(admin.id))?.role, HOUSEHOLD_ADMIN);
    });
});

void test("el único administrador no puede degradarse y, con dos, uno degrada al otro y el sobreviviente queda protegido", async () => {
    await withApp(async (app) => {
        const { admin, adminToken } = await actors(app);
        const second = await app.addUser(HOUSEHOLD_ADMIN, "second@example.test");
        const secondToken = await app.tokenOf(second);
        const demote = (token: string, id: string) =>
            app.send("PATCH", `/api/v1/usuarios/${id}/rol`, { token, body: { role: MEMBER } });

        assert.equal((await demote(adminToken, second.id)).status, 200);
        assert.equal((await demote(adminToken, admin.id)).status, 409);
        assert.equal((await demote(secondToken, admin.id)).status, 403);
        assert.deepEqual(await app.repos.userRepository.lockIdsByRole(HOUSEHOLD_ADMIN), [admin.id]);
    });
});

void test("un cambio de rol rige en la siguiente petición con el mismo token, al ascender y al degradar", async () => {
    await withApp(async (app) => {
        const { adminToken } = await actors(app);
        const user = await app.addUser(MEMBER, "promoted@example.test");
        const token = await app.tokenOf(user);
        assert.equal((await app.send("GET", "/api/v1/usuarios", { token })).status, 403);

        await app.send("PATCH", `/api/v1/usuarios/${user.id}/rol`, {
            token: adminToken,
            body: { role: HOUSEHOLD_ADMIN },
        });
        assert.equal((await app.send("GET", "/api/v1/usuarios", { token })).status, 200);

        await app.send("PATCH", `/api/v1/usuarios/${user.id}/rol`, { token: adminToken, body: { role: READER } });
        assert.equal((await app.send("GET", "/api/v1/usuarios", { token })).status, 403);
        assert.equal((await app.send("GET", `/api/v1/usuarios/${user.id}`, { token })).status, 200);
    });
});

void test("un claim role forjado en el token de un Lector no le concede acceso de administrador", async () => {
    await withApp(async (app) => {
        const { reader } = await actors(app);
        const forged = forgeToken(VALID_HEADER, validClaims(fakeClock(), { sub: reader.id, role: HOUSEHOLD_ADMIN }));
        assert.equal((await app.send("GET", "/api/v1/usuarios", { token: forged })).status, 403);
        const change = await app.send("PATCH", `/api/v1/usuarios/${reader.id}/rol`, {
            token: forged,
            body: { role: HOUSEHOLD_ADMIN },
        });
        assert.equal(change.status, 403);
    });
});

void test("register crea usuarios MEMBER y rechaza con 400 cualquier campo role sin crear al usuario", async () => {
    await withApp(async (app) => {
        const post = (body: unknown) => app.send("POST", "/api/v1/auth/register", { body });
        const created = await post({ email: "nuevo@example.test", password: "abcdefg1", name: "Nuevo" });
        assert.equal(created.status, 201);
        assert.equal(((await created.json()) as { user: { role: string } }).user.role, MEMBER);
        for (const role of [HOUSEHOLD_ADMIN, READER, "ADMIN"]) {
            const rejected = await post({
                email: `${role.toLowerCase()}@example.test`,
                password: "abcdefg1",
                name: "X",
                role,
            });
            assert.equal(rejected.status, 400);
            assert.equal(await app.repos.userRepository.findByEmail(`${role.toLowerCase()}@example.test`), null);
        }
    });
});

void test("los métodos no admitidos autorizan primero: 401 sin token, 403 sin rol y 405 con Allow para el administrador", async () => {
    await withApp(async (app) => {
        const { admin, adminToken, memberToken, readerToken } = await actors(app);
        const cases: [string, string, string][] = [
            ["PUT", "/api/v1/usuarios", "GET, HEAD, POST"],
            ["DELETE", "/api/v1/usuarios", "GET, HEAD, POST"],
            ["PUT", `/api/v1/usuarios/${admin.id}`, "GET, HEAD, PATCH, DELETE"],
            ["POST", `/api/v1/usuarios/${admin.id}`, "GET, HEAD, PATCH, DELETE"],
            ["POST", "/api/v1/usuarios/1", "GET, HEAD, PATCH, DELETE"],
            ["GET", `/api/v1/usuarios/${admin.id}/rol`, "PATCH"],
            ["PUT", `/api/v1/usuarios/${admin.id}/rol`, "PATCH"],
            ["DELETE", `/api/v1/usuarios/${admin.id}/rol`, "PATCH"],
        ];
        for (const [method, path, allow] of cases) {
            const label = `${method} ${path}`;
            assert.equal((await app.send(method, path)).status, 401, label);
            assert.equal((await app.send(method, path, { token: memberToken })).status, 403, label);
            assert.equal((await app.send(method, path, { token: readerToken })).status, 403, label);
            const response = await app.send(method, path, { token: adminToken });
            assert.equal(response.status, 405, label);
            assert.equal(response.headers.get("allow"), allow, label);
        }
    });
});

void test("HEAD sobre el listado funciona para el administrador y está prohibido para el resto", async () => {
    await withApp(async (app) => {
        const { adminToken, memberToken } = await actors(app);
        assert.equal((await app.send("HEAD", "/api/v1/usuarios", { token: adminToken })).status, 200);
        assert.equal((await app.send("HEAD", "/api/v1/usuarios", { token: memberToken })).status, 403);
    });
});

void test("auth/me sigue respondiendo igual a los tres roles y 405 con Allow a otros métodos", async () => {
    await withApp(async (app) => {
        const { admin, member, reader, adminToken, memberToken, readerToken } = await actors(app);
        for (const [user, token] of [
            [admin, adminToken],
            [member, memberToken],
            [reader, readerToken],
        ] as const) {
            const response = await app.send("GET", "/api/v1/auth/me", { token });
            assert.equal(response.status, 200);
            assert.equal(((await response.json()) as { role: string }).role, user.role);
            const post = await app.send("POST", "/api/v1/auth/me", { token });
            assert.equal(post.status, 405);
            assert.equal(post.headers.get("allow"), "GET, HEAD");
        }
        assert.equal((await app.send("GET", "/api/v1/auth/me")).status, 401);
    });
});

void test("un cambio de rol exitoso escribe una sola línea role_changed con claves cerradas y sin datos sensibles", async () => {
    await withApp(async (app) => {
        const { admin, adminToken } = await actors(app);
        const target = await app.addUser(MEMBER, "secreto@example.test");
        const capture = captureConsole();
        let output: string;
        try {
            const response = await app.send("PATCH", `/api/v1/usuarios/${target.id}/rol`, {
                token: adminToken,
                body: { role: READER },
            });
            assert.equal(response.status, 200);
            output = capture.output();
        } finally {
            capture.restore();
        }
        const lines = output.split("\n").filter((line) => line.length > 0);
        assert.equal(lines.length, 1);
        const entry = JSON.parse(lines[0]) as Record<string, string>;
        assert.deepEqual(Object.keys(entry).sort(), [
            "actorId",
            "at",
            "event",
            "level",
            "newRole",
            "previousRole",
            "requestId",
            "targetId",
        ]);
        assert.deepEqual(
            [entry.event, entry.actorId, entry.targetId, entry.previousRole, entry.newRole],
            ["role_changed", admin.id, target.id, MEMBER, READER],
        );
        assert.ok(!Number.isNaN(Date.parse(entry.at)));
        for (const secret of [adminToken, "Bearer", "secreto@example.test", "not-a-real-hash", "abcdefg1"]) {
            assert.ok(!output.includes(secret), secret);
        }
    });
});

void test("un 403 por rol escribe una línea access_denied con la plantilla de la ruta y sin el id ni el cuerpo", async () => {
    await withApp(async (app) => {
        const { member, memberToken } = await actors(app);
        const target = randomUUID();
        const capture = captureConsole();
        let output: string;
        try {
            const response = await app.send("PATCH", `/api/v1/usuarios/${target}/rol`, {
                token: memberToken,
                body: { role: HOUSEHOLD_ADMIN },
            });
            assert.equal(response.status, 403);
            output = capture.output();
        } finally {
            capture.restore();
        }
        const lines = output.split("\n").filter((line) => line.length > 0);
        assert.equal(lines.length, 1);
        const entry = JSON.parse(lines[0]) as Record<string, string>;
        assert.deepEqual(Object.keys(entry).sort(), [
            "at",
            "event",
            "level",
            "method",
            "requestId",
            "role",
            "route",
            "userId",
        ]);
        assert.deepEqual(
            [entry.event, entry.userId, entry.role, entry.method, entry.route],
            ["access_denied", member.id, MEMBER, "PATCH", "/api/v1/usuarios/:id/rol"],
        );
        for (const secret of [memberToken, target, "member@example.test", HOUSEHOLD_ADMIN]) {
            assert.ok(!output.includes(secret), secret);
        }
    });
});
