import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { UserRole } from "../src/domain/enums.js";
import { OPENAPI_OPERATIONS } from "../src/presentation/openapi/openapi.js";
import type { DocumentedOperation } from "../src/presentation/openapi/openapi.js";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import { BOLA_ROWS, LEGACY_PUBLIC_ROUTES, PUBLIC_DOCS_ROUTES } from "./support/bola-matrix.js";
import { observedStatuses, runCells } from "./support/bola-runner.js";
import type { CellResult } from "./support/bola-runner.js";
import {
    assertAdminAsymmetry,
    assertAnonymous,
    assertBodyIds,
    assertBodyUniformity,
    assertCellInvariants,
    assertCells,
    assertDeletedRows,
    assertEffects,
    assertFingerprintDetectsChange,
    assertListings,
    assertMemberOracle,
    assertQueryIds,
    assertUniformity,
    assertUnsupportedMethods,
} from "./support/bola-scenarios.js";
import { ACTORS, HOUSEHOLD_ID_FIELDS, seedWorld } from "./support/bola-world.js";
import { forgeToken, validClaims, VALID_HEADER, fakeClock } from "./support/auth-support.js";
import { collectRoutes, startRbacApp } from "./support/rbac-support.js";
import type { RbacApp } from "./support/rbac-support.js";

let app: RbacApp;

before(async () => {
    app = await startRbacApp();
});

after(async () => {
    await app.close();
});

const label = (operation: DocumentedOperation): string => `${operation.method.toUpperCase()} ${operation.path}`;

function routeKeys(source: RbacApp): string[] {
    const keys: string[] = [];
    for (const route of collectRoutes(source.app)) {
        if (!route.path.startsWith("/api/v1")) continue;
        const path = route.path.slice("/api/v1".length).replace(/:(\w+)/g, "{$1}");
        for (const entry of route.handlers) {
            if (entry.method !== undefined) keys.push(`${entry.method.toUpperCase()} ${path}`);
        }
    }
    return keys;
}

function difference(left: Iterable<string>, right: Iterable<string>): string[] {
    const other = new Set(right);
    return [...new Set(left)].filter((key) => !other.has(key)).sort();
}

const ID_NAME = /(^|[a-z])Id$|^grupo$|^categoria$|^actor$|^paidBy$/;

function derivedCarriers(operation: DocumentedOperation): string[] {
    const document = buildOpenApiDocument();
    const resolve = (schema: Record<string, unknown>): Record<string, unknown> => {
        const ref = schema.$ref;
        return typeof ref === "string" ? resolve(document.components.schemas[ref.split("/").pop() ?? ""]) : schema;
    };
    const names = (schema: Record<string, unknown> | undefined): string[] => {
        if (!schema) return [];
        const resolved = resolve(schema);
        const variants = Array.isArray(resolved.oneOf)
            ? (resolved.oneOf as Record<string, unknown>[]).map(resolve)
            : [resolved];
        return variants.flatMap((variant) => Object.keys(variant.properties ?? {}));
    };
    const carriers: string[] = [];
    if ((operation.pathParams ?? []).length > 0) carriers.push("path");
    if (names(operation.query).some((name) => ID_NAME.test(name))) carriers.push("query");
    if (names(operation.body).some((name) => ID_NAME.test(name))) carriers.push("body");
    return carriers;
}

void test("el mundo sembrado tiene los seis actores con sus roles y dos mundos no comparten ids", async () => {
    const first = await seedWorld(app);
    const second = await seedWorld(app);
    const role = async (user: string) => (await app.repos.userRepository.findById(user))?.role;
    assert.equal(await role(first.userIds.admin), UserRole.HOUSEHOLD_ADMIN);
    for (const actor of ["owner", "member", "reader", "stranger"] as const) {
        assert.equal(await role(first.userIds[actor]), UserRole.MEMBER);
    }
    assert.equal(first.tokens.anonymous, undefined);
    assert.deepEqual(ACTORS.length, 6);
    const members = await app.send("GET", `/api/v1/grupohogares/${first.ids.group}/miembros`, {
        token: first.tokens.owner,
    });
    const roles = Object.fromEntries(
        ((await members.json()) as { data: { userId: string; role: string }[] }).data.map((entry) => [
            entry.userId,
            entry.role,
        ]),
    );
    assert.equal(roles[first.userIds.owner], "GROUP_ADMIN");
    assert.equal(roles[first.userIds.member], "MEMBER");
    assert.equal(roles[first.userIds.reader], "READER");
    assert.equal(roles[first.userIds.stranger], undefined);
    const idsOf = (world: typeof first): string[] =>
        HOUSEHOLD_ID_FIELDS.flatMap((field) => [world.ids[field], world.foreign[field]]);
    const own = new Set(idsOf(first));
    for (const id of idsOf(second)) {
        if (id === first.ids.category || id === first.ids.spareCategory) continue;
        assert.ok(!own.has(id), id);
    }
});

