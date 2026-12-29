import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { hashInvitationCode, normalizeInvitationCode } from "../src/application/invitation-code.js";
import { InvitationThrottle } from "../src/application/invitation-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { WriteQuota } from "../src/application/write-quota.js";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { captureConsole } from "./support/auth-support.js";
import { errorCode, rows, withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp, Reply } from "./support/entities-support.js";

const { MEMBER, READER, GROUP_ADMIN } = GroupRole;
const PREVIEW = "/api/v1/invitaciones/consultar";
const ACCEPT = "/api/v1/invitaciones/aceptar";
const WEEK_MS = 7 * 86_400_000;
const unlimited = { maxPerUser: 0, maxPerIp: 0 };

const base = (groupId: string): string => `/api/v1/grupohogares/${groupId}/invitaciones`;
const failure = (reply: Reply): unknown[] => [reply.status, errorCode(reply)];

async function home(app: EntitiesApp) {
    const owner = await app.actor();
    const guest = await app.actor();
    const group = await app.seedGroup(owner.user);
    return { owner, guest, group };
}

async function invite(app: EntitiesApp, groupId: string, owner: Actor, role?: GroupRole): Promise<Body> {
    const reply = await app.call("POST", base(groupId), owner, role ? { role } : {});
    assert.equal(reply.status, 201, JSON.stringify(reply.body));
    return reply.body;
}

const membership = (app: EntitiesApp, groupId: string, who: Actor) =>
    app.repos.groupMembershipRepository.find(groupId, who.user.id);

