import { test } from "node:test";
import assert from "node:assert/strict";
import { User } from "../src/domain/entities/user.js";
import { UserRole } from "../src/domain/enums.js";
import { randomUUID } from "node:crypto";
import { RIG_PASSWORD } from "./support/account-rig.js";
import { HOUR, NEW_EMAIL, detailReason, withSupportWorld } from "./support/account-support-world.js";
import type { SupportWorld } from "./support/account-support-world.js";

const status = async (world: SupportWorld, id: string) => (await world.stored(id)).status;

void test("R13, R15, R19, R21, R22: flujo completo y no antes de appliesAt", () =>
    withSupportWorld(async (world) => {
        const { rig, ana, change, confirm, sweep, tokenTo, mailsTo, stored, current, tokenFor } = world;
        const session = await rig.login("ana@example.test");
        const access = String(session.body.accessToken);
        const created = await change();
        const id = String(created.body.id);
        await sweep();
        const token = tokenTo(NEW_EMAIL);
        const confirmed = await confirm(token);
        assert.equal(confirmed.status, 200);
        assert.equal(confirmed.body.appliesAt, null);
        await sweep();
        const notice = mailsTo("ana@example.test").at(-1);
        assert.match(notice?.text ?? "", /n\*\*\*@example\.test/);
        assert.doesNotMatch(notice?.text ?? "", new RegExp(NEW_EMAIL));
        assert.match(notice?.text ?? "", /cancelar-cambio-correo#token=/);
        const appliesAt = (await stored(id)).appliesAt;
        assert.equal(appliesAt?.getTime(), rig.clock.now().getTime() + 24 * HOUR * 1000);
        const repeated = await confirm(token);
        assert.equal(repeated.status, 200);
        assert.equal(repeated.body.appliesAt, appliesAt.toISOString());
        rig.clock.advance(24 * HOUR - 1);
        await sweep();
        assert.equal((await current(ana)).email.toString(), "ana@example.test");
        const stillIn = await tokenFor(ana);
        rig.clock.advance(1);
        await sweep();
        const applied = await current(ana);
        assert.equal(applied.email.toString(), NEW_EMAIL);
        assert.equal(applied.passwordHash, null);
        assert.ok(applied.emailVerifiedAt);
        assert.equal(await status(world, id), "APPLIED");
        assert.equal((await rig.call("GET", "/auth/me", undefined, stillIn)).status, 401);
        assert.equal((await rig.call("GET", "/auth/me", undefined, access)).status, 401);
        assert.equal(
            (await rig.call("POST", "/auth/refresh-token", { refreshToken: session.body.refreshToken })).status,
            401,
        );
        assert.equal((await rig.login(NEW_EMAIL)).status, 401);
        assert.equal((await rig.login("ana@example.test")).status, 401);
        assert.match(mailsTo("ana@example.test").at(-1)?.subject ?? "", /El correo de tu cuenta/);
        const reset = await rig.call("POST", "/auth/password-recovery/confirm", {
            token: tokenTo(NEW_EMAIL),
            newPassword: "Clave-nueva-segura-2",
        });
        assert.equal(reset.status, 204);
        assert.equal((await rig.login(NEW_EMAIL, "Clave-nueva-segura-2")).status, 200);
        assert.equal((await confirm(token)).status, 422);
    }));

void test("R14: abrir el enlace con GET no confirma ni cancela", () =>
    withSupportWorld(async (world) => {
        const { rig, change, sweep } = world;
        const created = await change();
        await sweep();
        for (const path of ["/auth/email-change/confirm", "/auth/email-change/cancel"]) {
            assert.equal((await rig.call("GET", path)).status, 405);
        }
        assert.equal(await status(world, String(created.body.id)), "AWAITING_CONFIRMATION");
    }));

void test("R15: sin aviso aceptado no hay plazo y a las 48 horas la solicitud falla", () => {
    let down = false;
    const sent: string[] = [];
    const mailer = {
        driver: "memory" as const,
        send: (mail: { to: string; text: string }) => {
            if (down) return Promise.reject(new Error("proveedor caído"));
            sent.push(mail.text);
            return Promise.resolve();
        },
    };
    return withSupportWorld(
        async (world) => {
            const { rig, ana, change, confirm, sweep, stored, current } = world;
            const created = await change();
            const id = String(created.body.id);
            await sweep();
            down = true;
            assert.equal((await confirm(rig.tokenOf(sent.at(-1) ?? ""))).status, 200);
            await sweep();
            for (const hours of [1, 23, 23]) {
                rig.clock.advance(hours * HOUR);
                await sweep();
                assert.equal((await stored(id)).appliesAt, null);
                assert.equal(await status(world, id), "SCHEDULED");
            }
            rig.clock.advance(HOUR);
            await sweep();
            assert.equal(await status(world, id), "FAILED");
            assert.equal((await stored(id)).failureReason, "notice_undeliverable");
            assert.equal((await current(ana)).email.toString(), "ana@example.test");
        },
        { mailer },
    );
});

void test("R16, R17: el titular consulta y cancela; vale para un lector", () =>
    withSupportWorld(async (world) => {
        const { rig, ana, confirm, sweep, scheduled, tokenFor, stored, current, tokenTo } = world;
        const reader = await rig.addUser({ verified: true, role: UserRole.READER });
        const readerToken = await tokenFor(reader);
        assert.deepEqual((await rig.call("GET", "/auth/email-change", undefined, readerToken)).body, { pending: null });
        assert.equal((await rig.call("DELETE", "/auth/email-change", undefined, readerToken)).status, 404);
        assert.equal((await rig.call("GET", "/auth/email-change")).status, 401);
        const { id } = await scheduled(reader);
        const pending = (await rig.call("GET", "/auth/email-change", undefined, readerToken)).body.pending as Record<
            string,
            unknown
        >;
        assert.deepEqual(Object.keys(pending).sort(), ["appliesAt", "createdAt", "newEmailMasked", "status"]);
        assert.equal(pending.newEmailMasked, "n***@example.test");
        assert.equal(pending.status, "SCHEDULED");
        assert.equal(pending.appliesAt, (await stored(id)).appliesAt?.toISOString());
        const used = tokenTo(NEW_EMAIL);
        assert.equal((await rig.call("DELETE", "/auth/email-change", undefined, readerToken)).status, 204);
        assert.equal((await stored(id)).cancelledBy, "USER");
        assert.equal((await confirm(used)).status, 422);
        rig.clock.advance(48 * HOUR);
        await sweep();
        assert.equal((await current(reader)).email.toString(), reader.email.toString());
        assert.equal((await current(ana)).email.toString(), "ana@example.test");
    }));

void test("R16, R18: el enlace del correo anterior cancela, aunque ese correo no esté confirmado", () =>
    withSupportWorld(async (world) => {
        const { rig, scheduled, cancelByToken, sweep, stored, current } = world;
        const unconfirmed = await rig.addUser({ verified: false, email: "mal-escrito@example.test" });
        const { id, cancelToken } = await scheduled(unconfirmed);
        const cancelled = await cancelByToken(cancelToken);
        assert.equal(cancelled.status, 204);
        assert.equal((await stored(id)).cancelledBy, "OLD_EMAIL");
        const again = await cancelByToken(cancelToken);
        assert.equal(again.status, 422);
        assert.equal(detailReason(again), "token_invalid_or_expired");
        rig.clock.advance(48 * HOUR);
        await sweep();
        assert.equal((await current(unconfirmed)).email.toString(), "mal-escrito@example.test");
    }));

void test("R16: un administrador cancela; repetir es 204 y lo cerrado de otro modo 409", () =>
    withSupportWorld(async (world) => {
        const { rig, link, asAdmin, scheduled, sweep, cancelByToken, stored } = world;
        const { id, cancelToken } = await scheduled();
        const remove = (target: string) => asAdmin("DELETE", `/soporte/solicitudes/${target}`);
        assert.equal((await remove(id)).status, 204);
        assert.equal((await remove(id)).status, 204);
        assert.equal((await stored(id)).cancelledBy, "ADMIN");
        assert.equal((await cancelByToken(cancelToken)).status, 422);
        const sent = await link();
        await sweep();
        assert.equal((await remove(String(sent.body.id))).status, 409);
        assert.equal((await remove(randomUUID())).status, 404);
        rig.clock.advance(1);
    }));

void test("R13: token inventado, caducado o de una solicitud anterior responde 422 y frena por IP", () =>
    withSupportWorld(async (world) => {
        const { rig, change, confirm, sweep, tokenTo, asAdmin } = world;
        assert.equal((await confirm("x".repeat(43))).status, 422);
        const first = await change();
        await sweep();
        const stale = tokenTo(NEW_EMAIL);
        await asAdmin("DELETE", `/soporte/solicitudes/${String(first.body.id)}`);
        rig.clock.advance(5);
        const second = await change();
        await sweep();
        assert.equal((await confirm(stale)).status, 422);
        const live = tokenTo(NEW_EMAIL);
        rig.clock.advance(48 * HOUR);
        assert.equal((await confirm(live)).status, 422);
        await sweep();
        assert.equal(await status(world, String(second.body.id)), "EXPIRED");
        let limited = 0;
        for (let attempt = 0; attempt < 12; attempt += 1) limited = (await confirm("y".repeat(43))).status;
        assert.equal(limited, 429);
    }));

type Breakage = (world: SupportWorld) => Promise<void>;

const BREAKAGES: Record<string, Breakage> = {
    account_unavailable: async ({ rig, ana, current }) => {
        await rig.repos.userRepository.save((await current(ana)).withRole(UserRole.SYSTEM_ADMIN));
    },
    account_changed: async ({ rig, ana, current }) => {
        rig.clock.advance(1);
        await rig.repos.userRepository.save((await current(ana)).withNewPassword("x", rig.clock.now()));
    },
    requester_not_admin: async ({ rig, admin, current }) => {
        await rig.repos.userRepository.save((await current(admin)).withRole(UserRole.MEMBER));
    },
    email_taken: async ({ rig }) => {
        await rig.repos.userRepository.save(
            User.create({ id: randomUUID(), email: NEW_EMAIL, passwordHash: null, name: "Otra" }),
        );
    },
};

for (const [reason, broke] of Object.entries(BREAKAGES)) {
    void test(`R20: ${reason} al aplicar deja FAILED sin cambios`, () =>
        withSupportWorld(async (world) => {
            const { rig, ana, scheduled, sweep, stored, current } = world;
            const { id } = await scheduled();
            await broke(world);
            const before = await current(ana);
            rig.clock.advance(24 * HOUR);
            await sweep();
            assert.equal(await status(world, id), "FAILED");
            assert.equal((await stored(id)).failureReason, reason);
            assert.deepEqual(await current(ana), before);
        }));

    void test(`R20: ${reason} al confirmar deja FAILED sin cambios`, () =>
        withSupportWorld(async (world) => {
            const { change, confirm, sweep, tokenTo, stored } = world;
            const created = await change();
            const id = String(created.body.id);
            await sweep();
            const token = tokenTo(NEW_EMAIL);
            await broke(world);
            const reply = await confirm(token);
            assert.equal(reply.status, reason === "email_taken" ? 409 : 422);
            assert.equal(await status(world, id), "FAILED");
            assert.equal((await stored(id)).failureReason, reason);
        }));
}

void test("R21: Google se desvincula salvo que sea el correo nuevo; una cuenta solo Google queda sin contraseña", () =>
    withSupportWorld(async (world) => {
        const { rig, scheduled, sweep, current } = world;
        const linked = async (email: string, googleEmail: string) => {
            const user = User.create({ id: randomUUID(), email, passwordHash: null, name: "G" })
                .linkGoogle({ subject: email, email: googleEmail, linkedAt: rig.clock.now() })
                .verifyEmail(rig.clock.now());
            await rig.repos.userRepository.save(user);
            return user;
        };
        const lost = await linked("solo@example.test", "solo@example.test");
        await scheduled(lost);
        rig.clock.advance(24 * HOUR);
        await sweep();
        assert.equal((await current(lost)).google, null);

        const moving = await linked("antes@example.test", "destino@example.test");
        const created = await world.change(moving, { newEmail: "destino@example.test" });
        await sweep();
        await world.confirm(world.tokenTo("destino@example.test"));
        await sweep();
        rig.clock.advance(24 * HOUR);
        await sweep();
        assert.equal(await status(world, String(created.body.id)), "APPLIED");
        assert.equal((await current(moving)).google?.email, "destino@example.test");
    }));

void test("R19: dos barridos simultáneos aplican una sola vez", () =>
    withSupportWorld(async (world) => {
        const { rig, ana, scheduled, mailsTo, current } = world;
        await scheduled();
        rig.clock.advance(24 * HOUR);
        const processor = rig.processor();
        await Promise.all([processor.sweep(), processor.sweep()]);
        await rig.flush();
        assert.equal((await current(ana)).email.toString(), NEW_EMAIL);
        const applied = mailsTo(NEW_EMAIL).filter((mail) => mail.subject.includes("ya usa este correo"));
        assert.equal(applied.length, 1);
        assert.equal(mailsTo("ana@example.test").filter((mail) => mail.subject.includes("cambió")).length, 1);
        const events = await rig.repos.eventRepository.search({
            visibility: { kind: "all" },
            aggregateId: ana.id,
            page: 1,
            limit: 50,
            order: "asc",
            sortBy: "sequence",
        });
        assert.equal(
            events.items.filter((stored) => stored.event.type === "user.support_email_change_applied").length,
            1,
        );
        assert.equal((await rig.login("ana@example.test", RIG_PASSWORD)).status, 401);
    }));

void test("R18, R22: con el correo anterior sin confirmar se avisa igual, se aplica y no recibe el aviso final", () =>
    withSupportWorld(async (world) => {
        const { rig, scheduled, sweep, mailsTo, current } = world;
        const unconfirmed = await rig.addUser({ verified: false, email: "mal-escrito@example.test" });
        await scheduled(unconfirmed);
        rig.clock.advance(24 * HOUR);
        await sweep();
        assert.equal((await current(unconfirmed)).email.toString(), NEW_EMAIL);
        assert.equal(mailsTo("mal-escrito@example.test").length, 1);
    }));

void test("R16: un enlace de contraseña que falla no quita el enlace de cancelar de un cambio programado", () => {
    let down = false;
    const sent: { to: string; text: string }[] = [];
    const mailer = {
        driver: "memory" as const,
        send: (mail: { to: string; text: string }) => {
            if (down) return Promise.reject(new Error("proveedor caído"));
            sent.push(mail);
            return Promise.resolve();
        },
    };
    return withSupportWorld(
        async ({ rig, ana, change, confirm, cancelByToken, link, sweep, stored, current }) => {
            const tokenOfLast = () => rig.tokenOf(sent.at(-1)?.text ?? "");
            const id = String((await change()).body.id);
            await sweep();
            await confirm(tokenOfLast());
            await sweep();
            const cancelToken = tokenOfLast();
            down = true;
            const failing = String((await link()).body.id);
            await sweep();
            rig.clock.advance(HOUR);
            await sweep();
            assert.equal((await stored(failing)).failureReason, "undeliverable");
            assert.equal((await cancelByToken(cancelToken)).status, 204);
            assert.equal((await stored(id)).status, "CANCELLED");
            rig.clock.advance(24 * HOUR);
            await sweep();
            assert.equal((await current(ana)).email.toString(), "ana@example.test");
        },
        { mailer },
    );
});

void test("R20: si la persona cambia su correo y vuelve al anterior, la solicitud queda cancelada", () =>
    withSupportWorld(async (world) => {
        const { rig, ana, scheduled, sweep, tokenFor, stored, current, cancelByToken } = world;
        const { id, cancelToken } = await scheduled();
        let access = await tokenFor(ana);
        const move = async (email: string) => {
            const body = { email, currentPassword: RIG_PASSWORD };
            const reply = await rig.call("PATCH", `/usuarios/${ana.id}`, body, access);
            assert.equal(reply.status, 200, JSON.stringify(reply.body));
            await rig.flush();
        };
        await move("otra@example.test");
        assert.equal((await stored(id)).status, "CANCELLED");
        assert.equal((await stored(id)).cancelledBy, "USER");
        access = await tokenFor(await current(ana));
        await move("ana@example.test");
        rig.clock.advance(24 * HOUR);
        await sweep();
        assert.equal((await current(ana)).email.toString(), "ana@example.test");
        assert.equal((await cancelByToken(cancelToken)).status, 422);
    }));
