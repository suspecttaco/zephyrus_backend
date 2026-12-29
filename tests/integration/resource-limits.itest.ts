import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import type { DataSource } from "typeorm";
import type { ResourceLimits } from "../../src/application/resource-limits.js";
import { readJson, startTestAppWith } from "../helpers.js";
import { defaultAuthDependencies } from "../support/app-auth-defaults.js";
import type { MemoryRepositories, TestApp } from "../helpers.js";
import {
    addCategory,
    addUser,
    budget,
    card,
    cashAccount,
    created,
    loan,
    purchase,
    send,
    total,
} from "../support/limits-world.js";
import type { Reply } from "../support/limits-world.js";
import { createPostgresRepositories } from "../../src/infrastructure/postgres/index.js";
import { createPostgresBackend, openTestDataSource } from "./postgres-test-support.js";

let dataSource: DataSource;

before(async () => {
    dataSource = await openTestDataSource();
});

after(async () => {
    await dataSource.destroy();
});

let auth: ReturnType<typeof defaultAuthDependencies>;

async function accept(app: TestApp, userId: string, code: string): Promise<Reply> {
    const { accessToken } = await auth.tokenService.sign(userId);
    const response = await fetch(`${app.baseURL}/api/v1/invitaciones/aceptar`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        body: JSON.stringify({ code }),
    });
    return { status: response.status, headers: response.headers, body: await readJson(response) };
}

async function withPostgresApp(limits: Partial<ResourceLimits>, run: (app: TestApp) => Promise<void>): Promise<void> {
    const { repos } = await createPostgresBackend(dataSource);
    auth = defaultAuthDependencies((repos as unknown as MemoryRepositories).userRepository);
    const memory = repos as unknown as MemoryRepositories;
    const app = await startTestAppWith(memory, { limits, auth });
    try {
        await run(app);
    } finally {
        await app.close();
    }
}

const ATTEMPTS = 6;

async function race(request: (index: number) => Promise<Reply>, allowed: number): Promise<void> {
    const replies = await Promise.all(Array.from({ length: ATTEMPTS }, (_value, index) => request(index)));
    const statuses = replies.map((reply) => reply.status).sort();
    assert.deepEqual(statuses, [...Array<number>(allowed).fill(201), ...Array<number>(ATTEMPTS - allowed).fill(409)]);
    for (const reply of replies.filter((entry) => entry.status === 409)) {
        assert.equal((reply.body.error as { code: string }).code, "limit_reached", JSON.stringify(reply.body));
    }
}

void test("N99 R3: altas concurrentes de cuentas, compras a plazos y hogares no superan el tope", async () => {
    await withPostgresApp({ accounts: 3, installment_purchases: 2, households: 2 }, async (app) => {
        const cardId = await created(app, "/cuentas", card());
        await race((i) => send(app, "POST", "/cuentas", cashAccount(`C${String(i)}`)), 2);
        assert.equal(await total(app, "/cuentas"), 3);
        await race(() => send(app, "POST", "/compras-plazos", purchase(cardId)), 2);
        assert.equal(await total(app, "/compras-plazos"), 2);
        const seeded = await total(app, "/grupohogares");
        await race((i) => send(app, "POST", "/grupohogares", { name: `H${String(i)}` }), 2 - seeded);
        assert.equal(await total(app, "/grupohogares"), 2);
    });
});

void test("N99 R3: altas concurrentes del hogar y de una lista no superan el tope", async () => {
    const limits = { household_members: 3, budgets: 2, shopping_lists: 2, shopping_list_items: 2, loans: 2 };
    await withPostgresApp({ ...limits, investments: 2 }, async (app) => {
        const groupId = await created(app, "/grupohogares", { name: "Casa" });
        const users = await Promise.all(Array.from({ length: ATTEMPTS }, () => addUser(app)));
        const members = `/grupohogares/${groupId}/miembros`;
        const codes: string[] = [];
        for (let i = 0; i < ATTEMPTS; i += 1) {
            const invitation = await send(app, "POST", `/grupohogares/${groupId}/invitaciones`, {});
            codes.push(String(invitation.body.code));
        }
        const replies = await Promise.all(users.map((userId, i) => accept(app, userId, codes[i])));
        assert.deepEqual(replies.map((reply) => reply.status).sort(), [200, 200, 409, 409, 409, 409]);
        for (const reply of replies.filter((entry) => entry.status === 409)) {
            assert.equal((reply.body.error as { code: string }).code, "limit_reached", JSON.stringify(reply.body));
        }
        // Una categoria por alta: con la misma, el bloqueo por categoria ya las pondria en fila.
        const categories: string[] = [];
        for (let i = 0; i < ATTEMPTS; i += 1) categories.push(await addCategory(app));
        await race((i) => send(app, "POST", "/presupuestos", budget(groupId, categories[i], 2030)), 2);
        await race((i) => send(app, "POST", "/listas-compras", { groupId, name: `L${String(i)}` }), 2);
        const lists = await send(app, "GET", `/listas-compras?grupo=${groupId}`);
        const list = (lists.body.data as { id: string }[])[0].id;
        await race((i) => send(app, "POST", `/listas-compras/${list}/items`, { name: `I${String(i)}` }), 2);
        const member = (await send(app, "GET", members)).body.data as { userId: string }[];
        const borrower = member.map((entry) => entry.userId).find((id) => users.includes(id)) ?? "";
        await race(() => send(app, "POST", "/prestamos", loan(groupId, borrower)), 2);
        await race((i) => send(app, "POST", "/inversiones", { groupId, name: `F${String(i)}` }), 2);
    });
});