void test("N100 R1, R2: crear responde 201 con el código, que solo se guarda cifrado", async () => {
    await withEntities(async (app) => {
        const { owner, group } = await home(app);
        const reply = await app.call("POST", base(group.id), owner, {});
        assert.equal(reply.status, 201);
        assert.equal(reply.headers.get("cache-control"), "no-store");
        assert.deepEqual(Object.keys(reply.body).sort(), ["code", "createdAt", "expiresAt", "id", "role"]);
        assert.equal(reply.body.role, MEMBER);
        const code = String(reply.body.code);
        assert.match(code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
        assert.equal(Date.parse(String(reply.body.expiresAt)) - Date.parse(String(reply.body.createdAt)), WEEK_MS);
        const stored = await app.repos.householdInvitationRepository.findById(String(reply.body.id));
        assert.equal(stored?.codeHash, hashInvitationCode(normalizeInvitationCode(code) ?? ""));
        assert.doesNotMatch(JSON.stringify(stored), new RegExp(code.replaceAll("-", "")));
    });
});

void test("N100 R1, R3, R5, R6: solo administra invitaciones un administrador no Lector y nunca concede administrar", async () => {
    await withEntities(async (app) => {
        const { owner, group } = await home(app);
        const member = await app.actor();
        const reader = await app.actor(UserRole.READER);
        const stranger = await app.actor();
        const system = await app.actor(UserRole.SYSTEM_ADMIN);
        await app.repos.groupMembershipRepository.save(
            new GroupMembership({ groupId: group.id, userId: member.user.id, role: MEMBER }),
        );
        const readerGroup = await app.seedGroup(reader.user);
        const invitation = await invite(app, group.id, owner);

        for (const actor of [member, reader, stranger, system]) {
            for (const [method, path, body] of [
                ["POST", base(group.id), {}],
                ["GET", base(group.id)],
                ["DELETE", `${base(group.id)}/${String(invitation.id)}`],
            ] as const) {
                assert.equal((await app.call(method, path, actor, body)).status, 403, `${method} ${path}`);
            }
        }
        assert.equal((await app.call("POST", base(readerGroup.id), reader, {})).status, 403);
        for (const role of [GROUP_ADMIN, "BOSS"]) {
            assert.equal((await app.call("POST", base(group.id), owner, { role })).status, 400, role);
        }
        assert.equal((await invite(app, group.id, owner, READER)).role, READER);
        await app.repos.groupRepository.softDelete(group.id, new Date());
        assert.equal((await app.call("POST", base(group.id), owner, {})).status, 404);
        assert.equal((await app.call("GET", base(group.id), owner)).status, 404);
    });
});

void test("N100 R5, R6: el listado trae las vigentes de la más nueva a la más antigua sin código; revocar es repetible", async () => {
    let now = Date.parse("2026-12-01T00:00:00.000Z");
    await withEntities(
        async (app) => {
            const { owner, guest, group } = await home(app);
            const other = await app.seedGroup(owner.user);
            const expired = await invite(app, group.id, owner);
            now += WEEK_MS;
            const used = await invite(app, group.id, owner);
            const revoked = await invite(app, group.id, owner);
            const older = await invite(app, group.id, owner);
            now += 1000;
            const newer = await invite(app, group.id, owner, READER);
            assert.equal((await app.call("POST", ACCEPT, guest, { code: used.code })).status, 200);
            const remove = (id: unknown, groupId = group.id) =>
                app.call("DELETE", `${base(groupId)}/${String(id)}`, owner);
            assert.equal((await remove(revoked.id)).status, 204);

            const listed = await app.call("GET", base(group.id), owner);
            assert.equal(listed.status, 200);
            assert.deepEqual(
                rows(listed.body).map((row) => row.id),
                [newer.id, older.id],
            );
            assert.deepEqual(rows(listed.body)[0], {
                id: newer.id,
                role: READER,
                createdAt: newer.createdAt,
                expiresAt: newer.expiresAt,
                createdBy: { userId: owner.user.id, name: owner.user.name },
            });
            for (const id of [revoked.id, used.id, expired.id]) assert.equal((await remove(id)).status, 204);
            for (const id of [randomUUID(), "1"]) assert.equal((await remove(id)).status, 404);
            assert.equal((await remove(newer.id, other.id)).status, 404);
            assert.equal(rows((await app.call("GET", base(group.id), owner)).body).length, 2);
        },
        { now: () => new Date(now) },
    );
});

void test("N100 R7: 10 vigentes por hogar o el hogar lleno responden limit_reached", async () => {
    await withEntities(async (app) => {
        const { owner, group } = await home(app);
        const created = [];
        for (let index = 0; index < 10; index += 1) created.push(await invite(app, group.id, owner));
        const over = await app.call("POST", base(group.id), owner, {});
        assert.deepEqual(failure(over), [409, "limit_reached"]);
        assert.match(JSON.stringify(over.body), /"resource":"household_invitations","limit":10/);
        await app.call("DELETE", `${base(group.id)}/${String(created[0].id)}`, owner);
        await invite(app, group.id, owner);
    });
    await withEntities(
        async (app) => {
            const { owner, guest, group } = await home(app);
            const first = await invite(app, group.id, owner);
            assert.equal((await app.call("POST", ACCEPT, guest, { code: first.code })).status, 200);
            const over = await app.call("POST", base(group.id), owner, {});
            assert.deepEqual(failure(over), [409, "limit_reached"]);
            assert.match(JSON.stringify(over.body), /"resource":"household_members","limit":2/);
        },
        { limits: { household_members: 2 } },
    );
});

void test("N100 R8, R9, R10: consultar no cambia nada y aceptar crea la pertenencia con el rol concedido", async () => {
    await withEntities(async (app) => {
        const { owner, guest, group } = await home(app);
        const invitation = await invite(app, group.id, owner, READER);
        const code = String(invitation.code);
        const typed = `  ${code.toLowerCase().replaceAll("-", " ")} `;

        const preview = await app.call("POST", PREVIEW, guest, { code: typed });
        assert.equal(preview.status, 200);
        assert.equal(preview.headers.get("cache-control"), "no-store");
        assert.deepEqual(preview.body, {
            household: { name: group.name },
            invitedBy: { name: owner.user.name },
            role: READER,
            expiresAt: invitation.expiresAt,
            alreadyMember: false,
        });
        assert.equal(await membership(app, group.id, guest), null);
        assert.equal((await app.call("POST", PREVIEW, owner, { code })).body.alreadyMember, true);

        const accepted = await app.call("POST", ACCEPT, guest, { code: typed });
        assert.equal(accepted.status, 200);
        const view = await app.call("GET", `/api/v1/grupohogares/${group.id}`, guest);
        assert.deepEqual(accepted.body, view.body);
        assert.deepEqual([accepted.body.myRole, accepted.body.memberCount], [READER, 2]);
        const stored = await app.repos.householdInvitationRepository.findById(String(invitation.id));
        assert.equal(stored?.usedBy, guest.user.id);
    });
});

void test("N100 R11: todo código no utilizable responde el mismo 404", async () => {
    let now = Date.parse("2026-12-01T00:00:00.000Z");
    await withEntities(
        async (app) => {
            const { owner, guest, group } = await home(app);
            const other = await app.actor();
            const expired = await invite(app, group.id, owner);
            now += WEEK_MS;
            const revoked = await invite(app, group.id, owner);
            await app.call("DELETE", `${base(group.id)}/${String(revoked.id)}`, owner);
            const used = await invite(app, group.id, owner);
            await app.call("POST", ACCEPT, other, { code: used.code });

            const gone = await app.seedGroup(owner.user);
            const orphan = await invite(app, gone.id, owner);
            await app.repos.groupRepository.softDelete(gone.id, new Date());

            const second = await app.actor();
            const demoted = await app.seedGroup(owner.user, [[second.user, GROUP_ADMIN]]);
            const stale = await invite(app, demoted.id, second);
            await app.call("PATCH", `/api/v1/grupohogares/${demoted.id}/miembros/${second.user.id}`, owner, {
                role: MEMBER,
            });

            const codes = ["nada", "0000-0000-0000", expired.code, revoked.code, used.code, orphan.code, stale.code];
            const expected = (await app.call("POST", PREVIEW, guest, { code: "0000-0000-0000" })).body;
            for (const path of [PREVIEW, ACCEPT]) {
                for (const code of codes) {
                    const reply = await app.call("POST", path, guest, { code });
                    assert.deepEqual(failure(reply), [404, "invitation_not_available"], `${path} ${String(code)}`);
                    assert.deepEqual(reply.body, expected);
                }
            }
            for (const body of [{}, { code: 1 }, { code: "A".repeat(41) }, { code: "x", extra: 1 }]) {
                assert.equal((await app.call("POST", ACCEPT, guest, body)).status, 400, JSON.stringify(body));
            }
        },
        {
            now: () => new Date(now),
            invitationThrottle: new InvitationThrottle(new MemoryLoginAttemptStore(), unlimited),
        },
    );
});

void test("N100 R12: repetir la aceptación responde 200 y quien ya es miembro no consume el código", async () => {
    await withEntities(async (app) => {
        const { owner, guest, group } = await home(app);
        const first = await invite(app, group.id, owner);
        const accept = (who: Actor, code: unknown) => app.call("POST", ACCEPT, who, { code });
        assert.equal((await accept(guest, first.code)).status, 200);
        const again = await accept(guest, first.code);
        assert.deepEqual([again.status, again.body.memberCount], [200, 2]);

        const spare = await invite(app, group.id, owner);
        assert.deepEqual(failure(await accept(guest, spare.code)), [409, "conflict"]);
        assert.deepEqual(failure(await accept(owner, spare.code)), [409, "conflict"]);
        const newcomer = await app.actor();
        assert.equal((await accept(newcomer, spare.code)).status, 200);

        await app.call("DELETE", `/api/v1/grupohogares/${group.id}/miembros/${guest.user.id}`, guest);
        assert.deepEqual(failure(await accept(guest, first.code)), [404, "invitation_not_available"]);
    });
});

void test("N100 R13: los topes se comprueban al aceptar sin consumir el código", async () => {
    await withEntities(
        async (app) => {
            const { owner, guest, group } = await home(app);
            const late = await app.actor();
            const first = await invite(app, group.id, owner);
            const second = await invite(app, group.id, owner);
            const own = await app.seedGroup(guest.user);
            const full = await app.call("POST", ACCEPT, guest, { code: first.code });
            assert.deepEqual(failure(full), [409, "limit_reached"]);
            assert.match(JSON.stringify(full.body), /"resource":"households","limit":1/);
            await app.repos.groupRepository.softDelete(own.id, new Date());

            assert.equal((await app.call("POST", ACCEPT, guest, { code: first.code })).status, 200);
            const crowded = await app.call("POST", ACCEPT, late, { code: second.code });
            assert.deepEqual(failure(crowded), [409, "limit_reached"]);
            assert.match(JSON.stringify(crowded.body), /"resource":"household_members","limit":2/);
            const stored = await app.repos.householdInvitationRepository.findById(String(second.id));
            assert.equal(stored?.usedAt, null);
        },
        { limits: { households: 1, household_members: 2 } },
    );
});

void test("N100 R15: se frenan juntos consultar y aceptar por usuario y por IP, con Retry-After", async () => {
    const throttle = new InvitationThrottle(new MemoryLoginAttemptStore(), { maxPerUser: 2, maxPerIp: 3 });
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            const beto = await app.actor();
            const attempt = (who: Actor, path: string, ip: string) =>
                app.call("POST", path, who, { code: "0000-0000-0000" }, { "x-forwarded-for": ip });

            assert.equal((await attempt(ana, PREVIEW, "2001:db8:1:1::1")).status, 404);
            assert.equal((await attempt(ana, ACCEPT, "2001:db8:1:1::2")).status, 404);
            const limited = await attempt(ana, PREVIEW, "203.0.113.9");
            assert.deepEqual(failure(limited), [429, "too_many_requests"]);
            assert.ok(Number(limited.headers.get("retry-after")) > 0);
            assert.equal((await attempt(beto, PREVIEW, "2001:db8:1:1::3")).status, 404);
            assert.equal((await attempt(beto, ACCEPT, "2001:db8:1:1::4")).status, 429);
        },
        { invitationThrottle: throttle, trustProxy: 1 },
    );
});

