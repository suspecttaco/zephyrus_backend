import { test } from "node:test";
import assert from "node:assert/strict";
import { RealtimeHub } from "../src/application/realtime/realtime-hub.js";
import { FakeConnection, FakeMemberships, sampleMessage } from "./support/realtime-support.js";

const GROUP = "11111111-1111-4111-8111-111111111111";

function setup() {
    const memberships = new FakeMemberships();
    return { memberships, hub: new RealtimeHub(memberships) };
}

void test("un mensaje de grupo llega solo a las conexiones de los miembros", async () => {
    const { hub, memberships } = setup();
    memberships.add(GROUP, "ana");
    memberships.add(GROUP, "beto");
    const ana = new FakeConnection("ana");
    const beto = new FakeConnection("beto");
    const ajeno = new FakeConnection("carla");
    for (const connection of [ana, beto, ajeno]) hub.add(connection);

    await hub.publish({ kind: "group", groupId: GROUP }, sampleMessage({ groupId: GROUP }));

    assert.equal(ana.sent.length, 1);
    assert.equal(beto.sent.length, 1);
    assert.equal(ajeno.sent.length, 0);
    assert.deepEqual(ana.messages()[0], sampleMessage({ groupId: GROUP }));
});

void test("la pertenencia se consulta al publicar: agregado despues recibe, retirado deja de recibir", async () => {
    const { hub, memberships } = setup();
    memberships.add(GROUP, "ana");
    const ana = new FakeConnection("ana");
    const beto = new FakeConnection("beto");
    hub.add(ana);
    hub.add(beto);

    memberships.add(GROUP, "beto");
    await hub.publish({ kind: "group", groupId: GROUP }, sampleMessage());
    assert.equal(beto.sent.length, 1);

    memberships.remove(GROUP, "beto");
    await hub.publish({ kind: "group", groupId: GROUP }, sampleMessage());
    assert.equal(beto.sent.length, 1);
    assert.equal(ana.sent.length, 2);
});

void test("la audiencia de usuario solo alcanza a ese usuario, en todas sus conexiones", async () => {
    const { hub } = setup();
    const first = new FakeConnection("ana", "t1");
    const second = new FakeConnection("ana", "t2");
    const other = new FakeConnection("beto");
    for (const connection of [first, second, other]) hub.add(connection);

    await hub.publish({ kind: "user", userId: "ana" }, sampleMessage({ type: "installment.paid" }));

    assert.equal(first.sent.length, 1);
    assert.equal(second.sent.length, 1);
    assert.equal(other.sent.length, 0);
});

void test("una conexion omitida o que lanza no afecta a las demas ni a publish", async () => {
    const { hub, memberships } = setup();
    memberships.add(GROUP, "ana");
    memberships.add(GROUP, "beto");
    memberships.add(GROUP, "carla");
    const skipped = new FakeConnection("ana", "t1", "skipped");
    const broken = new FakeConnection("beto", "t2", "sent", new Error("boom"));
    const healthy = new FakeConnection("carla");
    for (const connection of [skipped, broken, healthy]) hub.add(connection);

    await assert.doesNotReject(hub.publish({ kind: "group", groupId: GROUP }, sampleMessage()));

    assert.equal(healthy.sent.length, 1);
    assert.equal(skipped.sent.length, 0);
});

void test("un error al leer la pertenencia no propaga", async () => {
    const hub = new RealtimeHub({
        find: () => Promise.reject(new Error("db down")),
        findByGroup: () => Promise.reject(new Error("db down")),
    });
    const connection = new FakeConnection("ana");
    hub.add(connection);

    await assert.doesNotReject(hub.publish({ kind: "group", groupId: GROUP }, sampleMessage()));
    assert.equal(connection.sent.length, 0);
});

void test("la baja devuelta por add elimina la conexion y libera el contador", async () => {
    const { hub } = setup();
    const connection = new FakeConnection("ana");
    const remove = hub.add(connection);
    assert.equal(hub.countFor("ana"), 1);
    assert.equal(hub.size(), 1);

    remove();

    assert.equal(hub.countFor("ana"), 0);
    assert.equal(hub.size(), 0);
    await hub.publish({ kind: "user", userId: "ana" }, sampleMessage());
    assert.equal(connection.sent.length, 0);
});

void test("hasAudience es falso sin conexiones y verdadero solo si algun miembro esta conectado", async () => {
    const { hub, memberships } = setup();
    memberships.add(GROUP, "ana");
    assert.equal(await hub.hasAudience({ kind: "group", groupId: GROUP }), false);

    hub.add(new FakeConnection("beto"));
    assert.equal(await hub.hasAudience({ kind: "group", groupId: GROUP }), false);

    hub.add(new FakeConnection("ana"));
    assert.equal(await hub.hasAudience({ kind: "group", groupId: GROUP }), true);
    assert.equal(await hub.hasAudience({ kind: "user", userId: "beto" }), true);
});

void test("disconnectToken cierra con 4401 solo las conexiones de ese token", () => {
    const { hub } = setup();
    const revoked = new FakeConnection("ana", "t1");
    const same = new FakeConnection("ana", "t2");
    hub.add(revoked);
    hub.add(same);

    hub.disconnectToken("t1");

    assert.equal(revoked.closed?.code, 4401);
    assert.equal(same.closed, undefined);
});

void test("closeAll cierra todas las conexiones con el codigo indicado", () => {
    const { hub } = setup();
    const connections = [new FakeConnection("ana"), new FakeConnection("beto")];
    for (const connection of connections) hub.add(connection);

    hub.closeAll(1001, "server shutting down");

    for (const connection of connections)
        assert.deepEqual(connection.closed, { code: 1001, reason: "server shutting down" });
});

void test("R15: disconnectUser cierra con 4401 todas las conexiones de la cuenta y ninguna ajena", () => {
    const { hub } = setup();
    const connections = [new FakeConnection("ana", "t1"), new FakeConnection("ana", "t2")];
    const other = new FakeConnection("beto", "t3");
    for (const connection of [...connections, other]) hub.add(connection);

    hub.disconnectUser("ana");

    assert.deepEqual(
        connections.map((connection) => connection.closed?.code),
        [4401, 4401],
    );
    assert.equal(other.closed, undefined);
});
