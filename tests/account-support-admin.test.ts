import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { UserRole } from "../src/domain/enums.js";
import { RIG_PASSWORD } from "./support/account-rig.js";
import { HOUR, IDENTITY, NEW_EMAIL, REASON, detailReason, withSupportWorld } from "./support/account-support-world.js";

const NO_SECRETS = /#token=|passwordHash|\$2[aby]\$|enlace/i;

void test("R1: sin sesión 401 y otro rol 403 antes de cualquier validación", () =>
    withSupportWorld(async ({ rig, ana, tokenFor }) => {
        const routes: [string, string][] = [
            ["GET", `/soporte/usuarios/${ana.id}`],
            ["POST", `/soporte/usuarios/${ana.id}/enlace-contrasena`],
            ["POST", `/soporte/usuarios/${ana.id}/cambio-correo`],
            ["GET", "/soporte/solicitudes?estado=nada"],
            ["DELETE", `/soporte/solicitudes/${randomUUID()}`],
        ];
        const member = await tokenFor(ana);
        for (const [method, path] of routes) {
            const body = method === "POST" ? { basura: true } : undefined;
            assert.equal((await rig.call(method, path, body)).status, 401, path);
            assert.equal((await rig.call(method, path, body, member)).status, 403, path);
        }
    }));

void test("R2: sobre uno mismo u otro administrador 403; inexistente, eliminado o mal formado 404; sin efectos", () =>
    withSupportWorld(async (world) => {
        const { rig, admin, ana, link, change, asAdmin, sweep } = world;
        const other = await rig.addUser({ role: UserRole.SYSTEM_ADMIN, verified: true });
        for (const target of [admin, other]) {
            assert.equal((await link(target)).status, 403);
            assert.equal((await change(target)).status, 403);
        }
        const gone = await rig.addUser({ verified: true });
        await rig.repos.userRepository.save(gone.anonymize(rig.clock.now(), "x"));
        assert.equal((await link(gone)).status, 404);
        for (const id of [randomUUID(), "no-es-un-id"]) {
            assert.equal((await asAdmin("GET", `/soporte/usuarios/${id}`)).status, 404);
            const reply = await asAdmin("POST", `/soporte/usuarios/${id}/enlace-contrasena`, IDENTITY);
            assert.equal(reply.status, 404);
        }
        await sweep();
        assert.equal(rig.mailer.sent.length, 0);
        assert.equal((await rig.repos.supportRequestRepository.search({ page: 1, limit: 1 })).total, 0);
        const self = await asAdmin("GET", `/soporte/usuarios/${admin.id}`);
        assert.equal(self.body.blockedReason, "self");
        assert.equal((await asAdmin("GET", `/soporte/usuarios/${other.id}`)).body.blockedReason, "system_admin");
        assert.equal((await asAdmin("GET", `/soporte/usuarios/${ana.id}`)).body.blockedReason, null);
    }));

void test("R4: motivo e identidad verificada son obligatorios", () =>
    withSupportWorld(async ({ rig, ana, link, change }) => {
        const bodies = [
            {},
            { reason: REASON },
            { reason: REASON, identityVerified: false },
            { reason: "corto", identityVerified: true },
            { reason: "x".repeat(501), identityVerified: true },
            { reason: "          ", identityVerified: true },
            { reason: "Motivo con \u0007 control", identityVerified: true },
            { ...IDENTITY, password: "Nueva-clave-1" },
        ];
        for (const body of bodies) {
            assert.equal((await link(ana, body)).status, 400, JSON.stringify(body));
        }
        assert.equal((await change(ana, { identityVerified: "true" })).status, 400);
        assert.equal((await change(ana, { reason: undefined })).status, 400);
        assert.equal((await rig.repos.supportRequestRepository.search({ page: 1, limit: 1 })).total, 0);
        assert.equal((await link(ana, { reason: "Línea uno\n\tlínea dos", identityVerified: true })).status, 202);
    }));

