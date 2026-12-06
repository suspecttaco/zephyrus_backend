import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GroupMembership } from "../src/domain/entities/group-membership.js";
import { Group } from "../src/domain/entities/group.js";
import { GroupRole, UserRole } from "../src/domain/enums.js";
import { withEntities } from "./support/entities-support.js";
import type { Body } from "./support/entities-support.js";
import { errorCode, rows } from "./support/entities-support.js";

const names = (body: Body): string[] => rows(body).map((row) => String(row.name));

void test("participaciones se ordenan por monto, creación e id y se paginan con total constante", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const beto = await app.actor();
        const carla = await app.actor();
        const lector = await app.actor(UserRole.READER);
        const group = await app.seedGroup(ana.user, [
            [beto.user, GroupRole.MEMBER],
            [carla.user, GroupRole.MEMBER],
            [lector.user, GroupRole.READER],
        ]);
        const expense = await app.seedExpense({
            group,
            paidBy: ana.user,
            amountInCents: 600,
            split: [
                [ana.user, 300],
                [beto.user, 100],
                [carla.user, 200],
            ],
        });
        const list = (query: string, who = lector) =>
            app.call("GET", `/api/v1/participaciongastos?expenseId=${expense.id}${query}`, who);
        const amounts = async (query: string) => rows((await list(query)).body).map((row) => row.amountInCents);

        assert.deepEqual(await amounts(""), [300, 100, 200]);
        assert.deepEqual(await amounts("&sortBy=amountInCents&order=ASC"), [100, 200, 300]);
        assert.deepEqual(await amounts("&sortBy=amountInCents&order=DESC"), [300, 200, 100]);
        assert.deepEqual(await amounts("&sortBy=createdAt&order=desc"), [200, 100, 300]);
        const ids = rows((await list("&sortBy=id&order=ASC")).body).map((row) => String(row.id));
        assert.deepEqual(ids, [...ids].sort());

        const pages = [await list("&limit=2&page=1"), await list("&limit=2&page=2"), await list("&limit=2&page=3")];
        assert.deepEqual(
            pages.map((page) => rows(page.body).length),
            [2, 1, 0],
        );
        for (const page of pages) assert.deepEqual([page.body.total, page.body.totalPages], [3, 2]);

        for (const query of [
            "&sortBy=userId",
            "&sortBy=amountInCents;DROP",
            "&order=up",
            "&limit=0",
            "&x=1",
            "&limit=101",
        ]) {
            const reply = await list(query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
        assert.equal((await app.call("GET", "/api/v1/participaciongastos", lector)).status, 400);
        assert.equal((await app.call("GET", "/api/v1/participaciongastos?expenseId=1", lector)).status, 400);
        assert.equal((await app.call("GET", `/api/v1/participaciongastos?expenseId=${expense.id}`)).status, 401);
        const ajeno = await app.actor();
        assert.equal((await list("", ajeno)).status, 403);
        assert.equal((await list("&limit=0", ajeno)).status, 400);
        await app.repos.expenseRepository.softDelete(expense.id, new Date());
        assert.equal((await list("", ana)).status, 404);
    });
});

