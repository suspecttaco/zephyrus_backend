import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Server } from "node:http";
import express from "express";
import { z } from "zod";
import { errorHandler, notFoundHandler } from "../src/presentation/error-handlers.js";
import {
    ERROR_MESSAGES,
    HttpError,
    RequestValidationError,
    asyncHandler,
    errorToResponse,
} from "../src/presentation/http.js";
import { methodNotAllowed } from "../src/presentation/method-not-allowed.js";
import { parseBody, parseParams, parseQuery } from "../src/presentation/request-validation.js";
import { loginSchema, registerSchema } from "../src/presentation/schemas/auth-schemas.js";
import { listQuerySchema, queryInteger } from "../src/presentation/schemas/query-schemas.js";
import { readJson, startTestApp } from "./helpers.js";

const JSON_HEADERS = { "content-type": "application/json" };
const SENTINEL_PASSWORD = "Sentinel-Pass-0xDEADBEEF-1";

interface Detail {
    field: string;
    message: string;
}

function validationError(run: () => unknown): RequestValidationError {
    try {
        run();
    } catch (error) {
        assert.ok(error instanceof RequestValidationError, "expected RequestValidationError");
        return error;
    }
    assert.fail("expected the call to throw");
}

function detailsOf(run: () => unknown): Detail[] {
    return validationError(run).details;
}

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        return statSync(path).isDirectory() ? sourceFiles(path) : path.endsWith(".ts") ? [path] : [];
    });
}

const validRegister = { email: "ana@mail.com", password: "abcdefg1", name: "Ana" };

let server: Server;
let url: string;
const logged: string[] = [];
const originalError = console.error;
const originalLog = console.log;

function buildApp(): express.Express {
    const app = express();
    app.use(express.json());
    const router = express.Router();
    router
        .route("/api/v1/test/register")
        .post((req, res) => {
            res.status(200).json(parseBody(registerSchema, req.body));
        })
        .all(methodNotAllowed("POST"));
    router.post(
        "/api/v1/test/login",
        asyncHandler((req, res) => {
            const { email } = parseBody(loginSchema, req.body);
            res.status(200).json({ email });
            return Promise.resolve();
        }),
    );
    router.get("/api/v1/test/list", (req, res) => {
        res.status(200).json(
            parseQuery(listQuerySchema({ sortable: ["createdAt", "name"], defaultSortBy: "createdAt" }), req.query),
        );
    });
    router.get("/api/v1/test/kinds/:kind", (req, res) => {
        res.status(200).json(parseParams(z.strictObject({ kind: z.enum(["income", "expense"]) }), req.params));
    });
    router.get("/api/v1/test/raw-zod", () => {
        z.string().parse(123);
    });
    app.use(router);
    app.use(notFoundHandler);
    app.use(errorHandler);
    return app;
}

before(async () => {
    server = buildApp().listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("no address");
    url = `http://127.0.0.1:${String(address.port)}`;
    console.error = (...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
    };
    console.log = (...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
    };
});

after(async () => {
    console.error = originalError;
    console.log = originalLog;
    await new Promise<void>((resolve) =>
        server.close(() => {
            resolve();
        }),
    );
});

function post(path: string, body: unknown): Promise<Response> {
    return fetch(`${url}${path}`, {
        method: "POST",
        headers: JSON_HEADERS,
        body: typeof body === "string" ? body : JSON.stringify(body),
    });
}

void test("zod is pinned exactly and only src/presentation imports it", () => {
    const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string> };
    assert.equal(pkg.dependencies.zod, "4.6.7");
    const lock = JSON.parse(readFileSync("package-lock.json", "utf8")) as {
        packages: Record<string, { version?: string }>;
    };
    assert.equal(lock.packages["node_modules/zod"].version, "4.6.7");
    const offenders = sourceFiles("src").filter(
        (file) =>
            !file.startsWith(join("src", "presentation")) && /from\s+["']zod["']/.test(readFileSync(file, "utf8")),
    );
    assert.deepEqual(offenders, []);
});

void test("errorToResponse maps each source with the exact envelope", () => {
    const details = [{ field: "x", message: "Required." }];
    assert.deepEqual(errorToResponse(new RequestValidationError("body", details)), {
        status: 400,
        body: { error: { code: "invalid_request", message: ERROR_MESSAGES.invalid_request, details } },
    });
    for (const source of ["query", "params"] as const) {
        assert.deepEqual(errorToResponse(new RequestValidationError(source, details)), {
            status: 422,
            body: { error: { code: "unprocessable_entity", message: ERROR_MESSAGES.unprocessable_entity, details } },
        });
    }
});

