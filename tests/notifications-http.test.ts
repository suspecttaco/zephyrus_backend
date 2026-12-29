import { remindUser, reminderDeps } from "./support/payment-reminders.js";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { Notification } from "../src/domain/entities/notification.js";
import { NotificationType, SettlementStatus, UserRole } from "../src/domain/enums.js";
import { errorCode, rows } from "./support/entities-support.js";
import type { Actor, Reply } from "./support/entities-support.js";
import { withNotifications, type NotificationsApp } from "./support/notifications-support.js";
import { settlementWorld } from "./support/settlement-http.js";

const BASE = "/api/v1/notificaciones";
const { NOTIFIED, PAID_UNDER_REVIEW } = SettlementStatus;

async function world(app: NotificationsApp) {
    const house = await settlementWorld(app);
    const list = (who: Actor | undefined, query = "") => app.call("GET", `${BASE}${query}`, who);
    const unread = async (who: Actor): Promise<number> => {
        const reply = await app.call("GET", `${BASE}/no-leidas`, who);
        assert.equal(reply.status, 200);
        return reply.body.unreadCount as number;
    };
    // La crea ana (administradora), de modo que el aviso de creacion llega a beto y a carla.
    const settlement = async (status: SettlementStatus = SettlementStatus.CALCULATED_PENDING): Promise<string> => {
        const id = await house.create();
        await app.settle();
        if (status === SettlementStatus.CALCULATED_PENDING) return id;
        await house.patch(house.carla, id, NOTIFIED);
        await app.settle();
        if (status === NOTIFIED) return id;
        await house.patch(house.beto, id, PAID_UNDER_REVIEW);
        await app.settle();
        return id;
    };
    return { ...house, list, unread, settlement };
}

const types = (reply: Reply): unknown[] => rows(reply.body).map((item) => item.type);

void test("R10: cada usuario ve solo lo suyo y ni el administrador global ve lo ajeno", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement();
        for (const who of [w.beto, w.carla]) {
            const reply = await w.list(who);
            assert.equal(reply.status, 200);
            assert.deepEqual(types(reply), [NotificationType.SETTLEMENT_CREATED]);
            assert.equal(reply.body.total, 1);
        }
        for (const who of [w.ana, w.dani, w.lector, w.ajeno, w.adminGlobal, w.lectorGlobal]) {
            const reply = await w.list(who);
            assert.equal(reply.status, 200);
            assert.deepEqual(reply.body, { data: [], page: 1, limit: 20, total: 0, totalPages: 0 });
        }
    });
});

void test("R10: orden de la mas nueva a la mas vieja, paginacion y total", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement(PAID_UNDER_REVIEW);
        await w.settlement(NOTIFIED);
        assert.deepEqual(types(await w.list(w.beto)), [
            NotificationType.SETTLEMENT_NOTIFIED,
            NotificationType.SETTLEMENT_CREATED,
            NotificationType.SETTLEMENT_NOTIFIED,
            NotificationType.SETTLEMENT_CREATED,
        ]);
        assert.deepEqual(types(await w.list(w.carla)), [
            NotificationType.SETTLEMENT_CREATED,
            NotificationType.SETTLEMENT_PAYMENT_DECLARED,
            NotificationType.SETTLEMENT_CREATED,
        ]);
        const first = await w.list(w.beto, "?limit=3&page=1");
        const second = await w.list(w.beto, "?limit=3&page=2");
        assert.deepEqual([first.body.page, first.body.limit, first.body.total, first.body.totalPages], [1, 3, 4, 2]);
        assert.equal(rows(first.body).length, 3);
        assert.equal(rows(second.body).length, 1);
        const all = [...rows(first.body), ...rows(second.body)].map((item) => item.id);
        assert.equal(new Set(all).size, 4);
        assert.deepEqual(
            all,
            rows((await w.list(w.beto)).body).map((item) => item.id),
        );
        assert.deepEqual(rows((await w.list(w.beto, "?page=3&limit=3")).body), []);
    });
});

void test("R10: los filtros leida y tipo se combinan con la paginacion", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement(NOTIFIED);
        const [newest] = rows((await w.list(w.beto)).body);
        assert.equal((await app.call("PATCH", `${BASE}/${String(newest.id)}/leida`, w.beto)).status, 200);
        assert.deepEqual(types(await w.list(w.beto, "?leida=true")), [NotificationType.SETTLEMENT_NOTIFIED]);
        assert.deepEqual(types(await w.list(w.beto, "?leida=false")), [NotificationType.SETTLEMENT_CREATED]);
        assert.deepEqual(types(await w.list(w.beto, "?tipo=SETTLEMENT_CREATED")), [
            NotificationType.SETTLEMENT_CREATED,
        ]);
        assert.deepEqual(types(await w.list(w.beto, "?tipo=SETTLEMENT_CREATED&leida=true")), []);
        const none = await w.list(w.beto, "?tipo=SETTLEMENT_CANCELLED");
        assert.deepEqual([none.status, none.body.total], [200, 0]);
    });
});

