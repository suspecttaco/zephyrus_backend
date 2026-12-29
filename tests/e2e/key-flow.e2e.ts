import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { OPENAPI_OPERATIONS } from "../../src/presentation/openapi/openapi.js";
import {
    contracted,
    dropQueueKeys,
    netDebt,
    prepareDatabase,
    spentBy,
    startRealServer,
    totalSpent,
    until,
} from "../support/e2e-flow.js";
import type { OracleExpense, OraclePayment, RealServer } from "../support/e2e-flow.js";
import { PASSWORD } from "../support/live-api.js";
import { joinByInvitation } from "../support/invitations.js";

const API = "/api/v1";
const SPLIT_ANA_EQUAL = 9000;
const SPLIT_BETO_EXACT = { total: 3000, ana: 1200, beto: 1800 };
const PARTIAL_PAYMENT = 1000;

let server: RealServer;
let stopped = false;

interface Person {
    id: string;
    email: string;
    token: string;
}

const run = randomUUID().slice(0, 8);
const people: { ana?: Person; beto?: Person; carla?: Person } = {};
const state: { groupId?: string; categoryId?: string } = {};
const expenses: OracleExpense[] = [];
const payments: OraclePayment[] = [];

function who(name: keyof typeof people): Person {
    const person = people[name];
    assert.ok(person, `${name} must be registered by an earlier step`);
    return person;
}

function group(): string {
    assert.ok(state.groupId, "the household must exist");
    return state.groupId;
}

before(async () => {
    await prepareDatabase();
    server = await startRealServer();
});

after(async () => {
    if (!stopped) await server.stop();
    await dropQueueKeys(server.queuePrefix);
});

async function register(name: string): Promise<Person> {
    const email = `${name}-${run}@example.test`;
    const created = await contracted(server.base, "POST", `${API}/auth/register`, undefined, {
        email,
        password: PASSWORD,
        name,
    });
    assert.equal(created.status, 201);
    const user = created.body.user as { id: string; email: string };
    assert.equal(user.email, email);
    const login = await contracted(server.base, "POST", `${API}/auth/login`, undefined, { email, password: PASSWORD });
    assert.equal(login.status, 200);
    assert.equal((login.body.user as { id: string }).id, user.id);
    const token = String(login.body.accessToken);
    const me = await contracted(server.base, "GET", `${API}/auth/me`, token);
    assert.equal(me.status, 200);
    assert.equal(me.body.id, user.id);
    assert.equal(me.body.email, email);
    return { id: user.id, email, token };
}

void test("E2E R9 paso 1: registro, login y /auth/me de dos usuarios con servicios reales", async () => {
    people.ana = await register("ana");
    people.beto = await register("beto");
    assert.notEqual(who("ana").id, who("beto").id);
});

void test("E2E R9 paso 2: el hogar compartido (cuenta) se crea con su miembro y se lista", async () => {
    const ana = who("ana");
    const beto = who("beto");
    const created = await contracted(server.base, "POST", `${API}/grupohogares`, ana.token, { name: `Casa ${run}` });
    assert.equal(created.status, 201);
    assert.equal(created.body.createdBy, ana.id);
    state.groupId = String(created.body.id);
    await joinByInvitation(
        (path, body) => contracted(server.base, "POST", path, ana.token, body),
        (path, body) => contracted(server.base, "POST", path, beto.token, body),
        group(),
        "MEMBER",
        API,
    );
    const members = await contracted(server.base, "GET", `${API}/grupohogares/${group()}/miembros`, beto.token);
    assert.equal(members.status, 200);
    const roles = Object.fromEntries(
        (members.body.data as { userId: string; role: string }[]).map((row) => [row.userId, row.role]),
    );
    assert.deepEqual(roles, { [ana.id]: "GROUP_ADMIN", [beto.id]: "MEMBER" });
    const categories = await contracted(server.base, "GET", `${API}/categoriagastos`, ana.token);
    assert.equal(categories.status, 200);
    state.categoryId = (categories.body.data as { id: string }[])[0].id;
});

