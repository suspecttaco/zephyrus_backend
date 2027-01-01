import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");

function readJson(file: string): Record<string, unknown> {
    return JSON.parse(readFileSync(join(root, file), "utf8")) as Record<string, unknown>;
}

function sourceFiles(dir: string): string[] {
    return readdirSync(dir).flatMap((entry) => {
        const path = join(dir, entry);
        if (statSync(path).isDirectory()) return sourceFiles(path);
        return /\.(ts|js)$/.test(entry) ? [path] : [];
    });
}

void test("typeorm y pg se fijan con versión exacta", () => {
    const dependencies = readJson("package.json").dependencies as Record<string, string>;
    assert.equal(dependencies.typeorm, "1.1.2");
    assert.equal(dependencies.pg, "8.23.1");
});

void test("reflect-metadata no es dependencia directa ni se importa en src", () => {
    const manifest = readJson("package.json") as {
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
    };
    assert.equal("reflect-metadata" in manifest.dependencies, false);
    assert.equal("reflect-metadata" in manifest.devDependencies, false);
    for (const file of sourceFiles(join(root, "src"))) {
        assert.doesNotMatch(readFileSync(file, "utf8"), /reflect-metadata/, file);
    }
});

void test("tsconfig sigue sin decoradores", () => {
    const options = (readJson("tsconfig.json") as { compilerOptions: Record<string, unknown> }).compilerOptions;
    assert.equal(options.experimentalDecorators, undefined);
    assert.equal(options.emitDecoratorMetadata, undefined);
});