void test("R10: parametros desconocidos o invalidos dan 400 con details y no existe forma de pedir las de otro", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement();
        const other = w.carla.user.id;
        for (const query of [
            `?userId=${other}`,
            `?usuario=${other}`,
            `?usuarioId=${other}`,
            "?leida=maybe",
            "?leida=",
            "?tipo=NOPE",
            "?page=0",
            "?page=abc",
            "?limit=0",
            "?limit=101",
            "?page=1&page=2",
            "?sortBy=createdAt",
        ]) {
            const reply = await w.list(w.beto, query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
            assert.ok(Array.isArray((reply.body.error as { details?: unknown }).details), query);
        }
        const forged = await w.list(w.beto, `?userId=${other}`);
        assert.ok(!JSON.stringify(forged.body).includes("SETTLEMENT_"));
    });
});

void test("R10: un usuario sin notificaciones recibe 200 con lista vacia, no 404", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        const reply = await w.list(w.ajeno);
        assert.deepEqual([reply.status, reply.body.total, rows(reply.body)], [200, 0, []]);
    });
});

void test("R10: no-store y el DTO no filtra userId ni historyEntryId", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        const id = await w.settlement();
        const reply = await w.list(w.beto);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        const [item] = rows(reply.body);
        assert.deepEqual(Object.keys(item).sort(), [
            "accountId",
            "actorUserId",
            "amountInCents",
            "createdAt",
            "cutOffDate",
            "dueDate",
            "groupId",
            "householdDebtId",
            "id",
            "message",
            "personalDebtId",
            "read",
            "readAt",
            "recurringPaymentId",
            "settlementId",
            "type",
        ]);
        assert.equal(item.settlementId, id);
        assert.deepEqual([item.accountId, item.cutOffDate, item.householdDebtId], [null, null, null]);
        assert.equal(item.groupId, w.group.id);
        assert.equal(item.actorUserId, w.ana.user.id);
        assert.equal(item.amountInCents, 40);
        assert.equal(item.message, "Se creó una liquidación por $0.40.");
        assert.equal(item.read, false);
        assert.equal(item.readAt, null);
        assert.ok(!JSON.stringify(reply.body).includes(w.beto.user.id));
        const one = await app.call("GET", `${BASE}/${String(item.id)}`, w.beto);
        assert.equal(one.headers.get("cache-control"), "no-store");
    });
});

void test("R11: unread-count es por usuario, coherente con leida=false y baja al marcar", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement(NOTIFIED);
        assert.equal(await w.unread(w.beto), 2);
        assert.equal(await w.unread(w.carla), 1);
        assert.equal(await w.unread(w.ajeno), 0);
        assert.equal((await w.list(w.beto, "?leida=false")).body.total, await w.unread(w.beto));
        const [first] = rows((await w.list(w.beto)).body);
        await app.call("PATCH", `${BASE}/${String(first.id)}/leida`, w.beto);
        assert.equal(await w.unread(w.beto), 1);
        assert.equal(await w.unread(w.carla), 1);
        await app.call("PATCH", `${BASE}/leidas`, w.beto);
        assert.equal(await w.unread(w.beto), 0);
        assert.equal(await w.unread(w.carla), 1);
        const reply = await app.call("GET", `${BASE}/no-leidas`, w.beto);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        for (const query of ["?page=1", "?userId=x", "?leida=true"]) {
            assert.equal((await app.call("GET", `${BASE}/no-leidas${query}`, w.beto)).status, 400, query);
        }
    });
});

