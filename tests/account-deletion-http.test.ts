import { GroupRole } from "../src/domain/enums.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import assert from "node:assert/strict";
import { User } from "../src/domain/entities/user.js";
import { UserRole } from "../src/domain/enums.js";
import { Email } from "../src/domain/value-objects/email.js";
import { startAccountRig } from "./support/account-rig.js";
import type { AccountRig, AccountRigOptions } from "./support/account-rig.js";
import {
    DELETION_PASSWORD,
    deleteAccount,
    deletionWorld,
    fetchApi,
    reasonsOf,
    sharedFigures,
    signUp,
} from "./support/account-deletion-world.js";
import type { DeletionApi, Member } from "./support/account-deletion-world.js";
import { remindUser, reminderDeps } from "./support/payment-reminders.js";
import { allSecurity } from "./support/security-audit.js";
import { joinByInvitation } from "./support/invitations.js";

const WRONG_PASSWORD = "No-es-la-clave-1";

interface Context {
    rig: AccountRig;
    api: DeletionApi;
    code: (member: Member) => Promise<string>;
    verify: (member: Member) => Promise<void>;
}

async function withRig(
    body: (context: Context) => Promise<void>,
    changeCode = true,
    realtime?: AccountRigOptions["realtime"],
): Promise<void> {
    const env = { ACCOUNT_EMAIL_RATE_LIMIT_IP_MAX: "1000" };
    const rig = await startAccountRig({ changeCode, env, realtime });
    const api = fetchApi(rig.app.baseURL);
    const verify = async (member: Member) => {
        const user = await rig.repos.userRepository.findById(member.id);
        assert.ok(user);
        await rig.repos.userRepository.save(user.verifyEmail(rig.clock.now()));
    };
    const code = async (member: Member) => {
        rig.clock.advance(61);
        const body = { purpose: "delete_account", currentPassword: DELETION_PASSWORD };
        assert.equal((await api("POST", "/auth/change-code", member.token, body)).status, 202);
        await rig.flush();
        return rig.lastCode();
    };
    try {
        await body({ rig, api, code, verify });
    } finally {
        await rig.close();
    }
}

const preview = async (api: DeletionApi, member: Member) =>
    (await api("GET", "/auth/account-deletion", member.token)).body as {
        codeRequired: boolean;
        blockers: { reason: string; groups: { id: string; name: string }[] }[];
        pending: {
            groupId: string;
            netInCents: number;
            openSettlements: number;
            openLoans: number;
            openDebts: number;
        }[];
    };

const audited = async (rig: AccountRig, action: string) =>
    (await allSecurity(rig.repos.auditLogRepository)).filter((record) => record.entry.action === action);

// Un administrador del sistema que no participa en nada: sin él, borrar al único sería el caso R5.
async function systemAdmin(api: DeletionApi, rig: AccountRig): Promise<Member> {
    const member = await signUp(api, "Raiz");
    const user = await rig.repos.userRepository.findById(member.id);
    assert.ok(user);
    await rig.repos.userRepository.save(user.withRole(UserRole.SYSTEM_ADMIN));
    return member;
}

void test("R1: la vista previa lista lo que queda abierto y lo que impide, sin cambiar nada", () =>
    withRig(async ({ api }) => {
        const world = await deletionWorld(api);
        const seen = await preview(api, world.ana);
        assert.equal(seen.codeRequired, true);
        assert.deepEqual(seen.blockers, []);
        assert.equal(seen.pending.length, 1);
        assert.equal(seen.pending[0].groupId, world.house);
        assert.ok(seen.pending[0].netInCents > 0);
        assert.equal(seen.pending[0].openLoans, 1);
        assert.equal(seen.pending[0].openDebts, 1);
        assert.deepEqual(await preview(api, world.ana), seen);
        assert.equal((await api("GET", "/auth/account-deletion")).status, 401);
        assert.equal((await api("PUT", "/auth/account-deletion", world.ana.token, {})).status, 405);
    }));

