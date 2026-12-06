// El diagrama C4 nivel 2 en README.md describe el estado
// implementado (cliente local → Express API → casos de uso → adaptadores
// en memoria) y rotula PostgreSQL como planeado (semana 10), no conectado.
import { AUDIT_SUBJECT_KEY_MIN_LENGTH } from "../src/infrastructure/security/audit-subject-config.js";
import { AuditOutcome, AuditReason, SecurityAuditAction } from "../src/domain/security-audit-types.js";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { DomainAggregate, DomainEventType } from "../src/domain/domain-event-types.js";
import { loadProjectionConfig } from "../src/infrastructure/projections/projection-config.js";
import {
    projectedExpenseSchema,
    projectedSettlementSchema,
    projectionCheckpointSchema,
} from "../src/infrastructure/postgres/schemas/index.js";
import { loadJwtConfig } from "../src/infrastructure/security/jwt-config.js";

const projectionSchemas = [projectedExpenseSchema, projectedSettlementSchema, projectionCheckpointSchema];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readme = readFileSync(path.join(root, "_old_README.md"), "utf8");

void test("README contiene un diagrama Mermaid de contenedores (C4 nivel 2)", () => {
    assert.ok(readme.includes("```mermaid"), "README debe contener un diagrama Mermaid");
});

void test("el diagrama describe el flujo real: cliente local → Express API → casos de uso → memoria", () => {
    const lowered = readme.toLowerCase();
    assert.ok(lowered.includes("express"), "el diagrama menciona Express API");
    assert.ok(lowered.includes("cliente"), "el diagrama menciona el cliente local");
    assert.ok(
        lowered.includes("casos de uso") || lowered.includes("use cases"),
        "el diagrama menciona los casos de uso",
    );
    assert.ok(
        lowered.includes("memoria") || lowered.includes("memory"),
        "el diagrama menciona los adaptadores en memoria",
    );
});

void test("PostgreSQL aparece rotulado como planeado (semana 10), no como dependencia activa", () => {
    const lowered = readme.toLowerCase();
    assert.ok(lowered.includes("postgresql"), "el diagrama menciona PostgreSQL");
    // Debe estar marcado como futuro/planeado, nunca como conectado.
    assert.ok(
        lowered.includes("planeado") || lowered.includes("futuro") || lowered.includes("planned"),
        "PostgreSQL debe rotularse como planeado/futuro",
    );
    assert.ok(
        !lowered.includes("conectado") && !lowered.includes("connected"),
        "no se debe afirmar que PostgreSQL está conectado",
    );
});

void test("README documenta que el CSV de semilla no refleja el CRUD nuevo (límite de la demo)", () => {
    const lowered = readme.toLowerCase();
    assert.ok(lowered.includes("semilla") || lowered.includes("seed"), "README menciona la semilla heredada");
});