void test("R12: GET por id devuelve la propia y un 404 identico para ajena, inexistente o mal formada", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement();
        const [mine] = rows((await w.list(w.beto)).body);
        const ok = await app.call("GET", `${BASE}/${String(mine.id)}`, w.beto);
        assert.equal(ok.status, 200);
        assert.deepEqual(ok.body, mine);
        const replies = [
            await app.call("GET", `${BASE}/${String(mine.id)}`, w.carla),
            await app.call("GET", `${BASE}/${String(mine.id)}`, w.adminGlobal),
            await app.call("GET", `${BASE}/${randomUUID()}`, w.beto),
            await app.call("GET", `${BASE}/no-es-uuid`, w.beto),
            await app.call("GET", `${BASE}/${String(mine.id).toUpperCase()}x`, w.beto),
        ];
        for (const reply of replies) {
            assert.equal(reply.status, 404);
            assert.deepEqual(reply.body, replies[0].body);
            assert.equal(errorCode(reply), "not_found");
        }
        assert.equal((await app.call("GET", `${BASE}/${String(mine.id)}`)).status, 401);
    });
});

void test("R13: marcar leida es idempotente, conserva el primer readAt y responde con la notificacion", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement();
        const [mine] = rows((await w.list(w.beto)).body);
        const first = await app.call("PATCH", `${BASE}/${String(mine.id)}/leida`, w.beto);
        assert.equal(first.status, 200);
        assert.equal(first.body.read, true);
        assert.equal(typeof first.body.readAt, "string");
        assert.equal(first.headers.get("cache-control"), "no-store");
        await new Promise((resolve) => setTimeout(resolve, 15));
        const again = await app.call("PATCH", `${BASE}/${String(mine.id)}/leida`, w.beto, {});
        assert.equal(again.status, 200);
        assert.equal(again.body.readAt, first.body.readAt);
        assert.deepEqual(again.body, { ...mine, read: true, readAt: first.body.readAt });
    });
});

void test("R13: marcar una ajena, inexistente o mal formada da 404 y no toca la ajena", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement();
        const [theirs] = rows((await w.list(w.carla)).body);
        const replies = [
            await app.call("PATCH", `${BASE}/${String(theirs.id)}/leida`, w.beto),
            await app.call("PATCH", `${BASE}/${randomUUID()}/leida`, w.beto),
            await app.call("PATCH", `${BASE}/no-es-uuid/leida`, w.beto),
        ];
        for (const reply of replies) {
            assert.equal(reply.status, 404);
            assert.deepEqual(reply.body, replies[0].body);
        }
        assert.equal(rows((await w.list(w.carla)).body)[0].read, false);
    });
});

void test("R13: marcar todas toca solo las propias y devuelve cuantas", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement(NOTIFIED);
        const reply = await app.call("PATCH", `${BASE}/leidas`, w.beto);
        assert.deepEqual([reply.status, reply.body], [200, { updated: 2 }]);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual((await app.call("PATCH", `${BASE}/leidas`, w.beto, {})).body, { updated: 0 });
        assert.equal(await w.unread(w.carla), 1);
        assert.equal((await w.list(w.beto, "?leida=false")).body.total, 0);
        assert.deepEqual((await app.call("PATCH", `${BASE}/leidas`, w.ajeno)).body, { updated: 0 });
    });
});

void test("R13: dos marcados concurrentes de la misma notificacion y marcar-todas con una nueva intercalada son coherentes", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement();
        const [mine] = rows((await w.list(w.beto)).body);
        const [one, two] = await Promise.all([
            app.call("PATCH", `${BASE}/${String(mine.id)}/leida`, w.beto),
            app.call("PATCH", `${BASE}/${String(mine.id)}/leida`, w.beto),
        ]);
        assert.deepEqual([one.status, two.status], [200, 200]);
        assert.equal(one.body.readAt, two.body.readAt);

        const [all] = await Promise.all([app.call("PATCH", `${BASE}/leidas`, w.beto), w.settlement()]);
        assert.equal(all.status, 200);
        const listed = await w.list(w.beto);
        const unreadInList = rows(listed.body).filter((item) => !item.read).length;
        assert.equal(await w.unread(w.beto), unreadInList);
        assert.equal(listed.body.total, 2);
    });
});

void test("R13: un cuerpo con claves da 400 en ambos PATCH y un cuerpo vacio o {} se acepta", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement();
        const [mine] = rows((await w.list(w.beto)).body);
        for (const path of [`${BASE}/${String(mine.id)}/leida`, `${BASE}/leidas`]) {
            for (const body of [{ read: false }, { userId: w.carla.user.id }, { readAt: null }]) {
                const reply = await app.call("PATCH", path, w.beto, body);
                assert.equal(reply.status, 400, `${path} ${JSON.stringify(body)}`);
                assert.equal(errorCode(reply), "invalid_request");
            }
            assert.equal((await app.call("PATCH", path, w.beto, {})).status, 200);
        }
    });
});