void test("R3, R8, R15, R16, R23, R24: con contraseña y código se elimina, se cierra todo y el correo queda libre", () =>
    withRig(async ({ rig, api, code, verify }) => {
        const ana = await signUp(api, "Ana");
        await rig.flush();
        await verify(ana);
        const issued = await code(ana);
        const reply = await fetch(`${rig.app.baseURL}/api/v1/auth/account-deletion`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                authorization: `Bearer ${ana.token}`,
                cookie: `zx_refresh=${ana.refresh}`,
                origin: rig.app.baseURL,
            },
            body: JSON.stringify({ currentPassword: DELETION_PASSWORD, code: issued }),
        });
        assert.equal(reply.status, 204);
        assert.match(reply.headers.get("set-cookie") ?? "", /zx_refresh=;/);
        await rig.flush();
        const gone = await rig.repos.userRepository.findById(ana.id);
        assert.equal(gone?.isDeleted(), true);
        assert.equal(gone.name, "Usuario eliminado");

        assert.equal((await api("GET", "/auth/me", ana.token)).status, 401);
        const refresh = { refreshToken: ana.refresh };
        assert.equal((await api("POST", "/auth/refresh-token", undefined, refresh)).status, 401);
        const login = { email: ana.email, password: DELETION_PASSWORD };
        assert.equal((await api("POST", "/auth/login", undefined, login)).status, 401);
        const mails = rig.mailer.sent.length;
        assert.equal((await api("POST", "/auth/password-recovery", undefined, { email: ana.email })).status, 202);
        await rig.flush();
        assert.equal(rig.mailer.sent.length, mails);

        const notice = rig.mailer.sent[mails - 1];
        assert.equal(notice.to, ana.email);
        assert.match(notice.subject, /se eliminó/);
        const [entry, ...rest] = await audited(rig, "auth.account_deleted");
        assert.equal(rest.length, 0);
        assert.equal(entry.entry.actorId, ana.id);
        assert.doesNotMatch(JSON.stringify(entry), new RegExp(`${ana.email}|${issued}|${DELETION_PASSWORD}|Ana`));
        const again = { email: ana.email, password: DELETION_PASSWORD, name: "Ana" };
        assert.equal((await api("POST", "/auth/register", undefined, again)).status, 201);
    }));

void test("R2, R4: sin contraseña, código o correo confirmado no se modifica nada", () =>
    withRig(async ({ rig, api, code, verify }) => {
        const ana = await signUp(api, "Ana");
        await rig.flush();
        const remove = (body: unknown) => api("POST", "/auth/account-deletion", ana.token, body);
        const good = { currentPassword: DELETION_PASSWORD };
        const unverified = await remove(good);
        assert.equal(unverified.status, 422);
        assert.equal(reasonsOf(unverified.body)[0].reason, "email_not_verified");
        await verify(ana);
        const wrong = await remove({ currentPassword: WRONG_PASSWORD });
        assert.equal(reasonsOf(wrong.body)[0].reason, "current_password_incorrect");
        const missing = await remove(good);
        assert.equal(reasonsOf(missing.body)[0].reason, "code_required");
        const issued = await code(ana);
        const other = issued === "000000" ? "000001" : "000000";
        const rejected = await remove({ ...good, code: other });
        assert.equal(reasonsOf(rejected.body)[0].reason, "code_invalid_or_expired");
        assert.equal((await remove({ ...good, extra: 1 })).status, 400);
        assert.equal((await rig.repos.userRepository.findById(ana.id))?.isDeleted(), false);
        assert.equal((await api("GET", "/auth/me", ana.token)).status, 200);
        for (let index = 0; index < 5; index += 1) await remove({ currentPassword: WRONG_PASSWORD });
        assert.equal((await remove({ ...good, code: issued })).status, 429);
    }));

void test("R5: el único administrador del sistema recibe 409 y su código sigue sirviendo", () =>
    withRig(async ({ rig, api, code, verify }) => {
        const root = await systemAdmin(api, rig);
        await rig.flush();
        await verify(root);
        assert.deepEqual((await preview(api, root)).blockers, [{ reason: "last_system_admin", groups: [] }]);
        const issued = await code(root);
        const blocked = await deleteAccount(api, root, issued);
        assert.equal(blocked.status, 409);
        assert.equal(reasonsOf(blocked.body)[0].reason, "last_system_admin");
        assert.equal((await audited(rig, "auth.account_deletion_blocked")).length, 1);
        await systemAdmin(api, rig);
        assert.equal((await deleteAccount(api, root, issued)).status, 204);
    }));

