import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { Group } from "../src/domain/entities/group.js";
import { User } from "../src/domain/entities/user.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { Email } from "../src/domain/value-objects/email.js";
import { runAdminCli } from "../src/infrastructure/admin/cli/admin-cli.js";
import type { AdminCliDeps } from "../src/infrastructure/admin/cli/admin-cli.js";
import { createMemoryRepositories } from "./helpers.js";

const ENV = {
    PERSISTENCE_DRIVER: "postgres",
    DATABASE_URL: "postgres://operador:clave-secreta@db.example.test:5433/produccion?sslmode=require",
};
const DATABASE = { host: "db.example.test:5433", database: "produccion" };

function setup() {
    const repos = createMemoryRepositories();
    let closed = 0;
    const persistence = {
        ...repos,
        close: () => {
            closed += 1;
            return Promise.resolve();
        },
    };
    const deps = {
        createPersistence: () => Promise.resolve(persistence),
    } as unknown as AdminCliDeps;
    const run = async (argv: string[], env: NodeJS.ProcessEnv = ENV) => {
        const out: string[] = [];
        const err: string[] = [];
        const io = { out: (line: string) => out.push(line), err: (line: string) => err.push(line) };
        const code = await runAdminCli(argv, env, io, deps);
        const text = [...out, ...err].join("\n");
        assert.doesNotMatch(text, /clave-secreta|operador|sslmode|postgres:\/\//);
        return { code, out: out.map((line) => JSON.parse(line) as Record<string, unknown>), err: err.join("\n") };
    };
    const addUser = async (
        options: { role?: UserRole; confirmed?: boolean; deleted?: boolean } = {},
    ): Promise<User> => {
        const id = randomUUID();
        const at = new Date("2026-12-01T00:00:00Z");
        const user = User.restore({
            id,
            email: Email.create(`${id}@example.test`),
            passwordHash: "hash",
            name: "Persona",
            createdAt: at,
            role: options.role ?? UserRole.MEMBER,
            emailVerifiedAt: options.confirmed === false ? null : at,
            deletedAt: options.deleted ? at : null,
        });
        await repos.userRepository.save(user);
        return user;
    };
    const addGroup = async (members: [User, GroupRole][]): Promise<Group> => {
        const group = Group.create({ id: randomUUID(), name: "Casa", createdBy: members[0][0].id });
        await repos.groupRepository.save(group);
        for (const [user, role] of members) {
            await repos.groupMembershipRepository.save(
                new GroupMembership({ groupId: group.id, userId: user.id, role }),
            );
        }
        return group;
    };
    const audit = () => repos.auditLogRepository.search({ page: 1, limit: 50, visibility: { kind: "all" } });
    return { repos, run, addUser, addGroup, audit, closedCount: () => closed };
}

void test("R14: un uso incorrecto sale con 2", async () => {
    const { run } = setup();
    for (const argv of [
        [],
        ["grant"],
        ["revoke", "a@b.co"],
        ["grant", "a@b.co", "--force"],
        ["orphan-households", "x"],
    ]) {
        const result = await run(argv);
        assert.equal(result.code, 2, argv.join(" "));
        assert.match(result.err, /usage:/);
    }
});

void test("R14: con el driver en memoria falla sin escribir", async () => {
    const { run, addUser, repos } = setup();
    const user = await addUser();
    const result = await run(["grant", user.email.toString(), "--confirm"], { PERSISTENCE_DRIVER: "memory" });
    assert.equal(result.code, 1);
    assert.match(result.err, /memory/);
    assert.equal((await repos.userRepository.findById(user.id))?.role, UserRole.MEMBER);
});

void test("R14: sin --confirm muestra la base de destino y no escribe", async () => {
    const { run, addUser, repos, audit, closedCount } = setup();
    const user = await addUser();
    const result = await run(["grant", user.email.toString().toUpperCase()]);
    assert.equal(result.code, 0, result.err);
    assert.deepEqual(result.out, [
        {
            command: "admin grant",
            database: DATABASE,
            userId: user.id,
            previousRole: "MEMBER",
            role: "SYSTEM_ADMIN",
            outcome: "dry_run",
        },
    ]);
    assert.equal((await repos.userRepository.findById(user.id))?.role, UserRole.MEMBER);
    assert.equal((await audit()).total, 0);
    assert.equal(closedCount(), 1);
});

void test("R14: cuenta inexistente, eliminada o sin confirmar se rechaza", async () => {
    const { run, addUser, audit } = setup();
    const unconfirmed = await addUser({ confirmed: false });
    const deleted = await addUser({ deleted: true });
    const cases: [string, RegExp][] = [
        ["nadie@example.test", /user not found/],
        [deleted.email.toString(), /user not found/],
        [unconfirmed.email.toString(), /not confirmed/],
        ["no-es-correo", /invalid email format$/],
    ];
    for (const [email, message] of cases) {
        const result = await run(["grant", email, "--confirm"]);
        assert.equal(result.code, 1, email);
        assert.match(result.err, message);
    }
    assert.equal((await audit()).total, 0);
});

void test("R13/R15: concede el rol una sola vez y lo deja en la bitácora", async () => {
    const { run, addUser, repos, audit } = setup();
    const user = await addUser();
    const argv = ["grant", user.email.toString(), "--confirm"];
    assert.equal((await run(argv)).out[0].outcome, "granted");
    assert.equal((await run(argv)).out[0].outcome, "unchanged");
    assert.equal((await repos.userRepository.findById(user.id))?.role, UserRole.SYSTEM_ADMIN);
    const entries = await audit();
    assert.equal(entries.total, 1);
    const [record] = entries.items;
    assert.equal(record.kind, "domain");
    assert.deepEqual(
        [record.entry.action, record.entry.actorId, record.entry.ipAddress],
        ["user.role_changed", user.id, null],
    );
    const events = await repos.eventRepository.search({ page: 1, limit: 5, visibility: { kind: "all" } });
    assert.deepEqual(events.items[0].event.payload, {
        previousRole: "MEMBER",
        role: "SYSTEM_ADMIN",
        source: "cli",
    });
});

void test("R16: lista los hogares sin administrador efectivo con sus miembros", async () => {
    const { run, addUser, addGroup } = setup();
    const member = await addUser();
    const reader = await addUser({ role: UserRole.READER });
    const gone = await addUser({ deleted: true });
    await addGroup([[await addUser(), GroupRole.GROUP_ADMIN]]);
    const orphan = await addGroup([
        [reader, GroupRole.GROUP_ADMIN],
        [gone, GroupRole.GROUP_ADMIN],
        [member, GroupRole.MEMBER],
    ]);
    const result = await run(["orphan-households"]);
    assert.equal(result.code, 0, result.err);
    const households = result.out[0].households as { groupId: string; members: { userId: string }[] }[];
    assert.deepEqual(
        households.map((household) => household.groupId),
        [orphan.id],
    );
    assert.deepEqual(households[0].members.map((entry) => entry.userId).sort(), [member.id, reader.id].sort());
});

void test("R16: nombra GROUP_ADMIN a un miembro solo en un hogar sin administrador", async () => {
    const { run, addUser, addGroup, repos } = setup();
    const owner = await addUser();
    const member = await addUser();
    const reader = await addUser({ role: UserRole.READER });
    const unconfirmed = await addUser({ confirmed: false });
    const outsider = await addUser();
    const managed = await addGroup([
        [owner, GroupRole.GROUP_ADMIN],
        [member, GroupRole.MEMBER],
    ]);
    const orphan = await addGroup([
        [reader, GroupRole.GROUP_ADMIN],
        [member, GroupRole.MEMBER],
        [unconfirmed, GroupRole.MEMBER],
    ]);
    const assign = (groupId: string, userId: string, ...flags: string[]) =>
        run(["assign-group-admin", groupId, userId, ...flags]);

    const refused: [string, string, RegExp][] = [
        [managed.id, member.id, /already has an admin/],
        [randomUUID(), member.id, /group not found/],
        [orphan.id, outsider.id, /member not found/],
        [orphan.id, unconfirmed.id, /not confirmed/],
        [orphan.id, reader.id, /reader account/],
    ];
    for (const [groupId, userId, message] of refused) {
        const result = await assign(groupId, userId, "--confirm");
        assert.equal(result.code, 1);
        assert.match(result.err, message);
    }
    const roleIn = async () => (await repos.groupMembershipRepository.find(orphan.id, member.id))?.role;
    assert.equal((await assign(orphan.id, member.id)).out[0].outcome, "dry_run");
    assert.equal(await roleIn(), GroupRole.MEMBER);
    assert.equal((await assign(orphan.id, member.id, "--confirm")).out[0].outcome, "granted");
    assert.equal(await roleIn(), GroupRole.GROUP_ADMIN);
});

void test("R15: un fallo de persistencia no expone la URL", async () => {
    const out: string[] = [];
    const code = await runAdminCli(
        ["orphan-households"],
        ENV,
        { out: (line) => out.push(line), err: (line) => out.push(line) },
        { createPersistence: () => Promise.reject(new Error(`no conecta ${ENV.DATABASE_URL}`)) },
    );
    assert.equal(code, 1);
    assert.doesNotMatch(out.join("\n"), /clave-secreta/);
});