void test("las filas de la matriz coinciden con las operaciones del documento y con las rutas del router", () => {
    const rows = BOLA_ROWS.map((row) => row.operation);
    assert.equal(new Set(rows).size, rows.length, "filas duplicadas");
    // La ruta de metricas se monta solo con METRICS_TOKEN y tiene su propia credencial: queda fuera de la matriz.
    const documented = OPENAPI_OPERATIONS.filter((operation) => !operation.metricsToken).map(label);
    assert.equal(documented.length, 173);
    assert.deepEqual(difference(documented, rows), [], "operaciones del documento sin fila");
    assert.deepEqual(difference(rows, documented), [], "filas huerfanas respecto del documento");
    const routed = routeKeys(app).filter((key) => !key.startsWith("HEAD "));
    assert.deepEqual(difference(routed, rows), [], "rutas registradas sin fila");
    assert.deepEqual(difference(rows, routed), [], "filas sin ruta registrada");
});

void test("los portadores de id de cada fila coinciden con los derivados del documento y su familia es coherente", () => {
    const byLabel = new Map(OPENAPI_OPERATIONS.map((operation) => [label(operation), operation]));
    for (const row of BOLA_ROWS) {
        const operation = byLabel.get(row.operation);
        assert.ok(operation, row.operation);
        assert.deepEqual([...row.carriers].sort(), derivedCarriers(operation).sort(), row.operation);
        if (row.carriers.length > 0) {
            assert.ok(
                !["public", "self"].includes(row.family),
                `${row.operation}: lleva ids pero su familia es ${row.family}`,
            );
        }
        assert.equal(row.family === "public", operation.public || row.operation === "GET /health", row.operation);
    }
    assert.equal(BOLA_ROWS.filter((row) => row.carriers.length > 0).length, 147);
});

// Las 1038 celdas se calculan una vez y las comparten tres pruebas; sola tarda ~245 s y bajo la suite completa mas que el límite global de 300 s.
const CELLS_TIMEOUT_MS = 900_000;

let cells: CellResult[] | undefined;
const allCells = async (): Promise<CellResult[]> => (cells ??= await runCells(app));

void test("cada celda de la matriz responde el estado de la politica", { timeout: CELLS_TIMEOUT_MS }, async () => {
    const started = process.hrtime.bigint();
    const results = await allCells();
    assertCells(results);
    console.log(
        `bola-matrix: ${String(results.length)} celdas en ${String(Number((process.hrtime.bigint() - started) / 1_000_000n))} ms`,
    );
});

void test(
    "las invariantes independientes de la tabla se cumplen en las 1038 celdas",
    { timeout: CELLS_TIMEOUT_MS },
    async () => {
        assertCellInvariants(await allCells());
    },
);

void test(
    "una escritura denegada no cambia la huella del hogar y la huella detecta las que si tienen exito",
    { timeout: CELLS_TIMEOUT_MS },
    async () => {
        assertEffects(await allCells());
        await assertFingerprintDetectsChange(app);
    },
);

void test("sin token valido toda operacion protegida responde 401 con el mismo cuerpo exista o no el recurso", async () => {
    const forged = forgeToken(VALID_HEADER, validClaims(fakeClock()), "otro-secreto-de-firma-0123456789abcdef");
    await assertAnonymous(app, ["no-es-un-jwt", forged, "TOKEN_USUARIO_A_SIMULADO"]);
});

void test("un ajeno recibe lo mismo con un id existente, inexistente, mal formado o en mayusculas", async () => {
    const comparisons = await assertUniformity(app);
    assert.ok(comparisons > 1200, `solo ${String(comparisons)} comparaciones`);
});

