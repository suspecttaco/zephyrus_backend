import { test } from "node:test";
import assert from "node:assert/strict";
import { AccountSupportProcessor } from "../src/application/account-support-processor.js";
import { configureLogging } from "../src/application/logging/logger.js";
import type { Mailer } from "../src/application/mailer.js";
import { captureConsole } from "./support/auth-support.js";
import { HOUR, NEW_EMAIL, REASON, withSupportWorld } from "./support/account-support-world.js";
import type { SupportWorld } from "./support/account-support-world.js";

interface FlakyMailer extends Mailer {
    down: boolean;
    attempts: number;
    sent: { to: string; text: string }[];
}

function flakyMailer(): FlakyMailer {
    const mailer: FlakyMailer = {
        driver: "memory",
        down: true,
        attempts: 0,
        sent: [],
        send(mail) {
            mailer.attempts += 1;
            if (mailer.down) return Promise.reject(new Error("proveedor caído"));
            mailer.sent.push(mail);
            return Promise.resolve();
        },
    };
    return mailer;
}

const eventsOf = async (world: SupportWorld) => {
    const page = await world.rig.repos.eventRepository.search({
        visibility: { kind: "all" },
        aggregate: "user",
        page: 1,
        limit: 100,
        order: "asc",
        sortBy: "sequence",
    });
    return page.items.map((stored) => stored.event);
};

void test("R23: el correo que no sale se reintenta a 1, 5, 15 y 60 minutos y a la hora queda FAILED", () => {
    const mailer = flakyMailer();
    return withSupportWorld(
        async (world) => {
            const { rig, link, sweep, stored } = world;
            const id = String((await link()).body.id);
            await sweep();
            const seen = [mailer.attempts];
            for (const minutes of [1, 5, 15]) {
                rig.clock.advance(minutes * 60 - 1);
                await sweep();
                assert.equal(mailer.attempts, seen.at(-1), "antes de tiempo no reintenta");
                rig.clock.advance(1);
                await sweep();
                seen.push(mailer.attempts);
            }
            assert.deepEqual(seen, [1, 2, 3, 4]);
            rig.clock.advance(HOUR);
            await sweep();
            const request = await stored(id);
            assert.equal(request.status, "FAILED");
            assert.equal(request.failureReason, "undeliverable");
            assert.equal(mailer.attempts, 4);
            assert.equal((await rig.repos.supportRequestRepository.search({ page: 1, limit: 9 })).total, 1);
            assert.deepEqual(
                (await eventsOf(world)).map((event) => event.type),
                ["user.support_password_link_requested", "user.support_password_link_failed"],
            );
        },
        { mailer },
    );
});

void test("R23: el plazo de 24 horas empieza cuando el aviso sale, aunque tarde", () => {
    const mailer = flakyMailer();
    mailer.down = false;
    return withSupportWorld(
        async (world) => {
            const { rig, change, confirm, sweep, stored } = world;
            const id = String((await change()).body.id);
            await sweep();
            mailer.down = true;
            await confirm(rig.tokenOf(mailer.sent.at(-1)?.text ?? ""));
            await sweep();
            rig.clock.advance(3 * HOUR);
            mailer.down = false;
            await sweep();
            const request = await stored(id);
            assert.equal(request.appliesAt?.getTime(), rig.clock.now().getTime() + 24 * HOUR * 1000);
        },
        { mailer },
    );
});

void test("R23: los correos de soporte cuentan contra el tope diario y esperan", () =>
    withSupportWorld(
        async (world) => {
            const { rig, link, sweep, stored } = world;
            const first = String((await link()).body.id);
            await sweep();
            rig.clock.advance(600);
            const second = String((await link()).body.id);
            await sweep();
            assert.equal((await stored(first)).status, "SENT");
            assert.equal((await stored(second)).status, "PENDING");
            assert.equal(rig.mailer.sent.length, 1);
        },
        { dailyCap: 1 },
    ));

void test("R19: un procesador nuevo retoma lo pendiente desde la base", () => {
    const mailer = flakyMailer();
    return withSupportWorld(
        async (world) => {
            const { rig, link, sweep, stored } = world;
            const id = String((await link()).body.id);
            await sweep();
            mailer.down = false;
            rig.clock.advance(60);
            const restarted = new AccountSupportProcessor({
                requests: rig.repos.supportRequestRepository,
                users: rig.repos.userRepository,
                accountTokens: rig.repos.accountTokenRepository,
                unitOfWork: rig.repos.unitOfWork,
                events: { record: () => Promise.reject(new Error("no debe registrar")) },
                revoker: { revokeAllForUser: () => Promise.resolve([]), blacklist: () => Promise.resolve() } as never,
                mail: {
                    mailer,
                    compose: (kind, { link: url }) => ({ subject: kind, text: String(url), html: String(url) }),
                    publicUrl: "https://app.zephyrus.test",
                    consumeDailyQuota: () => Promise.resolve(true),
                },
                now: rig.clock.now,
            });
            await restarted.run();
            assert.equal((await stored(id)).status, "SENT");
            assert.equal(mailer.sent.length, 1);
        },
        { mailer },
    );
});