void test("R5: el cambio de correo exige la contraseña del administrador, con el freno del login", () =>
    withSupportWorld(async ({ rig, admin, ana, tokenFor }) => {
        const access = await tokenFor(admin);
        const attempt = (currentPassword?: string) =>
            rig.call(
                "POST",
                `/soporte/usuarios/${ana.id}/cambio-correo`,
                { ...IDENTITY, newEmail: NEW_EMAIL, currentPassword },
                access,
            );
        const missing = await attempt();
        assert.equal(missing.status, 422);
        assert.equal(detailReason(missing), "current_password_required");
        const statuses: number[] = [];
        for (let index = 0; index < 6; index += 1) {
            const wrong = await attempt("Otra-clave-mala-1");
            statuses.push(wrong.status);
            if (index === 0) assert.equal(detailReason(wrong), "current_password_incorrect");
        }
        assert.deepEqual(statuses, [422, 422, 422, 422, 422, 429]);
    }));

void test("R5: un administrador sin contraseña no la necesita", () =>
    withSupportWorld(async ({ rig, admin, ana, tokenFor }) => {
        const access = await tokenFor(admin);
        const stored = await rig.repos.userRepository.findById(admin.id);
        assert.ok(stored);
        await rig.repos.userRepository.save(stored.withSupportEmail(admin.email.toString(), new Date(0)));
        const body = { ...IDENTITY, newEmail: NEW_EMAIL };
        assert.equal((await rig.call("POST", `/soporte/usuarios/${ana.id}/cambio-correo`, body, access)).status, 201);
    }));

void test("R6: sin envío de correo las dos acciones responden mail_disabled y no crean nada", () =>
    withSupportWorld(
        async ({ rig, ana, link, change, asAdmin }) => {
            for (const reply of [await link(), await change()]) {
                assert.equal(reply.status, 422);
                assert.equal(detailReason(reply), "mail_disabled");
            }
            assert.equal((await asAdmin("GET", `/soporte/usuarios/${ana.id}`)).body.mailEnabled, false);
            assert.equal((await rig.repos.supportRequestRepository.search({ page: 1, limit: 1 })).total, 0);
        },
        { overrides: { accountSupport: {} } },
    ));

void test("R9: un enlace cada 10 minutos y tres cada 24 horas, con Retry-After", () =>
    withSupportWorld(async ({ rig, link }) => {
        assert.equal((await link()).status, 202);
        const soon = await link();
        assert.equal(soon.status, 429);
        assert.equal(soon.headers.get("retry-after"), "600");
        rig.clock.advance(600);
        assert.equal((await link()).status, 202);
        rig.clock.advance(600);
        assert.equal((await link()).status, 202);
        rig.clock.advance(600);
        const daily = await link();
        assert.equal(daily.status, 429);
        assert.equal(daily.headers.get("retry-after"), String(24 * HOUR - 1800));
        rig.clock.advance(24 * HOUR - 1800);
        assert.equal((await link()).status, 202);
    }));