void test("el README documenta SEED_DEMO_PASSWORD, PASSWORD_HASH_COST y el rehash", () => {
    for (const term of ["SEED_DEMO_PASSWORD", "PASSWORD_HASH_COST", "rehash", "bcrypt"]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
});

void test(".env.example documenta el costo y no lleva secretos reales", () => {
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    for (const name of ["PASSWORD_HASH_COST"]) {
        assert.ok(example.includes(name), name);
    }
    const knownExamples = new Set(["dev-only-Passw0rd", "postgrespassword", jwtExampleSecret(example)]);
    const secretLike = [...example.matchAll(/^(?!#)\S*(?:PASSWORD|SECRET|KEY)\S*=(.*)$/gim)].map((match) => match[1]);
    for (const value of secretLike) assert.ok(knownExamples.has(value), `valor inesperado: ${value}`);
    const urlPasswords = [...example.matchAll(/^(?!#)\S+=postgres:\/\/[^:\s]+:([^@\s]+)@/gim)].map((match) => match[1]);
    for (const value of urlPasswords) assert.ok(knownExamples.has(value), `credencial inesperada: ${value}`);
});

function jwtExampleSecret(example: string): string {
    return /^JWT_SECRET=(.*)$/m.exec(example)?.[1] ?? "";
}

void test("el README documenta las variables JWT y la rotación", () => {
    for (const term of [
        "JWT_SECRET",
        "JWT_SECRET_PREVIOUS",
        "JWT_EXPIRES_IN",
        "JWT_CLOCK_TOLERANCE_SECONDS",
        "Rotación",
        "openssl rand -base64 48",
        "createProtectedRouter",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
});

void test("el JWT_SECRET de .env.example pasa con NODE_ENV vacío y falla con production", () => {
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    const secret = jwtExampleSecret(example);
    assert.ok(secret.startsWith("dev-only-"));
    assert.ok(Buffer.byteLength(secret) >= 32);
    assert.ok(loadJwtConfig({ JWT_SECRET: secret, NODE_ENV: "" }).secret);
    assert.throws(
        () => loadJwtConfig({ JWT_SECRET: secret, NODE_ENV: "production" }),
        /^ConfigError: JWT_SECRET must not be the development example$/,
    );
});

void test("el README documenta el secreto de desarrollo, el secreto corto y la obligación en producción", () => {
    for (const term of ["secreto de desarrollo", "NODE_ENV=production", "secreto corto", "32 bytes", "WARNING"]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
    assert.match(readme, /NODE_ENV=production[^\n]*32 bytes|32 bytes[^\n]*NODE_ENV=production/);
});

void test(".env.example ya no dice que el servidor no arranca sin JWT_SECRET", () => {
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    assert.ok(!example.includes("el servidor no arranca sin ella"));
    assert.match(example, /secreto de desarrollo público/);
});

void test(".env.example documenta las variables JWT opcionales comentadas con sus rangos", () => {
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    assert.match(example, /^# JWT_SECRET_PREVIOUS=$/m);
    assert.match(example, /^# JWT_EXPIRES_IN=1h$/m);
    assert.match(example, /^# JWT_CLOCK_TOLERANCE_SECONDS=5$/m);
    assert.match(example, /openssl rand -base64 48/);
});

void test("el README describe los tres roles, la matriz y los endpoints de usuarios", () => {
    for (const term of [
        "HOUSEHOLD_ADMIN",
        "MEMBER",
        "READER",
        "Administrador de Hogar",
        "Miembro / Roomie",
        "Lector",
        "/api/v1/usuarios",
        "/api/v1/usuarios/:id/rol",
        "403",
        "users:change-role",
        "UPDATE users SET role = 'HOUSEHOLD_ADMIN'",
        "se lee de la base en cada petición",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
});

void test("el README ya no describe los roles USER y ADMIN ni pospone requireRole", () => {
    assert.ok(!/\(`USER`\)|\(`ADMIN`\)|todo usuario nuevo es `USER`/.test(readme));
    assert.ok(!readme.includes("- `requireRole` y el `403` por rol."));
});

void test("el README documenta la configuración de Redis, la salud de servicios y el patrón Singleton", () => {
    for (const term of [
        "REDIS_URL",
        "REDIS_CONNECT_TIMEOUT_MS",
        "REDIS_COMMAND_TIMEOUT_MS",
        "redis:up",
        "services",
        "Singleton",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
});

void test(".env.example activa REDIS_URL sin credenciales y deja los tiempos comentados", () => {
    const envExample = readFileSync(path.join(root, ".env.example"), "utf8");
    assert.match(envExample, /^REDIS_URL=redis:\/\/localhost:6379$/m);
    assert.match(envExample, /^# REDIS_CONNECT_TIMEOUT_MS=1000$/m);
    assert.match(envExample, /^# REDIS_COMMAND_TIMEOUT_MS=300$/m);
    assert.doesNotMatch(envExample, /redis:\/\/[^\s/]*@/);
});

void test("el README documenta el modelo de datos de los hogares sin mencionar la entidad retirada", () => {
    assert.ok(readme.includes("## Modelo de datos"), "falta la sección Modelo de datos");
    for (const term of [
        "grupos_hogar",
        "miembros_grupo",
        "categorias_gasto",
        "gastos",
        "participaciones_gasto",
        "liquidaciones",
        "ix_gastos_grupo_fecha",
        "ix_liquidaciones_de_para",
        "uq_categorias_gasto_nombre",
        "EXPRESSION_INDEXES",
        "actualizado_en",
        "eliminado_en",
        "softDelete",
        "ON DELETE RESTRICT",
        "CreateExpense",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
    assert.doesNotMatch(readme, /shared-?expense/i);
});

void test("la sección Modelo de datos nombra las siete categorías base", () => {
    const section = readme.slice(readme.indexOf("## Modelo de datos"), readme.indexOf("## Scripts"));
    for (const name of ["Alimentos", "Renta", "Servicios", "Transporte", "Entretenimiento", "Salud", "Otros"]) {
        assert.ok(section.includes(name), name);
    }
    assert.ok(!/conectado|connected/i.test(section));
});

void test("el README documenta los recursos, los roles por hogar, el borrado y la parte implícita del pagador", () => {
    const start = readme.indexOf("## Recursos de negocio");
    assert.ok(start >= 0);
    const section = readme.slice(start, readme.indexOf("\n## Docker", start));
    for (const route of [
        "/grupohogares",
        "/grupohogares/:id/miembros",
        "/categoriagastos",
        "/usuarios",
        "/gastos",
        "/participaciongastos",
        "/liquidacionpagos",
    ]) {
        assert.ok(section.includes(route), route);
    }
    for (const term of [
        "GROUP_ADMIN",
        "READER",
        "204",
        "400",
        "401",
        "403",
        "404",
        "405",
        "409",
        "422",
        "Borrado lógico y físico",
        "parte implícita del pagador",
        "CALCULATED_PENDING",
        "UnitOfWork",
        "http_request",
    ]) {
        assert.ok(section.includes(term), term);
    }
    assert.ok(!/conectado|connected/i.test(section));
});

void test("el README ya no anuncia los hogares ni las rutas de usuarios como pendientes", () => {
    assert.ok(!readme.includes("Pendiente para E1.2"));
    assert.ok(!readme.includes("Hogares y membresías con roles por hogar"));
});

void test("el README documenta la protección contra fuerza bruta y el costo bcrypt 12", () => {
    assert.ok(readme.includes("### Protección contra fuerza bruta"));
    for (const term of [
        "LOGIN_RATE_LIMIT_MAX",
        "LOGIN_RATE_LIMIT_IP_MAX",
        "LOGIN_RATE_LIMIT_WINDOW_SECONDS",
        "Retry-After",
        "too_many_requests",
        "auth:login:",
        "trust proxy",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
    assert.doesNotMatch(readme, /10 a 15|90 ms|suelo de 10/);
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    for (const name of ["LOGIN_RATE_LIMIT_MAX", "LOGIN_RATE_LIMIT_IP_MAX", "LOGIN_RATE_LIMIT_WINDOW_SECONDS"]) {
        assert.ok(example.includes(name), name);
    }
});

void test("el README documenta la búsqueda, el orden, la paginación, el alias y el 400 de los listados", () => {
    assert.ok(readme.includes("### Búsqueda, orden y paginación"));
    for (const term of [
        "grupo",
        "categoria",
        "mes",
        "pendiente",
        "sortBy",
        "order",
        "totalPages",
        "America/Mexico_City",
        'COLLATE "C"',
        "/liquidaciones",
        "CALCULATED_PENDING",
        "PAID_UNDER_REVIEW",
        "VERIFIED_SETTLED",
        "400 invalid_request",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
    assert.match(readme, /`groupId` y `categoryId` ya no existen/);
    assert.match(readme, /`400` también para una query inválida en los seis listados/);
    assert.doesNotMatch(readme, /claves desconocidas dan `422`/);
    const lowered = readme.toLowerCase();
    assert.ok(!lowered.includes("conectado") && !lowered.includes("connected"));
});

void test("el README documenta el rendimiento de consultas: comandos, escenarios, tabla antes y después e informes", () => {
    const start = readme.indexOf("## Rendimiento de consultas");
    assert.ok(start >= 0, "falta la sección");
    const section = readme.slice(start, readme.indexOf("## Pendiente para entregables siguientes"));
    for (const term of [
        "perf:seed",
        "perf:explain",
        "perf:load",
        "perf:index-experiment",
        "PERF_DATABASE_URL",
        "PERF_USER_PASSWORD",
        "PERF_SEED",
        "PERF_LATENCY_BUDGET_MS",
        "EXPLAIN ANALYZE",
        "^[a-z0-9_]+_(perf|test)$",
        "OFFSET",
        "pageWithTotal",
    ]) {
        assert.ok(section.includes(term), `la sección debe mencionar ${term}`);
    }
    for (const scenario of [
        "A sin caché",
        "B caché fría",
        "C caché caliente",
        "D caché caliente con Redis",
        "E Redis",
    ]) {
        assert.ok(section.includes(scenario), `falta el escenario ${scenario}`);
    }
    assert.match(section, /\|\s*Escenario\s*\|\s*Listado\s*\|\s*Antes\s*\|\s*Después\s*\|/);
    assert.match(
        section,
        /\|\s*Consulta \(hogar caliente\)\s*\|\s*Acceso\s*\|\s*Ejecución\s*\|\s*Bloques\s*\|\s*Sort \(filas\)\s*\|/,
    );
    for (const query of ["Q1", "Q6", "Q7"]) assert.ok(section.includes(query), `faltan fragmentos de ${query}`);
    assert.ok(section.includes("ningún candidato se adopta"), "falta la decisión de índices");
});

void test("cada informe de perf/reports que cita el README existe", () => {
    const referenced = new Set(
        [...readme.matchAll(/perf\/reports\/([A-Za-z0-9._-]+\.(?:md|txt))/g)].map((match) => match[1]),
    );
    for (const required of ["before.txt", "after.txt", "before-load.md", "after-load.md", "index-decision.md"]) {
        assert.ok(referenced.has(required), `el README debe citar ${required}`);
    }
    for (const name of referenced) {
        assert.ok(existsSync(path.join(root, "perf", "reports", name)), `perf/reports/${name} no existe`);
    }
});

void test(".env.example documenta las variables de rendimiento comentadas y sin secretos", () => {
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    for (const name of ["PERF_DATABASE_URL", "PERF_USER_PASSWORD", "PERF_SEED", "PERF_LATENCY_BUDGET_MS"]) {
        assert.match(example, new RegExp(`^# ${name}=`, "m"), name);
    }
    assert.doesNotMatch(example, /^PERF_/m);
});

void test("los informes versionados no contienen rutas absolutas ni nombres de usuario", () => {
    const reports = path.join(root, "perf", "reports");
    const files = readdirSync(reports, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
    assert.ok(files.length > 0);
    for (const entry of files) {
        const text = readFileSync(path.join(entry.parentPath, entry.name), "utf8");
        assert.doesNotMatch(text, /\/home\/|\/var\/home|\/Users\/|C:\\\\/, entry.name);
    }
});

void test("R17: el README describe la maquina de estados de las liquidaciones, sus rutas, el historial y los limites", () => {
    for (const term of [
        "Máquina de estados de las liquidaciones",
        "calculada_pendiente",
        "notificada",
        "pagada_en_revision",
        "verificada_liquidada",
        "anulada",
        "/:id/historial",
        "/:id/estado",
        "liquidacion_historial",
        "`estado`",
        "Límites conocidos",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
});

void test("R17: el README ya no remite la maquina de estados a E3.1 ni dice que no existe", () => {
    assert.ok(!readme.includes("la confirmación del acreedor y la máquina de estados llegan en E3.1"));
    assert.ok(!readme.includes("Las transiciones entre estados no existen todavía"));
});

void test("R9: el README documenta el directorio de trabajo, las suites estrictas, k6 y el catálogo público", () => {
    for (const term of [
        "Pruebas estrictas y carga",
        "`sgfpc/` como directorio actual",
        "node scripts/official/test_strict_s1.js",
        "node scripts/official/test_strict_s2.js",
        "k6 run scripts/k6_load_test.js",
        "K6_EMAIL",
        "K6_PASSWORD",
        "TARGET_URL",
        "GET /api/v1/items",
        "solo lectura",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
});

void test("R25: el README documenta el catalogo de eventos y su tabla coincide con el catalogo del codigo", () => {
    const section = /## Eventos de dominio([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    assert.ok(section.length > 0, "falta la seccion «Eventos de dominio»");
    const catalog = /### Catálogo([\s\S]*?)\n### /.exec(section)?.[1] ?? "";
    const documented = [...catalog.matchAll(/^\| `([a-z_]+\.[a-z_]+)`/gm)].map((match) => match[1]);
    assert.deepEqual(documented, Object.values(DomainEventType));
    for (const aggregate of Object.values(DomainAggregate)) {
        assert.ok(section.includes(`\`${aggregate}\``), `README sin el agregado ${aggregate}`);
    }
});

void test("R25: el README documenta contrato de entrega, endpoint, visibilidad, retencion y limites", () => {
    const section = /## Eventos de dominio([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    for (const mention of [
        "### Contrato de entrega",
        "### Consulta",
        "### Visibilidad por hogar",
        "### Retención",
        "### Límites",
        "outbox",
        "Hook en transacción",
        "afterCommit",
        "DomainEventBus",
        "readAfter",
        "al-menos-una-vez",
        "trigger",
        "GET /api/v1/eventos",
        "curl",
        "tipo",
        "agregadoId",
        "grupo",
        "from",
        "sortBy",
        "Allow: GET, HEAD",
        "No hay purga",
        "IP del socket",
        "trust proxy",
        "usuario del token",
        "SettlementEventPublisher",
        "user.role_changed",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
});

void test("R25: /eventos ya no figura como ruta pendiente en el mapa de rutas", () => {
    assert.match(readme, /\| `\/eventos`\s+\| eventos de dominio/);
    assert.doesNotMatch(readme, /`\/audit-logs`, `\/eventos`/);
});

void test("R19: el README documenta la bitacora de auditoria: relacion, campos, guardia, atomicidad, endpoint, inmutabilidad y limites", () => {
    const section = /## Bitácora de auditoría([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    assert.ok(section.length > 0, "falta la seccion «Bitácora de auditoría»");
    for (const mention of [
        "### Relación con los eventos",
        "### Campos de la entrada",
        "### Lista blanca y guardia de claves sensibles",
        "### Atomicidad",
        "### Consulta",
        "### Inmutabilidad",
        "### Retención",
        "### Límites",
        "AuditLogSink",
        "en primer lugar",
        "event-snapshots.ts",
        "password",
        "authorization",
        "misma transacción",
        "GET /api/v1/audit-logs",
        "audit:read",
        "Administrador de Hogar",
        "`403`",
        "`actor`",
        "`entidad`",
        "`entidadId`",
        "`accion`",
        "Allow: GET, HEAD",
        "curl",
        "ADMIN_TOKEN",
        "sí** ve la IP",
        "IAuditLogRepository",
        "Object.freeze",
        "audit_logs es append-only",
        "restrict_violation",
        "No hay purga",
        "crece sin límite",
        "IP del socket",
        "trust proxy",
        "usuario del token",
        "TRUNCATE",
        "superusuario",
        "cadena de hashes",
        "todos los hogares",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
});

void test("R19: /audit-logs ya no figura como ruta pendiente y el almacen de auditoria ya no llega en E3.2", () => {
    assert.match(readme, /\| `\/audit-logs`\s+\| bitácora de auditoría/);
    assert.doesNotMatch(readme, /`\/reportes`, `\/notificaciones`, `\/audit-logs`/);
    assert.doesNotMatch(readme, /almacén de auditoría persistente llega en E3\.2/);
    assert.doesNotMatch(readme, /la bitácora de auditoría con IP \(`\/audit-logs`\)/);
    assert.match(readme, /\| `audit:read`\s+\|\s+\|\s+\|\s+sí\s+\|/);
});

void test("R15/R19: el README ya no dice que las rutas heredadas guardan ipAddress null", () => {
    const events = /## Eventos de dominio([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    assert.doesNotMatch(events, /`ipAddress` `null`/);
});

void test("R18: el README documenta la proyeccion CQRS: patron, modelo, flujo, idempotencia, contrato eventual, endpoint, reconstruccion, variables y limites", () => {
    const section = /## Proyección CQRS \(resumen del hogar\)([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    assert.ok(section.length > 0, "falta la seccion «Proyección CQRS (resumen del hogar)»");
    for (const mention of [
        "### Modelo de lectura y por qué no incluye saldos",
        "### Flujo",
        "### Idempotencia",
        "### Consistencia eventual: qué garantiza y qué no",
        "### Consulta",
        "### Reconstrucción",
        "### Configuración",
        "### Límites conocidos",
        "modelo de escritura",
        "modelo proyectado",
        "proy_gastos",
        "proy_liquidaciones",
        "proyecciones_checkpoint",
        "saldos netos por miembro",
        "participation.*",
        "GET /grupos/:id/balances",
        "HouseholdProjectionRunner",
        "solo despierta",
        "readAfter",
        "7_300_301",
        "ultima_seq",
        "eventualmente consistente",
        "**Garantiza:**",
        "**No garantiza:**",
        "lectura de lo escrito",
        'consistency: { mode: "eventual", stale }',
        "GET /api/v1/grupos/:id/resumen",
        "Allow: GET, HEAD",
        "`from`, `to`",
        "no se filtran por fecha",
        "curl",
        "npm run projections:rebuild",
        "TRUNCATE ... RESTART IDENTITY",
        "proyecciones_checkpoint",
        "PROJECTION_CATCHUP_INTERVAL_MS",
        "PROJECTION_BATCH_SIZE",
        "Sin relleno histórico",
        "evento corrupto detiene la proyección",
        "`stale` conservador",
        "una transacción",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
});

void test("R18: las variables, el comando y las tablas del README coinciden con el codigo", () => {
    const manifest = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
        scripts: Record<string, string>;
    };
    const script = manifest.scripts["projections:rebuild"];
    assert.match(script, /src\/infrastructure\/projections\/cli\/rebuild\.ts$/);
    assert.ok(existsSync(path.join(root, "src/infrastructure/projections/cli/rebuild.ts")));
    const defaults = loadProjectionConfig({});
    assert.match(
        readme,
        new RegExp(`\\| \`PROJECTION_CATCHUP_INTERVAL_MS\`\\s+\\| \`${String(defaults.catchUpIntervalMs)}\``),
    );
    assert.match(readme, new RegExp(`\\| \`PROJECTION_BATCH_SIZE\`\\s+\\| \`${String(defaults.batchSize)}\``));
    const tables = projectionSchemas.map((schema) => schema.options.tableName);
    for (const table of tables) assert.ok(readme.includes(`\`${String(table)}\``), String(table));
    assert.deepEqual(tables, ["proy_gastos", "proy_liquidaciones", "proyecciones_checkpoint"]);
});

void test("R18: /grupos/:id/resumen figura en el mapa de recursos y ya no como pendiente", () => {
    assert.match(readme, /\| Resumen\s+\| `GET \/grupos\/:id\/resumen`/);
    assert.doesNotMatch(readme, /## Pendiente para entregables siguientes/);
    assert.doesNotMatch(readme, /alimentará la proyección de lectura de la sub-feature siguiente/);
});

void test("R20: el README documenta los intentos de seguridad: acciones, huella, escritura fuera de la transaccion, fallo de la traza, rafagas, filtro y limites", () => {
    const section = /## Bitácora de auditoría([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    const attempts = /### Intentos de seguridad([\s\S]*?)\n### /.exec(section)?.[1] ?? "";
    assert.ok(attempts.length > 0, "falta la seccion «Intentos de seguridad»");
    for (const action of Object.values(SecurityAuditAction)) {
        assert.ok(attempts.includes(`\`${action}\``), `README sin la accion ${action}`);
    }
    for (const outcome of Object.values(AuditOutcome)) {
        assert.ok(section.includes(`\`${outcome}\``), `README sin el resultado ${outcome}`);
    }
    for (const reason of Object.values(AuditReason)) {
        assert.ok(attempts.includes(`\`${reason}\``), `README sin el motivo ${reason}`);
    }
    for (const mention of [
        "HMAC-SHA256",
        "AUDIT_SUBJECT_KEY",
        "16 caracteres",
        "pseudónimo",
        "no ve la distinción",
        "fuera de la transacción",
        "security_audit_write_failed",
        "mejor esfuerzo",
        "5 por clave",
        "30 por IP",
        "300 globales",
        "security.audit_suppressed",
        "por proceso",
        "plantilla",
        "resultado=failure",
        "No** ve ni se guarda",
        "`401` de rutas protegidas",
        "`TRUNCATE`",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
});

void test("R20: AUDIT_SUBJECT_KEY esta en la tabla de configuracion, en .env.example y el minimo coincide con el codigo", () => {
    assert.match(readme, /\| `AUDIT_SUBJECT_KEY`\s+\|/);
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    assert.match(example, /^# AUDIT_SUBJECT_KEY=$/m);
    assert.ok(readme.includes(`${String(AUDIT_SUBJECT_KEY_MIN_LENGTH)} caracteres`));
    const source = readFileSync(path.join(root, "src/infrastructure/security/audit-subject-config.ts"), "utf8");
    assert.match(source, /env\.AUDIT_SUBJECT_KEY/);
});

void test("R20: el README no dice que los 403 o el login queden fuera de la bitacora y el filtro resultado esta documentado", () => {
    assert.doesNotMatch(readme, /el inicio de sesión y las lecturas no se auditan/);
    assert.match(readme, /cada `403` deja una entrada `access\.denied` en la bitácora/);
    assert.match(readme, /\| `resultado`\s+\| `success`, `failure`, `denied`, `throttled` o `suppressed`/);
});

void test("R14: el README documenta los reportes: rutas, filtros, cifras, privacidad, pool, cache, errores, indices y limites", () => {
    const section = /## Reportes([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    assert.ok(section.length > 0, "falta la seccion «Reportes»");
    for (const mention of [
        "### Filtros",
        "### Qué significa cada cifra",
        "### Privacidad",
        "### Agregación en el pool",
        "### Caché e invalidación",
        "### Errores",
        "### Índices",
        "### Límites conocidos",
        "GET /reportes/balance",
        "GET /reportes/distribucion-gastos",
        "GET /reportes/gasto-vs-presupuesto",
        "America/Mexico_City",
        "366 días",
        "`mes`",
        "`from` + `to`",
        "`asOf`",
        "netWorthInCents = assetsInCents - creditUsedInCents",
        "installmentDebtInCents",
        "owedInCents",
        "periodo propio del presupuesto",
        "`unbudgeted`",
        "únicamente las cuentas y movimientos del solicitante",
        "IReportDataRepository",
        "computePool.run",
        "100000",
        "rep:<hogar>",
        "CACHE_TTL_LIST_SECONDS",
        "X-Cache: HIT",
        "no contiene datos personales",
        "503 service_unavailable",
        "Retry-After: 1",
        "504 gateway_timeout",
        "COMPUTE_TASK_TIMEOUT_MS",
        "ix_gastos_reporte",
        "ix_movements_reporte",
        "1793787300000-add-report-indexes",
        "curl",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
});

void test("R13: el README documenta la analitica: ruta, ventana, cifras, privacidad, cache y el retiro de generate-monthly-report", () => {
    const section = /## Reportes([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    for (const mention of [
        "GET /reportes/analitica",
        "reportes/analitica?grupo=$GROUP_ID",
        "últimos 6 meses calendario",
        "averageExpenseInCents",
        "changePercent",
        "monthsCounted",
        "medianMonthlyInCents",
        "p90InCents",
        "ordenados[ceil(p/100 * n) - 1]",
        "linear-regression",
        "TREND_FLAT_THRESHOLD_PERCENT = 5",
        "insufficient_data",
        "paidByMonthInCents",
        "balanceInCents = paid - owed",
        "totalTransferInCents",
        "independiente de la ventana",
        "idénticos a `GET /grupos/:id/deudas`",
        "sin bloque `personal`",
        "conserva `complete: false` hasta que expire el TTL",
        "alineado con la definición de pagado y debido",
        "`reports.household-analytics`",
        "`reports.simplified-debts`",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
    assert.ok(!section.includes("Sin serie mensual, tendencias"));
});

void test("R14: los reportes figuran en el mapa de recursos y las secciones previas ya no los dan por pendientes", () => {
    assert.match(readme, /\| Reportes\s+\| `GET \/reportes\/balance`/);
    assert.ok(!readme.includes("reportes, E4.1"));
    assert.ok(!readme.includes("solo diagnóstico"));
    assert.ok(readme.includes("`reports.budget-vs-actual`"));
});

void test("R14: las tareas, los indices y el tope de filas que cita el README coinciden con el codigo", async () => {
    const { createComputeTasks } = await import("../src/application/compute/index.js");
    const { MAX_REPORT_FACTS, MAX_REPORT_RANGE_DAYS } = await import("../src/application/report-period.js");
    const { EXPRESSION_INDEXES } = await import("../src/infrastructure/postgres/expression-indexes.js");
    for (const name of Object.keys(createComputeTasks({ threadId: 0 })).filter((task) => task.startsWith("reports."))) {
        assert.ok(readme.includes(`\`${name}\``), name);
    }
    assert.equal(MAX_REPORT_FACTS, 100_000);
    assert.equal(MAX_REPORT_RANGE_DAYS, 366);
    for (const index of EXPRESSION_INDEXES.filter((entry) => entry.kind === "partial")) {
        assert.ok(readme.includes(index.name), index.name);
    }
});

void test("R15: el README documenta la exportación a Excel y PDF y las variables del pool que la afectan", async () => {
    const section = /## Reportes([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    const exportation = /### Exportación a Excel y PDF([\s\S]*?)\n### /.exec(section)?.[1] ?? "";
    assert.ok(exportation.length > 0, "falta la subsección «Exportación a Excel y PDF»");
    const { MAX_EXPORT_BYTES, MAX_EXPORT_ROWS } = await import("../src/application/report-period.js");
    assert.equal(MAX_EXPORT_ROWS, 5000);
    assert.equal(MAX_EXPORT_BYTES, 5 * 1024 * 1024);
    for (const mention of [
        "GET /reportes/exportar/excel",
        "GET /reportes/exportar/pdf",
        "curl -s -H",
        "-o reporte.xlsx",
        "-o reporte.pdf",
        "los últimos 6 meses calendario",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/pdf",
        "reporte-ejecutivo-AAAAMMDD-AAAAMMDD.xlsx",
        "`405` con `Allow: GET`",
        "`Resumen`",
        "`Balance`",
        "`Distribución`",
        "`Presupuesto`",
        "`Analítica`",
        "`Deudas`",
        "Página n de m",
        "`$1,234.56`",
        "America/Mexico_City",
        "executeHousehold",
        "Ex miembro",
        "nunca el correo",
        "Latin-1",
        "nunca fórmulas",
        "`MAX_EXPORT_ROWS` = 5000",
        "`MAX_EXPORT_BYTES` = 5 MiB",
        "`MAX_REPORT_FACTS`",
        "`422 unprocessable_entity`",
        "Sin caché del binario",
        "`reports.export-xlsx`",
        "`reports.export-pdf`",
        "`COMPUTE_DRIVER`",
        "`COMPUTE_MIN_WORKERS`",
        "`COMPUTE_MAX_WORKERS`",
        "`COMPUTE_QUEUE_MAX`",
        "`COMPUTE_TASK_TIMEOUT_MS`",
        "`COMPUTE_SHUTDOWN_TIMEOUT_MS`",
        "--deliverable=e4.1",
        "`exportar/excel`",
        "`exportar/pdf`",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
    assert.ok(!readme.includes("Sin exportación a Excel o PDF"));
    assert.ok(!readme.includes("Cuatro lecturas protegidas"));
    assert.ok(readme.includes("`reports.export-xlsx`") && readme.includes("`reports.export-pdf`"));
    assert.match(readme, /\| Reportes\s+\|[^\n]*GET \/reportes\/exportar\/excel[^\n]*GET \/reportes\/exportar\/pdf/);
});

void test("N8: el README documenta el CSV, el contrato de /health y la verificación final", () => {
    const section = /## Reportes([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    const csv = /### Exportación a CSV([\s\S]*?)\n### /.exec(section)?.[1] ?? "";
    assert.ok(csv.length > 0, "falta la subsección «Exportación a CSV»");
    for (const mention of [
        "GET /reportes/exportar/csv",
        "GET /reports/export-csv",
        "Alias = misma operación",
        "-o reporte.csv",
        "text/csv; charset=utf-8",
        "marca BOM",
        "EF BB BF",
        "RFC 4180",
        "sin símbolo ni separador de miles",
        "`-1234.56`",
        "apóstrofo",
        "CSV Injection",
        "`MAX_EXPORT_ROWS` = 5000",
        "`MAX_EXPORT_BYTES` = 5 MiB",
        "`422 unprocessable_entity`",
        "Sin caché ni streaming",
        "`reports.export-csv`",
        "`Resumen`",
        "`Deudas`",
        "`Sin datos en el periodo`",
    ]) {
        assert.ok(csv.includes(mention), `README sin «${mention}»`);
    }
    assert.match(readme, /\| Reportes\s+\|[^\n]*GET \/reportes\/exportar\/csv[^\n]*GET \/reports\/export-csv/);

    for (const mention of [
        "`services.database` es el estado del sondeo",
        "con la base en memoria es `disabled`",
        '`status: "degraded"` con `200` indica que el proceso atiende pero la base no responde',
    ]) {
        assert.ok(readme.includes(mention), `README sin «${mention}»`);
    }

    const final = /## Verificación final([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    for (const mention of [
        "npm run verify:final",
        "scripts/verify-final.sh",
        "npm run db:up && npm run redis:up",
        "RUN_INTEGRATION=1 REQUIRE_SERVICES=1 ./init.sh",
        "npm run format:check",
        "npm run test:coverage",
        "--deliverable=e4.2",
        "--deliverable=all",
        "docker compose config -q",
        "[`CHANGELOG.md`](CHANGELOG.md)",
    ]) {
        assert.ok(final.includes(mention), `README sin «${mention}» en «Verificación final»`);
    }
});

void test("el README documenta el control de acceso a objetos, el riesgo aceptado y la lista de rutas heredadas", () => {
    assert.match(readme, /### Control de acceso a objetos \(BOLA\/IDOR\)/);
    assert.match(readme, /responden exactamente igual/);
    assert.match(readme, /Riesgo aceptado: `POST \/grupohogares\/:id\/miembros`/);
    assert.match(readme, /LEGACY_PUBLIC_ROUTES/);
    assert.doesNotMatch(readme, /LEGACY_PENDING_N4/);
    assert.match(readme, /tests\/integration\/bola-matrix\.itest\.ts/);
    assert.match(readme, /una fila en `tests\/support\/bola-matrix\.ts`/);
});

void test("el README documenta la concurrencia: mecanismo por caso, orden de bloqueo, memoria, 409 y limites", () => {
    assert.match(readme, /### Concurrencia y condiciones de carrera/);
    assert.match(readme, /SELECT \.\.\. FOR UPDATE/);
    assert.match(readme, /\*\*Orden de bloqueo \(contrato\):\*\*/);
    assert.match(readme, /`IAccountRepository\.findForUpdate`/);
    assert.match(readme, /No hay cabecera `Idempotency-Key`/);
    assert.match(readme, /casos de uso de dominio sin ruta/);
    assert.match(readme, /lectura fuera de transacción puede ver una escritura a medias/);
    assert.match(readme, /tests\/integration\/race-locking\.itest\.ts/);
    assert.match(readme, /tests\/support\/race-scenarios\.ts/);
    assert.doesNotMatch(readme, /carrera residual/);
});

void test("el README documenta el endurecimiento HTTP, el límite de cuerpo y los límites del freno de login", () => {
    const start = readme.indexOf("### Endurecimiento HTTP y freno de login");
    assert.ok(start >= 0);
    const section = readme.slice(start, readme.indexOf("### Tokens de acceso (JWT)", start));
    for (const term of [
        "HTTP_BODY_LIMIT_BYTES",
        "102 400",
        "payload_too_large",
        "X-Frame-Options: DENY",
        "frame-ancestors 'none'",
        "X-Powered-By",
        "nosniff",
        "gzip",
        "chunked",
        "LOGIN_RATE_LIMIT_MAX",
        "LOGIN_RATE_LIMIT_WINDOW_SECONDS",
        "Retry-After",
        "trust proxy",
        "|| true",
    ]) {
        assert.ok(section.includes(term), `la subsección debe mencionar ${term}`);
    }
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    assert.match(example, /^# HTTP_BODY_LIMIT_BYTES=102400$/m);
});

void test("el README documenta cuentas personales, folio, alias /expenses y el retiro de las rutas heredadas", () => {
    assert.match(readme, /### Cuentas, movimientos y compras a meses/);
    assert.match(readme, /pertenecen al \*\*usuario del token\*\*/);
    assert.match(readme, /`RESOURCE_WRITE_OWN`/);
    assert.match(readme, /### Gastos: folio y alias `\/expenses`/);
    assert.match(readme, /`GAS-000001`/);
    assert.match(readme, /consecutivo por hogar y sin huecos/);
    assert.match(readme, /`\/expenses\/split` equivale a `\/gastos\/repartir`/);
    assert.match(readme, /no hay `Idempotency-Key`/);
    assert.match(readme, /responden `404`\); solo se conservan `GET \/api\/health` y `GET \/api\/movements\/export`/);
    assert.match(readme, /tests\/legacy-routes-retired\.test\.ts/);
    assert.doesNotMatch(readme, /`(GET|POST|PUT|DELETE)[ |,A-Z]*\/api\/accounts/);
});

function loggingSection(): string {
    const start = readme.indexOf("### Registro estructurado (JSON)");
    assert.notEqual(start, -1, "falta la sección de registro estructurado");
    const end = readme.indexOf("\n## ", start);
    return readme.slice(start, end === -1 ? undefined : end);
}

void test("el README documenta el registro estructurado en lugar del antiguo registro de peticiones", () => {
    assert.ok(!readme.includes("### Registro de peticiones"));
    const section = loggingSection();
    for (const text of [
        "LOG_LEVEL",
        "X-Request-Id",
        "requestId",
        "[REDACTED]",
        "^[A-Za-z0-9._-]{8,64}$",
        "debug",
        "silent",
        "lista cerrada",
    ]) {
        assert.ok(section.includes(text), text);
    }
    assert.match(readme, /\| `LOG_LEVEL`\s+\| `info`/);
});

void test("el catálogo de eventos del README coincide con LOG_EVENTS", async () => {
    const { LOG_EVENTS } = await import("../src/application/logging/logger.js");
    const catalog = [...loggingSection().matchAll(/^\| `([a-z]+(?:_[a-z]+)+)`\s+\|/gm)].map((match) => match[1]);
    assert.deepEqual([...catalog].sort(), [...LOG_EVENTS].sort());
});

void test("el README enumera las líneas de texto que no se migraron al logger JSON", () => {
    const section = loggingSection();
    for (const module of ["cluster", "queue-healthcheck", "CLI", "Event Loop", "sink por omisión"]) {
        assert.ok(section.toLowerCase().includes(module.toLowerCase()), module);
    }
});

void test("el README documenta el pico de k6, METRICS_TOKEN y las metricas de rendimiento", () => {
    assert.ok(readme.includes("### Pruebas de pico (k6) y métricas de rendimiento"));
    for (const term of [
        "K6_SCENARIO",
        "K6_METRICS_TOKEN",
        "K6_EXPECT_REDIS",
        "TARGET_URL",
        "METRICS_TOKEN",
        "/api/v1/metricas/rendimiento",
        "Cache Hit Ratio",
        "por proceso",
        "UV_THREADPOOL_SIZE",
    ]) {
        assert.ok(readme.includes(term), `README debe mencionar ${term}`);
    }
    const example = readFileSync(path.join(root, ".env.example"), "utf8");
    assert.match(example, /^# METRICS_TOKEN=$/m);
});

void test("R18: el README documenta el reporte mensual: ruta, parametros, mes y zona, que entra, deuda actual, byPerson y 422", () => {
    const section = /## Reportes([\s\S]*?)\n## /.exec(readme)?.[1] ?? "";
    for (const mention of [
        "GET /reportes/mensual",
        "reportes/mensual?mes=2026-11&grupo=$GROUP_ID",
        "solo `mes`",
        "`America/Mexico_City`",
        "`[from, to)`",
        "23:59:59,500",
        "no depende de la zona del proceso",
        "Las transferencias no suman a ingresos ni a gastos",
        "Un `INCOME` sobre una tarjeta cuenta como ingreso",
        "`cardPayments`",
        "no son ingreso ni gasto",
        "al momento de la consulta",
        "no al cierre del mes consultado",
        "solo existe con `grupo`",
        "sin `grupo` es `[]`",
        "tope de 100000 filas",
        "`ix_movements_account_date`",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
    assert.match(readme, /\| Reportes\s+\|[^\n]*GET \/reportes\/mensual/);
    assert.ok(!readme.includes("Reports:** GenerateMonthlyReport"));
});

void test("README documenta el listado paginado de movimientos y la ruptura de forma", () => {
    const section = /### Listado de movimientos\n([\s\S]*?)\n### /.exec(readme)?.[1] ?? "";
    assert.ok(section.length > 0, "falta la sección «Listado de movimientos»");
    for (const mention of [
        "`{ data, page, limit, total, totalPages }`",
        "**Ruptura intencional:**",
        "`id`, `date`, `amountInCents` y `createdAt`",
        "defecto `date`",
        "defecto `desc`",
        "`type`",
        "`category`",
        "`[from, to)`",
        "`400 invalid_request`",
        "mismo `404 not_found`",
        "`Allow: GET, HEAD, POST`",
        "`ix_movements_account_date`",
    ]) {
        assert.ok(section.includes(mention), `README sin «${mention}»`);
    }
    assert.match(readme, /\| Movimientos\s+\|[^\n]*GET, POST \/accounts\/:accountId\/movements/);
});
