import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { Router } from "express";
import { UserRole } from "../src/domain/enums.js";
import type { User } from "../src/domain/entities/user.js";
import { User as UserEntity } from "../src/domain/entities/user.js";
import { buildHealthReport } from "../src/presentation/routes/health-routes.js";
import { serializeUser } from "../src/presentation/serializers.js";
import { startAuthTestApp } from "./support/auth-app-support.js";
import type { AuthTestApp } from "./support/auth-app-support.js";
import {
    TEST_SECRET,
    b64url,
    captureConsole,
    fingerprint,
    forgeToken,
    rawRequest,
    validClaims,
    VALID_HEADER,
} from "./support/auth-support.js";
import { defineAuthHttpContract } from "./contracts/auth-http-contract.js";
import { createMemoryRepositories, readJson, startTestApp } from "./helpers.js";

const EMAIL = "ana@example.com";
const PASSWORD = "Clave1234";
const NAME = "Ana";
const JSON_HEADERS = { "content-type": "application/json" };

async function withApp(body: (app: AuthTestApp) => Promise<void>): Promise<void> {
    const app = await startAuthTestApp();
    try {
        await body(app);
    } finally {
        await app.close();
    }
}

async function registerAna(app: AuthTestApp): Promise<{ token: string; user: Record<string, unknown> }> {
    const response = await app.register({ email: EMAIL, password: PASSWORD, name: NAME });
    assert.equal(response.status, 201);
    const body = await readJson(response);
    return { token: body.accessToken as string, user: body.user as Record<string, unknown> };
}

async function storedUser(app: AuthTestApp, email = EMAIL): Promise<User> {
    const user = await app.repos.userRepository.findByEmail(email);
    assert.ok(user);
    return user;
}

function promote(user: User, role: UserRole): User {
    return UserEntity.restore({
        id: user.id,
        email: user.email,
        passwordHash: user.passwordHash,
        name: user.name,
        createdAt: user.createdAt,
        role,
    });
}

void test("health es público y devuelve status, timestamp y services", async () => {
    const app = await startTestApp();
    try {
        const before = Date.now();
        const response = await fetch(`${app.baseURL}/api/v1/health`);
        assert.equal(response.status, 200);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const body = await readJson(response);
        assert.deepEqual(Object.keys(body), ["status", "timestamp", "services", "queue", "compute"]);
        assert.deepEqual(body.services, {
            database: "disabled",
            redis: "disabled",
            cache: "disabled",
            queue: "disabled",
            compute: "disabled",
        });
        assert.equal(body.queue, null);
        assert.equal(body.status, "ok");
        const timestamp = body.timestamp as string;
        assert.match(timestamp, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        assert.ok(Math.abs(Date.parse(timestamp) - before) < 5000);

        assert.equal((await fetch(`${app.baseURL}/api/v1/health`, { method: "HEAD" })).status, 200);
        const post = await fetch(`${app.baseURL}/api/v1/health`, { method: "POST" });
        assert.equal(post.status, 405);
        assert.equal(post.headers.get("allow"), "GET, HEAD");

        const legacy = await fetch(`${app.baseURL}/api/health`);
        assert.deepEqual(await legacy.json(), { status: "ok" });
    } finally {
        await app.close();
    }
});

void test("buildHealthReport es pura y no consulta la base", () => {
    const services = {
        database: "disabled",
        redis: "disabled",
        cache: "disabled",
        queue: "disabled",
        compute: "disabled",
    } as const;
    const report = buildHealthReport(new Date("2026-11-05T12:00:00.000Z"), services, null);
    assert.deepEqual(report, {
        status: "ok",
        timestamp: "2026-11-05T12:00:00.000Z",
        services,
        queue: null,
        compute: null,
    });
});

void test("serializeUser publica solo la lista explícita de campos", () => {
    const sentinel = "$2b$10$SENTINELSENTINELSENTINELSENTINELSENTINELSENTINELSENT";
    const base = UserEntity.create({ id: randomUUID(), email: "Ana@Example.com", passwordHash: sentinel, name: NAME });
    class Extended extends Object {}
    const extended = Object.assign(Object.create(Object.getPrototypeOf(base) as object) as User, base, {
        secretExtra: "extra-value",
        extended: new Extended(),
    });
    const dto = serializeUser(extended);
    assert.deepEqual(Object.keys(dto), ["id", "email", "name", "role", "createdAt", "emailVerified"]);
    assert.equal(dto.email, "ana@example.com");
    assert.equal(dto.role, UserRole.MEMBER);
    assert.equal(new Date(dto.createdAt).toISOString(), dto.createdAt);
    const text = JSON.stringify(dto);
    assert.ok(!text.includes(sentinel));
    assert.ok(!text.includes("extra-value"));
});

void test("register responde 201 con la forma exacta, cabeceras no-store y un token válido en me", async () => {
    await withApp(async (app) => {
        const response = await app.register({ email: "  Ana@Example.com ", password: PASSWORD, name: NAME });
        assert.equal(response.status, 201);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.get("pragma"), "no-cache");
        const body = await readJson(response);
        assert.deepEqual(Object.keys(body).sort(), [
            "accessToken",
            "expiresIn",
            "refreshExpiresIn",
            "refreshToken",
            "tokenType",
            "user",
        ]);
        assert.equal(body.tokenType, "Bearer");
        assert.equal(body.expiresIn, 900);
        const user = body.user as Record<string, unknown>;
        assert.deepEqual(Object.keys(user), ["id", "email", "name", "role", "createdAt", "emailVerified"]);
        assert.equal(user.email, EMAIL);
        assert.equal(user.role, "MEMBER");

        const me = await app.me(body.accessToken as string);
        assert.equal(me.status, 200);
        assert.deepEqual(await me.json(), user);

        const login = await app.login({ email: EMAIL, password: PASSWORD });
        assert.equal(login.status, 200);
    });
});