void test("R10, R11: la solicitud no cambia la cuenta y sus errores propios", () =>
    withSupportWorld(async ({ rig, ana, change, current, sweep, mailsTo }) => {
        const taken = await rig.addUser({ verified: true, email: "ocupado@example.test" });
        assert.equal((await change(ana, { newEmail: taken.email.toString() })).status, 409);
        const unchanged = await change(ana, { newEmail: "  ANA@example.test " });
        assert.equal(unchanged.status, 422);
        assert.equal(detailReason(unchanged), "email_unchanged");
        for (const newEmail of ["x@deleted.invalid", "sin-arroba", ""]) {
            assert.equal((await change(ana, { newEmail })).status, 400, newEmail);
        }
        const created = await change(ana, { newEmail: " Nuevo@Example.test " });
        assert.equal(created.status, 201);
        assert.equal(created.body.status, "AWAITING_CONFIRMATION");
        assert.equal(created.body.newEmail, NEW_EMAIL);
        assert.equal(created.body.appliesAt, null);
        assert.equal(Date.parse(String(created.body.expiresAt)) - rig.clock.now().getTime(), 48 * HOUR * 1000);
        assert.equal((await change(ana, { newEmail: "otro@example.test" })).status, 409);
        await sweep();
        assert.equal((await current(ana)).email.toString(), "ana@example.test");
        assert.equal(mailsTo(NEW_EMAIL).length, 1);
        assert.match(mailsTo(NEW_EMAIL)[0].text, /confirmar-correo-nuevo#token=/);
        assert.equal(mailsTo("ana@example.test").length, 0);
    }));

void test("R12: tres solicitudes por cuenta cada 30 días y cinco por administrador cada 24 horas", () =>
    withSupportWorld(async ({ rig, ana, change, asAdmin }) => {
        const cancel = (id: unknown) => asAdmin("DELETE", `/soporte/solicitudes/${String(id)}`);
        for (let index = 0; index < 3; index += 1) {
            const reply = await change(ana, { newEmail: `n${String(index)}@example.test` });
            assert.equal(reply.status, 201);
            assert.equal((await cancel(reply.body.id)).status, 204);
            rig.clock.advance(1);
        }
        assert.equal((await change(ana)).status, 429);
        for (let index = 0; index < 2; index += 1) {
            const target = await rig.addUser({ verified: true });
            assert.equal((await change(target, { newEmail: `m${String(index)}@example.test` })).status, 201);
        }
        const sixth = await rig.addUser({ verified: true });
        const limited = await change(sixth, { newEmail: "sexto@example.test" });
        assert.equal(limited.status, 429);
        assert.ok(Number(limited.headers.get("retry-after")) > 0);
        rig.clock.advance(24 * HOUR);
        assert.equal((await change(sixth, { newEmail: "sexto@example.test" })).status, 201);
        rig.clock.advance(29 * 24 * HOUR);
        assert.equal((await change(ana)).status, 201);
    }));

void test("R3, R25: consulta y listado dan lo necesario sin contraseñas, hashes, tokens ni enlaces", () =>
    withSupportWorld(async ({ admin, ana, link, change, asAdmin, sweep, rig }) => {
        const replies = [await link()];
        rig.clock.advance(5);
        const created = await change();
        await sweep();
        const account = await asAdmin("GET", `/soporte/usuarios/${ana.id}`);
        assert.equal(account.headers.get("cache-control"), "no-store");
        assert.deepEqual(
            {
                hasPassword: account.body.hasPassword,
                googleLinked: account.body.googleLinked,
                emailVerified: account.body.emailVerified,
                mailEnabled: account.body.mailEnabled,
                openRequest: (account.body.openRequest as { id: string }).id,
            },
            {
                hasPassword: true,
                googleLinked: false,
                emailVerified: true,
                mailEnabled: true,
                openRequest: created.body.id,
            },
        );
        const list = await asAdmin("GET", `/soporte/solicitudes?usuarioId=${ana.id}`);
        const data = list.body.data as Record<string, unknown>[];
        assert.equal(list.body.total, 2);
        assert.equal(data[0].id, created.body.id);
        assert.equal(data[0].reason, REASON);
        assert.deepEqual(data[0].requestedBy, { id: admin.id, name: "Persona" });
        assert.equal(data[1].status, "SENT");
        const filtered = await asAdmin("GET", "/soporte/solicitudes?estado=SENT&limit=1");
        assert.equal(filtered.body.total, 1);
        for (const query of ["estado=nada", "usuarioId=x", "otro=1", "page=0"]) {
            assert.equal((await asAdmin("GET", `/soporte/solicitudes?${query}`)).status, 400, query);
        }
        for (const reply of [...replies, created, account, list]) {
            assert.doesNotMatch(JSON.stringify(reply.body), NO_SECRETS);
            assert.doesNotMatch(JSON.stringify(reply.body), new RegExp(RIG_PASSWORD));
        }
    }));
