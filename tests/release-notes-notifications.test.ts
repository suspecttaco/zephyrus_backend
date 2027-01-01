import { test } from "node:test";
import assert from "node:assert/strict";
import { MaterializeReleaseNotifications } from "../src/application/use-cases/release-notes/materialize-release-notifications.js";
import { User } from "../src/domain/entities/user.js";
import { UserRole } from "../src/domain/enums.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { seedFixtures, DEMO_USER_ID } from "./contracts/fixtures.js";
import { captureConsole } from "./support/auth-support.js";
import type { Actor, EntitiesApp } from "./support/entities-support.js";
import { publishedNote, withReleaseNoteWorld } from "./support/release-note-support.js";

const INBOX = "/api/v1/notificaciones";

interface Item {
    id: string;
    type: string;
    message: string;
    read: boolean;
    createdAt: string;
    amountInCents: number | null;
}

function inboxOf(app: EntitiesApp, who: Actor) {
    const list = async (query = "") => {
        const reply = await app.call("GET", `${INBOX}${query}`, who);
        assert.equal(reply.status, 200);
        return { items: reply.body.data as Item[], total: reply.body.total as number };
    };
    const unread = async () => (await app.call("GET", `${INBOX}/no-leidas`, who)).body.unreadCount;
    const read = (id: string) => app.call("PATCH", `${INBOX}/${id}/leida`, who, {});
    const readAll = () => app.call("PATCH", `${INBOX}/leidas`, who, {});
    return { list, unread, read, readAll };
}

const stored = (app: EntitiesApp) => app.repos.notificationRepository;

void test("R20, R23: la bandeja crea el aviso al consultarla, con la fecha de la primera publicación", () =>
    withReleaseNoteWorld(async ({ ana, admin, clock, publish, managed }, app) => {
        const id = await publish("2027-01-05", "Uno");
        const [note] = (await managed(admin)).body.data as { firstPublishedAt: string }[];
        assert.equal(stored(app).hasReleaseNote(ana.user.id, id), false);
        clock.at = new Date("2027-03-01T00:00:00.000Z");

        const { items, total } = await inboxOf(app, ana).list();
        assert.equal(total, 1);
        assert.deepEqual(items[0], {
            id: items[0].id,
            type: "RELEASE_NOTE",
            message: "Hay novedades en la app. Toca para verlas.",
            settlementId: null,
            groupId: null,
            actorUserId: null,
            accountId: null,
            cutOffDate: null,
            dueDate: null,
            recurringPaymentId: null,
            personalDebtId: null,
            householdDebtId: null,
            amountInCents: null,
            read: false,
            readAt: null,
            createdAt: note.firstPublishedAt,
        });
        assert.equal((await inboxOf(app, ana).list("?tipo=RELEASE_NOTE")).total, 1);
    }));

void test("R20: el contador también los crea, todos y sin el tope de 10 del modal", () =>
    withReleaseNoteWorld(async ({ ana, publish }, app) => {
        for (let dayOfMonth = 1; dayOfMonth <= 12; dayOfMonth += 1) {
            await publish(`2027-01-${String(dayOfMonth).padStart(2, "0")}`, "Nota");
        }
        assert.equal(await inboxOf(app, ana).unread(), 12);
    }));

void test("R20, R26: ni las cuentas posteriores, ni los borradores, ni las entradas sin aviso generan nada", () =>
    withReleaseNoteWorld(async ({ ana, admin, actorSince, create, publish }, app) => {
        await publish("2027-01-04", "Sin aviso", { announce: false });
        await create(admin, { date: "2027-01-05", text: "Borrador" });
        assert.equal((await inboxOf(app, ana).list()).total, 0);
        await publish("2027-01-06", "Con aviso");
        const later = await actorSince("2027-02-01T00:00:00.000Z");
        assert.equal((await inboxOf(app, later).list()).total, 0);
        assert.equal(await inboxOf(app, ana).unread(), 1);
    }));

void test("R21, R24: consultas simultáneas y ediciones dejan un solo aviso, con su estado de lectura", () =>
    withReleaseNoteWorld(async ({ ana, admin, publish, update }, app) => {
        const inbox = inboxOf(app, ana);
        const id = await publish("2027-01-05", "Uno");
        await Promise.all([inbox.list(), inbox.unread(), inbox.list(), inbox.unread()]);
        const [notice] = (await inbox.list()).items;
        assert.equal((await inbox.read(notice.id)).status, 200);

        assert.equal((await update(admin, id, { date: "2027-01-07", text: "Corregida" })).status, 200);
        const after = await inbox.list();
        assert.deepEqual([after.total, after.items[0].id, after.items[0].read], [1, notice.id, true]);
        assert.equal(after.items[0].createdAt, notice.createdAt);
    }));