void test("un campo role (u otro desconocido) se rechaza con 400 y no crea usuario", async () => {
    await withApp(async (app) => {
        const response = await app.register({ email: EMAIL, password: PASSWORD, name: NAME, role: "ADMIN" });
        assert.equal(response.status, 400);
        assert.equal(await app.repos.userRepository.findByEmail(EMAIL), null);
        const get = await fetch(`${app.baseURL}/api/v1/auth/register`);
        assert.equal(get.status, 405);
    });
});

void test("login responde 200 con la misma forma, tokens distintos por sesión y sin pistas en el 401", async () => {
    await withApp(async (app) => {
        const { user } = await registerAna(app);
        const first = await app.login({ email: EMAIL, password: PASSWORD });
        const second = await app.login({ email: EMAIL, password: PASSWORD });
        assert.equal(first.status, 200);
        assert.equal(first.headers.get("cache-control"), "no-store");
        const a = await readJson(first);
        const b = await readJson(second);
        assert.deepEqual(Object.keys(a).sort(), [
            "accessToken",
            "expiresIn",
            "refreshExpiresIn",
            "refreshToken",
            "tokenType",
            "user",
        ]);
        assert.deepEqual(a.user, user);
        assert.notEqual(a.accessToken, b.accessToken);

        const wrongPassword = await app.login({ email: EMAIL, password: "OtraClave99" });
        const unknownEmail = await app.login({ email: "nadie@example.com", password: "OtraClave99" });
        assert.equal(wrongPassword.status, 401);
        assert.equal(unknownEmail.status, 401);
        assert.equal(wrongPassword.headers.get("www-authenticate"), "Bearer");
        const wrongText = await wrongPassword.text();
        assert.equal(wrongText, await unknownEmail.text());
        assert.ok(!wrongText.includes("accessToken"));
    });
});

void test("la fila guardada es un hash y no la contraseña", async () => {
    await withApp(async (app) => {
        await registerAna(app);
        const user = await storedUser(app);
        assert.notEqual(user.passwordHash, PASSWORD);
        assert.ok(!user.passwordHash.includes(PASSWORD));
        assert.ok(app.hasher.calls.hash.includes(PASSWORD));
    });
});