void test("R6: la única administradora de un hogar compartido recibe 409 con el hogar, sin gastar el código", () =>
    withRig(async ({ rig, api, code, verify }) => {
        const ana = await signUp(api, "Ana");
        const beto = await signUp(api, "Beto");
        await rig.flush();
        await verify(ana);
        const house = String((await api("POST", "/grupohogares", ana.token, { name: "Casa" })).body.id);
        await joinByInvitation(
            (path, body) => api("POST", path, ana.token, body),
            (path, body) => api("POST", path, beto.token, body),
            house,
            "MEMBER",
            "",
        );
        assert.deepEqual((await preview(api, ana)).blockers, [
            { reason: "last_group_admin", groups: [{ id: house, name: "Casa" }] },
        ]);
        const issued = await code(ana);
        const blocked = await deleteAccount(api, ana, issued);
        assert.equal(blocked.status, 409);
        assert.equal(reasonsOf(blocked.body)[0].reason, "last_group_admin");
        assert.equal(reasonsOf(blocked.body)[0].groupId, house);
        const promote = { role: "GROUP_ADMIN" };
        await api("PATCH", `/grupohogares/${house}/miembros/${beto.id}`, ana.token, promote);
        assert.equal((await deleteAccount(api, ana, issued)).status, 204);
    }));

void test("R7: si el borrado falla a la mitad, la cuenta, los datos, las sesiones y el código siguen", () =>
    withRig(async ({ rig, api, code, verify }) => {
        const world = await deletionWorld(api);
        await rig.flush();
        await verify(world.ana);
        const issued = await code(world.ana);
        const accounts = rig.repos.accountRepository;
        const original = accounts.deleteByUser.bind(accounts);
        accounts.deleteByUser = () => Promise.reject(new Error("fallo inyectado"));
        assert.equal((await deleteAccount(api, world.ana, issued)).status, 500);
        accounts.deleteByUser = original;
        assert.equal((await rig.repos.userRepository.findById(world.ana.id))?.name, "Ana");
        assert.equal((await accounts.findByUser(world.ana.id)).length, 2);
        assert.equal((await rig.repos.contactRepository.countByOwner(world.ana.id)).total, 1);
        assert.equal((await api("GET", "/auth/me", world.ana.token)).status, 200);
        const refresh = { refreshToken: world.ana.refresh };
        assert.equal((await api("POST", "/auth/refresh-token", undefined, refresh)).status, 200);
        assert.equal((await deleteAccount(api, world.ana, issued)).status, 204);
    }));

void test("R9, R10, R11, R12, R13, R14: se borra lo privado y lo compartido queda igual para los demás", () =>
    withRig(async ({ rig, api }) => {
        const world = await deletionWorld(api);
        const { ana, beto, house, solo, other } = world;
        const before = await sharedFigures(api, world);
        const inbox = async () => (await api("GET", "/notificaciones", beto.token)).body.data as { message: string }[];
        await rig.flush();
        assert.ok((await inbox()).some((notification) => notification.message.includes("Ana")));
        const { repos } = rig;
        assert.equal((await deleteAccount(api, ana)).status, 204);

        assert.deepEqual(await repos.accountRepository.findByUser(ana.id), []);
        assert.deepEqual(await repos.contactRepository.countByOwner(ana.id), { active: 0, total: 0 });
        assert.deepEqual(await repos.personalDebtRepository.findIdsByCreditor(ana.id), []);
        assert.deepEqual(await repos.recurringPaymentRepository.findAllByUser(ana.id), []);
        assert.deepEqual((await repos.userPreferencesRepository.findByUser(ana.id)).explicit, {});

        assert.deepEqual(await sharedFigures(api, world), before);
        assert.equal((await repos.groupMembershipRepository.find(house, ana.id))?.role, "MEMBER");
        assert.equal(await repos.groupMembershipRepository.find(other, ana.id), null);
        assert.equal(await repos.groupRepository.findById(solo), null);
        const messages = (await inbox()).map((notification) => notification.message);
        assert.ok(messages.length > 0);
        assert.ok(messages.every((message) => !/\bAna\b/.test(message)));
        assert.ok(messages.some((message) => message.includes("Usuario eliminado")));
        const events = await repos.eventRepository.readAfter(0, 1000);
        const own = events.filter(({ event }) => event.actorId === ana.id);
        assert.ok(own.length > 0);
        assert.ok(own.every(({ event }) => event.groupId !== null && event.ipAddress === null));
    }, false));