void test("hogares se ordenan por nombre en orden de punto de código para miembros y para administradores", async () => {
    await withEntities(async (app) => {
        const ana = await app.actor();
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        const owned = ["beta", "Alfa", "álamo", "zeta"];
        for (const name of owned) {
            const group = Group.create({ id: randomUUID(), name, createdBy: ana.user.id });
            await app.repos.groupRepository.save(group);
            await app.repos.groupMembershipRepository.save(
                new GroupMembership({ groupId: group.id, userId: ana.user.id, role: GroupRole.GROUP_ADMIN }),
            );
        }
        const foreign = await app.actor();
        await app.repos.groupRepository.save(
            Group.create({ id: randomUUID(), name: "Ajeno", createdBy: foreign.user.id }),
        );

        const asMember = (query: string) => app.call("GET", `/api/v1/grupohogares?${query}`, ana);
        const asAdmin = (query: string) => app.call("GET", `/api/v1/grupohogares?${query}`, admin);
        assert.deepEqual(names((await asMember("")).body), owned);
        assert.deepEqual(names((await asMember("sortBy=name&order=ASC")).body), ["Alfa", "beta", "zeta", "álamo"]);
        assert.deepEqual(names((await asMember("sortBy=name&order=DESC")).body), ["álamo", "zeta", "beta", "Alfa"]);
        assert.deepEqual(names((await asMember("sortBy=createdAt&order=desc")).body), [...owned].reverse());
        assert.deepEqual(names((await asAdmin("sortBy=name&order=ASC")).body), [
            "Ajeno",
            "Alfa",
            "beta",
            "zeta",
            "álamo",
        ]);

        const second = await asMember("sortBy=name&order=ASC&limit=3&page=2");
        assert.deepEqual([names(second.body), second.body.total, second.body.totalPages], [["álamo"], 4, 2]);
        const beyond = await asMember("limit=3&page=5");
        assert.deepEqual([beyond.status, rows(beyond.body).length, beyond.body.total], [200, 0, 4]);

        for (const query of ["sortBy=description", "sortBy=name;DROP", "order=up", "limit=101", "page=0", "x=1"]) {
            const reply = await asMember(query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
    });
});

void test("categorías se ordenan por nombre en orden de punto de código y se paginan", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN);
        for (const name of ["árbol", "Zorro", "avión", "zeta"]) {
            assert.equal((await app.call("POST", "/api/v1/categoriagastos", admin, { name })).status, 201);
        }
        const all = (query: string) => app.call("GET", `/api/v1/categoriagastos?limit=100${query}`, admin);
        const ascending = names((await all("&sortBy=name&order=ASC")).body);
        assert.deepEqual(ascending, [...ascending].sort());
        assert.equal(ascending.at(-1), "árbol");
        assert.ok(ascending.indexOf("Zorro") < ascending.indexOf("avión"));
        assert.deepEqual(names((await all("&sortBy=name&order=DESC")).body), [...ascending].reverse());
        const byCreation = names((await all("")).body);
        assert.deepEqual(byCreation.slice(-4), ["árbol", "Zorro", "avión", "zeta"]);
        assert.deepEqual(names((await all("&sortBy=createdAt&order=DESC")).body).slice(0, 4), [
            "zeta",
            "avión",
            "Zorro",
            "árbol",
        ]);

        const total = Number((await all("")).body.total);
        const page = await app.call("GET", "/api/v1/categoriagastos?limit=2&page=2&sortBy=name&order=asc", admin);
        assert.deepEqual([page.body.total, page.body.totalPages], [total, Math.ceil(total / 2)]);
        assert.deepEqual(names(page.body), ascending.slice(2, 4));

        for (const query of ["&sortBy=updatedAt", "&sortBy=color", "&order=Desc", "&x=1"]) {
            const reply = await all(query);
            assert.equal(reply.status, 400, query);
            assert.equal(errorCode(reply), "invalid_request", query);
        }
    });
});

void test("usuarios admite order en mayúsculas y minúsculas y rechaza otras capitalizaciones con 400", async () => {
    await withEntities(async (app) => {
        const admin = await app.actor(UserRole.HOUSEHOLD_ADMIN, "z-admin@example.test");
        await app.actor(UserRole.MEMBER, "a-miembro@example.test");
        const emails = async (query: string) =>
            rows((await app.call("GET", `/api/v1/usuarios?${query}`, admin)).body).map((row) => String(row.email));
        const ascending = await emails("sortBy=email&order=ASC");
        assert.deepEqual(ascending, [...ascending].sort());
        assert.deepEqual(await emails("sortBy=email&order=asc"), ascending);
        assert.deepEqual(await emails("sortBy=email&order=DESC"), [...ascending].reverse());
        for (const query of ["order=Asc", "order=up", "sortBy=passwordHash"]) {
            assert.equal((await app.call("GET", `/api/v1/usuarios?${query}`, admin)).status, 400, query);
        }
    });
});