void test("entradas inválidas dan 400 con details, sin hash ni escritura y sin eco", async () => {
    await withApp(async (app) => {
        const capture = captureConsole();
        const secretPassword = "Secreto-no-eco-1";
        let saves = 0;
        const save = app.repos.userRepository.save.bind(app.repos.userRepository);
        app.repos.userRepository.save = (user) => {
            saves += 1;
            return save(user);
        };
        const ok = { email: EMAIL, password: PASSWORD, name: NAME };
        const cases: [string, unknown, string][] = [
            ["sin email", { password: PASSWORD, name: NAME }, "email"],
            ["sin password", { email: EMAIL, name: NAME }, "password"],
            ["sin name", { email: EMAIL, password: PASSWORD }, "name"],
            ["correo sin arroba", { ...ok, email: "no-es-correo" }, "email"],
            ["correo a@", { ...ok, email: "a@" }, "email"],
            ["correo a@b", { ...ok, email: "a@b" }, "email"],
            ["correo con espacios", { ...ok, email: "a b@example.com" }, "email"],
            ["correo largo", { ...ok, email: `${"a".repeat(250)}@example.com` }, "email"],
            ["clave corta", { ...ok, password: "Ab1" }, "password"],
            ["clave sin dígito", { ...ok, password: "SoloLetrasAqui" }, "password"],
            ["clave sin letra", { ...ok, password: "123456789" }, "password"],
            ["clave multibyte larga", { ...ok, password: `a1${"ñ".repeat(40)}` }, "password"],
            ["nombre vacío", { ...ok, name: "" }, "name"],
            ["nombre largo", { ...ok, name: "n".repeat(101) }, "name"],
            ["isAdmin", { ...ok, isAdmin: true }, "isAdmin"],
            ["id", { ...ok, id: randomUUID() }, "id"],
            ["passwordHash", { ...ok, passwordHash: "x" }, "passwordHash"],
            ["email numérico", { ...ok, email: 5 }, "email"],
            ["password arreglo", { ...ok, password: [secretPassword] }, "password"],
            ["name null", { ...ok, name: null }, "name"],
        ];
        try {
            for (const [label, body, field] of cases) {
                const response = await app.register(body);
                const text = await response.text();
                assert.equal(response.status, 400, label);
                assert.equal(response.headers.get("www-authenticate"), null, label);
                const details = (JSON.parse(text) as { error: { details: { field: string }[] } }).error.details;
                assert.ok(
                    details.some((d) => d.field === field),
                    `${label}: ${text}`,
                );
                assert.ok(!text.includes("accessToken"), label);
            }
            const echo = await app.register({ email: "mal-correo-eco", password: secretPassword, name: "" });
            const echoText = await echo.text();
            assert.ok(!echoText.includes(secretPassword) && !echoText.includes("mal-correo-eco"));
        } finally {
            capture.restore();
        }
        assert.ok(!capture.output().includes(secretPassword));
        assert.equal(app.hasher.calls.hash.length, 0);
        assert.equal(saves, 0);
    });
});

void test("sin cuerpo, sin Content-Type JSON, JSON malformado y cuerpos no objeto dan 400", async () => {
    await withApp(async (app) => {
        for (const path of ["/api/v1/auth/register", "/api/v1/auth/login"]) {
            const empty = await fetch(`${app.baseURL}${path}`, { method: "POST" });
            assert.equal(empty.status, 400, path);
            const plain = await fetch(`${app.baseURL}${path}`, {
                method: "POST",
                headers: { "content-type": "text/plain" },
                body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: NAME }),
            });
            assert.equal(plain.status, 400, path);
            const malformed = await fetch(`${app.baseURL}${path}`, {
                method: "POST",
                headers: JSON_HEADERS,
                body: "{no json",
            });
            assert.equal(malformed.status, 400, path);
            for (const body of ["[]", "null", '"texto"', "5"]) {
                const response = await fetch(`${app.baseURL}${path}`, {
                    method: "POST",
                    headers: JSON_HEADERS,
                    body,
                });
                assert.equal(response.status, 400, `${path} ${body}`);
            }
        }
        assert.equal(app.hasher.calls.hash.length, 0);
    });
});

void test("login no aplica la política de complejidad y exige campos no vacíos", async () => {
    await withApp(async (app) => {
        const weak = await app.login({ email: EMAIL, password: "a" });
        assert.equal(weak.status, 401);
        for (const body of [
            { email: EMAIL },
            { password: PASSWORD },
            { email: EMAIL, password: "" },
            { email: EMAIL, password: "x".repeat(73) },
            { email: EMAIL, password: PASSWORD, role: "ADMIN" },
            { email: "no-es-correo", password: PASSWORD },
        ]) {
            const response = await app.login(body);
            assert.equal(response.status, 400, JSON.stringify(body).slice(0, 40));
        }
    });
});

void test("correo duplicado (incluso con otra capitalización) da 409 sin token ni eco", async () => {
    await withApp(async (app) => {
        await registerAna(app);
        const before = await storedUser(app);
        for (const email of [EMAIL, "ANA@Example.com", "  ana@example.com  "]) {
            const response = await app.register({ email, password: "OtraClave99", name: "Otra" });
            const text = await response.text();
            assert.equal(response.status, 409);
            assert.ok(!text.includes("accessToken"));
            assert.ok(!text.toLowerCase().includes("ana@example"));
        }
        const after = await storedUser(app);
        assert.equal(after.passwordHash, before.passwordHash);
        assert.equal(after.name, NAME);
    });
});