void test("empty details fall back to a single entry named after the source", () => {
    assert.deepEqual(errorToResponse(new RequestValidationError("query", [])).body.error.details, [
        { field: "query", message: "The value is invalid." },
    ]);
});

void test("raw ZodError becomes a 500 without details; other errors carry none", () => {
    const zodError = z.string().safeParse(1).error;
    assert.ok(zodError);
    const response = errorToResponse(zodError);
    assert.equal(response.status, 500);
    assert.deepEqual(response.body, {
        error: { code: "internal_server_error", message: ERROR_MESSAGES.internal_server_error },
    });
    assert.equal("details" in errorToResponse(new HttpError(400, "invalid_request")).body.error, false);
});

void test("parse helpers return the transformed value and report the source", () => {
    const schema = z.strictObject({ n: z.string().transform(Number) });
    assert.deepEqual(parseBody(schema, { n: "5" }), { n: 5 });
    assert.deepEqual(parseQuery(schema, { n: "6" }), { n: 6 });
    assert.deepEqual(parseParams(schema, { n: "7" }), { n: 7 });
    assert.equal(validationError(() => parseBody(schema, {})).source, "body");
    assert.equal(validationError(() => parseQuery(schema, {})).source, "query");
    assert.equal(validationError(() => parseParams(schema, {})).source, "params");
});

void test("parsers do not mutate their input", () => {
    const input = Object.freeze({ page: "2" });
    assert.deepEqual(parseQuery(listQuerySchema({ sortable: ["a"], defaultSortBy: "a" }), input).page, 2);
    assert.deepEqual(input, { page: "2" });
});

void test("required vs invalid type, nested and array paths, all fields at once", () => {
    const schema = z.strictObject({
        name: z.string(),
        age: z.number(),
        address: z.strictObject({ city: z.string() }),
        items: z.array(z.strictObject({ qty: z.number() })),
    });
    assert.deepEqual(
        detailsOf(() => parseBody(schema, { age: "x", address: { city: 1 }, items: [{ qty: "z" }] })),
        [
            { field: "name", message: "Required." },
            { field: "age", message: "Invalid type." },
            { field: "address.city", message: "Invalid type." },
            { field: "items.0.qty", message: "Invalid type." },
        ],
    );
});

void test("a root-level failure uses the source name as field", () => {
    const schema = z.strictObject({ a: z.string() });
    for (const bad of [undefined, null, [], "text", 5]) {
        assert.deepEqual(
            detailsOf(() => parseBody(schema, bad)),
            [{ field: "body", message: bad === undefined ? "Required." : "Invalid type." }],
        );
    }
    assert.equal(detailsOf(() => parseQuery(schema, undefined))[0].field, "query");
});

void test("unknown keys yield one entry each and long names are truncated to 64", () => {
    const schema = z.strictObject({ a: z.string() });
    const longKey = "k".repeat(200);
    assert.deepEqual(
        detailsOf(() => parseBody(schema, { a: "x", extra: 1, [longKey]: 2 })),
        [
            { field: "extra", message: "Unknown field." },
            { field: "k".repeat(64), message: "Unknown field." },
        ],
    );
});

void test("details are capped at 20 entries", () => {
    const schema = z.strictObject({});
    const body = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`k${String(i)}`, i]));
    const details = detailsOf(() => parseBody(schema, body));
    assert.equal(details.length, 20);
    assert.equal(details[0].field, "k0");
});

void test("size messages come from the schema and unknown codes use the fallback", () => {
    const schema = z.strictObject({
        s: z.string().max(3),
        l: z.array(z.string()).max(1),
        n: z.number().min(5),
        e: z.enum(["a"]),
        r: z.string().refine(() => false),
    });
    const details = detailsOf(() => parseBody(schema, { s: "abcdefgh", l: ["a", "b"], n: 1, e: "b", r: "q" }));
    assert.deepEqual(details, [
        { field: "s", message: "Must be at most 3 characters." },
        { field: "l", message: "Must be at most 1 items." },
        { field: "n", message: "Must be at least 5 value." },
        { field: "e", message: "Invalid value." },
        { field: "r", message: "The value is invalid." },
    ]);
});

