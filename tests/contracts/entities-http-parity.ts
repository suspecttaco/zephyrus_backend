import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { Server } from "node:http";
import type { Express } from "express";
import type { IExpenseParticipationRepository } from "../../src/domain/repositories/expense-participation-repository.js";
import { User } from "../../src/domain/entities/user.js";
import { ExpenseCategory } from "../../src/domain/entities/expense-category.js";
import { BASE_CATALOG_CREATED_AT, OTHERS_CATEGORY_ID } from "../../src/domain/expense-category-catalog.js";
import { UserRole } from "../../src/domain/enums.js";
import { createJwtTokenService } from "../../src/infrastructure/security/jose-token-service.js";
import { createApp } from "../../src/presentation/app.js";
import { fakeClock, testJwtConfig } from "../support/auth-support.js";
import { fastPasswordHasher } from "../support/hasher-support.js";
import type { ContractBackend } from "./repository-contract.js";
import { dormantProjection } from "../support/dormant-projection.js";
import { InlineComputePool } from "../../src/infrastructure/compute/inline-compute-pool.js";
import { joinByInvitation } from "../support/invitations.js";

type Json = Record<string, unknown>;

export interface Step {
    label: string;
    status: number;
    body: unknown;
}

interface Actors {
    admin: string;
    ana: string;
    beto: string;
    lector: string;
    carla: string;
}

const ID = (suffix: number): string => `00000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`;
const IDS: Actors = { admin: ID(1), ana: ID(2), beto: ID(3), lector: ID(4), carla: ID(5) };
const MISSING = ID(999);

async function listen(app: Express): Promise<{ server: Server; baseURL: string }> {
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
        server.once("listening", resolve);
        server.once("error", reject);
    });
    const address = server.address();
    if (typeof address !== "object" || address === null) throw new Error("failed to bind test server");
    return { server, baseURL: `http://127.0.0.1:${String(address.port)}` };
}

export const PARITY_IDS: Readonly<Actors> = IDS;

export interface ParityApi {
    call: (
        method: string,
        path: string,
        who?: keyof Actors,
        body?: unknown,
        headers?: Record<string, string>,
    ) => Promise<Step & { raw: Json }>;
    steps: Step[];
    backend: ContractBackend;
    close: () => Promise<void>;
}