void test("N100 R15: los valores por defecto son 20 y 60, 0 desactiva y un almacén caído deja pasar", async () => {
    const throttle = new InvitationThrottle(new MemoryLoginAttemptStore());
    for (let index = 0; index < 20; index += 1) await throttle.assertAllowed("ana", "203.0.113.1");
    await assert.rejects(throttle.assertAllowed("ana", "203.0.113.2"));
    for (let index = 0; index < 40; index += 1) await throttle.assertAllowed(`u${String(index)}`, "203.0.113.1");
    await assert.rejects(throttle.assertAllowed("zoe", "203.0.113.1"));

    const off = new InvitationThrottle(new MemoryLoginAttemptStore(), unlimited);
    for (let index = 0; index < 100; index += 1) await off.assertAllowed("ana", "203.0.113.1");

    const broken = new MemoryLoginAttemptStore();
    broken.increment = () => Promise.reject(new Error("down"));
    await new InvitationThrottle(broken, { maxPerUser: 1, maxPerIp: 1 }).assertAllowed("ana", "203.0.113.1");
});

void test("N100 R16: el código no aparece en logs ni en errores", async () => {
    await withEntities(
        async (app) => {
            const { owner, guest, group } = await home(app);
            const capture = captureConsole();
            const bodies: string[] = [];
            let code: string;
            try {
                code = String((await invite(app, group.id, owner)).code);
                await app.call("POST", PREVIEW, guest, { code });
                bodies.push(JSON.stringify((await app.call("POST", ACCEPT, owner, { code })).body));
                await app.call("POST", ACCEPT, guest, { code });
                bodies.push(JSON.stringify((await app.call("POST", PREVIEW, guest, { code })).body));
                bodies.push(JSON.stringify((await app.call("POST", PREVIEW, guest, { code, extra: code })).body));
                const broken = await app.send("POST", ACCEPT, { token: guest.token, rawBody: `{"code":"${code}"` });
                bodies.push(await broken.text());
                await new Promise((resolve) => setTimeout(resolve, 50));
            } finally {
                capture.restore();
            }
            assert.match(capture.output(), /invitaciones/);
            for (const text of [capture.output(), ...bodies]) {
                assert.ok(!text.includes(code) && !text.includes(code.replaceAll("-", "")), text);
            }
        },
        { requestLogging: true },
    );
});