void test("dos registros simultáneos del mismo correo dan un 201 y un 409", async () => {
    await withApp(async (app) => {
        const body = { email: EMAIL, password: PASSWORD, name: NAME };
        const statuses = (await Promise.all([app.register(body), app.register(body)]))
            .map((response) => response.status)
            .sort();
        assert.deepEqual(statuses, [201, 409]);
    });
});

void test("métodos no soportados en register y login dan 405 con Allow: POST", async () => {
    await withApp(async (app) => {
        for (const path of ["/api/v1/auth/register", "/api/v1/auth/login"]) {
            for (const method of ["GET", "PUT", "DELETE", "PATCH"]) {
                const response = await fetch(`${app.baseURL}${path}`, { method });
                assert.equal(response.status, 405, `${method} ${path}`);
                assert.equal(response.headers.get("allow"), "POST");
            }
        }
        const preflight = await fetch(`${app.baseURL}/api/v1/auth/login`, {
            method: "OPTIONS",
            headers: {
                origin: "http://localhost:3000",
                "access-control-request-method": "POST",
                "access-control-request-headers": "authorization,content-type",
            },
        });
        assert.equal(preflight.status, 204);
        assert.match(preflight.headers.get("access-control-allow-headers") ?? "", /authorization/i);
    });
});

void test("ni la contraseña, ni el secreto, ni el hash aparecen en respuestas ni en consola", async () => {
    await withApp(async (app) => {
        const capture = captureConsole();
        const texts: string[] = [];
        try {
            const sentinel = "Centinela-Clave-7788";
            const record = async (response: Response): Promise<string> => {
                const text = await response.text();
                texts.push(text, JSON.stringify([...response.headers]));
                return text;
            };
            const registered = JSON.parse(
                await record(await app.register({ email: EMAIL, password: sentinel, name: NAME })),
            ) as { accessToken: string };
            await record(await app.login({ email: EMAIL, password: sentinel }));
            await record(await app.login({ email: EMAIL, password: `${sentinel}x` }));
            await record(await app.register({ email: EMAIL, password: sentinel, name: NAME }));
            await record(await app.register({ email: EMAIL }));
            await record(await app.me(registered.accessToken));
            const hash = (await storedUser(app)).passwordHash;
            for (const text of [...texts, capture.output()]) {
                assert.ok(!text.includes(sentinel));
                assert.ok(!text.includes(TEST_SECRET));
                assert.ok(!text.includes(hash.slice(0, 20)));
            }
        } finally {
            capture.restore();
        }
    });
});

void test("las respuestas de register, login y me (y los errores de register y login) llevan no-store", async () => {
    await withApp(async (app) => {
        const { token } = await registerAna(app);
        const responses = [
            await app.login({ email: EMAIL, password: "OtraClave99" }),
            await app.register({ email: EMAIL, password: PASSWORD, name: NAME }),
            await app.register({}),
            await app.me(token),
        ];
        for (const response of responses) {
            assert.equal(response.headers.get("cache-control"), "no-store");
            assert.equal(response.headers.get("pragma"), "no-cache");
            await response.arrayBuffer();
        }
    });
});

void test("un fallo interno del hasher da el 500 genérico sin detalle", async () => {
    const hasher = {
        hash: (): Promise<string> => Promise.reject(new Error("boom-hasher-secret")),
        verify: (): Promise<boolean> => Promise.resolve(false),
        needsRehash: (): boolean => false,
    };
    const app = await startAuthTestApp({ hasher });
    const capture = captureConsole();
    try {
        const response = await app.register({ email: EMAIL, password: PASSWORD, name: NAME });
        const text = await response.text();
        assert.equal(response.status, 500);
        assert.ok(!text.includes("boom-hasher-secret"));
    } finally {
        capture.restore();
        await app.close();
    }
});