const someoneWaitsForALock = async (): Promise<void> => {
    for (let attempt = 0; attempt < 400; attempt += 1) {
        const [{ waiting }] = await dataSource.query<{ waiting: string }[]>(
            `SELECT count(*) AS waiting FROM pg_stat_activity
             WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (Number(waiting) > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.fail("nadie llegó a esperar un bloqueo");
};

void test("N99 R3: el alta a plazos no se interbloquea con una deuda que se crea sobre la misma tarjeta", async () => {
    await createPostgresBackend(dataSource);
    // Sin reintentos: un interbloqueo se vería como respuesta de error en vez de resolverse solo.
    const repos = createPostgresRepositories(dataSource, { unitOfWork: { maxAttempts: 1 } });
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const debts = repos.personalDebtRepository;
    const lockCreditor = debts.lockCreditor.bind(debts);
    debts.lockCreditor = async (creditor) => {
        await lockCreditor(creditor);
        held();
        await gate;
    };
    const app = await startTestAppWith(repos as unknown as MemoryRepositories);
    try {
        const cardId = await created(app, "/cuentas", card());
        await created(app, "/cuentas", cashAccount());
        const purchaseId = await created(app, "/compras-plazos", purchase(cardId));
        const contactId = await created(app, "/contactos", { name: "Ana" });
        const debt = send(app, "POST", "/deudas-personales", {
            contactId,
            concept: "Tele",
            amountInCents: 100,
            source: { type: "INSTALLMENT_PURCHASE", installmentPurchaseId: purchaseId },
        });
        await Promise.race([
            holding,
            debt.then((response) => assert.fail(`la deuda no llegó al bloqueo: ${JSON.stringify(response.body)}`)),
        ]);
        const second = send(app, "POST", "/compras-plazos", purchase(cardId));
        await someoneWaitsForALock();
        release();
        const [first, other] = await Promise.all([debt, second]);
        assert.equal(first.status, 201, JSON.stringify(first.body));
        assert.equal(other.status, 201, JSON.stringify(other.body));
    } finally {
        release();
        await app.close();
    }
});

void test("N99 R3: el alta a plazos no se interbloquea con un movimiento en la misma tarjeta", async () => {
    await createPostgresBackend(dataSource);
    const repos = createPostgresRepositories(dataSource, { unitOfWork: { maxAttempts: 1 } });
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const app = await startTestAppWith(repos as unknown as MemoryRepositories);
    try {
        const cardId = await created(app, "/cuentas", card());
        const accounts = repos.accountRepository;
        const lock = accounts.findForUpdate.bind(accounts);
        let first = true;
        accounts.findForUpdate = async (ids) => {
            const locked = await lock(ids);
            if (first) {
                first = false;
                held();
                await gate;
            }
            return locked;
        };
        const movement = send(app, "POST", `/cuentas/${cardId}/movimientos`, {
            type: "EXPENSE",
            amountInCents: 100,
            description: "cafe",
        });
        await Promise.race([
            holding,
            movement.then((response) => assert.fail(`sin bloqueo: ${JSON.stringify(response.body)}`)),
        ]);
        const second = send(app, "POST", "/compras-plazos", purchase(cardId));
        await someoneWaitsForALock();
        release();
        const [spent, bought] = await Promise.all([movement, second]);
        assert.equal(spent.status, 201, JSON.stringify(spent.body));
        assert.equal(bought.status, 201, JSON.stringify(bought.body));
    } finally {
        release();
        await app.close();
    }
});