void test("N100 R17: la cuenta Lectora acepta pero solo lee; consultar no gasta el cupo de escrituras", async () => {
    await withEntities(
        async (app) => {
            const { owner, group } = await home(app);
            const reader = await app.actor(UserRole.READER);
            const { code } = await invite(app, group.id, owner);
            for (let index = 0; index < 3; index += 1) {
                assert.equal((await app.call("POST", PREVIEW, reader, { code })).status, 200);
            }
            assert.equal((await app.call("POST", ACCEPT, reader, { code })).status, 200);
            assert.equal((await app.call("GET", `/api/v1/grupohogares/${group.id}`, reader)).status, 200);
            assert.equal((await app.call("POST", base(group.id), reader, {})).status, 403);
            const over = await app.call("POST", ACCEPT, reader, { code });
            assert.deepEqual(failure(over), [429, "write_quota_exceeded"]);
        },
        { writeQuota: new WriteQuota(new MemoryLoginAttemptStore(), 2) },
    );
});

void test("N100 R19, R20: la cuenta Lectora sale de un hogar sin borrar lo registrado, con las reglas de todos", async () => {
    await withEntities(async (app) => {
        const { owner, group } = await home(app);
        const reader = await app.actor(UserRole.READER);
        const bound = await app.actor(UserRole.READER);
        for (const who of [reader, bound]) {
            const { code } = await invite(app, group.id, owner);
            assert.equal((await app.call("POST", ACCEPT, who, { code })).status, 200);
        }
        const expense = await app.seedExpense({ group, paidBy: owner.user, split: [[bound.user, 100]] });
        const members = `/api/v1/grupohogares/${group.id}/miembros`;

        assert.equal((await app.call("DELETE", `${members}/${owner.user.id}`, reader)).status, 403);
        assert.deepEqual(failure(await app.call("DELETE", `${members}/${bound.user.id}`, bound)), [409, "conflict"]);
        assert.equal((await app.call("DELETE", `${members}/${reader.user.id}`, reader)).status, 204);
        assert.equal((await app.call("GET", `/api/v1/grupohogares/${group.id}`, reader)).status, 403);
        assert.equal((await app.call("GET", `/api/v1/gastos/${expense.id}`, owner)).status, 200);
        assert.equal((await app.repos.expenseParticipationRepository.findByExpense(expense.id)).length, 1);

        const solo = await app.seedGroup(bound.user);
        const last = `/api/v1/grupohogares/${solo.id}/miembros/${bound.user.id}`;
        assert.deepEqual(failure(await app.call("DELETE", last, bound)), [409, "conflict"]);

        const { code } = await invite(app, group.id, owner);
        assert.equal((await app.call("POST", ACCEPT, reader, { code })).status, 200);
    });
});

void test("N100 R22: los límites del hogar cuentan las invitaciones vigentes", async () => {
    await withEntities(async (app) => {
        const { owner, group } = await home(app);
        const first = await invite(app, group.id, owner);
        await invite(app, group.id, owner);
        const usage = async (): Promise<unknown> => {
            const reply = await app.call("GET", `/api/v1/grupos/${group.id}/limites`, owner);
            return (reply.body.resources as Body[]).find((row) => row.resource === "household_invitations");
        };
        assert.deepEqual(await usage(), { resource: "household_invitations", used: 2, limit: 10 });
        await app.call("DELETE", `${base(group.id)}/${String(first.id)}`, owner);
        assert.deepEqual(await usage(), { resource: "household_invitations", used: 1, limit: 10 });
    });
});
