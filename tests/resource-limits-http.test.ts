import { test } from "node:test";
import assert from "node:assert/strict";
import type { ResourceLimits } from "../src/application/resource-limits.js";
import { DEMO_FIXTURE_USER_ID, createMemoryRepositories, startTestAppWith } from "./helpers.js";
import type { MemoryRepositories, TestApp } from "./helpers.js";
import {
    addCategory,
    addUser,
    assertLimitReached,
    budget,
    card,
    cashAccount,
    created,
    fundedCashAccount,
    householdDebt,
    loan,
    personalDebt,
    purchase,
    send,
    total,
} from "./support/limits-world.js";
import { paymentBody } from "./support/recurring-payment-http.js";

async function withLimits(
    limits: Partial<ResourceLimits>,
    run: (app: TestApp) => Promise<void>,
    repos: MemoryRepositories = createMemoryRepositories(),
): Promise<void> {
    const app = await startTestAppWith(repos, { limits });
    try {
        await run(app);
    } finally {
        await app.close();
    }
}

const household = (app: TestApp, name = "Casa"): Promise<string> => created(app, "/grupohogares", { name });

void test("N99 R1, R2: cuentas: la ultima permitida entra, la siguiente se rechaza sin escribir", async () => {
    await withLimits({ accounts: 2 }, async (app) => {
        await created(app, "/cuentas", cashAccount("Una"));
        await created(app, "/cuentas", cashAccount("Dos"));
        assertLimitReached(await send(app, "POST", "/cuentas", cashAccount("Tres")), "accounts", 2);
        assert.equal(await total(app, "/cuentas"), 2);
    });
});

void test("N99 R4: por encima del tope se lee, edita y borra; solo se rechazan las altas", async () => {
    const repos = createMemoryRepositories();
    const ids: string[] = [];
    await withLimits(
        {},
        async (app) => {
            for (const name of ["Una", "Dos", "Tres"]) ids.push(await created(app, "/cuentas", cashAccount(name)));
        },
        repos,
    );
    await withLimits(
        { accounts: 1 },
        async (app) => {
            assert.equal(await total(app, "/cuentas"), 3);
            assert.equal((await send(app, "PUT", `/cuentas/${ids[0]}`, { name: "Otra" })).status, 200);
            assert.equal((await send(app, "DELETE", `/cuentas/${ids[1]}`)).status, 204);
            assertLimitReached(await send(app, "POST", "/cuentas", cashAccount()), "accounts", 1);
        },
        repos,
    );
});

void test("N99 R1: compras a plazos activas de todas las tarjetas del usuario", async () => {
    await withLimits({ installment_purchases: 2 }, async (app) => {
        const first = await created(app, "/cuentas", card("A"));
        const second = await created(app, "/cuentas", card("B"));
        await created(app, "/compras-plazos", purchase(first));
        await created(app, "/compras-plazos", purchase(second));
        const over = await send(app, "POST", "/compras-plazos", purchase(second));
        assertLimitReached(over, "installment_purchases", 2);
        assert.equal(await total(app, "/compras-plazos"), 2);
    });
});

void test("N99 R1: hogares del usuario y altas de miembros", async () => {
    await withLimits({ households: 1, household_members: 3 }, async (app) => {
        const group = await household(app);
        assertLimitReached(await send(app, "POST", "/grupohogares", { name: "Otra" }), "households", 1);
        assert.equal(await total(app, "/grupohogares"), 1);
        const members = `/grupohogares/${group}/miembros`;
        const first = await addUser(app);
        assert.equal((await send(app, "POST", members, { userId: first })).status, 201);
        assert.equal((await send(app, "POST", members, { userId: await addUser(app) })).status, 201);
        assertLimitReached(await send(app, "POST", members, { userId: await addUser(app) }), "household_members", 3);
        assert.equal(await total(app, members), 3);
        assert.equal((await send(app, "DELETE", `${members}/${first}`)).status, 204);
        assert.equal((await send(app, "POST", members, { userId: await addUser(app) })).status, 201);
    });
});

void test("N99 R1: quien ya esta en su maximo de hogares no puede ser anadido a otro", async () => {
    const repos = createMemoryRepositories();
    await withLimits(
        { households: 2 },
        async (app) => {
            const userId = await addUser(app);
            for (const name of ["A", "B"]) {
                const group = await household(app, name);
                const reply = await send(app, "POST", `/grupohogares/${group}/miembros`, { userId });
                assert.equal(reply.status, 201);
            }
            assert.equal((await repos.groupRepository.findByUser(userId)).length, 2);
            await repos.groupMembershipRepository.remove(
                (await repos.groupRepository.findByUser(DEMO_FIXTURE_USER_ID))[0].id,
                DEMO_FIXTURE_USER_ID,
            );
            const third = await household(app, "C");
            const reply = await send(app, "POST", `/grupohogares/${third}/miembros`, { userId });
            assertLimitReached(reply, "households", 2);
        },
        repos,
    );
});

void test("N99 R1: presupuestos con periodo sin terminar; uno ya terminado no cuenta", async () => {
    await withLimits({ budgets: 1 }, async (app) => {
        const group = await household(app);
        const category = await addCategory(app);
        await created(app, "/presupuestos", budget(group, category, 2020));
        await created(app, "/presupuestos", budget(group, category, 2030));
        const over = await send(app, "POST", "/presupuestos", budget(group, category, 2031));
        assertLimitReached(over, "budgets", 1);
        await created(app, "/presupuestos", budget(group, category, 2021));
        assert.equal(await total(app, `/presupuestos?grupo=${group}`), 3);
    });
});

