import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
    projectedExpenseSchema,
    projectedSettlementSchema,
    projectionCheckpointSchema,
} from "../src/infrastructure/postgres/schemas/index.js";
import { loadJwtConfig } from "../src/infrastructure/security/jwt-config.js";
import { loadUsageLimitsConfig } from "../src/infrastructure/security/usage-limits-config.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

// Cada prueba contrasta archivos de configuracion, package.json, OpenAPI o informes versionados con el codigo: ninguna lee documentacion.
const root = join(import.meta.dirname, "..");
const read = (relative: string): string => readFileSync(join(root, relative), "utf8");
const envExample = read(".env.example");
const manifest = JSON.parse(read("package.json")) as { version: string; scripts: Record<string, string> };

function jwtExampleSecret(): string {
    return /^JWT_SECRET=(.*)$/m.exec(envExample)?.[1] ?? "";
}

void describe(".env.example", () => {
    void test(".env.example documenta el costo y no lleva secretos reales", () => {
        assert.ok(envExample.includes("PASSWORD_HASH_COST"));
        const knownExamples = new Set(["dev-only-Passw0rd", "postgrespassword", jwtExampleSecret()]);
        const secretLike = [...envExample.matchAll(/^(?!#)\S*(?:PASSWORD|SECRET|KEY)\S*=(.*)$/gim)].map(
            (match) => match[1],
        );
        for (const value of secretLike) assert.ok(knownExamples.has(value), `valor inesperado: ${value}`);
        const urlPasswords = [...envExample.matchAll(/^(?!#)\S+=postgres:\/\/[^:\s]+:([^@\s]+)@/gim)].map(
            (match) => match[1],
        );
        for (const value of urlPasswords) assert.ok(knownExamples.has(value), `credencial inesperada: ${value}`);
    });

    void test("el JWT_SECRET de .env.example pasa con NODE_ENV vacío y falla con production", () => {
        const secret = jwtExampleSecret();
        assert.ok(secret.startsWith("dev-only-"));
        assert.ok(Buffer.byteLength(secret) >= 32);
        assert.ok(loadJwtConfig({ JWT_SECRET: secret, NODE_ENV: "" }).secret);
        assert.throws(
            () => loadJwtConfig({ JWT_SECRET: secret, NODE_ENV: "production" }),
            /^ConfigError: JWT_SECRET must not be the development example$/,
        );
    });

    void test(".env.example documenta las variables JWT opcionales comentadas con sus rangos", () => {
        assert.match(envExample, /^# JWT_SECRET_PREVIOUS=$/m);
        assert.match(envExample, /^# JWT_EXPIRES_IN=1h$/m);
        assert.match(envExample, /^# JWT_CLOCK_TOLERANCE_SECONDS=5$/m);
    });

    void test(".env.example activa REDIS_URL sin credenciales y deja los tiempos comentados", () => {
        assert.match(envExample, /^REDIS_URL=redis:\/\/localhost:6379$/m);
        assert.match(envExample, /^# REDIS_CONNECT_TIMEOUT_MS=1000$/m);
        assert.match(envExample, /^# REDIS_COMMAND_TIMEOUT_MS=300$/m);
        assert.doesNotMatch(envExample, /redis:\/\/[^\s/]*@/);
    });

    void test(".env.example documenta las variables de rendimiento comentadas y sin secretos", () => {
        for (const name of ["PERF_DATABASE_URL", "PERF_USER_PASSWORD", "PERF_SEED", "PERF_LATENCY_BUDGET_MS"]) {
            assert.match(envExample, new RegExp(`^# ${name}=`, "m"), name);
        }
        assert.doesNotMatch(envExample, /^PERF_/m);
    });

    void test(".env.example documenta los límites por usuario con sus valores por defecto", () => {
        const { writeQuotaPerDay, register, invitation } = loadUsageLimitsConfig({});
        for (const [name, value] of [
            ["USER_WRITE_QUOTA_PER_DAY", writeQuotaPerDay],
            ["REGISTER_RATE_LIMIT_IP_HOUR", register.maxPerIpHour],
            ["REGISTER_RATE_LIMIT_IP_DAY", register.maxPerIpDay],
            ["INVITATION_RATE_LIMIT_USER_HOUR", invitation.maxPerUser],
            ["INVITATION_RATE_LIMIT_IP_HOUR", invitation.maxPerIp],
        ] as const) {
            assert.match(envExample, new RegExp(`^# ${name}=${String(value)}$`, "m"), name);
        }
    });

    void test("cada variable de caché aparece en .env.example", () => {
        for (const name of [
            "CACHE_ENABLED",
            "CACHE_TTL_CATALOG_SECONDS",
            "CACHE_TTL_LIST_SECONDS",
            "CACHE_MEMORY_TTL_SECONDS",
            "CACHE_LRU_MAX_ENTRIES",
            "CACHE_MAX_ENTRY_BYTES",
            "CACHE_DEBUG_HEADER",
        ]) {
            assert.match(envExample, new RegExp(`^# ${name}=`, "m"), `.env.example ${name}`);
        }
    });

    for (const [label, file, prefix, expected, exactNames] of [
        ["cola", "src/infrastructure/queue/queue-config.ts", "QUEUE_", 13, undefined],
        [
            "notificaciones",
            "src/infrastructure/notifications/notification-config.ts",
            "NOTIFICATIONS_",
            7,
            [
                "NOTIFICATIONS_RECONCILE_INTERVAL_MS",
                "NOTIFICATIONS_RECONCILE_GRACE_SECONDS",
                "NOTIFICATIONS_RECONCILE_WINDOW_HOURS",
                "NOTIFICATIONS_RECONCILE_BATCH",
                "NOTIFICATIONS_CUTOFF_LEAD_DAYS",
                "NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS",
                "NOTIFICATIONS_CUTOFF_SCAN_BATCH",
            ],
        ],
    ] as const) {
        void test(`.env.example menciona cada variable ${prefix} de la configuracion de ${label}`, () => {
            const names = [
                ...new Set([...read(file).matchAll(new RegExp(`"(${prefix}[A-Z_]+)"`, "g"))].map((m) => m[1])),
            ];
            assert.equal(names.length, expected);
            if (exactNames) assert.deepEqual([...names].sort(), [...exactNames].sort());
            for (const name of names) {
                assert.match(envExample, new RegExp(name), `.env.example sin ${name}`);
            }
        });
    }

    void test("AUDIT_SUBJECT_KEY esta en .env.example y la configuracion la lee del entorno", () => {
        assert.match(envExample, /^# AUDIT_SUBJECT_KEY=$/m);
        assert.match(read("src/infrastructure/security/audit-subject-config.ts"), /env\.AUDIT_SUBJECT_KEY/);
    });
});

void describe("configuracion y artefactos contra el codigo", () => {
    void test("las tablas de la proyeccion y el comando de reconstruccion existen en el codigo", () => {
        const script = manifest.scripts["projections:rebuild"];
        assert.match(script, /src\/infrastructure\/projections\/cli\/rebuild\.ts$/);
        assert.ok(existsSync(join(root, "src/infrastructure/projections/cli/rebuild.ts")));
        const tables = [projectedExpenseSchema, projectedSettlementSchema, projectionCheckpointSchema].map(
            (schema) => schema.options.tableName,
        );
        assert.deepEqual(tables, ["proy_gastos", "proy_liquidaciones", "proyecciones_checkpoint"]);
    });

    void test("los topes de reportes y exportacion del codigo son los acordados", async () => {
        const { MAX_EXPORT_BYTES, MAX_EXPORT_ROWS, MAX_REPORT_FACTS, MAX_REPORT_RANGE_DAYS } =
            await import("../src/application/report-period.js");
        assert.equal(MAX_REPORT_FACTS, 100_000);
        assert.equal(MAX_REPORT_RANGE_DAYS, 366);
        assert.equal(MAX_EXPORT_ROWS, 5000);
        assert.equal(MAX_EXPORT_BYTES, 5 * 1024 * 1024);
    });

    void test("los comandos de notificaciones coinciden entre package.json, el codigo y .env.example", () => {
        for (const [name, file] of [
            ["notifications:reconcile", "reconcile"],
            ["notifications:cutoffs", "cutoffs"],
        ] as const) {
            assert.equal(manifest.scripts[name], `tsx --env-file=.env src/infrastructure/notifications/cli/${file}.ts`);
            assert.ok(existsSync(join(root, `src/infrastructure/notifications/cli/${file}.ts`)));
            assert.ok(envExample.includes(`npm run ${name}`), name);
        }
    });

    void test("los informes versionados no contienen rutas absolutas ni nombres de usuario", () => {
        const reports = join(root, "perf", "reports");
        const files = readdirSync(reports, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
        assert.ok(files.length > 0);
        for (const entry of files) {
            const text = readFileSync(join(entry.parentPath, entry.name), "utf8");
            assert.doesNotMatch(text, /\/home\/|\/var\/home|\/Users\/|C:\\\\/, entry.name);
        }
    });

    void test("la version coincide en package.json y en las dos entradas de package-lock.json", () => {
        const lock = JSON.parse(read("package-lock.json")) as {
            version: string;
            packages: Record<string, { version: string }>;
        };
        assert.deepEqual([manifest.version, lock.version, lock.packages[""].version], ["1.3.1", "1.3.1", "1.3.1"]);
    });

    void test("el reporte k6 final existe y todos sus umbrales figuran aprobados", () => {
        const report = JSON.parse(read("perf/reports/k6/final.json")) as {
            label: string;
            k6Version: string;
            thresholds: { metric: string; threshold: string; passed: boolean }[];
        };
        assert.equal(report.label, "final");
        assert.match(report.k6Version, /^k6 v\d/);
        const pairs = report.thresholds.map((t) => `${t.metric} ${t.threshold}`);
        for (const expected of [
            "http_req_duration p(95)<200",
            "http_req_failed rate<0.01",
            "cache_hit_ratio value>=0.8",
            "http_5xx{scenario:spike} count==0",
            "pg_pool_within_max rate==1",
        ]) {
            assert.ok(pairs.includes(expected), `falta el umbral ${expected}`);
        }
        for (const threshold of report.thresholds) {
            assert.equal(threshold.passed, true, `${threshold.metric} ${threshold.threshold}`);
        }
    });

    void test("el reporte k6 final no contiene tokens, contrasenas ni correos", () => {
        for (const file of ["perf/reports/k6/final.json", "perf/reports/k6/final.md"]) {
            const text = read(file);
            assert.doesNotMatch(text, /eyJ[A-Za-z0-9_-]{5,}\./);
            assert.doesNotMatch(text, /password|contrase|@[a-z0-9-]+\.[a-z]{2,}/i);
            assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
        }
    });
});

void describe("OpenAPI", () => {
    interface Doc {
        paths: Record<
            string,
            Record<string, { responses: Record<string, { headers?: Record<string, unknown> } | undefined> }>
        >;
        components: { schemas: Record<string, unknown> };
    }

    void test("R14: /health declara services.cache con sus tres estados", () => {
        const doc = buildOpenApiDocument() as unknown as Doc;
        const health = doc.components.schemas.Health as {
            properties: { services: { required: string[]; properties: { cache: { enum: string[] } } } };
        };
        assert.deepEqual(health.properties.services.required, ["database", "redis", "cache", "queue", "compute"]);
        assert.deepEqual(health.properties.services.properties.cache.enum, ["up", "degraded", "disabled"]);
    });

    void test("R14: X-Cache solo se documenta en el 200 de los listados y vistas cacheados", () => {
        const doc = buildOpenApiDocument() as unknown as Doc;
        const withHeader: string[] = [];
        for (const [path, item] of Object.entries(doc.paths)) {
            for (const [method, operation] of Object.entries(item)) {
                const header = operation.responses["200"]?.headers?.["X-Cache"] as
                    { schema: { enum: string[] }; description: string } | undefined;
                if (header) {
                    withHeader.push(`${method} ${path}`);
                    assert.deepEqual(header.schema.enum, ["HIT", "MISS", "BYPASS"]);
                    assert.match(header.description, /CACHE_DEBUG_HEADER=true/);
                }
            }
        }
        assert.deepEqual(withHeader.sort(), [
            "get /categoriagastos",
            "get /gastos",
            "get /grupos/{id}/balance",
            "get /grupos/{id}/balances",
            "get /grupos/{id}/deudas",
            "get /grupos/{id}/libreta",
            "get /liquidaciones",
        ]);
    });

    void test("R14: la caché no añade códigos de estado a los listados", () => {
        const lists = OPENAPI_OPERATIONS.filter(
            (op) => ["/categoriagastos", "/gastos", "/liquidaciones"].includes(op.path) && op.method === "get",
        );
        assert.equal(lists.length, 3);
        for (const op of lists)
            assert.ok(
                op.errors.every((status) => status < 500),
                op.path,
            );
    });

    void test("R17: el esquema Health del OpenAPI describe services.queue y el bloque queue", () => {
        const health = (buildOpenApiDocument() as unknown as Doc).components.schemas.Health as {
            required: string[];
            properties: {
                services: { required: string[]; properties: { queue: { enum: string[] } } };
                queue: { nullable: boolean; required: string[] };
            };
        };
        assert.deepEqual(health.required, ["status", "timestamp", "services", "queue", "compute"]);
        assert.deepEqual(health.properties.services.properties.queue.enum, ["up", "degraded", "down", "disabled"]);
        assert.equal(health.properties.queue.nullable, true);
        assert.deepEqual(health.properties.queue.required, [
            "driver",
            "waiting",
            "active",
            "delayed",
            "failed",
            "deadLettered",
            "workers",
        ]);
    });

    void test("R17: el OpenAPI describe las cinco operaciones de notificaciones y sus esquemas", () => {
        const document = buildOpenApiDocument();
        const ids = Object.values(document.paths).flatMap((item) =>
            Object.values(item as Record<string, { operationId: string }>).map((operation) => operation.operationId),
        );
        for (const id of [
            "listNotifications",
            "getUnreadNotificationCount",
            "getNotification",
            "markNotificationRead",
            "markAllNotificationsRead",
        ]) {
            assert.ok(ids.includes(id), id);
        }
        for (const schema of [
            "Notification",
            "NotificationPage",
            "UnreadCount",
            "MarkAllReadResult",
            "NotificationType",
        ]) {
            assert.ok(Object.hasOwn(document.components.schemas, schema), schema);
        }
    });
});