void test("R22: cerrar el modal no impide el aviso ni lo marca leído, y leerlo no cambia las pendientes", () =>
    withReleaseNoteWorld(async ({ ana, publish, pending, seen }, app) => {
        const inbox = inboxOf(app, ana);
        await publish("2027-01-05", "Uno");
        await seen(ana, { through: (await pending(ana)).body.through });
        assert.equal(await inbox.unread(), 1);
        await publish("2027-01-06", "Dos");
        const waiting = (await pending(ana)).body;
        await inbox.list();
        assert.equal((await inbox.readAll()).body.updated, 2);
        assert.deepEqual((await pending(ana)).body, waiting);
    }));

void test("R25: retirada se oculta y responde 404; al republicar vuelve la misma y al borrar desaparece", () =>
    withReleaseNoteWorld(async ({ ana, admin, publish, update, remove }, app) => {
        const inbox = inboxOf(app, ana);
        const id = await publish("2027-01-05", "Uno");
        const [notice] = (await inbox.list()).items;

        await update(admin, id, { status: "DRAFT" });
        assert.deepEqual(await inbox.list(), { items: [], total: 0 });
        assert.equal(await inbox.unread(), 0);
        assert.equal((await app.call("GET", `${INBOX}/${notice.id}`, ana)).status, 404);
        assert.equal((await inbox.read(notice.id)).status, 404);
        assert.equal((await inbox.readAll()).body.updated, 0);

        await update(admin, id, { status: "PUBLISHED" });
        assert.deepEqual(
            (await inbox.list()).items.map((item) => [item.id, item.read]),
            [[notice.id, false]],
        );

        await update(admin, id, { status: "DRAFT" });
        assert.equal((await remove(admin, id)).status, 204);
        assert.equal(stored(app).hasReleaseNote(ana.user.id, id), false);
    }));

void test("R27: si la creación falla la bandeja responde con lo que hay, deja un log y reintenta", () =>
    withReleaseNoteWorld(async ({ ana, publish }, app) => {
        const inbox = inboxOf(app, ana);
        await publish("2027-01-05", "Uno");
        assert.equal(await inbox.unread(), 1);
        await publish("2027-01-06", "Dos");
        const notifications = app.repos.notificationRepository;
        const createMany = notifications.createMany.bind(notifications);
        notifications.createMany = () => Promise.reject(new Error("sin base"));
        const output = captureConsole();
        try {
            assert.equal((await inbox.list()).total, 1);
            assert.equal(await inbox.unread(), 1);
        } finally {
            output.restore();
            notifications.createMany = createMany;
        }
        assert.match(output.output(), /"event":"release_note_notification_failed"/);
        assert.equal(await inbox.unread(), 2);
    }));

void test("R28: una cuenta eliminada durante la petición no recibe avisos", async () => {
    const repos = createMemoryRepositories({ seedCatalog: false });
    await seedFixtures(repos);
    await repos.releaseNoteRepository.create(publishedNote("2030-01-01T00:00:00.000Z"));
    const users = repos.userRepository;
    const alive = await users.findById(DEMO_USER_ID);
    assert.ok(alive);
    const erased = User.restore({
        id: alive.id,
        email: alive.email,
        passwordHash: alive.passwordHash,
        name: alive.name,
        role: alive.role,
        createdAt: alive.createdAt,
        deletedAt: new Date("2030-01-02T00:00:00.000Z"),
    });
    const materialize = new MaterializeReleaseNotifications({
        notes: repos.releaseNoteRepository,
        notifications: repos.notificationRepository,
        users: { findById: () => Promise.resolve(alive), findByIdForUpdate: () => Promise.resolve(erased) },
        unitOfWork: repos.unitOfWork,
    });
    await materialize.execute(DEMO_USER_ID);
    assert.equal(await repos.notificationRepository.countUnread(DEMO_USER_ID), 0);
});

void test("R29: una cuenta de solo lectura marca como leídos sus avisos", () =>
    withReleaseNoteWorld(async ({ actorSince, publish }, app) => {
        const reader = await actorSince("2027-01-01T00:00:00.000Z", UserRole.READER);
        const inbox = inboxOf(app, reader);
        await publish("2027-01-05", "Uno");
        await publish("2027-01-06", "Dos");
        const [first] = (await inbox.list()).items;
        assert.equal((await inbox.read(first.id)).status, 200);
        assert.deepEqual((await inbox.readAll()).body, { updated: 1 });
        assert.equal(await inbox.unread(), 0);
    }));