void test("me devuelve el DTO exacto para Miembro y Administrador de Hogar e ignora identidades del cliente", async () => {
    await withApp(async (app) => {
        const { token, user } = await registerAna(app);
        const other = await app.register({ email: "otro@example.com", password: PASSWORD, name: "Otro" });
        const otherId = ((await readJson(other)).user as { id: string }).id;

        const response = await fetch(`${app.baseURL}/api/v1/auth/me`, {
            headers: { authorization: `Bearer ${token}`, "x-user-id": otherId },
        });
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), user);

        const withQuery = await fetch(`${app.baseURL}/api/v1/auth/me?id=${otherId}`, {
            headers: { authorization: `Bearer ${token}` },
        });
        assert.equal(withQuery.status, 400);

        const stored = await storedUser(app);
        await app.repos.userRepository.save(promote(stored, UserRole.HOUSEHOLD_ADMIN));
        const admin = await app.me(token);
        assert.equal(((await readJson(admin)) as { role: string }).role, "HOUSEHOLD_ADMIN");
    });
});

void test("un usuario eliminado tras emitir el token da 401", async () => {
    const repos = createMemoryRepositories();
    const app = await startAuthTestApp({ repos });
    try {
        const { token } = await registerAna(app);
        repos.userRepository.findById = () => Promise.resolve(null);
        const response = await app.me(token);
        assert.equal(response.status, 401);
        assert.equal(response.headers.get("www-authenticate"), "Bearer");
    } finally {
        await app.close();
    }
});

void test("usuario eliminado entre authenticate y GetCurrentUser da 401 uniforme", async () => {
    const repos = createMemoryRepositories();
    const app = await startAuthTestApp({ repos });
    try {
        const { token } = await registerAna(app);
        const original = repos.userRepository.findById.bind(repos.userRepository);
        let reads = 0;
        repos.userRepository.findById = (id) => {
            reads += 1;
            return reads === 1 ? original(id) : Promise.resolve(null);
        };
        const response = await app.me(token);
        assert.equal(response.status, 401);
        assert.equal(reads, 2);
    } finally {
        await app.close();
    }
});

void test("la matriz de fallos de token da el mismo 401 byte a byte", async () => {
    await withApp(async (app) => {
        const { token, user } = await registerAna(app);
        const subject = user.id as string;
        const claims = (extra: Record<string, unknown> = {}): Record<string, unknown> =>
            validClaims(app.clock, { sub: subject, ...extra });
        const tampered = `${token.slice(0, -2)}${token.endsWith("AA") ? "BB" : "AA"}`;
        const expiredToken = token;
        const variants: Record<string, string | undefined> = {
            "sin cabecera": undefined,
            "esquema Basic": `Basic ${b64url("ana:clave")}`,
            "Bearer vacío": "Bearer ",
            "firma manipulada": `Bearer ${tampered}`,
            "otro secreto": `Bearer ${forgeToken(VALID_HEADER, claims(), "otro-secreto-0123456789-abcdefghijklmnop")}`,
            "alg none": `Bearer ${forgeToken({ alg: "none", typ: "at+jwt" }, claims(), null)}`,
            "usuario inexistente": `Bearer ${forgeToken(VALID_HEADER, claims({ sub: randomUUID() }))}`,
        };
        const prints = new Set<string>();
        for (const [label, header] of Object.entries(variants)) {
            const response = await rawRequest(app.baseURL, {
                path: "/api/v1/auth/me",
                headers: header === undefined ? {} : { authorization: header },
            });
            assert.equal(response.status, 401, label);
            assert.equal(response.headers["www-authenticate"], "Bearer", label);
            prints.add(fingerprint(response));
        }
        app.clock.advance(3600);
        const expired = await rawRequest(app.baseURL, {
            path: "/api/v1/auth/me",
            headers: { authorization: `Bearer ${expiredToken}` },
        });
        assert.equal(expired.status, 401);
        prints.add(fingerprint(expired));
        assert.equal(prints.size, 1);
    });
});

void test("denegación por defecto en /api/v1 y 404/405 con token", async () => {
    await withApp(async (app) => {
        const { token } = await registerAna(app);
        const auth = { authorization: `Bearer ${token}` };
        for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
            for (const path of [
                "/api/v1/catalog",
                "/api/v1/inexistente",
                "/api/v1/users/me",
                "/api/v1/usuarios/me",
                "/api/v1/auth/login/x",
                "/api/v1/auth/otro",
                "/api/v1/auth/me",
            ]) {
                const response = await rawRequest(app.baseURL, { method, path });
                assert.equal(response.status, 401, `${method} ${path}`);
                assert.equal(response.headers["www-authenticate"], "Bearer", `${method} ${path}`);
            }
        }
        for (const path of ["/api/v1/catalog", "/api/v1/users/me", "/api/v1/auth/login/x", "/api/v1/auth/otro"]) {
            const response = await rawRequest(app.baseURL, { path, headers: auth });
            assert.equal(response.status, 404, path);
        }
        const otherUser = await rawRequest(app.baseURL, { path: "/api/v1/usuarios/me", headers: auth });
        assert.equal(otherUser.status, 403);
        const post = await rawRequest(app.baseURL, { method: "POST", path: "/api/v1/auth/me", headers: auth });
        assert.equal(post.status, 405);
        assert.equal(post.headers.allow, "GET, HEAD");
    });
});