export async function openParityApi(
    backend: ContractBackend,
    overrides: { expenseParticipationRepository?: IExpenseParticipationRepository } = {},
): Promise<ParityApi> {
    const tokenService = createJwtTokenService(testJwtConfig({ expiresInSeconds: 3600 }), { now: fakeClock().now });
    const roles: [keyof Actors, UserRole][] = [
        ["admin", UserRole.SYSTEM_ADMIN],
        ["ana", UserRole.MEMBER],
        ["beto", UserRole.MEMBER],
        ["lector", UserRole.READER],
        ["carla", UserRole.MEMBER],
    ];
    const tokens = new Map<keyof Actors, string>();
    for (const [name, role] of roles) {
        const existing = await backend.repos.userRepository.findById(IDS[name]);
        if (!existing) {
            await backend.repos.userRepository.save(
                User.create({ id: IDS[name], email: `${name}@parity.test`, passwordHash: "x", name, role }),
            );
        }
        tokens.set(name, (await tokenService.sign(IDS[name])).accessToken);
    }
    const app = createApp({
        computePool: new InlineComputePool(),
        ...backend.repos,
        ...dormantProjection(backend.repos),
        ...overrides,
        requestLogging: false,
        auth: { userRepository: backend.repos.userRepository, passwordHasher: fastPasswordHasher(), tokenService },
    });
    const { server, baseURL } = await listen(app);
    const steps: Step[] = [];
    return {
        steps,
        backend,
        call: async (method, path, who, body, headers) => {
            const response = await fetch(`${baseURL}${path}`, {
                method,
                headers: {
                    ...headers,
                    ...(who ? { authorization: `Bearer ${tokens.get(who) ?? ""}` } : {}),
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                },
                body: body === undefined ? undefined : JSON.stringify(body),
            });
            const text = await response.text();
            const parsed = text ? (JSON.parse(text) as unknown) : null;
            const step = { label: `${method} ${path}`, status: response.status, body: parsed };
            steps.push(step);
            return { ...step, raw: (parsed ?? {}) as Json };
        },
        close: async () => {
            await new Promise<void>((resolve) => {
                server.close(() => {
                    resolve();
                });
                server.closeAllConnections();
            });
            await backend.dispose();
        },
    };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g;

const INVITATION_CODE =
    /(?<![0-9A-Za-z-])[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}(?![0-9A-Za-z-])/g;

// Los identificadores, los códigos y las marcas de tiempo cambian entre ejecuciones y entre backends; se sustituyen por su orden de aparición.
export function normalizeTranscript(steps: Step[]): Step[] {
    const seen = new Map<string, string>();
    const fixed = new Set(Object.values(IDS).concat(MISSING));
    return steps.map((step) => {
        const text = JSON.stringify({ path: step.label, body: step.body })
            .replace(INVITATION_CODE, "<code>")
            .replace(UUID, (id) => {
                if (fixed.has(id)) return id;
                if (!seen.has(id)) seen.set(id, `<id${String(seen.size + 1)}>`);
                return seen.get(id) ?? id;
            })
            .replace(ISO, "<date>");
        const { path, body } = JSON.parse(text) as { path: string; body: unknown };
        return { label: path, status: step.status, body };
    });
}

function field(reply: Json, key: string): string {
    return String(reply[key]);
}

// Una categoría propia del hogar se guarda apoyada en «Otros», que en producción asegura la migración.
async function seedOthersCategory({ repos }: ContractBackend): Promise<void> {
    if (await repos.expenseCategoryRepository.findById(OTHERS_CATEGORY_ID)) return;
    await repos.expenseCategoryRepository.save(
        ExpenseCategory.restore({
            id: OTHERS_CATEGORY_ID,
            name: "Otros",
            createdAt: BASE_CATALOG_CREATED_AT,
            updatedAt: BASE_CATALOG_CREATED_AT,
        }),
    );
}

export async function runEntitiesScenario(api: ParityApi): Promise<void> {
    const { call } = api;
    const expectStatus = async (promise: ReturnType<ParityApi["call"]>, status: number): Promise<Json> => {
        const reply = await promise;
        assert.equal(reply.status, status, `${reply.label}: ${JSON.stringify(reply.body)}`);
        return reply.raw;
    };
    await seedOthersCategory(api.backend);
    const group = await expectStatus(
        call("POST", "/api/v1/grupohogares", "ana", { name: "Depa", description: "d" }),
        201,
    );
    const groupPath = `/api/v1/grupohogares/${field(group, "id")}`;
    const invitations = `${groupPath}/invitaciones`;
    const invite = async (role?: string): Promise<Json> =>
        expectStatus(call("POST", invitations, "ana", role ? { role } : {}), 201);
    const accept = (who: "beto" | "lector" | "carla", code: string) =>
        call("POST", "/api/v1/invitaciones/aceptar", who, { code });
    const consult = (code: string) => call("POST", "/api/v1/invitaciones/consultar", "carla", { code });
    await expectStatus(accept("beto", field(await invite(), "code")), 200);
    await expectStatus(accept("lector", field(await invite("READER"), "code")), 200);
    const spare = await invite();
    await expectStatus(accept("beto", field(spare, "code")), 409);
    await expectStatus(consult(field(spare, "code")), 200);
    await expectStatus(consult("no-es-un-codigo"), 404);
    await expectStatus(call("GET", invitations, "ana"), 200);
    await expectStatus(call("POST", invitations, "beto", {}), 403);
    await expectStatus(call("DELETE", `${invitations}/${field(spare, "id")}`, "ana"), 204);
    await expectStatus(call("DELETE", `${invitations}/${MISSING}`, "ana"), 404);
    await expectStatus(accept("carla", field(spare, "code")), 404);
    await expectStatus(call("POST", `${groupPath}/miembros`, "ana", { userId: IDS.carla }), 405);
    await expectStatus(call("GET", `${groupPath}/miembros`, "lector"), 200);
    await expectStatus(call("GET", "/api/v1/grupohogares", "ana"), 200);
    await expectStatus(call("GET", "/api/v1/grupohogares", "admin"), 200);
    await expectStatus(call("GET", groupPath, "lector"), 200);
    await expectStatus(call("GET", groupPath, "carla"), 403);
    await expectStatus(call("GET", `/api/v1/grupohogares/${MISSING}`, "carla"), 403);
    await expectStatus(call("GET", `/api/v1/grupohogares/${MISSING}`, "admin"), 403);
    await expectStatus(call("PATCH", groupPath, "ana", { description: null }), 200);
    await expectStatus(call("PATCH", groupPath, "beto", { name: "x" }), 403);
    await expectStatus(call("PATCH", groupPath, "ana", {}), 400);
    await expectStatus(call("PATCH", `${groupPath}/miembros/${IDS.ana}`, "ana", { role: "MEMBER" }), 409);
    await expectStatus(call("DELETE", `${groupPath}/miembros/${IDS.ana}`, "ana"), 409);

    const categoriesPath = `/api/v1/grupos/${field(group, "id")}/categorias`;
    const catA = await expectStatus(call("POST", categoriesPath, "ana", { name: "Cat Alfa" }), 201);
    const catB = await expectStatus(call("POST", categoriesPath, "ana", { name: "Cat Beta" }), 201);
    const category = [{ id: field(catA, "id") }, { id: field(catB, "id") }];
    const pets = await expectStatus(call("POST", categoriesPath, "ana", { name: "Mascotas" }), 201);
    await expectStatus(call("POST", categoriesPath, "ana", { name: "MASCOTAS" }), 409);
    await expectStatus(call("POST", categoriesPath, "beto", { name: "Otra" }), 403);
    await expectStatus(call("GET", "/api/v1/categoriagastos?limit=3&page=2", "lector"), 200);
    await expectStatus(call("PATCH", `${categoriesPath}/${field(pets, "id")}`, "ana", { name: "Animales" }), 200);
    await expectStatus(call("GET", categoriesPath, "lector"), 200);

    const split = (a: number, b: number) => [
        { userId: IDS.ana, amountInCents: a },
        { userId: IDS.beto, amountInCents: b },
    ];
    const expenseBody = (overrides: Json = {}): Json => ({
        groupId: field(group, "id"),
        categoryId: category[0].id,
        description: "Súper",
        amountInCents: 1000,
        date: "2026-11-01T10:00:00Z",
        split: split(600, 400),
        ...overrides,
    });
    const expense = await expectStatus(call("POST", "/api/v1/gastos", "beto", expenseBody()), 201);
    const expensePath = `/api/v1/gastos/${field(expense, "id")}`;
    await expectStatus(call("POST", "/api/v1/gastos", "beto", expenseBody({ categoryId: MISSING })), 422);
    await expectStatus(
        call("POST", "/api/v1/gastos", "beto", expenseBody({ split: [{ userId: IDS.carla, amountInCents: 1000 }] })),
        422,
    );
    await expectStatus(call("POST", "/api/v1/gastos", "beto", expenseBody({ split: split(1, 1) })), 422);
    await expectStatus(call("POST", "/api/v1/gastos", "beto", expenseBody({ amountInCents: 0 })), 400);
    await expectStatus(call("POST", "/api/v1/gastos", "beto", expenseBody({ paidBy: IDS.ana })), 403);
    await expectStatus(call("POST", "/api/v1/gastos", "lector", expenseBody()), 403);
    await expectStatus(call("POST", "/api/v1/gastos", "admin", expenseBody({ groupId: MISSING })), 403);
    const second = await expectStatus(
        call(
            "POST",
            "/api/v1/gastos",
            "ana",
            expenseBody({ categoryId: category[1].id, date: "2026-10-20T10:00:00Z" }),
        ),
        201,
    );
    await expectStatus(call("GET", `/api/v1/gastos?grupo=${field(group, "id")}`, "lector"), 200);
    await expectStatus(
        call("GET", `/api/v1/gastos?grupo=${field(group, "id")}&categoria=${category[1].id}`, "ana"),
        200,
    );
    await expectStatus(call("GET", `/api/v1/gastos?grupo=${field(group, "id")}&limit=1&page=2`, "ana"), 200);
    await expectStatus(call("GET", "/api/v1/gastos", "ana"), 400);
    await expectStatus(call("GET", expensePath, "lector"), 200);
    await expectStatus(call("GET", expensePath, "carla"), 403);
    await expectStatus(call("PATCH", expensePath, "beto", { description: "Cena" }), 200);
    await expectStatus(call("PATCH", expensePath, "beto", { amountInCents: 2000 }), 422);
    await expectStatus(call("PATCH", expensePath, "ana", { amountInCents: 2000, split: split(1500, 500) }), 200);
    await expectStatus(call("PATCH", expensePath, "lector", { description: "x" }), 403);

    const secondPath = `/api/v1/gastos/${field(second, "id")}`;
    const shares = second.participations as Json[];
    const sharePath = (index: number): string => `/api/v1/participaciongastos/${field(shares[index], "id")}`;
    await expectStatus(call("DELETE", sharePath(1), "ana"), 204);
    await expectStatus(
        call("POST", "/api/v1/participaciongastos", "ana", {
            expenseId: field(second, "id"),
            userId: IDS.beto,
            amountInCents: 500,
        }),
        409,
    );
    const share = await expectStatus(
        call("POST", "/api/v1/participaciongastos", "ana", {
            expenseId: field(second, "id"),
            userId: IDS.beto,
            amountInCents: 300,
        }),
        201,
    );
    await expectStatus(
        call("POST", "/api/v1/participaciongastos", "ana", {
            expenseId: field(second, "id"),
            userId: IDS.beto,
            amountInCents: 1,
        }),
        409,
    );
    await expectStatus(
        call("POST", "/api/v1/participaciongastos", "ana", {
            expenseId: field(second, "id"),
            userId: IDS.carla,
            amountInCents: 1,
        }),
        422,
    );
    await expectStatus(call("GET", `/api/v1/participaciongastos?expenseId=${field(second, "id")}`, "lector"), 200);
    await expectStatus(call("GET", `/api/v1/participaciongastos/${field(share, "id")}`, "lector"), 200);
    await expectStatus(
        call("PATCH", `/api/v1/participaciongastos/${field(share, "id")}`, "beto", { amountInCents: 350 }),
        200,
    );
    await expectStatus(
        call("PATCH", `/api/v1/participaciongastos/${field(share, "id")}`, "beto", { amountInCents: 5000 }),
        409,
    );
    await expectStatus(call("GET", "/api/v1/participaciongastos", "ana"), 400);

    const balancePath = `/api/v1/grupos/${field(group, "id")}/balance`;
    const balanceOf = async (who: keyof Actors = "lector"): Promise<unknown> =>
        (await expectStatus(call("GET", balancePath, who), 200)).data;
    assert.deepEqual(await balanceOf(), [{ debtorId: IDS.ana, creditorId: IDS.beto, amountInCents: 1150 }]);
    await expectStatus(call("GET", balancePath, "carla"), 403);
    await expectStatus(call("GET", balancePath, undefined), 401);
    await expectStatus(call("GET", `/api/v1/grupos/${MISSING}/balance`, "admin"), 403);

    const settlement = await expectStatus(
        call("POST", "/api/v1/liquidaciones", "beto", {
            groupId: field(group, "id"),
            fromUserId: IDS.beto,
            toUserId: IDS.ana,
            amountInCents: 400,
            notes: "n",
        }),
        201,
    );
    const settlementPath = `/api/v1/liquidaciones/${field(settlement, "id")}`;
    await expectStatus(
        call("POST", "/api/v1/liquidaciones", "beto", {
            groupId: field(group, "id"),
            fromUserId: IDS.ana,
            toUserId: IDS.beto,
            amountInCents: 1,
        }),
        403,
    );
    await expectStatus(
        call("POST", "/api/v1/liquidaciones", "beto", {
            groupId: field(group, "id"),
            fromUserId: IDS.beto,
            toUserId: IDS.beto,
            amountInCents: 1,
        }),
        422,
    );
    await expectStatus(
        call("GET", `/api/v1/liquidaciones?grupo=${field(group, "id")}&status=CALCULATED_PENDING`, "lector"),
        200,
    );
    await expectStatus(call("GET", `/api/v1/liquidaciones?grupo=${field(group, "id")}&status=NOPE`, "lector"), 400);
    await expectStatus(call("GET", settlementPath, "lector"), 200);
    await expectStatus(call("PATCH", settlementPath, "beto", { notes: null, amountInCents: 450 }), 200);
    await expectStatus(call("PATCH", settlementPath, "beto", { status: "NOTIFIED" }), 400);
    const step = (path: string, suffix: string, who: keyof Actors | undefined, status: number, body?: unknown) =>
        expectStatus(call("PATCH", `${path}/${suffix}`, who, body), status);
    await step(settlementPath, "notificada", "carla", 403);
    await step(settlementPath, "notificada", "lector", 403);
    await step(settlementPath, "notificada", undefined, 401);
    await step(settlementPath, "notificada", "beto", 403);
    await step(settlementPath, "notificada", "ana", 200, { notes: "aviso" });
    await step(settlementPath, "pagada_en_revision", "beto", 200);
    await step(settlementPath, "verificada_liquidada", "ana", 409);
    await expectStatus(call("PATCH", settlementPath, "ana", { estado: "CALCULATED_PENDING" }), 200);
    await expectStatus(call("PATCH", settlementPath, "ana", { estado: "CONFIRMADO" }), 400);
    await step(settlementPath, "verificada_liquidada", "beto", 409);
    await step(`/api/v1/liquidaciones/${MISSING}`, "anulada", "beto", 403);
    await step(`/api/v1/liquidaciones/${MISSING}`, "anulada", "admin", 403);
    await expectStatus(call("GET", `${settlementPath}/historial`, "lector"), 200);
    await expectStatus(call("GET", `${settlementPath}/historial`, "carla"), 403);
    await step(settlementPath, "estado", undefined, 401, { estado: "CONFIRMADO" });
    await step(settlementPath, "estado", "lector", 403, { estado: "NOTIFIED" });
    await step(settlementPath, "estado", "carla", 403, { estado: "NOTIFIED" });
    await step(settlementPath, "estado", "ana", 400, { estado: "CONFIRMADO" });
    await step(settlementPath, "estado", "ana", 400);
    await step(settlementPath, "estado", "ana", 400, { estado: "NOTIFIED", amountInCents: 1 });
    await step(`/api/v1/liquidaciones/${MISSING}`, "estado", "beto", 403, { estado: "NOTIFIED" });
    await step(`/api/v1/liquidaciones/${MISSING}`, "estado", "admin", 403, { estado: "NOTIFIED" });
    await expectStatus(call("GET", `${settlementPath}/estado`, "ana"), 405);
    await step(settlementPath, "estado", "ana", 409, { estado: "PAID_UNDER_REVIEW" });
    await step(settlementPath, "estado", "ana", 200, { estado: "NOTIFIED", notes: "reaviso" });
    await step(settlementPath, "estado", "ana", 409, { estado: "NOTIFIED" });
    await expectStatus(call("PATCH", settlementPath, "ana", { estado: "NOTIFIED" }), 409);
    await step(settlementPath, "anulada", "ana", 200);
    await step(settlementPath, "notificada", "ana", 409);

    const gid = field(group, "id");
    const listing = (resource: string, query: string, who: keyof Actors = "lector"): ReturnType<ParityApi["call"]> =>
        call("GET", `/api/v1/${resource}?${query}`, who);
    await expectStatus(listing("gastos", `grupo=${gid}&mes=2026-11`), 200);
    await expectStatus(listing("gastos", `grupo=${gid}&mes=2026-10&categoria=${category[1].id}`), 200);
    await expectStatus(listing("gastos", `grupo=${gid}&mes=2025-01`), 200);
    await expectStatus(listing("gastos", `grupo=${gid}&sortBy=amountInCents&order=ASC`), 200);
    await expectStatus(listing("gastos", `grupo=${gid}&sortBy=createdAt&order=desc&limit=1&page=2`), 200);
    await expectStatus(listing("gastos", `grupo=${gid}&page=9&limit=1`), 200);
    for (const query of [
        `grupo=${gid}&mes=2026-13`,
        `grupo=${gid}&mes=10&from=2026-10-01T00:00:00Z`,
        `grupo=${gid}&from=2026-11-01T00:00:00Z&to=2026-10-01T00:00:00Z`,
        `grupo=${gid}&sortBy=fecha`,
        `grupo=${gid}&order=up`,
        `groupId=${gid}`,
        `grupo=${gid}&categoryId=${category[0].id}`,
    ]) {
        await expectStatus(listing("gastos", query), 400);
    }

    const alias = await expectStatus(
        call("POST", "/api/v1/liquidaciones", "beto", {
            groupId: gid,
            fromUserId: IDS.beto,
            toUserId: IDS.ana,
            amountInCents: 700,
        }),
        201,
    );
    const aliasPath = `/api/v1/liquidaciones/${field(alias, "id")}`;
    await expectStatus(listing("liquidaciones", `grupo=${gid}&pendiente=true&sortBy=amountInCents&order=DESC`), 200);
    await expectStatus(listing("liquidaciones", `grupo=${gid}&pendiente=true&sortBy=amountInCents&order=DESC`), 200);
    await expectStatus(listing("liquidaciones", `grupo=${gid}&pendiente=false`), 200);
    await expectStatus(listing("liquidaciones", `grupo=${gid}&sortBy=status&order=asc&limit=1`), 200);
    await expectStatus(listing("liquidaciones", `grupo=${gid}&pendiente=true&status=NOTIFIED`), 400);
    await expectStatus(listing("liquidaciones", `grupo=${gid}&pendiente=1`), 400);
    await expectStatus(listing("liquidaciones", `grupo=${gid}&sortBy=notes`), 400);
    await expectStatus(listing("liquidaciones", `grupo=${MISSING}`, "carla"), 403);
    await expectStatus(listing("liquidaciones", "grupo=1", "carla"), 400);
    await expectStatus(listing("liquidaciones", `grupo=${MISSING}`, "admin"), 403);
    await expectStatus(call("GET", aliasPath, "lector"), 200);
    await expectStatus(call("PATCH", aliasPath, "beto", { notes: "alias" }), 200);
    await expectStatus(
        call("POST", "/api/v1/liquidaciones", "beto", {
            groupId: gid,
            fromUserId: IDS.beto,
            toUserId: IDS.beto,
            amountInCents: 1,
        }),
        422,
    );
    await expectStatus(call("DELETE", aliasPath, "beto"), 204);
    await expectStatus(call("GET", `/api/v1/liquidaciones/${field(alias, "id")}`, "beto"), 404);

    for (const name of ["árbol", "Zorro", "avión", "zeta"]) {
        await expectStatus(call("POST", categoriesPath, "ana", { name }), 201);
    }
    await expectStatus(listing("categoriagastos", "sortBy=name&order=ASC"), 200);
    await expectStatus(listing("categoriagastos", "sortBy=name&order=DESC&limit=2&page=2"), 200);
    await expectStatus(listing("categoriagastos", "sortBy=color"), 400);
    await expectStatus(listing("grupohogares", "sortBy=name&order=DESC", "ana"), 200);
    await expectStatus(listing("grupohogares", "sortBy=updatedAt&order=desc", "admin"), 200);
    await expectStatus(listing("grupohogares", "sortBy=owner", "ana"), 400);
    await expectStatus(
        listing("participaciongastos", `expenseId=${field(second, "id")}&sortBy=amountInCents&order=DESC`),
        200,
    );
    await expectStatus(listing("participaciongastos", `expenseId=${field(second, "id")}&sortBy=userId`), 400);

    const budgetBody = (overrides: Json = {}): Json => ({
        groupId: gid,
        categoryId: category[0].id,
        limitAmountInCents: 50_000,
        periodStart: "2026-11-01T06:00:00Z",
        periodEnd: "2026-12-01T06:00:00Z",
        ...overrides,
    });
    const budget = await expectStatus(call("POST", "/api/v1/presupuestos", "ana", budgetBody()), 201);
    await expectStatus(call("POST", "/api/v1/presupuestos", "ana", budgetBody()), 409);
    await expectStatus(
        call("POST", "/api/v1/presupuestos", "ana", budgetBody({ periodStart: "2026-11-15T06:00:00Z" })),
        409,
    );
    await expectStatus(
        call(
            "POST",
            "/api/v1/presupuestos",
            "ana",
            budgetBody({
                periodStart: "2026-12-01T06:00:00Z",
                periodEnd: "2027-01-01T06:00:00Z",
                limitAmountInCents: 70_000,
            }),
        ),
        201,
    );
    await expectStatus(call("POST", "/api/v1/presupuestos", "ana", budgetBody({ categoryId: category[1].id })), 201);
    await expectStatus(call("POST", "/api/v1/presupuestos", "ana", budgetBody({ categoryId: MISSING })), 422);
    await expectStatus(
        call("POST", "/api/v1/presupuestos", "ana", budgetBody({ periodEnd: "2026-11-01T06:00:00Z" })),
        422,
    );
    await expectStatus(
        call("POST", "/api/v1/presupuestos", "ana", budgetBody({ periodEnd: "2028-01-01T06:00:00Z" })),
        422,
    );
    await expectStatus(call("POST", "/api/v1/presupuestos", "ana", budgetBody({ limitAmountInCents: 0 })), 400);
    await expectStatus(call("POST", "/api/v1/presupuestos", "ana", budgetBody({ periodStart: "2026-11-01" })), 400);
    await expectStatus(call("POST", "/api/v1/presupuestos", "ana", budgetBody({ extra: 1 })), 400);
    await expectStatus(call("POST", "/api/v1/presupuestos", "beto", budgetBody()), 403);
    await expectStatus(call("POST", "/api/v1/presupuestos", "lector", budgetBody()), 403);
    await expectStatus(call("POST", "/api/v1/presupuestos", "carla", budgetBody()), 403);
    await expectStatus(call("POST", "/api/v1/presupuestos", "admin", budgetBody({ groupId: MISSING })), 403);
    await expectStatus(call("POST", "/api/v1/presupuestos", undefined, budgetBody()), 401);
    await expectStatus(listing("presupuestos", `grupo=${gid}`), 200);
    await expectStatus(listing("presupuestos", `grupo=${gid}&mes=2026-11`), 200);
    await expectStatus(listing("presupuestos", `grupo=${gid}&mes=2026-12&categoria=${category[0].id}`), 200);
    await expectStatus(listing("presupuestos", `grupo=${gid}&mes=2025-01`), 200);
    await expectStatus(listing("presupuestos", `grupo=${gid}&sortBy=limitAmountInCents&order=ASC`), 200);
    await expectStatus(listing("presupuestos", `grupo=${gid}&sortBy=createdAt&order=desc&limit=1&page=2`), 200);
    await expectStatus(listing("presupuestos", `grupo=${gid}&page=9&limit=1`), 200);
    for (const query of [`mes=13`, `sortBy=notes`, `limit=0`, `x=1`, `categoria=1`]) {
        await expectStatus(listing("presupuestos", `grupo=${gid}&${query}`), 400);
    }
    await expectStatus(listing("presupuestos", ""), 400);
    await expectStatus(listing("presupuestos", `grupo=${MISSING}`, "carla"), 403);
    await expectStatus(listing("presupuestos", `grupo=${gid}`, "carla"), 403);
    await expectStatus(listing("presupuestos", `grupo=${MISSING}`, "admin"), 403);
    await expectStatus(call("GET", `/api/v1/presupuestos?grupo=${gid}`), 401);
    await expectStatus(call("PUT", "/api/v1/presupuestos", "ana", {}), 405);
    const budgetOnly = await expectStatus(call("POST", categoriesPath, "ana", { name: "Solo presupuesto" }), 201);
    await expectStatus(
        call(
            "POST",
            "/api/v1/presupuestos",
            "ana",
            budgetBody({
                categoryId: field(budgetOnly, "id"),
                periodStart: "2030-11-01T06:00:00Z",
                periodEnd: "2030-12-01T06:00:00Z",
            }),
        ),
        201,
    );
    await expectStatus(call("DELETE", `${categoriesPath}/${field(budgetOnly, "id")}`, "ana"), 409);
    await expectStatus(listing("categoriagastos", "q=PRESUPUESTO"), 200);
    await expectStatus(listing("categoriagastos", "q=%25"), 200);
    await expectStatus(listing("categoriagastos", "q="), 400);
    assert.ok(field(budget, "id"));

    await expectStatus(call("DELETE", `${categoriesPath}/${field(pets, "id")}`, "ana"), 204);
    await expectStatus(call("DELETE", `${categoriesPath}/${category[1].id}`, "ana"), 204);
    await expectStatus(call("DELETE", `${groupPath}/miembros/${IDS.beto}`, "ana"), 409);
    await expectStatus(call("DELETE", groupPath, "ana"), 409);
    await expectStatus(call("DELETE", `/api/v1/usuarios/${IDS.admin}`, "admin"), 409);
    await expectStatus(call("DELETE", settlementPath, "beto"), 204);
    await expectStatus(call("GET", settlementPath, "beto"), 404);
    await expectStatus(call("GET", `${settlementPath}/historial`, "beto"), 404);
    await expectStatus(call("DELETE", expensePath, "ana"), 204);
    await expectStatus(call("GET", expensePath, "ana"), 404);
    await expectStatus(call("GET", `/api/v1/participaciongastos/${field(share, "id")}`, "ana"), 200);
    await expectStatus(call("DELETE", secondPath, "ana"), 204);
    assert.deepEqual(await balanceOf("ana"), []);
    await expectStatus(call("GET", `/api/v1/participaciongastos/${field(share, "id")}`, "ana"), 404);
    await expectStatus(call("POST", "/api/v1/gastos", "beto", expenseBody()), 201);
    assert.deepEqual(await balanceOf("ana"), [{ debtorId: IDS.ana, creditorId: IDS.beto, amountInCents: 600 }]);

    const saldar = (who: keyof Actors | undefined, amountInCents: number, overrides: Json = {}) =>
        call("POST", "/api/v1/liquidaciones/saldar", who, {
            groupId: gid,
            fromUserId: IDS.ana,
            toUserId: IDS.beto,
            amountInCents,
            ...overrides,
        });
    await expectStatus(saldar("ana", 601), 409);
    await expectStatus(saldar("beto", 10, { fromUserId: IDS.beto, toUserId: IDS.ana }), 409);
    await expectStatus(saldar("ana", 10, { toUserId: IDS.ana }), 422);
    await expectStatus(saldar("ana", 10, { toUserId: IDS.carla }), 422);
    await expectStatus(saldar("admin", 10, { groupId: MISSING }), 403);
    await expectStatus(call("POST", "/api/v1/liquidaciones/saldar", "ana", {}), 400);
    await expectStatus(saldar("lector", 10), 403);
    await expectStatus(saldar("carla", 10), 403);
    await expectStatus(saldar("beto", 10), 403);
    await expectStatus(saldar(undefined, 10), 401);
    await expectStatus(call("GET", "/api/v1/liquidaciones/saldar", "ana"), 405);
    const partial = await expectStatus(saldar("ana", 200, { notes: "parcial" }), 201);
    assert.equal(partial.remainingInCents, 400);
    assert.deepEqual(await balanceOf("ana"), [{ debtorId: IDS.ana, creditorId: IDS.beto, amountInCents: 400 }]);
    await expectStatus(call("PATCH", `/api/v1/liquidaciones/${field(partial, "id")}`, "ana", { notes: "x" }), 409);
    await expectStatus(call("DELETE", `/api/v1/liquidaciones/${field(partial, "id")}`, "ana"), 409);
    const crud = await expectStatus(
        call("POST", "/api/v1/liquidaciones", "ana", {
            groupId: gid,
            fromUserId: IDS.ana,
            toUserId: IDS.beto,
            amountInCents: 150,
        }),
        201,
    );
    const crudPath = `/api/v1/liquidaciones/${field(crud, "id")}`;
    await step(crudPath, "notificada", "beto", 200);
    await step(crudPath, "pagada_en_revision", "beto", 403);
    await step(crudPath, "estado", "ana", 200, { estado: "PAID_UNDER_REVIEW" });
    await step(crudPath, "estado", "beto", 200, { estado: "VERIFIED_SETTLED" });
    assert.deepEqual(await balanceOf("ana"), [{ debtorId: IDS.ana, creditorId: IDS.beto, amountInCents: 250 }]);
    await step(crudPath, "verificada_liquidada", "beto", 409);
    await step(crudPath, "anulada", "ana", 409);
    await expectStatus(call("GET", `${crudPath}/historial`, "lector"), 200);
    await expectStatus(call("GET", `/api/v1/liquidaciones/${field(partial, "id")}/historial`, "lector"), 200);
    await step(`/api/v1/liquidaciones/${field(partial, "id")}`, "anulada", "ana", 409);
    const total = await expectStatus(saldar("ana", 250), 201);
    assert.equal(total.remainingInCents, 0);
    assert.deepEqual(await balanceOf("ana"), []);
    await expectStatus(saldar("ana", 1), 409);

    const repartir = (who: keyof Actors | undefined, body: Json) =>
        call("POST", "/api/v1/gastos/repartir", who, {
            groupId: gid,
            categoryId: category[0].id,
            description: "Reparto",
            date: "2026-11-02T10:00:00Z",
            ...body,
        });
    const sharesOf = (reply: Json) =>
        (reply.participations as Json[]).map((entry) => [entry.userId, entry.amountInCents]);
    const nets = async () => (await expectStatus(call("GET", `/api/v1/grupos/${gid}/balances`, "lector"), 200)).data;
    const plan = async () => (await expectStatus(call("GET", `/api/v1/grupos/${gid}/deudas`, "lector"), 200)).data;
    const equalSplit = await expectStatus(
        repartir("ana", {
            amountInCents: 101,
            splitType: "equal",
            participants: [{ userId: IDS.ana }, { userId: IDS.beto }],
        }),
        201,
    );
    assert.deepEqual(sharesOf(equalSplit), [
        [IDS.ana, 51],
        [IDS.beto, 50],
    ]);
    const percentage = await expectStatus(
        repartir("beto", {
            amountInCents: 101,
            splitType: "percentage",
            participants: [
                { userId: IDS.ana, basisPoints: 3333 },
                { userId: IDS.beto, basisPoints: 6667 },
            ],
        }),
        201,
    );
    assert.deepEqual(sharesOf(percentage), [
        [IDS.ana, 34],
        [IDS.beto, 67],
    ]);
    const byShares = await expectStatus(
        repartir("ana", {
            amountInCents: 101,
            splitType: "shares",
            participants: [
                { userId: IDS.ana, shares: 2 },
                { userId: IDS.beto, shares: 5 },
            ],
        }),
        201,
    );
    assert.deepEqual(sharesOf(byShares), [
        [IDS.ana, 29],
        [IDS.beto, 72],
    ]);
    await expectStatus(
        repartir("ana", {
            amountInCents: 101,
            splitType: "exact",
            participants: [
                { userId: IDS.ana, amountInCents: 7 },
                { userId: IDS.beto, amountInCents: 94 },
            ],
        }),
        201,
    );
    assert.deepEqual(await nets(), [
        { userId: IDS.ana, netInCents: 182 },
        { userId: IDS.lector, netInCents: 0 },
        { userId: IDS.beto, netInCents: -182 },
    ]);
    assert.deepEqual(await plan(), [{ debtorId: IDS.beto, creditorId: IDS.ana, amountInCents: 182 }]);
    await expectStatus(
        repartir("ana", {
            amountInCents: 101,
            splitType: "percentage",
            participants: [{ userId: IDS.ana, basisPoints: 9999 }],
        }),
        422,
    );
    await expectStatus(
        repartir("ana", {
            amountInCents: 101,
            splitType: "exact",
            participants: [{ userId: IDS.ana, amountInCents: 100 }],
        }),
        422,
    );
    await expectStatus(
        repartir("ana", { amountInCents: 101, splitType: "equal", participants: [{ userId: IDS.carla }] }),
        422,
    );
    await expectStatus(
        repartir("admin", {
            groupId: MISSING,
            amountInCents: 101,
            splitType: "equal",
            participants: [{ userId: IDS.ana }],
        }),
        403,
    );
    await expectStatus(repartir("ana", {}), 400);
    await expectStatus(
        repartir("ana", {
            amountInCents: 101,
            splitType: "equal",
            participants: [{ userId: IDS.ana }, { userId: IDS.ana }],
        }),
        400,
    );
    await expectStatus(
        repartir("lector", { amountInCents: 101, splitType: "equal", participants: [{ userId: IDS.ana }] }),
        403,
    );
    await expectStatus(
        repartir("carla", { amountInCents: 101, splitType: "equal", participants: [{ userId: IDS.ana }] }),
        403,
    );
    await expectStatus(
        repartir("beto", {
            paidBy: IDS.ana,
            amountInCents: 101,
            splitType: "equal",
            participants: [{ userId: IDS.ana }],
        }),
        403,
    );
    await expectStatus(repartir(undefined, {}), 401);
    await expectStatus(call("GET", "/api/v1/gastos/repartir", "ana"), 405);
    await expectStatus(call("GET", `/api/v1/grupos/${gid}/balances`, "carla"), 403);
    await expectStatus(call("GET", `/api/v1/grupos/${gid}/deudas`, undefined), 401);
    await expectStatus(call("GET", `/api/v1/grupos/${MISSING}/balances`, "admin"), 403);
    await expectStatus(call("GET", `/api/v1/grupos/${MISSING}/deudas`, "admin"), 403);
    await expectStatus(call("POST", `/api/v1/grupos/${gid}/deudas`, "ana", {}), 405);
    await expectStatus(call("DELETE", `/api/v1/gastos/${field(equalSplit, "id")}`, "ana"), 204);
    assert.deepEqual(await plan(), [{ debtorId: IDS.beto, creditorId: IDS.ana, amountInCents: 132 }]);
    await expectStatus(saldar("beto", 82, { fromUserId: IDS.beto, toUserId: IDS.ana }), 201);
    assert.deepEqual(await nets(), [
        { userId: IDS.ana, netInCents: 50 },
        { userId: IDS.lector, netInCents: 0 },
        { userId: IDS.beto, netInCents: -50 },
    ]);
    assert.deepEqual(await plan(), [{ debtorId: IDS.beto, creditorId: IDS.ana, amountInCents: 50 }]);
    assert.deepEqual(await balanceOf("ana"), [{ debtorId: IDS.beto, creditorId: IDS.ana, amountInCents: 50 }]);
    await expectStatus(call("DELETE", groupPath, "ana"), 409);
    await expectStatus(call("DELETE", `/api/v1/usuarios/${IDS.carla}`, "admin"), 204);
    await expectStatus(call("GET", "/api/v1/auth/me", "carla"), 401);
    await expectStatus(call("DELETE", `${groupPath}/miembros/${IDS.lector}`, "ana"), 204);
}

export function defineEntitiesHttpParityScenarios(label: string, createBackend: () => Promise<ContractBackend>): void {
    void describe(`entities http parity: ${label}`, () => {
        void test("el recorrido completo de las seis entidades responde lo esperado", async () => {
            const api = await openParityApi(await createBackend());
            try {
                await runEntitiesScenario(api);
                const errors = api.steps.filter((step) => step.status >= 400);
                assert.ok(errors.length > 20);
                for (const step of errors) {
                    assert.ok((step.body as Json).error, step.label);
                    assert.doesNotMatch(
                        JSON.stringify(step.body),
                        /SELECT|INSERT|UPDATE|pg_|constraint|violates|\.ts:|node_modules|stack/i,
                        step.label,
                    );
                }
            } finally {
                await api.close();
            }
        });

        void test("un fallo al guardar una participación en POST /gastos no deja gasto ni participaciones", async () => {
            const backend = await createBackend();
            const inner = backend.repos.expenseParticipationRepository;
            let saves = 0;
            const failing: IExpenseParticipationRepository = {
                findById: (id, options) => inner.findById(id, options),
                findByExpense: (id) => inner.findByExpense(id),
                findByExpenseIds: (ids) => inner.findByExpenseIds(ids),
                findForUserLines: (group, user) => inner.findForUserLines(group, user),
                list: (query) => inner.list(query),
                softDelete: (id, at) => inner.softDelete(id, at),
                softDeleteByExpense: (id, at) => inner.softDeleteByExpense(id, at),
                save: (participation) => {
                    saves += 1;
                    return saves === 2 ? Promise.reject(new Error("injected failure")) : inner.save(participation);
                },
            };
            const api = await openParityApi(backend, { expenseParticipationRepository: failing });
            try {
                const group = await api.call("POST", "/api/v1/grupohogares", "ana", { name: "Depa" });
                const groupId = String(group.raw.id);
                await joinByInvitation(
                    (path, body) => api.call("POST", path, "ana", body),
                    (path, body) => api.call("POST", path, "beto", body),
                    groupId,
                );
                const category = (await backend.repos.expenseCategoryRepository.list({ page: 1, limit: 1 })).items[0];
                const reply = await api.call("POST", "/api/v1/gastos", "ana", {
                    groupId,
                    categoryId: category.id,
                    description: "x",
                    amountInCents: 1000,
                    split: [
                        { userId: IDS.ana, amountInCents: 500 },
                        { userId: IDS.beto, amountInCents: 500 },
                    ],
                });
                assert.equal(reply.status, 500);
                assert.equal(saves, 2);
                const stored = await backend.repos.expenseRepository.search({
                    groupId,
                    page: 1,
                    limit: 10,
                    includeDeleted: true,
                });
                assert.equal(stored.total, 0);
                const shares = await inner.list({ page: 1, limit: 10, includeDeleted: true });
                assert.equal(shares.total, 0);
            } finally {
                await api.close();
            }
        });
    });
}

export async function recordEntitiesTranscript(createBackend: () => Promise<ContractBackend>): Promise<Step[]> {
    const api = await openParityApi(await createBackend());
    try {
        await runEntitiesScenario(api);
        return normalizeTranscript(api.steps);
    } finally {
        await api.close();
    }
}