void test("messages never echo the received values", () => {
    const secret = "TopSecret-ValueXYZ-99";
    const details = detailsOf(() =>
        parseBody(registerSchema, { email: secret, password: secret.slice(0, 3), name: 5, role: secret }),
    );
    const serialized = JSON.stringify(details);
    assert.equal(serialized.includes(secret), false);
    assert.equal(serialized.includes("received"), false);
    for (const detail of details) assert.deepEqual(Object.keys(detail).sort(), ["field", "message"]);
});

void test("register normalizes email and trims name", () => {
    assert.deepEqual(parseBody(registerSchema, { email: "  Ana@Mail.COM ", password: "abcdefg1", name: "  Ana  " }), {
        email: "ana@mail.com",
        password: "abcdefg1",
        name: "Ana",
    });
});

void test("register email rules", () => {
    const field = (email: unknown): Detail[] => detailsOf(() => parseBody(registerSchema, { ...validRegister, email }));
    assert.deepEqual(field("not-an-email"), [{ field: "email", message: "Must be a valid email address." }]);
    assert.deepEqual(field(`${"a".repeat(250)}@b.co`), [
        { field: "email", message: "Must be at most 254 characters." },
    ]);
    assert.deepEqual(field(undefined), [{ field: "email", message: "Required." }]);
    assert.deepEqual(field(42), [{ field: "email", message: "Invalid type." }]);
});

void test("password policy yields one entry per broken rule", () => {
    const password = (value: unknown): string[] =>
        detailsOf(() => parseBody(registerSchema, { ...validRegister, password: value })).map((d) => d.message);
    assert.deepEqual(password("abc1234"), ["Must be at least 8 bytes long."]);
    assert.deepEqual(password("a1".repeat(37)), ["Must be at most 72 bytes long."]);
    assert.deepEqual(password("abcdefgh"), ["Must contain at least one digit."]);
    assert.deepEqual(password("12345678"), ["Must contain at least one letter."]);
    assert.deepEqual(password("abc"), ["Must be at least 8 bytes long.", "Must contain at least one digit."]);
    assert.deepEqual(password("ñ1".repeat(25)), ["Must be at most 72 bytes long."]);
    assert.deepEqual(password(7), ["Invalid type."]);
    const kept = " abc 123 ";
    assert.equal(parseBody(registerSchema, { ...validRegister, password: kept }).password, kept);
    assert.equal(parseBody(registerSchema, { ...validRegister, password: "a1".repeat(36) }).password.length, 72);
});

void test("name rules", () => {
    const name = (value: unknown): Detail[] =>
        detailsOf(() => parseBody(registerSchema, { ...validRegister, name: value }));
    assert.deepEqual(name(""), [{ field: "name", message: "Must be at least 1 characters." }]);
    assert.deepEqual(name("   "), [{ field: "name", message: "Must be at least 1 characters." }]);
    assert.deepEqual(name("n".repeat(101)), [{ field: "name", message: "Must be at most 100 characters." }]);
    assert.equal(parseBody(registerSchema, { ...validRegister, name: "n".repeat(100) }).name.length, 100);
});

void test("register and login reject unknown keys including __proto__", () => {
    assert.deepEqual(
        detailsOf(() => parseBody(registerSchema, { ...validRegister, role: "admin" })),
        [{ field: "role", message: "Unknown field." }],
    );
    const proto = JSON.parse('{"email":"a@b.co","password":"x","__proto__":{"admin":true}}') as unknown;
    assert.deepEqual(
        detailsOf(() => parseBody(loginSchema, proto)),
        [{ field: "__proto__", message: "Unknown field." }],
    );
});

void test("login has no complexity policy but bounds password to 1-72 bytes", () => {
    assert.deepEqual(parseBody(loginSchema, { email: " A@B.co ", password: "x" }), { email: "a@b.co", password: "x" });
    assert.equal(parseBody(loginSchema, { email: "a@b.co", password: "x".repeat(72) }).password.length, 72);
    assert.deepEqual(
        detailsOf(() => parseBody(loginSchema, { email: "a@b.co", password: "" })),
        [{ field: "password", message: "Must be at least 1 characters." }],
    );
    assert.deepEqual(
        detailsOf(() => parseBody(loginSchema, { email: "a@b.co", password: "x".repeat(73) })),
        [{ field: "password", message: "Must be at most 72 bytes long." }],
    );
    assert.deepEqual(
        detailsOf(() => parseBody(loginSchema, { email: "a@b.co" })),
        [{ field: "password", message: "Required." }],
    );
});