void test("R8: el enlace de soporte pone la contraseña, cierra sesiones y confirma el correo", () =>
    withSupportWorld(async ({ rig, link, sweep, tokenTo, current, mailsTo }) => {
        const unconfirmed = await rig.addUser({ verified: false, email: "sin@example.test" });
        const session = await rig.login("sin@example.test");
        assert.equal((await link(unconfirmed)).status, 202);
        await sweep();
        assert.match(mailsTo("sin@example.test")[0].text, /Soporte te envió/);
        assert.match(mailsTo("sin@example.test")[0].text, /restablecer-contrasena#token=/);
        const reset = await rig.call("POST", "/auth/password-recovery/confirm", {
            token: tokenTo("sin@example.test"),
            newPassword: "Clave-nueva-segura-2",
        });
        assert.equal(reset.status, 204);
        const refreshed = await rig.call("POST", "/auth/refresh-token", { refreshToken: session.body.refreshToken });
        assert.equal(refreshed.status, 401);
        assert.ok((await current(unconfirmed)).emailVerifiedAt);
    }));

void test("R24, R26: bitácora con actor, sin correos ni motivo; logs limpios", () => {
    const capture = captureConsole();
    configureLogging({ level: "debug" });
    const restore = () => {
        configureLogging({ level: "info" });
        capture.restore();
    };
    const mailer = flakyMailer();
    mailer.down = false;
    return withSupportWorld(
        async (world) => {
            const { rig, admin, ana, change, confirm, sweep } = world;
            const lastText = () => String(mailer.sent.at(-1)?.text);
            const first = String((await change()).body.id);
            await sweep();
            const token = rig.tokenOf(lastText());
            mailer.down = true;
            await confirm(token);
            await sweep();
            mailer.down = false;
            rig.clock.advance(60);
            await sweep();
            rig.clock.advance(24 * HOUR);
            await sweep();
            assert.equal((await rig.repos.supportRequestRepository.findById(first))?.status, "APPLIED");
            const events = await eventsOf(world);
            assert.deepEqual(
                events.map((event) => [event.type, event.actorId, event.groupId]),
                [
                    ["user.support_email_change_requested", admin.id, null],
                    ["user.support_email_change_confirmed", ana.id, null],
                    ["user.support_email_change_applied", admin.id, null],
                ],
            );
            assert.equal(events[1].ipAddress, null);
            const audit = await rig.repos.auditLogRepository.search({
                visibility: { kind: "all" },
                page: 1,
                limit: 100,
                order: "asc",
                sortBy: "sequence",
            });
            const trail = JSON.stringify([events, audit.items]);
            assert.doesNotMatch(trail, /@example\.test/);
            assert.doesNotMatch(trail, new RegExp(REASON));
            const output = capture.output();
            assert.match(output, /mail_send_failed/);
            for (const secret of [REASON, NEW_EMAIL, "ana@example.test", "#token="]) {
                assert.equal(output.includes(secret), false, secret);
            }
        },
        { mailer, overrides: { requestLogging: true } },
    ).finally(restore);
});

void test("R26: borrar la cuenta borra sus solicitudes y ya no se aplica nada", () =>
    withSupportWorld(async (world) => {
        const { rig, ana, scheduled, sweep, tokenFor, cancelByToken } = world;
        const access = await tokenFor(ana);
        const { id, cancelToken } = await scheduled();
        const deleted = await rig.call("POST", "/auth/account-deletion", { currentPassword: "Clave-segura-1" }, access);
        assert.equal(deleted.status, 204, JSON.stringify(deleted.body));
        assert.equal(await rig.repos.supportRequestRepository.findById(id), null);
        assert.equal((await cancelByToken(cancelToken)).status, 422);
        rig.clock.advance(24 * HOUR);
        await sweep();
        assert.equal((await rig.repos.userRepository.findById(ana.id))?.email.toString().includes(NEW_EMAIL), false);
    }));

void test("R23: los correos posteriores al cambio que nunca salen se dejan de intentar a las 48 horas", () => {
    const mailer = flakyMailer();
    mailer.down = false;
    return withSupportWorld(
        async ({ rig, change, confirm, sweep, stored }) => {
            const id = String((await change()).body.id);
            await sweep();
            await confirm(rig.tokenOf(mailer.sent.at(-1)?.text ?? ""));
            await sweep();
            mailer.down = true;
            rig.clock.advance(24 * HOUR);
            await sweep();
            for (let hours = 0; hours < 48; hours += 1) {
                rig.clock.advance(HOUR);
                await sweep();
            }
            const request = await stored(id);
            assert.equal(request.status, "APPLIED");
            assert.equal(request.nextAttemptAt, null);
            assert.equal(request.deliveredAt, null);
            const attempts = mailer.attempts;
            rig.clock.advance(24 * HOUR);
            await sweep();
            assert.equal(mailer.attempts, attempts);
        },
        { mailer },
    );
});

void test("R23, R26: el aviso al correo anterior no pasa por la cola y se reintenta hasta salir", () => {
    const mailer = flakyMailer();
    mailer.down = false;
    const toPrevious = () =>
        mailer.sent.filter((mail) => mail.to === "ana@example.test" && mail.text.includes("contacta a soporte"));
    return withSupportWorld(
        async ({ rig, change, confirm, sweep, stored }) => {
            const queued: unknown[] = [];
            const dispatch = rig.dispatcher.dispatch.bind(rig.dispatcher);
            rig.dispatcher.dispatch = (message) => {
                queued.push(message);
                return dispatch(message);
            };
            const id = String((await change()).body.id);
            await sweep();
            await confirm(rig.tokenOf(mailer.sent.at(-1)?.text ?? ""));
            await sweep();
            mailer.down = true;
            rig.clock.advance(24 * HOUR);
            await sweep();
            assert.equal(toPrevious().length, 0);
            mailer.down = false;
            rig.clock.advance(60);
            await sweep();
            assert.equal(toPrevious().length, 1);
            assert.equal((await stored(id)).previousNoticePending, false);
            assert.equal((await stored(id)).nextAttemptAt, null);
            assert.deepEqual(queued, []);
        },
        { mailer },
    );
});