void test("R15, R17, R18, R19, R20: después nadie puede meter a la cuenta en nada nuevo, y lo abierto se cierra", () =>
    withRig(async ({ rig, api }) => {
        const world = await deletionWorld(api);
        const { ana, beto, house, other, categoryId } = world;
        const root = await systemAdmin(api, rig);
        assert.equal((await deleteAccount(api, ana)).status, 204);
        const b = beto.token;

        const members = (await api("GET", `/grupohogares/${house}/miembros`, b)).body as {
            data?: { userId: string }[];
        };
        const rows = (Array.isArray(members) ? members : members.data) as Record<string, unknown>[];
        const gone = rows.find((row) => row.userId === ana.id);
        assert.deepEqual([gone?.name, gone?.email, gone?.deleted], ["Usuario eliminado", null, true]);

        const users = (await api("GET", "/usuarios?limit=100", root.token)).body.data as { id: string }[];
        assert.ok(!users.some((user) => user.id === ana.id));
        assert.equal((await api("GET", `/usuarios/${ana.id}`, root.token)).status, 404);
        const role = { role: "MEMBER" };
        assert.equal((await api("PATCH", `/usuarios/${ana.id}/rol`, root.token, role)).status, 404);
        assert.equal((await api("DELETE", `/usuarios/${ana.id}`, root.token)).status, 404);

        const invitation = await api("POST", `/grupohogares/${other}/invitaciones`, b, {});
        assert.equal(invitation.status, 201);
        const code = { code: invitation.body.code };
        assert.equal((await api("POST", "/invitaciones/aceptar", ana.token, code)).status, 401);
        const spend = await api("POST", "/gastos/repartir", b, {
            groupId: house,
            categoryId,
            description: "nuevo",
            amountInCents: 1_000,
            splitType: "equal",
            participants: [{ userId: ana.id }, { userId: beto.id }],
        });
        assert.equal(reasonsOf(spend.body)[0].reason, "not_a_member");
        const loan = { groupId: house, lenderId: beto.id, borrowerId: ana.id, amountInCents: 100, description: "x" };
        assert.equal((await api("POST", "/prestamos", b, loan)).status, 422);
        const debt = {
            groupId: house,
            debtorId: ana.id,
            concept: "x",
            amountInCents: 100,
            source: { type: "NEW_EXPENSE", categoryId, description: "x", spentInCents: 200 },
        };
        const headers = { "Idempotency-Key": "borrado-deuda-0001" };
        assert.equal((await api("POST", "/deudas-hogar", b, debt, headers)).status, 422);

        const paid = await api("POST", `/prestamos/${world.loan}/abonos`, b, { amountInCents: 500 });
        assert.equal(paid.status, 201);
        const owed = (await api("GET", `/grupos/${house}/deudas`, b)).body;
        const debts = (Array.isArray(owed) ? owed : owed.data) as {
            debtorId: string;
            creditorId: string;
            amountInCents: number;
        }[];
        const open = debts.find((row) => row.debtorId === beto.id && row.creditorId === ana.id);
        assert.ok(open, JSON.stringify(owed));
        const settle = (fromUserId: string, toUserId: string, amountInCents: number) =>
            api("POST", "/liquidaciones", b, { groupId: house, fromUserId, toUserId, amountInCents });
        assert.equal((await settle(ana.id, beto.id, 100)).status, 409);
        assert.equal((await settle(beto.id, ana.id, open.amountInCents + 1)).status, 409);
        const created = await settle(beto.id, ana.id, open.amountInCents);
        assert.equal(created.status, 201);
        const raise = { amountInCents: open.amountInCents + 1 };
        const updated = await api("PATCH", `/liquidaciones/${String(created.body.id)}`, b, raise);
        assert.equal(updated.status, 409);

        const settlement = `/liquidaciones/${String(created.body.id)}`;
        for (const step of ["notificada", "pagada_en_revision", "verificada_liquidada"]) {
            const moved = await api("PATCH", `${settlement}/${step}`, b, {});
            assert.equal(moved.status, 200, `${step}: ${JSON.stringify(moved.body)}`);
        }
        const collect = `/deudas-hogar/${world.homeDebt}/cobros`;
        const share = { amountInCents: 100 };
        // Quien debe nunca se da por cobrado: la cierra un gestor que no sea parte de la deuda.
        assert.equal((await api("POST", collect, b, share, headers)).status, 403);
        await rig.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: house, userId: root.id, role: GroupRole.GROUP_ADMIN }),
        );
        const collected = await api("POST", collect, root.token, share, headers);
        assert.equal(collected.status, 201, JSON.stringify(collected.body));
        const resplit = await api("PATCH", `/gastos/${world.expense}`, b, {
            amountInCents: 12_000,
            split: [
                { userId: ana.id, amountInCents: 6_000 },
                { userId: beto.id, amountInCents: 6_000 },
            ],
        });
        assert.equal(resplit.status, 200, JSON.stringify(resplit.body));
        const inbox = await rig.repos.notificationRepository.search({ userId: ana.id, page: 1, limit: 10 });
        assert.deepEqual(inbox.items, []);
    }, false));

