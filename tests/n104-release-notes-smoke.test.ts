import { test } from "node:test";
import assert from "node:assert/strict";
import { allEvents, allRecords } from "./support/audit-log.js";
import { withReleaseNoteWorld } from "./support/release-note-support.js";

void test("A1: el administrador publica una novedad, la cuenta la ve pendiente una vez y queda en el historial", () =>
    withReleaseNoteWorld(async ({ ana, admin, create, update, pending, seen, history }, app) => {
        const draft = await create(admin, { date: "2027-01-08", text: "Llegan las novedades.\n\n- En el menú." });
        assert.equal(draft.status, 201);
        assert.deepEqual((await history(ana)).body.data, []);

        assert.equal((await update(admin, String(draft.body.id), { status: "PUBLISHED" })).status, 200);
        const waiting = (await pending(ana)).body;
        assert.deepEqual(waiting.data, [{ date: "2027-01-08", text: "Llegan las novedades.\n\n- En el menú." }]);

        assert.equal((await seen(ana, { through: waiting.through })).status, 204);
        assert.deepEqual((await pending(ana)).body, { data: [], through: null });
        const stored = (await history(ana)).body;
        assert.deepEqual(stored.data, waiting.data);
        assert.doesNotMatch(JSON.stringify(stored), /version/i);
        // R17: publicar no genera eventos de dominio ni bitácora.
        assert.deepEqual(await allEvents(app.repos.eventRepository), []);
        assert.deepEqual(await allRecords(app.repos.auditLogRepository), []);

        const inbox = (await app.call("GET", "/api/v1/notificaciones", ana)).body;
        const [notice] = inbox.data as { id: string; type: string; read: boolean }[];
        assert.deepEqual([inbox.total, notice.type, notice.read], [1, "RELEASE_NOTE", false]);
        assert.equal((await app.call("PATCH", `/api/v1/notificaciones/${notice.id}/leida`, ana, {})).status, 200);
        assert.deepEqual((await app.call("GET", "/api/v1/notificaciones/no-leidas", ana)).body, { unreadCount: 0 });
    }));