void test("R14: sin token o con token invalido las cinco rutas dan 401 antes que cualquier validacion", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        const id = randomUUID();
        const calls: [string, string, unknown?][] = [
            ["GET", BASE],
            ["GET", `${BASE}?userId=x`],
            ["GET", `${BASE}/no-leidas`],
            ["GET", `${BASE}/${id}`],
            ["PATCH", `${BASE}/${id}/leida`, { read: false }],
            ["PATCH", `${BASE}/leidas`, { read: false }],
        ];
        for (const [method, path, body] of calls) {
            const anonymous = await app.call(method, path, undefined, body);
            assert.equal(anonymous.status, 401, `${method} ${path}`);
            assert.equal(errorCode(anonymous), "unauthorized");
            const forged = await app.call(method, path, { user: w.beto.user, token: "no.es.un.token" }, body);
            assert.equal(forged.status, 401, `${method} ${path}`);
        }
    });
});

void test("R14: el lector global lee (200) pero no puede marcar (403 antes que el 400); miembro y administrador global marcan lo propio", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        await w.settlement();
        const [mine] = rows((await w.list(w.beto)).body);
        assert.equal((await w.list(w.lectorGlobal)).status, 200);
        assert.equal((await app.call("GET", `${BASE}/no-leidas`, w.lectorGlobal)).status, 200);
        assert.equal((await app.call("GET", `${BASE}/${String(mine.id)}`, w.lectorGlobal)).status, 404);
        for (const [path, body] of [
            [`${BASE}/${String(mine.id)}/leida`, undefined],
            [`${BASE}/leidas`, undefined],
            [`${BASE}/leidas`, { read: true }],
        ] as const) {
            const reply = await app.call("PATCH", path, w.lectorGlobal, body);
            assert.equal(reply.status, 403, path);
            assert.equal(errorCode(reply), "forbidden");
        }
        assert.equal((await app.call("PATCH", `${BASE}/${String(mine.id)}/leida`, w.beto)).status, 200);
        const admin = await app.actor(UserRole.SYSTEM_ADMIN);
        assert.deepEqual((await app.call("PATCH", `${BASE}/leidas`, admin)).body, { updated: 0 });
        assert.equal((await app.call("PATCH", `${BASE}/${String(mine.id)}/leida`, admin)).status, 404);
        assert.equal((await w.list(admin)).status, 200);
    });
});

void test("R13: otros metodos en las cinco rutas dan 405 con Allow", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        const id = randomUUID();
        const cases: [string, string, string[]][] = [
            [BASE, "POST", ["GET", "HEAD"]],
            [BASE, "DELETE", ["GET", "HEAD"]],
            [`${BASE}/no-leidas`, "PATCH", ["GET", "HEAD"]],
            [`${BASE}/leidas`, "GET", ["PATCH"]],
            [`${BASE}/leidas`, "POST", ["PATCH"]],
            [`${BASE}/${id}`, "PATCH", ["GET", "HEAD"]],
            [`${BASE}/${id}`, "DELETE", ["GET", "HEAD"]],
            [`${BASE}/${id}/leida`, "GET", ["PATCH"]],
            [`${BASE}/${id}/leida`, "PUT", ["PATCH"]],
        ];
        for (const [path, method, allow] of cases) {
            const reply = await app.call(method, path, w.beto);
            assert.equal(reply.status, 405, `${method} ${path}`);
            assert.equal(reply.headers.get("allow"), allow.join(", "));
            assert.equal(errorCode(reply), "method_not_allowed");
        }
    });
});

void test("R10: leida en una ruta estatica no se interpreta como id", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        assert.equal((await app.call("GET", `${BASE}/no-leidas`, w.beto)).status, 200);
        assert.equal((await app.call("GET", `${BASE}/leidas`, w.beto)).status, 405);
    });
});

void test("N65 R17: un recordatorio trae dueDate y su origen, se filtra por tipo y es privado", async () => {
    await withNotifications(async (app) => {
        const w = await world(app);
        const [accountId, recurringPaymentId] = [randomUUID(), randomUUID()];
        const reminder = Notification.createPaymentReminder({
            id: randomUUID(),
            userId: w.beto.user.id,
            type: NotificationType.RECURRING_PAYMENT_REMINDER,
            accountId,
            recurringPaymentId,
            dueDate: "2026-12-18",
            amountInCents: 900,
            message: "Tu pago recurrente toca pronto.",
        });
        await app.repos.notificationRepository.createMany([reminder]);
        const reply = await w.list(w.beto, `?tipo=${NotificationType.RECURRING_PAYMENT_REMINDER}`);
        assert.equal(reply.status, 200);
        const [item] = rows(reply.body);
        assert.deepEqual(
            [item.dueDate, item.recurringPaymentId, item.personalDebtId, item.accountId, item.cutOffDate],
            ["2026-12-18", recurringPaymentId, null, accountId, null],
        );
        const foreign = await app.call("GET", `${BASE}/${reminder.id}`, w.carla);
        const missing = await app.call("GET", `${BASE}/${randomUUID()}`, w.carla);
        assert.equal(foreign.status, 404);
        assert.deepEqual(errorCode(foreign), errorCode(missing));
        assert.equal((await app.call("GET", `${BASE}/${reminder.id}`, w.beto)).status, 200);
    });
});