void test("R5, R6: dos administradores que se borran a la vez no dejan el sistema ni el hogar sin ninguno", () =>
    withRig(async ({ rig, api }) => {
        const first = await systemAdmin(api, rig);
        const second = await systemAdmin(api, rig);
        const house = String((await api("POST", "/grupohogares", first.token, { name: "Casa" })).body.id);
        await joinByInvitation(
            (path, body) => api("POST", path, first.token, body),
            (path, body) => api("POST", path, second.token, body),
            house,
            "MEMBER",
            "",
        );
        await api("PATCH", `/grupohogares/${house}/miembros/${second.id}`, first.token, { role: "GROUP_ADMIN" });
        const replies = await Promise.all([deleteAccount(api, first), deleteAccount(api, second)]);
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [204, 409]);
    }, false));

void test("R22, R25: el administrador borra a otra cuenta sin contraseña y conserva sus 403, 404 y 409", () =>
    withRig(async ({ rig, api }) => {
        const root = await systemAdmin(api, rig);
        const ana = await signUp(api, "Ana");
        const beto = await signUp(api, "Beto");
        const house = String((await api("POST", "/grupohogares", ana.token, { name: "Casa" })).body.id);
        await joinByInvitation(
            (path, body) => api("POST", path, ana.token, body),
            (path, body) => api("POST", path, beto.token, body),
            house,
            "MEMBER",
            "",
        );
        await api("POST", "/cuentas", ana.token, { name: "Débito", type: "DEBIT" });
        assert.equal((await preview(api, ana)).codeRequired, false);
        assert.equal((await api("DELETE", `/usuarios/${ana.id}`, beto.token)).status, 403);
        assert.equal((await api("DELETE", `/usuarios/${root.id}`, root.token)).status, 409);
        const blocked = await api("DELETE", `/usuarios/${ana.id}`, root.token);
        assert.equal(blocked.status, 409);
        assert.equal(reasonsOf(blocked.body)[0].groupId, house);
        const [refused] = await audited(rig, "auth.account_deletion_blocked");
        assert.deepEqual([refused.entry.actorId, refused.entry.ipAddress], [root.id, null]);
        await api("PATCH", `/grupohogares/${house}/miembros/${beto.id}`, ana.token, { role: "GROUP_ADMIN" });
        assert.equal((await api("DELETE", `/usuarios/${ana.id}`, root.token)).status, 204);
        assert.deepEqual(await rig.repos.accountRepository.findByUser(ana.id), []);
        const [entry] = await audited(rig, "auth.account_deleted");
        assert.deepEqual([entry.entry.actorId, entry.entry.entityId, entry.entry.ipAddress], [root.id, ana.id, null]);
    }, false));