const listSchema = listQuerySchema({ sortable: ["createdAt", "name"], defaultSortBy: "createdAt" });

void test("list query defaults and numeric conversion", () => {
    assert.deepEqual(parseQuery(listSchema, {}), { page: 1, limit: 20, sortBy: "createdAt", order: "desc" });
    assert.deepEqual(parseQuery(listSchema, { page: "3", limit: "100", sortBy: "name", order: "asc" }), {
        page: 3,
        limit: 100,
        sortBy: "name",
        order: "asc",
    });
    assert.deepEqual(parseQuery(listSchema, { page: "10000", limit: "1" }).page, 10000);
});

void test("list query rejections name the offending parameter", () => {
    const bad: [Record<string, unknown>, string][] = [
        [{ page: "abc" }, "page"],
        [{ page: "0" }, "page"],
        [{ page: "1.5" }, "page"],
        [{ page: "1e3" }, "page"],
        [{ page: "" }, "page"],
        [{ page: " 5" }, "page"],
        [{ page: "0x10" }, "page"],
        [{ page: "10001" }, "page"],
        [{ page: "9".repeat(40) }, "page"],
        [{ limit: "-1" }, "limit"],
        [{ limit: "0" }, "limit"],
        [{ limit: "101" }, "limit"],
        [{ sortBy: "password" }, "sortBy"],
        [{ order: "up" }, "order"],
        [{ page: ["1", "2"] }, "page"],
    ];
    for (const [query, field] of bad) {
        const error = validationError(() => parseQuery(listSchema, query));
        assert.equal(error.source, "query");
        assert.equal(error.details[0].field, field, JSON.stringify(query));
    }
});

void test("unknown query parameters are ignored", () => {
    assert.deepEqual(parseQuery(listSchema, { cacheBuster: "1", page: "2" }), {
        page: 2,
        limit: 20,
        sortBy: "createdAt",
        order: "desc",
    });
});

void test("queryInteger enforces its bounds", () => {
    const schema = z.strictObject({ n: queryInteger({ min: 5, max: 7 }) });
    assert.deepEqual(parseQuery(schema, { n: "6" }), { n: 6 });
    assert.deepEqual(
        detailsOf(() => parseQuery(schema, { n: "4" })),
        [{ field: "n", message: "Must be at least 5 value." }],
    );
    assert.deepEqual(
        detailsOf(() => parseQuery(schema, { n: "8" })),
        [{ field: "n", message: "Must be at most 7 value." }],
    );
});

void test("valid register through a /api/v1 handler returns the parsed value", async () => {
    const response = await post("/api/v1/test/register", { ...validRegister, email: " ANA@Mail.com " });
    assert.equal(response.status, 200);
    assert.deepEqual(await readJson(response), validRegister);
});

void test("register with several invalid fields returns every detail with the standard error envelope", async () => {
    const response = await post("/api/v1/test/register", { email: "x", password: "abc", name: "  ", role: "admin" });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
        error: {
            code: "invalid_request",
            message: ERROR_MESSAGES.invalid_request,
            details: [
                { field: "email", message: "Must be a valid email address." },
                { field: "password", message: "Must be at least 8 bytes long." },
                { field: "password", message: "Must contain at least one digit." },
                { field: "name", message: "Must be at least 1 characters." },
                { field: "role", message: "Unknown field." },
            ],
        },
    });
});

void test("login handler validates through asyncHandler", async () => {
    assert.equal((await post("/api/v1/test/login", { email: "a@b.co", password: "x" })).status, 200);
    const response = await post("/api/v1/test/login", { email: "a@b.co" });
    assert.equal(response.status, 400);
    const body = (await readJson(response)) as { error: { details: Detail[] } };
    assert.deepEqual(body.error.details, [{ field: "password", message: "Required." }]);
});