void test("E2E R9 paso 3: dos gastos repartidos dejan la deuda neta que calcula el oraculo", async () => {
    const ana = who("ana");
    const beto = who("beto");
    const equal = await contracted(server.base, "POST", `${API}/gastos/repartir`, ana.token, {
        groupId: group(),
        categoryId: state.categoryId,
        description: "Renta",
        amountInCents: SPLIT_ANA_EQUAL,
        splitType: "equal",
        participants: [{ userId: ana.id }, { userId: beto.id }],
    });
    assert.equal(equal.status, 201);
    assert.equal(equal.body.amountInCents, SPLIT_ANA_EQUAL);
    expenses.push({ paidBy: ana.id, shares: { [ana.id]: SPLIT_ANA_EQUAL / 2, [beto.id]: SPLIT_ANA_EQUAL / 2 } });
    const exact = await contracted(server.base, "POST", `${API}/gastos/repartir`, beto.token, {
        groupId: group(),
        categoryId: state.categoryId,
        description: "Despensa",
        amountInCents: SPLIT_BETO_EXACT.total,
        splitType: "exact",
        participants: [
            { userId: ana.id, amountInCents: SPLIT_BETO_EXACT.ana },
            { userId: beto.id, amountInCents: SPLIT_BETO_EXACT.beto },
        ],
    });
    assert.equal(exact.status, 201);
    expenses.push({ paidBy: beto.id, shares: { [ana.id]: SPLIT_BETO_EXACT.ana, [beto.id]: SPLIT_BETO_EXACT.beto } });
    const participations = exact.body.participations as { userId: string; amountInCents: number }[];
    assert.equal(
        participations.reduce((sum, row) => sum + row.amountInCents, 0),
        SPLIT_BETO_EXACT.total,
    );

    const expected = netDebt(beto.id, ana.id, expenses, payments);
    assert.equal(expected, 3300);
    for (const route of ["deudas", "balance"]) {
        const reply = await contracted(server.base, "GET", `${API}/grupos/${group()}/${route}`, ana.token);
        assert.equal(reply.status, 200, route);
        assert.deepEqual(reply.body.data, [{ debtorId: beto.id, creditorId: ana.id, amountInCents: expected }], route);
    }
});

void test("E2E R9 paso 4: la liquidacion se crea y se salda en dos pagos hasta dejar la deuda en 0", async () => {
    const ana = who("ana");
    const beto = who("beto");
    const pending = await contracted(server.base, "POST", `${API}/liquidaciones`, ana.token, {
        groupId: group(),
        fromUserId: beto.id,
        toUserId: ana.id,
        amountInCents: PARTIAL_PAYMENT,
    });
    assert.equal(pending.status, 201);
    assert.equal(pending.body.status, "CALCULATED_PENDING");
    const untouched = netDebt(beto.id, ana.id, expenses, payments);
    const before = await contracted(server.base, "GET", `${API}/grupos/${group()}/deudas`, beto.token);
    assert.deepEqual(before.body.data, [{ debtorId: beto.id, creditorId: ana.id, amountInCents: untouched }]);

    const first = await contracted(server.base, "POST", `${API}/liquidaciones/saldar`, beto.token, {
        groupId: group(),
        fromUserId: beto.id,
        toUserId: ana.id,
        amountInCents: PARTIAL_PAYMENT,
    });
    assert.equal(first.status, 201);
    payments.push({ from: beto.id, to: ana.id, amountInCents: PARTIAL_PAYMENT });
    const afterFirst = netDebt(beto.id, ana.id, expenses, payments);
    assert.equal(afterFirst, 2300);
    assert.equal(first.body.remainingInCents, afterFirst);
    const mid = await contracted(server.base, "GET", `${API}/grupos/${group()}/deudas`, ana.token);
    assert.deepEqual(mid.body.data, [{ debtorId: beto.id, creditorId: ana.id, amountInCents: afterFirst }]);

    const second = await contracted(server.base, "POST", `${API}/liquidaciones/saldar`, beto.token, {
        groupId: group(),
        fromUserId: beto.id,
        toUserId: ana.id,
        amountInCents: afterFirst,
    });
    assert.equal(second.status, 201);
    payments.push({ from: beto.id, to: ana.id, amountInCents: afterFirst });
    assert.equal(netDebt(beto.id, ana.id, expenses, payments), 0);
    assert.equal(second.body.remainingInCents, 0);
    const done = await contracted(server.base, "GET", `${API}/grupos/${group()}/deudas`, ana.token);
    assert.deepEqual(done.body.data, []);
});