void test("refresh-token es publica: forma invalida da 400 y un token de forma valida pero inexistente da 401 con WWW-Authenticate", async () => {
    await withApp(async (app) => {
        const invalid = await app.post("/api/v1/auth/refresh-token", { refreshToken: "x" });
        assert.equal(invalid.status, 400);
        assert.equal(invalid.headers.get("www-authenticate"), null);
        const unknown = await app.post("/api/v1/auth/refresh-token", { refreshToken: "x".repeat(43) });
        assert.equal(unknown.status, 401);
        assert.equal(unknown.headers.get("www-authenticate"), "Bearer");
    });
});

void test("el protectedRouter real deniega todos los métodos sin token", async () => {
    const app = await startTestApp();
    try {
        const router = (app.app as unknown as { router: { stack: { name: string; handle: unknown }[] } }).router;
        const protectedRouter = router.stack.filter((layer) => layer.name === "router").at(-1)?.handle as Router;
        assert.ok(protectedRouter);
        const paths = new Set<string>();
        for (const layer of (protectedRouter as unknown as { stack: { route?: { path: string } }[] }).stack) {
            if (layer.route) paths.add(layer.route.path);
        }
        assert.ok(paths.has("/api/v1/auth/me"));
        for (const path of paths) {
            for (const method of ["GET", "POST", "PUT", "PATCH", "DELETE"]) {
                const response = await rawRequest(app.baseURL, { method, path });
                assert.equal(response.status, 401, `${method} ${path}`);
            }
        }
    } finally {
        await app.close();
    }
});

void test("las rutas de cuentas y las heredadas responden igual con y sin Authorization", async () => {
    const app = await startTestApp();
    try {
        for (const path of ["/api/health", "/api/movements/export"]) {
            const anonymous = await fetch(`${app.baseURL}${path}`);
            const invalid = await fetch(`${app.baseURL}${path}`, { headers: { authorization: "Bearer basura" } });
            assert.equal(anonymous.status, 200, path);
            assert.equal(invalid.status, 200, path);
            await anonymous.arrayBuffer();
            await invalid.arrayBuffer();
        }
        const missing = await fetch(`${app.baseURL}/api/no-existe`);
        assert.equal(missing.status, 404);
    } finally {
        await app.close();
    }
});

void test("createApp real expone login, me y health", async () => {
    const app = await startTestApp();
    try {
        assert.equal((await fetch(`${app.baseURL}/api/v1/auth/login`, { method: "POST" })).status, 400);
        assert.equal((await fetch(`${app.baseURL}/api/v1/auth/me`)).status, 401);
        assert.equal((await fetch(`${app.baseURL}/api/v1/health`)).status, 200);
    } finally {
        await app.close();
    }
});

void test("los endpoints /api/users retirados responden 404 con el envelope", async () => {
    const app = await startTestApp();
    try {
        for (const method of ["GET", "POST", "PUT", "DELETE"]) {
            for (const path of ["/api/users", "/api/users/1"]) {
                const response = await fetch(`${app.baseURL}${path}`, {
                    method,
                    headers: JSON_HEADERS,
                    body: method === "POST" || method === "PUT" ? "{}" : undefined,
                });
                assert.equal(response.status, 404, `${method} ${path}`);
                const body = (await response.json()) as { error: { code: string } };
                assert.equal(body.error.code, "not_found");
            }
        }
        assert.equal((await fetch(`${app.baseURL}/api/health`)).status, 200);
        const csv = await fetch(`${app.baseURL}/api/movements/export`);
        assert.equal(csv.status, 200);
        await csv.arrayBuffer();
    } finally {
        await app.close();
    }
});

defineAuthHttpContract(
    "memory",
    () => Promise.resolve({ repos: createMemoryRepositories(), dispose: () => Promise.resolve() }),
    (backend) => {
        backend.repos.userRepository.findById = () => Promise.resolve(null);
        return Promise.resolve();
    },
);