void test("empty, array and non-object bodies are reported on field body", async () => {
    const empty = await fetch(`${url}/api/v1/test/register`, { method: "POST" });
    assert.equal(empty.status, 400);
    assert.deepEqual(((await readJson(empty)).error as { details: Detail[] }).details, [
        { field: "body", message: "Required." },
    ]);
    const array = await post("/api/v1/test/register", "[]");
    assert.equal(array.status, 400);
    assert.deepEqual(((await readJson(array)).error as { details: Detail[] }).details, [
        { field: "body", message: "Invalid type." },
    ]);
    // express.json() en modo estricto rechaza los primitivos como JSON malformado (parser, sin details).
    for (const body of ["null", '"text"', "5"]) {
        const response = await post("/api/v1/test/register", body);
        assert.equal(response.status, 400, body);
        assert.equal("details" in ((await readJson(response)).error as object), false, body);
    }
});

void test("the sentinel password never reaches the response, headers or logs", async () => {
    const response = await post("/api/v1/test/register", {
        email: "bad",
        password: SENTINEL_PASSWORD.slice(0, 5),
        name: "Ana",
        extra: SENTINEL_PASSWORD,
    });
    const text = await response.text();
    const unknown = await post("/api/v1/test/register", { email: "bad", password: SENTINEL_PASSWORD, name: 3 });
    const unknownText = await unknown.text();
    const headers = JSON.stringify([...response.headers, ...unknown.headers]);
    for (const haystack of [text, unknownText, headers, logged.join("\n")]) {
        assert.equal(haystack.includes(SENTINEL_PASSWORD), false);
    }
    assert.equal(response.status, 400);
    assert.equal(unknown.status, 400);
});

void test("invalid query yields 422 with details per parameter", async () => {
    const response = await fetch(`${url}/api/v1/test/list?page=abc&limit=0&order=up`);
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), {
        error: {
            code: "unprocessable_entity",
            message: ERROR_MESSAGES.unprocessable_entity,
            details: [
                { field: "page", message: "Invalid format." },
                { field: "limit", message: "Must be at least 1 value." },
                { field: "order", message: "Invalid value." },
            ],
        },
    });
    const repeated = await fetch(`${url}/api/v1/test/list?page=1&page=2`);
    assert.equal(repeated.status, 422);
    assert.equal(((await readJson(repeated)).error as { details: Detail[] }).details[0].field, "page");
    const ok = await fetch(`${url}/api/v1/test/list?page=2&foo=bar`);
    assert.deepEqual(await ok.json(), { page: 2, limit: 20, sortBy: "createdAt", order: "desc" });
});

void test("non-UUID params fail with 422 through parseParams", async () => {
    assert.deepEqual(await (await fetch(`${url}/api/v1/test/kinds/income`)).json(), { kind: "income" });
    const response = await fetch(`${url}/api/v1/test/kinds/other`);
    assert.equal(response.status, 422);
    assert.deepEqual(await response.json(), {
        error: {
            code: "unprocessable_entity",
            message: ERROR_MESSAGES.unprocessable_entity,
            details: [{ field: "kind", message: "Invalid value." }],
        },
    });
});

void test("parser, 404 and 405 errors carry no details", async () => {
    const malformed = await post("/api/v1/test/register", "{not json");
    assert.equal(malformed.status, 400);
    assert.equal("details" in ((await readJson(malformed)).error as object), false);
    const missing = await fetch(`${url}/api/v1/test/nope`);
    assert.equal(missing.status, 404);
    assert.equal("details" in ((await readJson(missing)).error as object), false);
    const notAllowed = await fetch(`${url}/api/v1/test/register`, { method: "DELETE" });
    assert.equal(notAllowed.status, 405);
    assert.equal("details" in ((await readJson(notAllowed)).error as object), false);
});

void test("an unwrapped ZodError thrown by a handler is a generic 500", async () => {
    const response = await fetch(`${url}/api/v1/test/raw-zod`);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {
        error: { code: "internal_server_error", message: ERROR_MESSAGES.internal_server_error },
    });
});

void test("account routes answer 400 invalid_request with the field", async () => {
    const app = await startTestApp();
    try {
        const response = await app.api(`/accounts`, {
            method: "POST",
            headers: JSON_HEADERS,
            body: JSON.stringify({ name: 5 }),
        });
        assert.equal(response.status, 400);
        const body = (await response.json()) as {
            error: { code: string; message: string; details: { field: string }[] };
        };
        assert.equal(body.error.code, "invalid_request");
        assert.equal(body.error.message, ERROR_MESSAGES.invalid_request);
        assert.ok(body.error.details.some((detail) => detail.field === "name"));
    } finally {
        await app.close();
    }
});
