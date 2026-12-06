import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";

const root = join(import.meta.dirname, "..");
const readme = readFileSync(join(root, "_old_README.md"), "utf8");
const envExample = readFileSync(join(root, ".env.example"), "utf8");
const configSource = readFileSync(join(root, "src/infrastructure/notifications/notification-config.ts"), "utf8");
const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };

const variables = [...new Set([...configSource.matchAll(/"(NOTIFICATIONS_[A-Z_]+)"/g)].map((match) => match[1]))];

const ROUTES = [
    "GET /notificaciones",
    "GET /notificaciones/unread-count",
    "GET /notificaciones/:id",
    "PATCH /notificaciones/:id/leida",
    "PATCH /notificaciones/leidas",
];

void test("R17: la configuracion declara las siete variables NOTIFICATIONS_ esperadas", () => {
    assert.deepEqual(variables.sort(), [
        "NOTIFICATIONS_CUTOFF_LEAD_DAYS",
        "NOTIFICATIONS_CUTOFF_SCAN_BATCH",
        "NOTIFICATIONS_CUTOFF_SCAN_INTERVAL_MS",
        "NOTIFICATIONS_RECONCILE_BATCH",
        "NOTIFICATIONS_RECONCILE_GRACE_SECONDS",
        "NOTIFICATIONS_RECONCILE_INTERVAL_MS",
        "NOTIFICATIONS_RECONCILE_WINDOW_HOURS",
    ]);
});

void test("R17: el README y .env.example mencionan cada variable de loadNotificationConfig", () => {
    for (const name of variables) {
        assert.ok(readme.includes(name), `README sin ${name}`);
        assert.match(envExample, new RegExp(name), `.env.example sin ${name}`);
    }
});

void test("R17: el README documenta las cinco rutas y el comando de recuperacion", () => {
    for (const route of ROUTES) assert.ok(readme.includes(`\`${route}\``), `README sin ${route}`);
    assert.ok(readme.includes("npm run notifications:reconcile"));
    assert.ok(envExample.includes("npm run notifications:reconcile"));
    assert.equal(
        manifest.scripts["notifications:reconcile"],
        "tsx --env-file=.env src/infrastructure/notifications/cli/reconcile.ts",
    );
    assert.ok(readme.includes("exec worker node dist/infrastructure/notifications/cli/reconcile.js"));
});

void test("R18: el README y .env.example documentan el comando de cortes de tarjeta", () => {
    assert.ok(readme.includes("npm run notifications:cutoffs"));
    assert.ok(envExample.includes("npm run notifications:cutoffs"));
    assert.equal(
        manifest.scripts["notifications:cutoffs"],
        "tsx --env-file=.env src/infrastructure/notifications/cli/cutoffs.ts",
    );
    assert.ok(readme.includes("exec worker node dist/infrastructure/notifications/cli/cutoffs.js"));
    for (const mention of ["CARD_CUTOFF_REMINDER", "GET /api/v1/cuentas/cortes", "uq_notificaciones_corte_usuario"]) {
        assert.ok(readme.includes(mention), mention);
    }
});

void test("R17: el README documenta modelo, destinatarios, flujo, idempotencia, recuperacion, worker y limites", () => {
    for (const mention of [
        "## Notificaciones",
        "SETTLEMENT_CREATED",
        "SETTLEMENT_NOTIFIED",
        "SETTLEMENT_PAYMENT_DECLARED",
        "SETTLEMENT_PAYMENT_REJECTED",
        "SETTLEMENT_VERIFIED",
        "SETTLEMENT_CANCELLED",
        "Destinatarios por actor",
        "SettlementEventPublisher",
        "QueueNotificationObserver",
        "enqueueBestEffort",
        "notif-<historyEntryId>",
        "ON CONFLICT DO NOTHING",
        "Idempotencia y entrega al menos una vez",
        "NotificationReconciler",
        "En lugar de un outbox",
        "Worker con persistencia",
        "PERSISTENCE_DRIVER=postgres",
        "Sin entrega externa",
        "Sin borrado ni retención",
        "Sin backfill",
        "Ventana de recuperación",
        "retry <id>",
        "no-store",
    ]) {
        assert.ok(readme.includes(mention), mention);
    }
    assert.doesNotMatch(readme, /hasta N5c|Notificaciones de las liquidaciones sobre la cola \(E3\.1, N5c\)/);
});

void test("R17: el OpenAPI describe las cinco operaciones y sus esquemas", () => {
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
    for (const schema of ["Notification", "NotificationPage", "UnreadCount", "MarkAllReadResult", "NotificationType"]) {
        assert.ok(Object.hasOwn(document.components.schemas, schema), schema);
    }
});