void test("N65 R17: borrar la tarjeta, el pago o anular la deuda no toca los avisos ya emitidos", async () => {
    const now = new Date("2026-12-15T18:00:00Z");
    const tomorrow = "2026-12-16";
    const scenario = async (app: NotificationsApp) => {
        const w = await world(app);
        const send = async (method: string, path: string, body?: unknown, expected = 201) => {
            const reply = await app.call(method, path, w.beto, body);
            assert.equal(reply.status, expected, `${path} ${JSON.stringify(reply.body)}`);
            return reply.body;
        };
        const debit = String((await send("POST", "/api/v1/cuentas", { name: "Banco", type: "DEBIT" })).id);
        const card = String(
            (await send("POST", "/api/v1/cuentas", { name: "Visa", type: "CREDIT", creditLimitInCents: 1_000 })).id,
        );
        const payment = String(
            (
                await send("POST", "/api/v1/pagos-recurrentes", {
                    name: "Renta",
                    amountInCents: 1_000,
                    frequency: "MONTHLY",
                    payDay: 16,
                    accountId: debit,
                })
            ).id,
        );
        const contact = String((await send("POST", "/api/v1/contactos", { name: "Primo" })).id);
        const debt = String(
            (
                await send("POST", "/api/v1/deudas-personales", {
                    contactId: contact,
                    concept: "Cena",
                    amountInCents: 500,
                    source: { type: "NEW_EXPENSE", accountId: card, spentInCents: 500, description: "Cena" },
                    dueDate: tomorrow,
                })
            ).id,
        );
        await app.repos.notificationRepository.createMany([
            Notification.createPaymentReminder({
                id: randomUUID(),
                userId: w.beto.user.id,
                type: NotificationType.CARD_PAYMENT_REMINDER,
                accountId: card,
                dueDate: tomorrow,
                amountInCents: 500,
                message: "Fecha límite de tu tarjeta.",
            }),
        ]);
        await remindUser(reminderDeps(app.repos, { now: () => now }), { userId: w.beto.user.id });
        const reminders = async () =>
            rows((await w.list(w.beto, "?limit=100")).body)
                .filter((item) => item.dueDate !== null)
                .sort((a, b) => String(a.id).localeCompare(String(b.id)));
        const before = await reminders();
        assert.deepEqual(before.map((item) => item.type).sort(), [
            NotificationType.CARD_PAYMENT_REMINDER,
            NotificationType.DEBT_COLLECTION_REMINDER,
            NotificationType.RECURRING_PAYMENT_REMINDER,
        ]);

        await send("DELETE", `/api/v1/pagos-recurrentes/${payment}`, undefined, 204);
        await send("POST", `/api/v1/deudas-personales/${debt}/anular`, {}, 200);
        const spare = String(
            (await send("POST", "/api/v1/cuentas", { name: "Otra", type: "CREDIT", creditLimitInCents: 1_000 })).id,
        );
        await app.repos.notificationRepository.createMany([
            Notification.createPaymentReminder({
                id: randomUUID(),
                userId: w.beto.user.id,
                type: NotificationType.CARD_PAYMENT_REMINDER,
                accountId: spare,
                dueDate: tomorrow,
                amountInCents: 100,
                message: "Fecha límite de tu otra tarjeta.",
            }),
        ]);
        await send("DELETE", `/api/v1/cuentas/${spare}`, undefined, 204);
        const after = await reminders();
        assert.equal(after.length, before.length + 1);
        for (const item of before)
            assert.deepEqual(
                after.find((other) => other.id === item.id),
                item,
            );
        assert.ok(after.some((item) => item.accountId === spare));
        for (const item of after) await send("GET", `${BASE}/${String(item.id)}`, undefined, 200);
    };
    await withNotifications(scenario, { overrides: { now: () => now } });
});