void test("N99 R1: listas abiertas y articulos por lista", async () => {
    await withLimits({ shopping_lists: 1, shopping_list_items: 2 }, async (app) => {
        const groupId = await household(app);
        const list = await created(app, "/listas-compras", { groupId, name: "Super" });
        const over = await send(app, "POST", "/listas-compras", { groupId, name: "Mas" });
        assertLimitReached(over, "shopping_lists", 1);
        const items = `/listas-compras/${list}/items`;
        const item = await created(app, items, { name: "Pan" });
        await created(app, items, { name: "Leche" });
        assertLimitReached(await send(app, "POST", items, { name: "Huevo" }), "shopping_list_items", 2);
        assert.equal(await total(app, items), 2);
        const bought = await send(app, "POST", `${items}/${item}/comprar`, { priceInCents: 100 });
        assert.equal(bought.status, 200, JSON.stringify(bought.body));
    });
});

void test("N99 R1, R5: prestamos sin liquidar e inversiones activas; los abonos y aportes no tienen tope", async () => {
    await withLimits({ loans: 1, investments: 1 }, async (app) => {
        const groupId = await household(app);
        const borrower = await addUser(app);
        await send(app, "POST", `/grupohogares/${groupId}/miembros`, { userId: borrower });
        const first = await created(app, "/prestamos", loan(groupId, borrower));
        assertLimitReached(await send(app, "POST", "/prestamos", loan(groupId, borrower)), "loans", 1);
        for (let i = 0; i < 3; i += 1) await created(app, `/prestamos/${first}/abonos`, { amountInCents: 1 });
        assert.equal((await send(app, "POST", `/prestamos/${first}/liquidar`)).status, 200);
        await created(app, "/prestamos", loan(groupId, borrower));

        await created(app, "/inversiones", { groupId, name: "Fondo" });
        const over = await send(app, "POST", "/inversiones", { groupId, name: "Otro" });
        assertLimitReached(over, "investments", 1);
    });
});

void test("N99 R2: contactos y pagos recurrentes responden limit_reached con sus topes", async () => {
    await withLimits({ contacts_active: 1, contacts_total: 2, recurring_payments: 1 }, async (app) => {
        const first = await created(app, "/contactos", { name: "Ana" });
        assertLimitReached(await send(app, "POST", "/contactos", { name: "Beto" }), "contacts_active", 1);
        assert.equal((await send(app, "POST", `/contactos/${first}/archivar`)).status, 200);
        await created(app, "/contactos", { name: "Beto" });
        assertLimitReached(await send(app, "POST", `/contactos/${first}/restaurar`), "contacts_active", 1);
        assert.equal(await total(app, "/contactos"), 1);

        const accountId = await created(app, "/cuentas", cashAccount());
        await created(app, "/pagos-recurrentes", paymentBody(accountId));
        const over = await send(app, "POST", "/pagos-recurrentes", paymentBody(accountId));
        assertLimitReached(over, "recurring_payments", 1);
    });
});

void test("N99 R2: contactos archivados cuentan para el total", async () => {
    await withLimits({ contacts_total: 1 }, async (app) => {
        const first = await created(app, "/contactos", { name: "Ana" });
        assert.equal((await send(app, "POST", `/contactos/${first}/archivar`)).status, 200);
        assertLimitReached(await send(app, "POST", "/contactos", { name: "Beto" }), "contacts_total", 1);
    });
});

void test("N99 R2: deudas personales abiertas y cobros por deuda", async () => {
    await withLimits({ personal_debts: 1, personal_debt_collections: 1 }, async (app) => {
        const accountId = await fundedCashAccount(app);
        const contactId = await created(app, "/contactos", { name: "Ana" });
        const debt = await created(app, "/deudas-personales", personalDebt(contactId, accountId));
        const over = await send(app, "POST", "/deudas-personales", personalDebt(contactId, accountId));
        assertLimitReached(over, "personal_debts", 1);
        const collect = `/deudas-personales/${debt}/cobros`;
        assert.equal((await send(app, "POST", collect, { amountInCents: 1 })).status, 201);
        const second = await send(app, "POST", collect, { amountInCents: 1 });
        assertLimitReached(second, "personal_debt_collections", 1);
    });
});

void test("N99 R2: deudas del hogar por hogar, por acreedor y sus cobros", async () => {
    const limits = { household_debts: 2, household_debts_per_creditor: 1, household_debt_collections: 1 };
    await withLimits(limits, async (app) => {
        const groupId = await household(app);
        const category = await addCategory(app);
        const debtor = await addUser(app);
        await send(app, "POST", `/grupohogares/${groupId}/miembros`, { userId: debtor });
        const body = householdDebt(groupId, debtor, category);
        const reply = await send(app, "POST", "/deudas-hogar", body);
        assert.equal(reply.status, 201, JSON.stringify(reply.body));
        const over = await send(app, "POST", "/deudas-hogar", body);
        assertLimitReached(over, "household_debts_per_creditor", 1);
        const collect = `/deudas-hogar/${String(reply.body.id)}/cobros`;
        assert.equal((await send(app, "POST", collect, { amountInCents: 1 })).status, 201);
        const second = await send(app, "POST", collect, { amountInCents: 1 });
        assertLimitReached(second, "household_debt_collections", 1);
    });
});