const disconnected: string[] = [];

void test("R17, R21: al eliminar se cae la sesión de tiempo real y una tarea de correo encolada no escribe a la cuenta", () =>
    withRig(
        async ({ rig, api }) => {
            const ana = await signUp(api, "Ana");
            await rig.flush();
            assert.equal((await deleteAccount(api, ana)).status, 204);
            await rig.flush();
            assert.deepEqual(disconnected, [ana.id]);
            const mails = rig.mailer.sent.length;
            await rig.dispatcher.dispatch({ kind: "reset_password", userId: ana.id });
            await rig.flush();
            assert.equal(rig.mailer.sent.length, mails);
            assert.equal((await api("GET", "/auth/me", ana.token)).status, 401);
        },
        false,
        { disconnectToken: () => undefined, disconnectUser: (userId) => void disconnected.push(userId) },
    ));

void test("R3, R8: nadie puede tomar un correo del dominio reservado, ni por registro, alta o cambio", () =>
    withRig(async ({ rig, api }) => {
        const root = await systemAdmin(api, rig);
        const ana = await signUp(api, "Ana");
        const taken = `Deleted+${ana.id}@Deleted.Invalid`;
        const account = { email: taken, password: DELETION_PASSWORD, name: "Intruso" };
        assert.equal((await api("POST", "/auth/register", undefined, account)).status, 400);
        assert.equal((await api("POST", "/usuarios", root.token, { ...account, role: "MEMBER" })).status, 400);
        for (const actor of [ana, root]) {
            const change = { email: taken, currentPassword: DELETION_PASSWORD };
            assert.equal((await api("PATCH", `/usuarios/${ana.id}`, actor.token, change)).status, 400);
        }
        assert.equal(await rig.repos.userRepository.findByEmail(taken.toLowerCase()), null);
    }, false));

void test("R3, R22: una fila que ya ocupe la dirección reservada no impide el borrado", () =>
    withRig(async ({ rig, api }) => {
        const ana = await signUp(api, "Ana");
        const reserved = `deleted+${ana.id}@deleted.invalid`;
        const squatter = User.restore({
            id: randomUUID(),
            email: Email.create(reserved),
            passwordHash: "x",
            name: "Intruso",
            createdAt: new Date(),
        });
        await rig.repos.userRepository.save(squatter);
        assert.equal((await deleteAccount(api, ana)).status, 204);
        const gone = await rig.repos.userRepository.findById(ana.id);
        assert.equal(gone?.isDeleted(), true);
        assert.notEqual(gone.email.toString(), reserved);
        assert.ok(gone.email.isReserved());
    }, false));

const comment = { type: "BUG", message: "Se cierra la pantalla al guardar" };

const commentsBy = async (rig: AccountRig, userId: string) =>
    (await rig.repos.feedbackRepository.search({ page: 1, limit: 100 })).items.filter((item) => item.userId === userId)
        .length;

void test("N96 R12: al borrar la cuenta propia o por el administrador se van sus comentarios en cualquier estado", () =>
    withRig(async ({ rig, api, code, verify }) => {
        const root = await systemAdmin(api, rig);
        const ana = await signUp(api, "Ana");
        const beto = await signUp(api, "Beto");
        await rig.flush();
        await verify(ana);
        for (const member of [ana, beto]) {
            assert.equal((await api("POST", "/comentarios", member.token, comment)).status, 201);
            assert.equal((await api("POST", "/comentarios", member.token, comment)).status, 201);
        }
        const [first] = (await rig.repos.feedbackRepository.search({ page: 1, limit: 100, order: "asc" })).items;
        await api("PATCH", `/comentarios/${first.id}`, root.token, { status: "RESOLVED" });

        assert.equal((await deleteAccount(api, ana, await code(ana))).status, 204);
        assert.deepEqual([await commentsBy(rig, ana.id), await commentsBy(rig, beto.id)], [0, 2]);
        assert.equal((await api("POST", "/comentarios", ana.token, comment)).status, 401);

        assert.equal((await api("DELETE", `/usuarios/${beto.id}`, root.token)).status, 204);
        assert.equal(await commentsBy(rig, beto.id), 0);
    }));