void test("los ids del cuerpo se validan contra el actor antes que contra la existencia", async () => {
    await assertBodyIds(app);
    await assertBodyUniformity(app);
});

void test("los ids de la consulta se validan contra el actor y no amplian el alcance", async () => {
    await assertQueryIds(app);
});

void test("cada actor ve solo sus listados, su bandeja y los eventos de sus hogares", async () => {
    await assertListings(app);
});

void test("el administrador global conserva el acceso total y recibe 404 sobre lo inexistente", async () => {
    await assertAdminAsymmetry(app);
});

void test("un metodo no declarado no abre pistas sobre la ruta ni sobre el recurso", async () => {
    await assertUnsupportedMethods(app);
});

void test("una fila eliminada responde 404 a quien pertenece al hogar y el mismo 403 que un id inexistente al ajeno", async () => {
    await assertDeletedRows(app);
});

void test("el alta de miembros revela la existencia del usuario solo a quien administra el hogar", async () => {
    await assertMemberOracle(app);
});

void test("todo estado observado por la matriz esta declarado en el documento de la operacion", async () => {
    await allCells();
    const document = buildOpenApiDocument() as unknown as {
        paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    const undeclared: string[] = [];
    for (const operation of OPENAPI_OPERATIONS) {
        const declared = new Set(Object.keys(document.paths[operation.path][operation.method].responses));
        for (const status of observedStatuses.get(label(operation)) ?? []) {
            if (!declared.has(String(status))) undeclared.push(`${label(operation)}: ${String(status)}`);
        }
    }
    assert.deepEqual(undeclared, []);
});

void test("el documento declara 401 y 403 en cada operacion con id y describe la politica de acceso a objetos", () => {
    const document = buildOpenApiDocument();
    const rows = new Map(BOLA_ROWS.map((row) => [row.operation, row]));
    const missing: string[] = [];
    for (const operation of OPENAPI_OPERATIONS) {
        const row = rows.get(label(operation));
        if (!row || row.carriers.length === 0 || !["household", "user-self", "user-admin"].includes(row.family))
            continue;
        const declared = Object.keys(
            (document.paths[operation.path] as Record<string, { responses: object }>)[operation.method].responses,
        );
        for (const status of ["401", "403"])
            if (!declared.includes(status)) missing.push(`${label(operation)}: ${status}`);
    }
    assert.deepEqual(missing, []);
    assert.match(document.components.responses.Forbidden.description as string, /idéntica exista o no el recurso/);
    assert.match(document.components.responses.NotFound.description as string, /notificaciones.*de otro usuario/);
    assert.match(
        document.info.description,
        /Control de acceso a objetos.*403 en hogares y usuarios, 404 en notificaciones/,
    );
});

function legacyKeys(source: RbacApp): string[] {
    const keys: string[] = [];
    for (const route of collectRoutes(source.app)) {
        if (route.path.startsWith("/api/v1")) continue;
        for (const entry of route.handlers) {
            if (entry.method !== undefined) keys.push(`${entry.method.toUpperCase()} ${route.path}`);
        }
    }
    return [...new Set(keys)].filter((key) => !(PUBLIC_DOCS_ROUTES as readonly string[]).includes(key));
}

void test("las rutas /api que no son /api/v1 son exactamente las dos públicas conservadas", () => {
    const found = legacyKeys(app);
    assert.deepEqual(
        difference(found, LEGACY_PUBLIC_ROUTES),
        [],
        "ruta /api sin matriz: anadela a tests/support/bola-matrix.ts como fila de /api/v1",
    );
    assert.deepEqual(
        difference(LEGACY_PUBLIC_ROUTES, found),
        [],
        "ruta publica conservada que ya no existe: retirala de LEGACY_PUBLIC_ROUTES",
    );
    assert.equal(LEGACY_PUBLIC_ROUTES.length, 2);
});

void test("las rutas heredadas de cuentas ya no existen y las dos conservadas siguen sin autenticacion", async () => {
    for (const path of ["/api/accounts", "/api/installment-purchases/11111111-1111-4111-8111-111111111111/cancel"]) {
        assert.equal((await app.send("GET", path)).status, 404, path);
    }
    assert.equal((await app.send("GET", "/api/health")).status, 200);
    assert.equal((await app.send("GET", "/api/movements/export")).status, 200);
});