void test("dominio y aplicación no importan typeorm ni pg", () => {
    const files = [...sourceFiles(join(root, "src/domain")), ...sourceFiles(join(root, "src/application"))];
    assert.ok(files.length > 0);
    for (const file of files) {
        assert.doesNotMatch(readFileSync(file, "utf8"), /from\s+["'](typeorm|pg)["']/, file);
    }
});

const migrationsDir = join(root, "src/infrastructure/postgres/migrations");

void test("no hay .query( en src/infrastructure fuera de la lista permitida", () => {
    const allowed = new Map([
        ["persistence.ts", 1],
        ["migrator.ts", 2],
        ["postgres-budget-repository.ts", 1],
        ["postgres-contact-repository.ts", 1],
        ["postgres-personal-debt-repository.ts", 1],
        ["postgres-recurring-payment-repository.ts", 1],
        ["postgres-release-note-repository.ts", 1],
        ["postgres-cross-balance-repository.ts", 3],
        ["postgres-event-repository.ts", 1],
        ["postgres-household-projection-repository.ts", 10],
        ["postgres-report-data-repository.ts", 4],
        ["postgres-user-repository.ts", 1],
    ]);
    const offenders: string[] = [];
    for (const file of sourceFiles(join(root, "src/infrastructure"))) {
        const count = (readFileSync(file, "utf8").match(/\.query\(/g) ?? []).length;
        const permitted = file.startsWith(migrationsDir) ? Infinity : (allowed.get(file.split("/").pop() ?? "") ?? 0);
        if (count > permitted) offenders.push(file);
    }
    assert.deepEqual(offenders, []);
});

void test("ningún archivo de src ejecuta DDL fuera de las migraciones", () => {
    for (const file of sourceFiles(join(root, "src"))) {
        const forbidden = file.startsWith(migrationsDir)
            ? /synchronize:\s*true|dropSchema:\s*true/i
            : /synchronize:\s*true|dropSchema:\s*true|CREATE\s+TABLE|ALTER\s+TABLE|DROP\s+TABLE/i;
        assert.doesNotMatch(readFileSync(file, "utf8"), forbidden, file);
    }
});

const ADAPTER_FILE = join(root, "src/infrastructure/security/bcrypt-password-hasher.ts");
const ADAPTER_TEST_FILE = join(root, "tests/password-hasher.test.ts");
const BCRYPT_IMPORT = /(from\s+["']bcrypt["']|import\(\s*["']bcrypt["']\s*\)|require\(\s*["']bcrypt["']\s*\))/;

void test("bcrypt y @types/bcrypt se fijan con versión exacta y no hay otras librerías de hashing", () => {
    const manifest = readJson("package.json") as {
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
    };
    assert.equal(manifest.dependencies.bcrypt, "6.0.0");
    assert.equal(manifest.devDependencies["@types/bcrypt"], "6.0.0");
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    for (const forbidden of ["argon2", "bcryptjs", "@node-rs/bcrypt", "@node-rs/argon2", "cross-env", "@phc/format"]) {
        assert.equal(declared.includes(forbidden), false, forbidden);
    }
});

void test("solo el adaptador importa bcrypt en src y solo su prueba lo hace en tests", () => {
    const importers = [...sourceFiles(join(root, "src")), ...sourceFiles(join(root, "tests"))].filter((file) =>
        BCRYPT_IMPORT.test(readFileSync(file, "utf8")),
    );
    assert.deepEqual(importers.sort(), [ADAPTER_FILE, ADAPTER_TEST_FILE].sort());
});

void test("dominio y aplicación no importan bcrypt ni infrastructure", () => {
    const files = [...sourceFiles(join(root, "src/domain")), ...sourceFiles(join(root, "src/application"))];
    assert.ok(files.length > 0);
    for (const file of files) {
        const source = readFileSync(file, "utf8");
        assert.doesNotMatch(source, BCRYPT_IMPORT, file);
        assert.doesNotMatch(source, /from\s+["'][^"']*\/infrastructure\//, file);
    }
});

void test("src no conserva el marcador de contraseña inutilizable", () => {
    for (const file of sourceFiles(join(root, "src"))) {
        const source = readFileSync(file, "utf8");
        assert.doesNotMatch(source, /UNUSABLE_PASSWORD_HASH/, file);
        assert.doesNotMatch(source, /passwordHash:\s*["']!["']/, file);
    }
});

const JOSE_ADAPTER_FILE = join(root, "src/infrastructure/security/jose-token-service.ts");
const GOOGLE_ADAPTER_FILE = join(root, "src/infrastructure/google/google-identity-provider.ts");
const JOSE_ALLOWED_TEST_FILES = [join(root, "tests/token-service.test.ts"), join(root, "tests/auth-support.ts")];
const JOSE_IMPORT = /(from\s+["']jose["']|import\(\s*["']jose["']\s*\)|require\(\s*["']jose["']\s*\))/;

void test("jose se fija con versión exacta y no se añaden otras librerías JWT", () => {
    const manifest = readJson("package.json") as {
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
    };
    assert.equal(manifest.dependencies.jose, "6.2.15");
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    for (const forbidden of ["jsonwebtoken", "@types/jsonwebtoken", "jws", "express-jwt", "passport", "passport-jwt"]) {
        assert.equal(declared.includes(forbidden), false, forbidden);
    }
});

void test("solo los adaptadores de tokens y de Google importan jose en src y solo sus pruebas lo hacen en tests", () => {
    const importers = [...sourceFiles(join(root, "src")), ...sourceFiles(join(root, "tests"))].filter((file) =>
        JOSE_IMPORT.test(readFileSync(file, "utf8")),
    );
    const adapters = [JOSE_ADAPTER_FILE, GOOGLE_ADAPTER_FILE];
    for (const file of importers) {
        assert.ok(adapters.includes(file) || JOSE_ALLOWED_TEST_FILES.includes(file), file);
    }
    assert.deepEqual(importers.filter((file) => file.startsWith(join(root, "src"))).sort(), [...adapters].sort());
});

void test("dominio, aplicación y presentación no importan jose ni infrastructure", () => {
    const files = [
        ...sourceFiles(join(root, "src/domain")),
        ...sourceFiles(join(root, "src/application")),
        ...sourceFiles(join(root, "src/presentation")),
    ];
    assert.ok(files.length > 0);
    for (const file of files) {
        const source = readFileSync(file, "utf8");
        assert.doesNotMatch(source, JOSE_IMPORT, file);
        assert.doesNotMatch(source, /from\s+["'][^"']*\/infrastructure\//, file);
    }
});

const IOREDIS_IMPORT = /from\s+["']ioredis["']/;
const REDIS_ADAPTER_FILE = join(root, "src/infrastructure/connections/redis-connection.ts");
const REDIS_ITEST_FILE = join(root, "tests/integration/redis.itest.ts");
// El e2e borra las claves de cola de su prefijo con un cliente propio de la prueba.
const REDIS_E2E_SUPPORT_FILE = join(root, "tests/support/e2e-flow.ts");

void test("ioredis se fija con versión exacta y no hay otras librerías Redis", () => {
    const manifest = readJson("package.json") as {
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
    };
    assert.equal(manifest.dependencies.ioredis, "6.0.0");
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    for (const forbidden of ["redis", "@redis/client", "ioredis-mock"]) {
        assert.equal(declared.includes(forbidden), false, forbidden);
    }
});

void test("solo el adaptador importa ioredis en src y solo la prueba de integración y el soporte e2e lo hacen en tests", () => {
    const importers = [...sourceFiles(join(root, "src")), ...sourceFiles(join(root, "tests"))].filter((file) =>
        IOREDIS_IMPORT.test(readFileSync(file, "utf8")),
    );
    for (const file of importers) {
        assert.ok([REDIS_ADAPTER_FILE, REDIS_ITEST_FILE, REDIS_E2E_SUPPORT_FILE].includes(file), file);
    }
    assert.ok(importers.includes(REDIS_ADAPTER_FILE));
});

void test("dominio, aplicación y presentación no importan ioredis", () => {
    const files = [
        ...sourceFiles(join(root, "src/domain")),
        ...sourceFiles(join(root, "src/application")),
        ...sourceFiles(join(root, "src/presentation")),
    ];
    for (const file of files) {
        assert.doesNotMatch(readFileSync(file, "utf8"), IOREDIS_IMPORT, file);
    }
});

void test("los clientes de conexión se crean solo en la raíz de composición y resetForTests vive en singleton.ts", () => {
    const callers = (needle: string): string[] =>
        sourceFiles(join(root, "src"))
            .filter((file) => readFileSync(file, "utf8").includes(needle))
            .map((file) => file.slice(join(root, "src").length + 1));
    assert.deepEqual(
        callers("createRedisConnection(").filter((file) => file !== "infrastructure/connections/redis-connection.ts"),
        ["server.ts"],
    );
    assert.deepEqual(
        callers("createPersistence(")
            .filter((file) => file !== "infrastructure/persistence.ts")
            .sort(),
        [
            "infrastructure/admin/cli/admin-cli.ts",
            "infrastructure/notifications/cli/reconcile-cli.ts",
            "infrastructure/projections/cli/rebuild-cli.ts",
            "infrastructure/queue/worker-process.ts",
            "infrastructure/retention/cli/purge-cli.ts",
            "infrastructure/sessions/cli/purge-cli.ts",
            "server.ts",
        ],
    );
    assert.deepEqual(callers("resetForTests"), ["infrastructure/connections/singleton.ts"]);
});

const BULLMQ_IMPORT = /from\s+["']bullmq["']/;

void test("bullmq se fija con versión exacta y no hay otras librerías de colas", () => {
    const manifest = readJson("package.json") as {
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
    };
    assert.equal(manifest.dependencies.bullmq, "6.7.6");
    const declared = Object.keys({ ...manifest.dependencies, ...manifest.devDependencies });
    for (const forbidden of ["bull", "bee-queue", "amqplib", "@bull-board/api", "@bull-board/express", "agenda"]) {
        assert.equal(declared.includes(forbidden), false, forbidden);
    }
});

void test("dominio, aplicación y presentación no importan bullmq ni ioredis", () => {
    const files = [
        ...sourceFiles(join(root, "src/domain")),
        ...sourceFiles(join(root, "src/application")),
        ...sourceFiles(join(root, "src/presentation")),
    ];
    assert.ok(files.length > 0);
    for (const file of files) {
        const source = readFileSync(file, "utf8");
        assert.doesNotMatch(source, BULLMQ_IMPORT, file);
        assert.doesNotMatch(source, IOREDIS_IMPORT, file);
    }
});

void test("solo src/infrastructure/queue importa bullmq", () => {
    const queueDir = join(root, "src/infrastructure/queue");
    const importers = sourceFiles(join(root, "src")).filter((file) => BULLMQ_IMPORT.test(readFileSync(file, "utf8")));
    assert.ok(importers.length > 0);
    for (const file of importers) assert.ok(file.startsWith(queueDir), file);
});

void test("R23: createApp, createMemoryRepositories, createPostgresRepositories y server.ts cablean el repositorio de eventos", () => {
    const read = (file: string) => readFileSync(join(root, file), "utf8");
    assert.match(read("src/presentation/app.ts"), /eventRepository: IEventRepository/);
    assert.match(read("src/presentation/app.ts"), /new TransactionalDomainEventRecorder\(/);
    assert.match(read("src/presentation/app.ts"), /new ListDomainEvents\(deps\.eventRepository/);
    assert.match(
        read("src/infrastructure/memory/index.ts"),
        /eventRepository,\n\s+auditLogRepository,\n\s+householdProjectionRepository,\n\s+\]\);/,
    );
    assert.match(
        read("src/infrastructure/postgres/index.ts"),
        /eventRepository: new PostgresEventRepository\(context\)/,
    );
    assert.match(read("src/infrastructure/persistence.ts"), /eventRepository: IEventRepository/);
    assert.match(read("src/server.ts"), /eventRepository: persistence\.eventRepository/);
    assert.match(read("src/server.ts"), /const eventBus = new DomainEventBus\(\)/);
});

void test("R17: createApp, memory, Postgres, Persistence y server.ts cablean el repositorio, el sink y la consulta de auditoria", () => {
    const read = (file: string) => readFileSync(join(root, file), "utf8");
    const app = read("src/presentation/app.ts");
    assert.match(app, /auditLogRepository: IAuditLogRepository/);
    assert.match(app, /sinks: \[new AuditLogSink\(deps\.auditLogRepository\), \.\.\.\(deps\.eventSinks \?\? \[\]\)\]/);
    assert.match(app, /new ListAuditLogs\(deps\.auditLogRepository, memberships\)/);
    assert.match(read("src/infrastructure/memory/index.ts"), /new InMemoryAuditLogRepository\(\)/);
    assert.match(
        read("src/infrastructure/postgres/index.ts"),
        /auditLogRepository: new PostgresAuditLogRepository\(context\)/,
    );
    assert.match(read("src/infrastructure/persistence.ts"), /auditLogRepository: IAuditLogRepository/);
    assert.match(read("src/server.ts"), /auditLogRepository: persistence\.auditLogRepository/);
});

void test("R4: createApp instala el sink de auditoria aunque se pasen eventSinks propios", () => {
    const source = readFileSync(join(root, "src/presentation/app.ts"), "utf8");
    const sinks = /sinks: \[(.*)\]/.exec(source)?.[1] ?? "";
    assert.ok(sinks.startsWith("new AuditLogSink("), sinks);
});

void test("R17: el dominio y la aplicacion de la bitacora no importan express ni infraestructura", () => {
    const files = [
        "src/domain/json-state.ts",
        "src/domain/entities/audit-entry.ts",
        "src/domain/repositories/audit-log-repository.ts",
        "src/application/audit-log-sink.ts",
        "src/application/use-cases/audit/list-audit-logs.ts",
    ];
    for (const file of files) {
        assert.doesNotMatch(
            readFileSync(join(root, file), "utf8"),
            /from\s+["'](express|typeorm|pg)["']|infrastructure\//,
            file,
        );
    }
});

void test("R23: el dominio y la aplicacion de eventos no importan express ni infraestructura", () => {
    const files = [
        "src/domain/domain-event-types.ts",
        "src/domain/entities/domain-event.ts",
        "src/domain/repositories/event-repository.ts",
        "src/application/domain-event-bus.ts",
        "src/application/domain-event-recorder.ts",
        "src/application/event-snapshots.ts",
        "src/application/use-cases/events/list-domain-events.ts",
    ];
    for (const file of files) {
        assert.doesNotMatch(
            readFileSync(join(root, file), "utf8"),
            /from\s+["'](express|typeorm|pg)["']|infrastructure\//,
            file,
        );
    }
});

void test("R15: el dominio y la aplicacion de la proyeccion no importan express ni infraestructura", () => {
    const files = [
        "src/domain/household-summary.ts",
        "src/domain/repositories/household-projection-repository.ts",
        "src/application/projections/household-summary-projector.ts",
        "src/application/projections/household-projection-runner.ts",
        "src/application/use-cases/projections/get-household-summary.ts",
    ];
    for (const file of files) {
        assert.doesNotMatch(
            readFileSync(join(root, file), "utf8"),
            /from\s+["'](express|typeorm|pg)["']|infrastructure\/|presentation\//,
            file,
        );
    }
});

void test("R15: la proyeccion solo lee el log por el puerto y no importa casos de uso, recorder ni sinks", () => {
    for (const file of sourceFiles(join(root, "src/application/projections"))) {
        const source = readFileSync(file, "utf8");
        assert.doesNotMatch(source, /domain-event-recorder|audit-log-sink|use-cases\//, file);
        assert.doesNotMatch(source, /\.append\(/, file);
    }
    const port = readFileSync(join(root, "src/domain/repositories/household-projection-repository.ts"), "utf8");
    assert.doesNotMatch(port, /IExpenseRepository|ISettlementRepository/);
});

void test("R16: createApp, memory, Postgres, Persistence y server.ts cablean el repositorio y el runner de la proyeccion", () => {
    const read = (file: string) => readFileSync(join(root, file), "utf8");
    const app = read("src/presentation/app.ts");
    assert.match(app, /householdProjectionRepository: IHouseholdProjectionRepository;/);
    assert.match(app, /projectionRunner\?: HouseholdProjectionRunner;/);
    assert.equal((app.match(/eventBus\.subscribe\(projectionRunner\)/g) ?? []).length, 1);
    assert.match(app, /new GetHouseholdSummary\(/);
    assert.match(read("src/infrastructure/memory/index.ts"), /new InMemoryHouseholdProjectionRepository\(\)/);
    assert.match(
        read("src/infrastructure/postgres/index.ts"),
        /householdProjectionRepository: new PostgresHouseholdProjectionRepository\(context\)/,
    );
    assert.match(
        read("src/infrastructure/persistence.ts"),
        /householdProjectionRepository: IHouseholdProjectionRepository/,
    );
    const server = read("src/server.ts");
    assert.match(server, /householdProjectionRepository: persistence\.householdProjectionRepository/);
    assert.match(server, /unitOfWork: cache\.unitOfWork,\n\s+batchSize: projectionConfig\.batchSize/);
    assert.match(server, /projectionRunner,\n/);
    assert.ok(server.indexOf("projectionRunner.start()") > server.indexOf("app.listen("));
    assert.ok(server.indexOf("loadProjectionConfig(process.env)") < server.indexOf("createPersistence(config)"));
    assert.match(server, /projections: projectionRunner/);
});

const read = (file: string): string => readFileSync(join(root, file), "utf8");

void test("R18: createApp, memory, Postgres, Persistence y server.ts cablean el repositorio, el registrador y los decoradores de seguridad", () => {
    const app = read("src/presentation/app.ts");
    assert.match(app, /securityAuditRepository: ISecurityAuditRepository;/);
    assert.match(app, /securityAuditRecorder\?: SecurityAuditRecorder;/);
    assert.match(app, /securityAuditSubjectKey\?: string \| Uint8Array;/);
    assert.match(app, /new AuditedRegisterUser\(/);
    assert.match(app, /new AuditedLogin\(/);
    assert.match(app, /createErrorHandler\(\{ securityAudit \}\)/);
    assert.match(read("src/infrastructure/memory/index.ts"), /securityAuditRepository: auditLogRepository/);
    assert.match(
        read("src/infrastructure/postgres/index.ts"),
        /securityAuditRepository: new PostgresSecurityAuditRepository\(dataSource\)/,
    );
    assert.match(read("src/infrastructure/persistence.ts"), /securityAuditRepository: ISecurityAuditRepository/);
    const server = read("src/server.ts");
    assert.match(server, /securityAuditRepository: persistence\.securityAuditRepository/);
    assert.match(server, /securityAuditSubjectKey: auditSubjectKey \?\? jwtConfig\.secret\.bytes\(\)/);
});

void test("R18: el dominio y la aplicacion de seguridad no importan express ni infraestructura", () => {
    const files = [
        "src/domain/security-audit-types.ts",
        "src/domain/entities/security-audit-entry.ts",
        "src/domain/repositories/security-audit-repository.ts",
        "src/application/security-subject-fingerprint.ts",
        "src/application/security-audit-limiter.ts",
        "src/application/security-audit-recorder.ts",
        "src/application/audited-login.ts",
        "src/application/audited-register-user.ts",
    ];
    for (const file of files) {
        assert.doesNotMatch(
            readFileSync(join(root, file), "utf8"),
            /from\s+["'](express|typeorm|pg)["']|infrastructure\/|presentation\//,
            file,
        );
    }
});

void test("R8: el recorder de eventos y el sink de auditoria de dominio no conocen la via de seguridad", () => {
    const sources = ["src/application/domain-event-recorder.ts", "src/application/audit-log-sink.ts"];
    for (const file of sources) assert.doesNotMatch(read(file), /security|Security/, file);
});