void test("E2E R9 paso 5: el resumen y los reportes coinciden con las cifras del oraculo y el reporte se exporta", async () => {
    const ana = who("ana");
    const beto = who("beto");
    const total = totalSpent(expenses);
    assert.equal(total, SPLIT_ANA_EQUAL + SPLIT_BETO_EXACT.total);
    // La proyeccion del resumen es eventual: se espera a que alcance los dos gastos.
    const summary = await until(async () => {
        const reply = await contracted(server.base, "GET", `${API}/grupos/${group()}/resumen`, ana.token);
        assert.equal(reply.status, 200);
        const data = reply.body.data as { expenses: { count: number } };
        return data.expenses.count === expenses.length ? reply : undefined;
    }, "resumen del hogar");
    const data = summary.body.data as {
        groupId: string;
        expenses: {
            count: number;
            totalInCents: number;
            byPayer: { userId: string; totalInCents: number }[];
        };
    };
    assert.equal(data.groupId, group());
    assert.equal(data.expenses.totalInCents, total);
    const byPayer = Object.fromEntries(data.expenses.byPayer.map((row) => [row.userId, row.totalInCents]));
    assert.deepEqual(byPayer, { [ana.id]: spentBy(expenses, ana.id), [beto.id]: spentBy(expenses, beto.id) });

    const balance = await contracted(server.base, "GET", `${API}/reportes/balance?grupo=${group()}`, ana.token);
    assert.equal(balance.status, 200);
    const period = (balance.body.data as { period: { expenseCount: number; expensesInCents: number } }).period;
    assert.equal(period.expenseCount, expenses.length);
    assert.equal(period.expensesInCents, total);

    const distribution = await contracted(
        server.base,
        "GET",
        `${API}/reportes/distribucion-gastos?grupo=${group()}`,
        beto.token,
    );
    assert.equal(distribution.status, 200);
    const household = (distribution.body.data as { household: { expenseCount: number; totalInCents?: number } })
        .household;
    assert.equal(household.expenseCount, expenses.length);

    for (const [format, magic] of [
        ["excel", "PK"],
        ["pdf", "%PDF"],
        ["csv", "\xEF\xBB\xBF"],
    ] as const) {
        const file = await contracted(
            server.base,
            "GET",
            `${API}/reportes/exportar/${format}?grupo=${group()}`,
            ana.token,
        );
        assert.equal(file.status, 200, format);
        assert.equal(file.raw.subarray(0, magic.length).toString("latin1"), magic, format);
    }
});

void test("E2E R10: sin token da 401 y un token alterado tambien", async () => {
    for (const path of [
        `/grupos/${group()}/deudas`,
        `/reportes/balance?grupo=${group()}`,
        `/grupos/${group()}/resumen`,
    ]) {
        const anonymous = await contracted(server.base, "GET", `${API}${path}`);
        assert.equal(anonymous.status, 401, path);
        const forged = await contracted(server.base, "GET", `${API}${path}`, `${who("ana").token}x`);
        assert.equal(forged.status, 401, path);
    }
});

void test("E2E R10: un usuario ajeno al hogar no ve deudas, resumen ni reportes", async () => {
    people.carla = await register("carla");
    const carla = who("carla");
    const denied = [
        `/grupos/${group()}/deudas`,
        `/grupos/${group()}/resumen`,
        `/reportes/balance?grupo=${group()}`,
        `/reportes/distribucion-gastos?grupo=${group()}`,
    ];
    for (const path of denied) {
        const reply = await contracted(server.base, "GET", `${API}${path}`, carla.token);
        assert.equal(reply.status, 403, path);
        assert.equal(JSON.stringify(reply.body).includes(who("ana").email), false, path);
    }
});

void test("E2E R10: el token de otro usuario no puede repartir ni saldar en el hogar y no cambia el estado", async () => {
    const ana = who("ana");
    const carla = who("carla");
    const split = await contracted(server.base, "POST", `${API}/gastos/repartir`, carla.token, {
        groupId: group(),
        categoryId: state.categoryId,
        description: "Intruso",
        amountInCents: 500,
        splitType: "equal",
        participants: [{ userId: ana.id }, { userId: carla.id }],
    });
    assert.equal(split.status, 403);
    const settle = await contracted(server.base, "POST", `${API}/liquidaciones/saldar`, carla.token, {
        groupId: group(),
        fromUserId: carla.id,
        toUserId: ana.id,
        amountInCents: 100,
    });
    assert.equal(settle.status, 403);
    const summary = await contracted(server.base, "GET", `${API}/grupos/${group()}/resumen`, ana.token);
    assert.equal((summary.body.data as { expenses: { count: number } }).expenses.count, expenses.length);
    const debts = await contracted(server.base, "GET", `${API}/grupos/${group()}/deudas`, ana.token);
    assert.deepEqual(debts.body.data, []);
});

void test("E2E: cada paso del flujo corresponde a una operacion documentada en el contrato", () => {
    const keys = new Set(OPENAPI_OPERATIONS.map((operation) => `${operation.method.toUpperCase()} ${operation.path}`));
    for (const key of [
        "POST /auth/register",
        "POST /auth/login",
        "GET /auth/me",
        "POST /grupohogares",
        "POST /grupohogares/{id}/invitaciones",
        "POST /invitaciones/aceptar",
        "POST /gastos/repartir",
        "GET /grupos/{id}/deudas",
        "POST /liquidaciones",
        "POST /liquidaciones/saldar",
        "GET /grupos/{id}/resumen",
        "GET /reportes/balance",
        "GET /reportes/distribucion-gastos",
        "GET /reportes/exportar/excel",
        "GET /reportes/exportar/pdf",
        "GET /reportes/exportar/csv",
    ]) {
        assert.ok(keys.has(key), key);
    }
});

void test("E2E R9: el servidor se detiene con SIGTERM y sale con 0", async () => {
    const result = await server.stop();
    stopped = true;
    assert.equal(result.code, 0, result.stderr);
});