void test("N96 R12: un borrado rechazado o revertido conserva los comentarios", () =>
    withRig(async ({ rig, api, code, verify }) => {
        const root = await systemAdmin(api, rig);
        await rig.flush();
        await verify(root);
        assert.equal((await api("POST", "/comentarios", root.token, comment)).status, 201);
        const issued = await code(root);
        assert.equal((await deleteAccount(api, root, issued)).status, 409);
        assert.equal(await commentsBy(rig, root.id), 1);

        await systemAdmin(api, rig);
        const accounts = rig.repos.accountRepository;
        const original = accounts.deleteByUser.bind(accounts);
        accounts.deleteByUser = () => Promise.reject(new Error("fallo inyectado"));
        assert.equal((await deleteAccount(api, root, issued)).status, 500);
        accounts.deleteByUser = original;
        assert.equal(await commentsBy(rig, root.id), 1);
    }));

void test("N65 R16, R18: se borran sus recordatorios y en los ajenos se sustituye su nombre sin cambiar de plantilla", () =>
    withRig(async ({ rig, api }) => {
        const world = await deletionWorld(api);
        const { ana, beto, homeDebt, today } = world;
        const path = `/deudas-hogar/${homeDebt}/vencimiento`;
        assert.equal((await api("PATCH", path, ana.token, { dueDate: today })).status, 200);
        await rig.flush();
        const deps = reminderDeps(rig.repos, { now: () => new Date(`${today}T18:00:00Z`) });
        await remindUser(deps, { userId: ana.id });
        await remindUser(deps, { userId: beto.id });
        const reminderOf = async (userId: string) =>
            (await rig.repos.notificationRepository.search({ userId, page: 1, limit: 100 })).items.filter(
                (item) => item.dueDate !== null && item.householdDebtId === homeDebt,
            );
        assert.equal((await reminderOf(ana.id)).length, 1);
        const [before] = await reminderOf(beto.id);
        assert.ok(before.message.includes("a Ana;"));

        assert.equal((await deleteAccount(api, ana)).status, 204);
        assert.deepEqual(await reminderOf(ana.id), []);
        const [after] = await reminderOf(beto.id);
        assert.equal(after.type, "DEBT_PAYMENT_REMINDER");
        assert.equal(after.message, before.message.replace("a Ana;", "a Usuario eliminado;"));
        await remindUser(deps, { userId: ana.id });
        assert.deepEqual(await reminderOf(ana.id), []);
    }, false));

void test("N104 R16: al borrar la cuenta propia o por el administrador se va su marca de novedades vistas", () =>
    withRig(async ({ rig, api, code, verify }) => {
        const root = await systemAdmin(api, rig);
        const ana = await signUp(api, "Ana");
        const beto = await signUp(api, "Beto");
        await rig.flush();
        await verify(ana);
        const body = { through: "2020-01-01T00:00:00.000Z" };
        for (const member of [ana, beto]) {
            assert.equal((await api("PUT", "/novedades/vista", member.token, body)).status, 204);
        }
        const markOf = (member: Member) => rig.repos.releaseNoteRepository.findSeen(member.id);

        assert.equal((await deleteAccount(api, ana, await code(ana))).status, 204);
        assert.equal(await markOf(ana), null);
        assert.notEqual(await markOf(beto), null);
        assert.equal((await api("PUT", "/novedades/vista", ana.token, body)).status, 401);

        assert.equal((await api("DELETE", `/usuarios/${beto.id}`, root.token)).status, 204);
        assert.equal(await markOf(beto), null);
    }));
