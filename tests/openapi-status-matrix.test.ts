import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Account } from "../src/domain/entities/account.js";
import { Notification } from "../src/domain/entities/notification.js";
import { pairOf } from "../src/domain/cross-balance-deltas.js";
import type { ComputeInput, ComputeOutput, ComputePool, ComputeTaskName } from "../src/application/compute-pool.js";
import {
    ComputeTimeoutError,
    ComputeUnavailableError,
    TransactionRetriesExhaustedError,
} from "../src/domain/errors.js";
import { InlineComputePool } from "../src/infrastructure/compute/inline-compute-pool.js";
import { Money } from "../src/domain/value-objects/money.js";
import {
    AccountType,
    GroupRole,
    MovementType,
    NotificationType,
    SettlementStatus,
    UserRole,
} from "../src/domain/enums.js";
import { InvitationThrottle } from "../src/application/invitation-throttle.js";
import { MemoryLoginAttemptStore } from "../src/application/memory-login-attempt-store.js";
import { WriteQuota } from "../src/application/write-quota.js";
import { OPENAPI_OPERATIONS, buildOpenApiDocument } from "../src/presentation/openapi/openapi.js";
import type { DocumentedOperation } from "../src/presentation/openapi/openapi.js";
import { createMemoryRepositories } from "../src/infrastructure/memory/index.js";
import { recordEntitiesTranscript } from "./contracts/entities-http-parity.js";
import { seedFixtures } from "./contracts/fixtures.js";
import { addAccount, addMovement } from "./support/report-facts.js";
import { seedInstallmentPurchase } from "./helpers.js";
import { accountFlow } from "./support/account-flow.js";
import { supportHttpFlow } from "./support/account-support-http-flow.js";
import { RIG_PASSWORD, startAccountRig } from "./support/account-rig.js";
import type { AccountRig } from "./support/account-rig.js";
import { metricsFlow } from "./support/metrics-flow.js";
import { refreshFlow } from "./support/refresh-flow.js";
import { CONTACTS, withContactWorld } from "./support/contact-http.js";
import { FEEDBACK, withFeedbackWorld } from "./support/feedback-support.js";
import { MANAGED, NOTES, withReleaseNoteWorld } from "./support/release-note-support.js";
import { RECURRING, paymentBody, withRecurringWorld } from "./support/recurring-payment-http.js";
import { CURRENCIES, LOCALES, preferencesPath, withPreferencesWorld } from "./support/user-preferences-http.js";
import { RecurringPayment } from "../src/domain/entities/recurring-payment.js";
import { RecurringFrequency } from "../src/domain/enums.js";
import { HOUSEHOLD_DEBTS, withHouseholdDebtWorld } from "./support/household-debt-http.js";
import { withMyShareWorld } from "./support/my-share-http.js";
import { receivablePaths } from "./support/bulk-collection.js";
import { DEBTS, withDebtWorld } from "./support/personal-debt-http.js";
import { seedCard, seedDebit } from "./support/card-payment-support.js";
import { withGoogleRig } from "./support/google-support.js";
import { withEntities } from "./support/entities-support.js";
import type { Actor, Body, EntitiesApp } from "./support/entities-support.js";

const PREEXISTING = new Set([
    "getHealth",
    "registerUser",
    "loginUser",
    "getCurrentUser",
    "listUsers",
    "getUser",
    "changeUserRole",
]);
const NEW_OPERATIONS = OPENAPI_OPERATIONS.filter((operation) => !PREEXISTING.has(operation.operationId));

const key = (operation: DocumentedOperation): string => `${operation.method.toUpperCase()} ${operation.path}`;

function matcher(operation: DocumentedOperation): RegExp {
    return new RegExp(`^/api/v1${operation.path.replace(/\{[^}]+\}/g, "[^/]+")}$`);
}

class Observed {
    private readonly seen = new Map<string, Set<number>>();

    record(method: string, path: string, status: number): void {
        const clean = path.split("?")[0];
        for (const operation of NEW_OPERATIONS) {
            // Un 405 es de la ruta, no de un método: se atribuye a cada operación documentada en esa ruta.
            const sameMethod = operation.method.toUpperCase() === method.toUpperCase() || status === 405;
            if (sameMethod && matcher(operation).test(clean)) {
                const codes = this.seen.get(key(operation)) ?? new Set<number>();
                codes.add(status);
                this.seen.set(key(operation), codes);
            }
        }
    }

    codes(operation: DocumentedOperation): Set<number> {
        return this.seen.get(key(operation)) ?? new Set<number>();
    }
}

// Los códigos solo existen con envío de correo, que las apps de arriba no tienen.
async function changeCodeFlow(observed: Observed): Promise<void> {
    const rig = await startAccountRig({ changeCode: true });
    try {
        const user = await rig.addUser({ verified: true });
        const token = String((await rig.login(user.email.toString())).body.accessToken);
        for (const currentPassword of [RIG_PASSWORD, RIG_PASSWORD, "no-es-la-clave-1"]) {
            const body = { purpose: "password", currentPassword };
            const reply = await rig.call("POST", "/auth/change-code", body, token);
            observed.record("POST", "/api/v1/auth/change-code", reply.status);
        }
        const preview = await rig.call("GET", "/auth/account-deletion", undefined, token);
        observed.record("GET", "/api/v1/auth/account-deletion", preview.status);
        const refused = await rig.call("POST", "/auth/account-deletion", { currentPassword: RIG_PASSWORD }, token);
        observed.record("POST", "/api/v1/auth/account-deletion", refused.status);
        await accountDeletionFlow(rig, observed);
    } finally {
        await rig.close();
    }
}

async function accountDeletionFlow(rig: AccountRig, observed: Observed): Promise<void> {
    const signIn = async (role: UserRole) => {
        const user = await rig.addUser({ verified: true, role });
        return String((await rig.login(user.email.toString())).body.accessToken);
    };
    const remove = async (token: string, currentPassword = RIG_PASSWORD) => {
        rig.clock.advance(61);
        const purpose = { purpose: "delete_account", currentPassword };
        const asked = await rig.call("POST", "/auth/change-code", purpose, token);
        await rig.flush();
        const code = asked.status === 202 ? rig.lastCode() : undefined;
        const body = { currentPassword, ...(code ? { code } : {}) };
        const reply = await rig.call("POST", "/auth/account-deletion", body, token);
        observed.record("POST", "/api/v1/auth/account-deletion", reply.status);
    };
    await remove(await signIn(UserRole.SYSTEM_ADMIN));
    const member = await signIn(UserRole.MEMBER);
    await remove(member);
    const stubborn = await signIn(UserRole.MEMBER);
    for (let index = 0; index < 6; index += 1) await remove(stubborn, "no-es-la-clave-1");
}

// Los 303 solo existen con Google configurado.
async function googleFlow(observed: Observed): Promise<void> {
    await withGoogleRig(async (rig) => {
        const entry = await rig.enter();
        observed.record("GET", "/api/v1/auth/google/start", entry.flow.response.status);
        observed.record("GET", "/api/v1/auth/google/callback", entry.response.status);
        const { token } = await rig.signUp({ email: "matriz@gmail.com", sub: "s-matriz" });
        const linked = await rig.call("POST", "/auth/google/link", { currentPassword: "x" }, token);
        observed.record("POST", "/api/v1/auth/google/link", linked.status);
        const refused = await rig.call("POST", "/auth/google/unlink", {}, token);
        observed.record("POST", "/api/v1/auth/google/unlink", refused.status);
        await rig.addAccount("matriz-clave@gmail.com");
        const member = String((await rig.login("matriz-clave@gmail.com")).body.accessToken);
        const started = await rig.startLink(member);
        observed.record("POST", "/api/v1/auth/google/link", started.response.status);
        const unlinked = await rig.call("POST", "/auth/google/unlink", {}, member);
        observed.record("POST", "/api/v1/auth/google/unlink", unlinked.status);
        for (let attempt = 0; attempt < 6; attempt += 1) {
            const body = { currentPassword: "no-es-la-clave-1" };
            const wrong = await rig.call("POST", "/auth/google/link", body, member);
            observed.record("POST", "/api/v1/auth/google/link", wrong.status);
        }
        await rig.addAccount("matriz-freno@gmail.com", { google: "s-freno" });
        const stubborn = String((await rig.login("matriz-freno@gmail.com")).body.accessToken);
        for (let attempt = 0; attempt < 6; attempt += 1) {
            const body = { currentPassword: "no-es-la-clave-1" };
            const wrong = await rig.call("POST", "/auth/google/unlink", body, stubborn);
            observed.record("POST", "/api/v1/auth/google/unlink", wrong.status);
        }
    });
}

// El 404 de un hogar solo lo ve quien pertenece a un hogar ya eliminado: a los demás se les responde 403.
async function deletedHouseholdFlow(observed: Observed): Promise<void> {
    await withHouseholdDebtWorld(async (w, app) => {
        const owner = w.ana;
        const gid = w.group.id;
        const categoryId = await app.firstCategoryId();
        const created = async (path: string, body: Body): Promise<string> => {
            const reply = await app.call("POST", path, owner, body);
            assert.equal(reply.status, 201, `${path}: ${JSON.stringify(reply.body)}`);
            return String(reply.body.id);
        };
        const expense = await app.seedExpense({ group: w.group, paidBy: owner.user });
        const share = await created("/api/v1/participaciongastos", {
            expenseId: expense.id,
            userId: w.beto.user.id,
            amountInCents: 100,
        });
        const settlement = await app.seedSettlement({ group: w.group, from: w.beto.user, to: owner.user });
        const loan = await created("/api/v1/prestamos", {
            groupId: gid,
            lenderId: owner.user.id,
            borrowerId: w.beto.user.id,
            amountInCents: 500,
            description: "Prestamo",
        });
        const investment = await created("/api/v1/inversiones", { groupId: gid, name: "Fondo" });
        const list = await created("/api/v1/listas-compras", { groupId: gid, name: "Super" });
        const debt = await w.debt(w.beto);
        const account = (await seedDebit(app.repos, owner.user.id)).id;
        await app.repos.groupRepository.softDelete(gid, new Date());

        const home = `/api/v1/grupohogares/${gid}`;
        const views = [
            "categorias",
            "balance",
            "balances",
            "deudas",
            "libreta",
            "limites",
            "resumen",
            "mi-parte",
            "mi-parte/detalle",
        ];
        const reports = ["balance", "distribucion-gastos", "gasto-vs-presupuesto", "analitica", "mensual"];
        const exports = ["excel", "pdf", "csv"].map((format) => `exportar/${format}`);
        const transitions = [
            "calculada_pendiente",
            "notificada",
            "pagada_en_revision",
            "verificada_liquidada",
            "anulada",
        ];
        const gets = [
            home,
            `${home}/miembros`,
            `${home}/invitaciones`,
            ...views.map((view) => `/api/v1/grupos/${gid}/${view}`),
            `/api/v1/gastos?grupo=${gid}`,
            `/api/v1/participaciongastos?expenseId=${expense.id}`,
            `/api/v1/liquidaciones?grupo=${gid}`,
            `/api/v1/presupuestos?grupo=${gid}`,
            `/api/v1/prestamos?grupo=${gid}`,
            `/api/v1/prestamos/${loan}`,
            `/api/v1/prestamos/${loan}/abonos`,
            `/api/v1/inversiones?grupo=${gid}`,
            `/api/v1/inversiones/${investment}`,
            `/api/v1/inversiones/${investment}/aportes`,
            `/api/v1/inversiones/${investment}/rendimientos`,
            `/api/v1/listas-compras?grupo=${gid}`,
            `/api/v1/listas-compras/${list}`,
            `/api/v1/listas-compras/${list}/items`,
            `/api/v1/deudas-hogar?grupo=${gid}`,
            `/api/v1/deudas-hogar/resumen?grupo=${gid}`,
            `/api/v1/deudas-hogar/${String(debt.id)}/cobros`,
            `/api/v1/eventos?grupo=${gid}`,
            ...[...reports, ...exports].map((report) => `/api/v1/reportes/${report}?grupo=${gid}&mes=2026-11`),
        ];
        const writes: [string, string, unknown?][] = [
            ["PATCH", home, { name: "x" }],
            ["POST", `/api/v1/grupos/${gid}/categorias`, { name: "x" }],
            ["DELETE", home],
            ["POST", `${home}/invitaciones`, {}],
            ["DELETE", `${home}/invitaciones/${randomUUID()}`],
            ["DELETE", `${home}/miembros/${w.beto.user.id}`],
            ["PATCH", `/api/v1/gastos/${expense.id}`, { description: "x" }],
            ["DELETE", `/api/v1/gastos/${expense.id}`],
            ["PATCH", `/api/v1/participaciongastos/${share}`, { amountInCents: 50 }],
            ["DELETE", `/api/v1/participaciongastos/${share}`],
            ["PATCH", `/api/v1/liquidaciones/${settlement.id}`, { notes: "x" }],
            ["DELETE", `/api/v1/liquidaciones/${settlement.id}`],
            ...transitions.map((step): [string, string, unknown] => [
                "PATCH",
                `/api/v1/liquidaciones/${settlement.id}/${step}`,
                {},
            ]),
            ["PATCH", `/api/v1/liquidaciones/${settlement.id}/estado`, { estado: "NOTIFIED" }],
            [
                "POST",
                "/api/v1/presupuestos",
                {
                    groupId: gid,
                    categoryId,
                    limitAmountInCents: 100,
                    periodStart: "2026-11-01T00:00:00Z",
                    periodEnd: "2026-12-01T00:00:00Z",
                },
            ],
            ["POST", `/api/v1/prestamos/${loan}/liquidar`, {}],
            ["POST", `/api/v1/prestamos/${loan}/abonos`, { amountInCents: 1 }],
            ["POST", "/api/v1/inversiones", { groupId: gid, name: "Otro" }],
            ["POST", `/api/v1/inversiones/${investment}/aportes`, { accountId: account, amountInCents: 1 }],
            ["POST", `/api/v1/inversiones/${investment}/rendimientos`, { amountInCents: 1 }],
            ["POST", "/api/v1/listas-compras", { groupId: gid, name: "Otra" }],
            ["POST", `/api/v1/listas-compras/${list}/items`, { name: "Pan" }],
            ["POST", `/api/v1/deudas-hogar/${String(debt.id)}/retirar-disputa`, {}],
            ["POST", `/api/v1/deudas-hogar/${String(debt.id)}/anular`, {}],
        ];
        for (const path of gets) observed.record("GET", path, (await app.call("GET", path, owner)).status);
        for (const [method, path, body] of writes) {
            observed.record(method, path, (await app.call(method, path, owner, body)).status);
        }
    });
}

function concretePath(operation: DocumentedOperation): string {
    const filled = operation.path.replace(/\{[^}]+\}/g, () => randomUUID());
    const required = ((operation.query?.required as string[] | undefined) ?? []).map(
        (name) => `${name}=${randomUUID()}`,
    );
    return `/api/v1${filled}${required.length > 0 ? `?${required.join("&")}` : ""}`;
}

async function probe(app: EntitiesApp, observed: Observed, actors: Record<string, Actor>): Promise<void> {
    const send = async (
        method: string,
        path: string,
        who?: Actor,
        body?: unknown,
        extra: Record<string, string> = {},
    ) => {
        const response = await fetch(`${app.baseURL}${path}`, {
            method,
            headers: {
                ...(who ? { authorization: `Bearer ${who.token}` } : {}),
                ...(body === undefined ? {} : { "content-type": "application/json" }),
                ...extra,
            },
            body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
        });
        await response.arrayBuffer();
        observed.record(method, path, response.status);
    };
    // La app de la sonda no tiene Google: con un cuerpo válido, vincular responde 404.
    await send("POST", "/api/v1/auth/google/link", actors.member, { currentPassword: "x" });
    for (const operation of NEW_OPERATIONS) {
        const path = concretePath(operation);
        const method = operation.method.toUpperCase();
        const hasBody = operation.body !== undefined;
        // El cierre de sesion revoca el token con el que se llama: cada peticion usa un actor nuevo.
        const revokes = operation.path === "/auth/logout";
        const as = async (role: UserRole, shared: Actor): Promise<Actor> => (revokes ? app.actor(role) : shared);
        const admin = (): Promise<Actor> => as(UserRole.SYSTEM_ADMIN, actors.admin);
        await send(method, path, undefined, hasBody ? {} : undefined);
        for (const [role, shared] of [
            [UserRole.MEMBER, actors.member],
            [UserRole.READER, actors.reader],
            [UserRole.SYSTEM_ADMIN, actors.admin],
        ] as const) {
            await send(method, path, await as(role, shared), hasBody ? {} : undefined);
        }
        if (operation.query) await send(method, `${path.split("?")[0]}?limit=0`, await admin());
        else await send(method, `${path}?zzExtra=1`, await admin());
        await send("PUT", path, await admin(), {});
        if (hasBody) {
            await send(method, path, await admin(), `{"pad":"${"x".repeat(200_000)}"}`);
            await send(method, path, await admin(), {}, { "content-encoding": "unknown" });
        }
    }
}

async function feedbackFlow(observed: Observed): Promise<void> {
    await withFeedbackWorld(async ({ ana, admin, send, mark }) => {
        const body = { type: "IDEA", message: "Un modo oscuro estaría bien" };
        const first = await send(ana, body);
        observed.record("POST", FEEDBACK, first.status);
        for (const id of [String(first.body.id), randomUUID()]) {
            observed.record("PATCH", `${FEEDBACK}/${id}`, (await mark(admin, id, { status: "READ" })).status);
        }
        for (let index = 0; index < 5; index += 1) observed.record("POST", FEEDBACK, (await send(ana, body)).status);
    });
}

async function releaseNotesFlow(observed: Observed): Promise<void> {
    const writeQuota = new WriteQuota(new MemoryLoginAttemptStore(), 9);
    await withReleaseNoteWorld(
        async ({ ana, admin, create, update, remove, managed, history, pending, seen }, app) => {
            const record = (method: string, path: string, status: number): void => {
                observed.record(method, path, status);
            };
            const draft = { date: "2027-01-05", text: "Borrador" };
            const created = await create(admin, draft);
            const id = String(created.body.id);
            record("POST", MANAGED, created.status);
            record("POST", MANAGED, (await create(admin, draft)).status);
            record("PATCH", `${MANAGED}/${id}`, (await update(admin, id, { status: "PUBLISHED" })).status);
            record("DELETE", `${MANAGED}/${id}`, (await remove(admin, id)).status);
            record("PATCH", `${MANAGED}/${id}`, (await update(admin, id, { announce: false })).status);
            record("PATCH", `${MANAGED}/${id}`, (await update(admin, id, { status: "DRAFT" })).status);
            record("DELETE", `${MANAGED}/${id}`, (await remove(admin, id)).status);
            record("DELETE", `${MANAGED}/${id}`, (await remove(admin, id)).status);
            record("PATCH", `${MANAGED}/${id}`, (await update(admin, id, { text: "x" })).status);
            record("POST", MANAGED, (await create(admin, draft)).status);
            record("PATCH", `${MANAGED}/${id}`, (await update(admin, id, { text: "x" })).status);
            record("DELETE", `${MANAGED}/${id}`, (await remove(admin, id)).status);
            record("GET", MANAGED, (await managed(admin)).status);
            record("GET", NOTES, (await history(ana)).status);
            record("GET", `${NOTES}/pendientes`, (await pending(ana)).status);
            record("PUT", `${NOTES}/vista`, (await seen(ana, { through: "2027-01-01T00:00:00Z" })).status);
            record("GET", `${NOTES}/vista`, (await app.call("GET", `${NOTES}/vista`, ana)).status);
        },
        { writeQuota },
    );
}

async function invitationFlow(observed: Observed): Promise<void> {
    const writeQuota = new WriteQuota(new MemoryLoginAttemptStore(), 16);
    const invitationThrottle = new InvitationThrottle(new MemoryLoginAttemptStore(), { maxPerUser: 3, maxPerIp: 60 });
    await withEntities(
        async (app) => {
            const ana = await app.actor();
            const beto = await app.actor();
            const carla = await app.actor();
            const group = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
            const home = `/api/v1/grupohogares/${group.id}/invitaciones`;
            const record = async (method: string, path: string, who: Actor, body?: unknown): Promise<Body> => {
                const reply = await app.call(method, path, who, body);
                observed.record(method, path, reply.status);
                return reply.body;
            };
            const first = await record("POST", home, ana, {});
            await record("GET", home, ana);
            await record("GET", home, beto);
            await record("POST", home, beto, {});
            await record("DELETE", `${home}/${randomUUID()}`, ana);
            await record("DELETE", `${home}/${String(first.id)}`, beto);
            await record("DELETE", `${home}/${String(first.id)}`, ana);
            const second = await record("POST", home, ana, {});
            await record("POST", "/api/v1/invitaciones/consultar", beto, { code: second.code });
            await record("POST", "/api/v1/invitaciones/aceptar", beto, { code: second.code });
            await record("POST", "/api/v1/invitaciones/aceptar", carla, { code: first.code });
            await record("POST", "/api/v1/invitaciones/aceptar", carla, { code: second.code });
            await record("POST", "/api/v1/invitaciones/consultar", carla, { code: first.code });
            await record("POST", "/api/v1/invitaciones/consultar", carla, { code: second.code });
            await record("POST", "/api/v1/invitaciones/aceptar", carla, { code: second.code });
            for (let index = 0; index < 14; index += 1) await record("POST", home, ana, {});
        },
        { writeQuota, invitationThrottle },
    );
}

void test("cada código que declara una operación nueva se observa en las pruebas HTTP de su ruta", async () => {
    const observed = new Observed();
    const transcript = await recordEntitiesTranscript(async () => {
        const repos = createMemoryRepositories({ seedCatalog: false });
        await seedFixtures(repos);
        return { repos, dispose: () => Promise.resolve() };
    });
    for (const step of transcript) {
        const [method, path] = step.label.split(" ");
        observed.record(method, path, step.status);
    }

    for (const step of await metricsFlow()) observed.record(step.method, step.path, step.status);
    for (const step of await refreshFlow()) observed.record(step.method, step.path, step.status);
    await googleFlow(observed);
    await feedbackFlow(observed);
    await releaseNotesFlow(observed);
    await supportHttpFlow((method, path, status) => {
        observed.record(method, path, status);
    });

    let exhaustRetries = false;
    let exhaustTransactions = false;
    let poolMode: "ok" | "saturated" | "timeout" = "ok";
    const inline = new InlineComputePool();
    const togglingPool: ComputePool = {
        driver: "inline",
        run<N extends ComputeTaskName>(task: N, payload: ComputeInput<N>): Promise<ComputeOutput<N>> {
            if (poolMode === "saturated") return Promise.reject(new ComputeUnavailableError("saturated"));
            if (poolMode === "timeout") return Promise.reject(new ComputeTimeoutError());
            return inline.run(task, payload);
        },
        stats: () => inline.stats(),
        close: () => inline.close(),
    };
    await withEntities(
        async (app) => {
            const actors = {
                admin: await app.actor(UserRole.SYSTEM_ADMIN),
                member: await app.actor(UserRole.MEMBER),
                reader: await app.actor(UserRole.READER),
            };
            await probe(app, observed, actors);

            await accountFlow(async (method, path, token, body) => {
                const response = await fetch(`${app.baseURL}${path}`, {
                    method,
                    headers: {
                        ...(token ? { authorization: `Bearer ${token}` } : {}),
                        ...(body === undefined ? {} : { "content-type": "application/json" }),
                    },
                    body: body === undefined ? undefined : JSON.stringify(body),
                });
                observed.record(method, path, response.status);
                return response;
            }, app.repos);

            const record = async (method: string, path: string, who?: Actor, body?: unknown): Promise<void> => {
                const reply = await app.call(method, path, who, body);
                observed.record(method, path, reply.status);
            };
            await record("POST", "/api/v1/usuarios", actors.admin, {
                email: "dup@example.test",
                password: "clave-segura-1",
                name: "D",
            });
            await record("POST", "/api/v1/usuarios", actors.admin, {
                email: "dup@example.test",
                password: "clave-segura-1",
                name: "D",
            });
            await record("PATCH", `/api/v1/usuarios/${actors.member.user.id}`, actors.member, {
                email: "dup@example.test",
            });
            await record("DELETE", `/api/v1/usuarios/${randomUUID()}`, actors.admin);
            await changeCodeFlow(observed);

            const stranger = randomUUID();
            const target = await app.actor();
            const categoryId = await app.firstCategoryId();
            const rival = (await app.repos.expenseCategoryRepository.list({ page: 1, limit: 2 })).items[1];
            const rivalName = rival.name;
            const rivalId = rival.id;
            const ana = await app.actor();
            const beto = await app.actor();
            const home = await app.seedGroup(ana.user, [[beto.user, GroupRole.MEMBER]]);
            const sample = await app.seedExpense({ group: home, paidBy: ana.user, split: [[ana.user, 1000]] });
            const deletable = await app.seedGroup(ana.user);
            const extras: [string, string, Actor, unknown?][] = [
                ["PATCH", `/api/v1/usuarios/${target.user.id}`, actors.admin, { name: "Nuevo" }],
                ["PATCH", `/api/v1/usuarios/${stranger}`, actors.admin, { name: "Nuevo" }],
                ["PATCH", `/api/v1/usuarios/${target.user.id}`, actors.member, { name: "Nuevo" }],
                ["DELETE", `/api/v1/grupohogares/${deletable.id}`, ana],
                ["PATCH", `/api/v1/grupohogares/${stranger}`, actors.admin, { name: "x" }],
                ["POST", `/api/v1/grupohogares/${stranger}/invitaciones`, actors.admin, {}],
                ["PATCH", `/api/v1/grupohogares/${home.id}/miembros/${beto.user.id}`, ana, { role: "READER" }],
                ["PATCH", `/api/v1/grupohogares/${home.id}/miembros/${stranger}`, ana, { role: "READER" }],
                ["GET", `/api/v1/categoriagastos/${categoryId}`, actors.member],
                ["PATCH", `/api/v1/gastos/${stranger}`, actors.admin, { description: "x" }],
                ["PATCH", `/api/v1/participaciongastos/${stranger}`, actors.admin, { amountInCents: 5 }],
                ["PATCH", `/api/v1/liquidaciones/${stranger}`, actors.admin, { notes: "x" }],
                ["GET", `/api/v1/gastos/${sample.id}`, ana],
                ["GET", `/api/v1/grupos/${home.id}/balance`, ana],
                ["GET", "/api/v1/eventos", ana],
                ["GET", `/api/v1/eventos?grupo=${stranger}`, ana],
                ["GET", `/api/v1/eventos?grupo=${stranger}`, actors.admin],
            ];
            for (const [method, path, who, body] of extras) await record(method, path, who, body);

            const categories = `/api/v1/grupos/${home.id}/categorias`;
            const madeCategory = await app.call("POST", categories, ana, { name: "Temporal" });
            observed.record("POST", categories, madeCategory.status);
            const temporary = `${categories}/${String(madeCategory.body.id)}`;
            const categoryExtras: [string, string, Actor, unknown?][] = [
                ["GET", categories, ana],
                ["POST", categories, ana, { name: "TEMPORAL" }],
                ["GET", `/api/v1/categoriagastos/${categoryId}`, actors.member],
                ["PATCH", temporary, ana, { name: "Categoria renombrada" }],
                ["PATCH", temporary, ana, { name: rivalName.toUpperCase() }],
                ["PATCH", `${categories}/${stranger}`, ana, { name: "Zeta" }],
                ["DELETE", `${categories}/${stranger}`, ana],
                ["POST", `${categories}/${stranger}/restaurar`, ana],
                ["DELETE", `${categories}/c0000000-0000-4000-8000-000000000007`, ana],
                ["DELETE", temporary, ana],
                ["POST", `${categories}/${rivalId}/restaurar`, ana],
            ];
            for (const [method, path, who, body] of categoryExtras) await record(method, path, who, body);
            for (let index = 0; index < 20; index += 1) {
                await record("POST", categories, ana, { name: `Relleno ${String(index)}` });
            }
            await record("DELETE", `${categories}/${rivalId}`, ana);
            await record("POST", categories, ana, { name: "Hueco" });
            await record("POST", `${categories}/${rivalId}/restaurar`, ana);

            const own = "/api/v1/categorias";
            const ownMade = await app.call("POST", own, ana, { name: "Temporal" });
            observed.record("POST", own, ownMade.status);
            const ownItem = `${own}/${String(ownMade.body.id)}`;
            const personalExtras: [string, string, Actor, unknown?][] = [
                ["GET", own, ana],
                ["POST", own, ana, { name: "TEMPORAL" }],
                ["PATCH", ownItem, ana, { name: "Categoria renombrada" }],
                ["PATCH", ownItem, ana, { name: "Renta" }],
                ["PATCH", `${own}/${stranger}`, ana, { name: "Zeta" }],
                ["DELETE", `${own}/${stranger}`, ana],
                ["POST", `${own}/${stranger}/restaurar`, ana],
                ["DELETE", `${own}/OTHER`, ana],
                ["DELETE", ownItem, ana],
                ["DELETE", `${own}/RENT`, ana],
                ["POST", `${own}/RENT/restaurar`, ana],
            ];
            for (const [method, path, who, body] of personalExtras) await record(method, path, who, body);
            for (let index = 0; index < 20; index += 1) {
                await record("POST", own, ana, { name: `Relleno ${String(index)}` });
            }
            await record("DELETE", `${own}/RENT`, ana);
            await record("POST", own, ana, { name: "Hueco" });
            await record("POST", `${own}/RENT/restaurar`, ana);

            const wallet = await app.call("POST", "/api/v1/cuentas", ana, { name: "Debito", type: "DEBIT" });
            const movements = `/api/v1/cuentas/${String(wallet.body.id)}/movimientos`;
            const deposit = { type: "INCOME", amountInCents: 1000, description: "Saldo" };
            const earned = await app.call("POST", movements, ana, deposit);
            await record("POST", movements, ana, { ...deposit, category: stranger });
            await record("PUT", `${movements}/${String(earned.body.id)}`, ana, {
                ...deposit,
                accountId: wallet.body.id,
                date: "2026-12-01T18:00:00.000Z",
                category: stranger,
            });
            const recurring = paymentBody(String(wallet.body.id));
            const scheduled = await app.call("POST", RECURRING, ana, recurring);
            await record("POST", RECURRING, ana, { ...recurring, category: stranger });
            await record("PUT", `${RECURRING}/${String(scheduled.body.id)}`, ana, { ...recurring, category: stranger });

            const budget = {
                groupId: home.id,
                categoryId,
                limitAmountInCents: 1000,
                periodStart: "2026-11-01T06:00:00.000Z",
                periodEnd: "2026-12-01T06:00:00.000Z",
            };
            const budgetExtras: [string, string, Actor, unknown?][] = [
                ["POST", "/api/v1/presupuestos", ana, budget],
                ["POST", "/api/v1/presupuestos", ana, budget],
                ["POST", "/api/v1/presupuestos", ana, { ...budget, categoryId: stranger }],
                ["POST", "/api/v1/presupuestos", actors.admin, { ...budget, groupId: stranger }],
                ["GET", `/api/v1/presupuestos?grupo=${home.id}`, ana],
            ];
            for (const [method, path, who, body] of budgetExtras) await record(method, path, who, body);

            const owner = await app.actor();
            const debtor = await app.actor();
            const group = await app.seedGroup(owner.user, [[debtor.user, GroupRole.MEMBER]]);
            const settlement = await app.seedSettlement({ group, from: debtor.user, to: owner.user });
            await app.repos.settlementRepository.save(settlement.with({ status: SettlementStatus.NOTIFIED }));
            await record("PATCH", `/api/v1/liquidaciones/${settlement.id}`, owner, { notes: "x" });
            await record("DELETE", `/api/v1/liquidaciones/${settlement.id}`, owner);
            await record("PATCH", `/api/v1/liquidaciones/${settlement.id}`, owner, { notes: "x" });
            await record("DELETE", `/api/v1/liquidaciones/${settlement.id}`, owner);
            const saldar = (amountInCents: number, extra: Record<string, unknown> = {}) => ({
                groupId: group.id,
                fromUserId: debtor.user.id,
                toUserId: owner.user.id,
                amountInCents,
                ...extra,
            });
            await app.repos.crossBalanceRepository.applyDeltas(group.id, [
                pairOf(debtor.user.id, owner.user.id, Money.fromCents(100)),
            ]);
            await record("POST", "/api/v1/liquidaciones/saldar", debtor, saldar(40));
            await record("POST", "/api/v1/liquidaciones/saldar", debtor, saldar(1000));
            await record("POST", "/api/v1/liquidaciones/saldar", debtor, saldar(10, { toUserId: debtor.user.id }));
            await record("POST", "/api/v1/liquidaciones/saldar", actors.admin, saldar(10, { groupId: stranger }));
            await record("POST", "/api/v1/liquidaciones/saldar", actors.reader, saldar(10));
            const loanBody = (extra: Record<string, unknown> = {}) => ({
                groupId: group.id,
                lenderId: owner.user.id,
                borrowerId: debtor.user.id,
                amountInCents: 500,
                description: "Prestamo",
                ...extra,
            });
            const made = await app.call("POST", "/api/v1/prestamos", owner, loanBody());
            observed.record("POST", "/api/v1/prestamos", made.status);
            const loans = `/api/v1/prestamos/${String(made.body.id)}`;
            await record("POST", "/api/v1/prestamos", owner, loanBody({ borrowerId: owner.user.id }));
            await record("GET", `/api/v1/prestamos?grupo=${group.id}`, owner);
            await record("GET", loans, owner);
            await record("GET", `${loans}/abonos`, owner);
            await record("POST", `${loans}/abonos`, debtor, { amountInCents: 100 });
            await record("POST", `${loans}/abonos`, debtor, { amountInCents: 5000 });
            await record("POST", `/api/v1/prestamos/${stranger}/abonos`, actors.admin, { amountInCents: 1 });
            await record("POST", `${loans}/liquidar`, owner, {});
            await record("POST", `${loans}/liquidar`, owner, {});
            const investmentBody = (extra: Record<string, unknown> = {}) => ({
                groupId: group.id,
                name: "Fondo",
                ...extra,
            });
            const invested = await app.call("POST", "/api/v1/inversiones", owner, investmentBody());
            observed.record("POST", "/api/v1/inversiones", invested.status);
            const investment = `/api/v1/inversiones/${String(invested.body.id)}`;
            await record("POST", "/api/v1/inversiones", actors.admin, investmentBody({ groupId: stranger }));
            await record("GET", `/api/v1/inversiones?grupo=${group.id}`, owner);
            await record("GET", investment, owner);
            const funded = Account.create({
                id: randomUUID(),
                userId: debtor.user.id,
                name: "Aportes",
                type: AccountType.DEBIT,
            });
            funded.applyMovement(MovementType.INCOME, Money.fromCents(1000));
            await app.repos.accountRepository.save(funded);
            const fundedId = funded.id;
            await record("POST", `${investment}/aportes`, debtor, { accountId: fundedId, amountInCents: 100 });
            await record("POST", `${investment}/aportes`, debtor, { accountId: fundedId, amountInCents: 5000 });
            await record("POST", `${investment}/aportes`, debtor, { accountId: stranger, amountInCents: 1 });
            await record("POST", `/api/v1/inversiones/${stranger}/aportes`, actors.admin, {
                accountId: fundedId,
                amountInCents: 1,
            });
            await record("GET", `${investment}/aportes`, owner);
            await record("POST", `${investment}/rendimientos`, owner, { amountInCents: -10 });
            await record("POST", `/api/v1/inversiones/${stranger}/rendimientos`, actors.admin, { amountInCents: 1 });
            await record("GET", `${investment}/rendimientos`, owner);
            const stored = await app.repos.investmentRepository.findById(String(invested.body.id));
            stored?.liquidate();
            if (stored) await app.repos.investmentRepository.save(stored);
            await record("POST", `${investment}/aportes`, debtor, { accountId: fundedId, amountInCents: 1 });
            await record("POST", `${investment}/rendimientos`, owner, { amountInCents: 1 });
            const listBody = (extra: Record<string, unknown> = {}) => ({ groupId: group.id, name: "Super", ...extra });
            const listed = await app.call("POST", "/api/v1/listas-compras", owner, listBody());
            observed.record("POST", "/api/v1/listas-compras", listed.status);
            const shopping = `/api/v1/listas-compras/${String(listed.body.id)}`;
            await record("POST", "/api/v1/listas-compras", actors.admin, listBody({ groupId: stranger }));
            await record("GET", `/api/v1/listas-compras?grupo=${group.id}`, owner);
            await record("GET", shopping, owner);
            const added = await app.call("POST", `${shopping}/items`, owner, { name: "Leche" });
            observed.record("POST", `${shopping}/items`, added.status);
            await record("POST", `/api/v1/listas-compras/${stranger}/items`, actors.admin, { name: "Pan" });
            await record("GET", `${shopping}/items`, owner);
            const buy = `${shopping}/items/${String(added.body.id)}/comprar`;
            await record("POST", buy, owner, { priceInCents: 100 });
            await record("POST", buy, owner, { priceInCents: 100 });
            await record("POST", `${shopping}/items/${stranger}/comprar`, owner, { priceInCents: 100 });
            const open = await app.repos.shoppingListRepository.findById(String(listed.body.id));
            open?.close();
            if (open) await app.repos.shoppingListRepository.save(open);
            await record("POST", `${shopping}/items`, owner, { name: "Tarde" });
            const card = Account.create({
                id: randomUUID(),
                userId: owner.user.id,
                name: "Tarjeta MSI",
                type: AccountType.CREDIT,
                creditLimitInCents: 1_000_000,
                cutOffDay: 10,
            });
            await app.repos.accountRepository.save(card);
            const plan = (extra: Record<string, unknown> = {}) => ({
                accountId: card.id,
                description: "Laptop",
                totalAmountInCents: 2_000,
                totalInstallments: 2,
                monthlyPaymentInCents: 1_000,
                ...extra,
            });
            const planned = await app.call("POST", "/api/v1/compras-plazos", owner, plan());
            observed.record("POST", "/api/v1/compras-plazos", planned.status);
            const installments = `/api/v1/compras-plazos/${String(planned.body.id)}`;
            await record("POST", "/api/v1/compras-plazos", owner, plan({ accountId: stranger }));
            await record(
                "POST",
                "/api/v1/compras-plazos",
                owner,
                plan({ totalAmountInCents: 4_000_000, totalInstallments: 2, monthlyPaymentInCents: 2_000_000 }),
            );
            await record("GET", `/api/v1/compras-plazos?cuenta=${card.id}`, owner);
            await record("GET", `/api/v1/compras-plazos?cuenta=${stranger}`, owner);
            await record("GET", "/api/v1/compras-plazos/resumen", owner);
            await record("GET", installments, owner);
            await record("POST", `${installments}/adelantar`, owner, { count: 1 });
            await record("POST", `${installments}/adelantar`, owner, { count: 5 });
            await record("POST", `/api/v1/compras-plazos/${stranger}/adelantar`, owner, { count: 1 });
            const preview = "/api/v1/compras-plazos/simular";
            await record("POST", preview, owner, plan());
            await record("POST", preview, owner, plan({ accountId: stranger }));
            await record(
                "POST",
                preview,
                owner,
                plan({ totalAmountInCents: 4_000_000, totalInstallments: 2, monthlyPaymentInCents: 2_000_000 }),
            );
            const posting = `${installments}/fecha-asiento`;
            for (const [method, path] of [
                ["PUT", posting],
                ["POST", `${posting}/simular`],
            ]) {
                await record(method, path, owner, { postedDate: null });
                await record(method, path.replace(String(planned.body.id), stranger), owner, { postedDate: null });
            }
            await record("GET", posting, owner);
            const retired = await app.call("POST", "/api/v1/categorias", owner, { name: "Retirada" });
            const settled = await app.call(
                "POST",
                "/api/v1/compras-plazos",
                owner,
                plan({ totalInstallments: 1, monthlyPaymentInCents: 2_000, category: retired.body.id }),
            );
            await app.call("DELETE", `/api/v1/categorias/${String(retired.body.id)}`, owner);
            const reactivating = `/api/v1/compras-plazos/${String(settled.body.id)}/fecha-asiento`;
            const afterStart = new Date(Date.parse(String(settled.body.startDate)) + 2 * 86_400_000)
                .toISOString()
                .slice(0, 10);
            await record("PUT", reactivating, owner, { postedDate: afterStart });
            await record("POST", `${reactivating}/simular`, owner, { postedDate: afterStart });
            for (const [method, path] of [
                ["PATCH", installments],
                ["POST", `${installments}/simular`],
            ]) {
                await record(method, path, owner, { description: "Portatil" });
                await record(method, path, owner, {});
                await record(method, path, owner, { category: stranger });
                await record(method, path, owner, { totalAmountInCents: 4_000_000 });
                await record(method, path.replace(String(planned.body.id), stranger), owner, { description: "x" });
            }
            const advanced = await app.call(
                "POST",
                "/api/v1/compras-plazos",
                owner,
                plan({ totalInstallments: 3, totalAmountInCents: 3_000 }),
            );
            const blocked = `/api/v1/compras-plazos/${String(advanced.body.id)}`;
            await record("POST", `${blocked}/adelantar`, owner, { count: 1 });
            const later = new Date(Date.parse(String(advanced.body.startDate)) + 2 * 86_400_000)
                .toISOString()
                .slice(0, 10);
            await record("PUT", `${blocked}/fecha-asiento`, owner, { postedDate: later });
            await record("POST", `${blocked}/fecha-asiento/simular`, owner, { postedDate: later });
            const second = await app.call("POST", "/api/v1/compras-plazos", owner, plan());
            const toCancel = `/api/v1/compras-plazos/${String(second.body.id)}/cancelar`;
            await record("POST", toCancel, owner, {});
            await record("POST", toCancel, owner, {});
            const book = CONTACTS;
            const luis = await app.call("POST", book, owner, { name: "Luis", email: "luis@example.com" });
            observed.record("POST", book, luis.status);
            const one = `${book}/${String(luis.body.id)}`;
            await record("POST", book, owner, { name: "Luis" });
            await record("GET", `${book}?buscar=lu`, owner);
            await record("GET", one, owner);
            await record("GET", `${book}/${stranger}`, owner);
            await record("PATCH", one, owner, { name: "Luis M" });
            await record("PATCH", `${book}/${stranger}`, owner, { name: "Luis M" });
            const marta = await app.call("POST", book, owner, { name: "Marta" });
            observed.record("POST", book, marta.status);
            await record("PATCH", `${book}/${String(marta.body.id)}`, owner, { name: "Luis M" });
            await record("POST", `${one}/archivar`, owner, {});
            await record("POST", `${one}/archivar`, owner, {});
            await record("POST", `${book}/${stranger}/archivar`, owner, {});
            await record("POST", `${one}/restaurar`, owner, {});
            await record("POST", `${one}/restaurar`, owner, {});
            await record("POST", `${book}/${stranger}/restaurar`, owner, {});
            await record("DELETE", one, owner);
            await record("DELETE", one, owner);
            const summary = `/api/v1/cuentas/${card.id}/resumen`;
            await record("GET", summary, owner);
            await record("GET", `${summary}?x=1`, owner);
            await record("GET", `/api/v1/cuentas/${stranger}/resumen`, owner);
            await record("POST", summary, owner, {});
            const everything = "/api/v1/movimientos";
            await record("GET", everything, owner);
            await record("GET", `${everything}?accountIds=${stranger}`, owner);
            const cycle = `/api/v1/cuentas/${card.id}/ciclos`;
            await record("GET", cycle, owner);
            await record("GET", `${cycle}?cutOffDate=2026-01-02`, owner);
            await record("GET", `/api/v1/cuentas/${stranger}/ciclos`, owner);
            await record("GET", `/api/v1/cuentas/${(await seedDebit(app.repos, owner.user.id)).id}/ciclos`, owner);
            const debt = await seedCard(app.repos, owner.user.id, { debtInCents: 50_000 });
            const source = await seedDebit(app.repos, owner.user.id, 100_000);
            const payments = `/api/v1/cuentas/${debt.id}/pagos`;
            await record("POST", payments, owner, { sourceAccountId: source.id, amountInCents: 20_000 });
            await record("POST", payments, owner, { sourceAccountId: source.id, amountInCents: 30_001 });
            await record("POST", `/api/v1/cuentas/${stranger}/pagos`, owner, {
                sourceAccountId: source.id,
                amountInCents: 1,
            });
            await record("GET", payments, owner);
            await record("GET", `/api/v1/cuentas/${source.id}/pagos`, owner);
            for (const prefix of ["/api/v1/liquidaciones"]) {
                const flow = await app.seedSettlement({ group, from: debtor.user, to: owner.user, amountInCents: 10 });
                const at = (suffix: string) => `${prefix}/${flow.id}/${suffix}`;
                await record("PATCH", at("notificada"), owner);
                await record("PATCH", at("pagada_en_revision"), debtor);
                await record("PATCH", at("calculada_pendiente"), owner);
                await record("PATCH", at("notificada"), owner, { notes: "otra vez" });
                await record("PATCH", at("pagada_en_revision"), debtor);
                await record("PATCH", at("verificada_liquidada"), owner);
                await record("PATCH", at("anulada"), owner);
                await record("GET", at("historial"), owner);
                const cancelled = await app.seedSettlement({
                    group,
                    from: debtor.user,
                    to: owner.user,
                    amountInCents: 10,
                });
                await record("PATCH", `${prefix}/${cancelled.id}/anulada`, owner);
                for (const suffix of [
                    "calculada_pendiente",
                    "notificada",
                    "pagada_en_revision",
                    "verificada_liquidada",
                    "anulada",
                ]) {
                    await record("PATCH", `${prefix}/${cancelled.id}/${suffix}`, owner);
                    await record("PATCH", `${prefix}/${cancelled.id}/${suffix}`, owner, { extra: true });
                }
                const general = await app.seedSettlement({
                    group,
                    from: debtor.user,
                    to: owner.user,
                    amountInCents: 10,
                });
                await record("PATCH", `${prefix}/${general.id}`, owner, { estado: "NOTIFIED" });
                await record("PATCH", `${prefix}/${general.id}`, owner, { estado: "NOTIFIED" });
                await record("PATCH", `${prefix}/${general.id}`, owner, { estado: "CONFIRMADO" });
                await record("PATCH", `${prefix}/${general.id}/estado`, debtor, { estado: "PAID_UNDER_REVIEW" });
                await record("PATCH", `${prefix}/${general.id}/estado`, debtor, { estado: "PAID_UNDER_REVIEW" });
                await record("PATCH", `${prefix}/${general.id}/estado`, owner, { estado: "CONFIRMADO" });
                await record("PATCH", `${prefix}/${randomUUID()}/estado`, actors.admin, { estado: "NOTIFIED" });
            }
            const note = Notification.create({
                id: randomUUID(),
                userId: debtor.user.id,
                type: NotificationType.SETTLEMENT_NOTIFIED,
                settlementId: settlement.id,
                groupId: group.id,
                historyEntryId: randomUUID(),
                actorUserId: owner.user.id,
                amountInCents: 10,
                message: "Tienes una liquidación por $0.10 pendiente de pago.",
            });
            await app.repos.notificationRepository.createMany([note]);
            const inbox = "/api/v1/notificaciones";
            await record("GET", inbox, debtor);
            await record("GET", `${inbox}/no-leidas`, debtor);
            await record("GET", `${inbox}/no-leidas?page=1`, debtor);
            await record("GET", `${inbox}/${note.id}`, debtor);
            await record("GET", `${inbox}/${note.id}`, owner);
            await record("PATCH", `${inbox}/${note.id}/leida`, debtor);
            await record("PATCH", `${inbox}/${note.id}/leida`, debtor, { read: false });
            await record("PATCH", `${inbox}/${note.id}/leida`, owner);
            await record("PATCH", `${inbox}/leidas`, debtor);
            await record("PATCH", `${inbox}/leidas`, debtor, { read: false });
            await record("POST", `/api/v1/participaciongastos`, owner, {
                expenseId: (await app.seedExpense({ group, paidBy: owner.user, amountInCents: 100 })).id,
                userId: debtor.user.id,
                amountInCents: 101,
            });

            const split = (extra: Record<string, unknown> = {}) => ({
                groupId: home.id,
                categoryId,
                description: "Cena",
                amountInCents: 100,
                splitType: "equal",
                participants: [{ userId: ana.user.id }, { userId: beto.user.id }],
                ...extra,
            });
            const REPARTIR = "/api/v1/gastos/repartir";
            await record("POST", REPARTIR, ana, split());
            await record("POST", REPARTIR, beto, split({ groupId: group.id }));
            await record("POST", REPARTIR, actors.admin, split({ groupId: stranger }));
            await record(
                "POST",
                REPARTIR,
                ana,
                split({ splitType: "percentage", participants: [{ userId: ana.user.id, basisPoints: 9000 }] }),
            );
            await record("POST", REPARTIR, ana, split({ participants: [] }));
            exhaustRetries = true;
            await record("POST", REPARTIR, ana, split());
            exhaustRetries = false;
            // Escrituras sin conflicto natural: el 409 que declaran es el de una transaccion que pierde la carrera.
            exhaustTransactions = true;
            const settlementBody = {
                groupId: home.id,
                fromUserId: beto.user.id,
                toUserId: ana.user.id,
                amountInCents: 10,
            };
            await record("POST", "/api/v1/grupohogares", ana, { name: "Otra casa" });
            await record("PATCH", `/api/v1/grupohogares/${deletable.id}`, ana, { name: "Renombrada" });
            await record("POST", "/api/v1/gastos", ana, {
                groupId: home.id,
                categoryId,
                description: "Compra",
                amountInCents: 100,
                split: [{ userId: ana.user.id, amountInCents: 100 }],
            });
            await record("PATCH", `/api/v1/gastos/${sample.id}`, ana, { description: "Editado" });
            await record("DELETE", `/api/v1/gastos/${sample.id}`, ana);
            await record("DELETE", `/api/v1/participaciongastos/${randomUUID()}`, ana);
            await record("POST", "/api/v1/liquidaciones", ana, settlementBody);
            await record("POST", "/api/v1/liquidaciones", ana, settlementBody);
            await record("POST", "/api/v1/cuentas", ana, { name: "Cartera", type: "CASH" });
            exhaustTransactions = false;

            const EXPENSES = "/api/v1/gastos";
            const seeded = await app.seedExpense({ group: home, paidBy: ana.user, split: [[ana.user, 1000]] });
            const expenseInput = (extra: Record<string, unknown> = {}) => ({
                groupId: home.id,
                categoryId,
                description: "Compra",
                amountInCents: 100,
                split: [{ userId: ana.user.id, amountInCents: 100 }],
                ...extra,
            });
            await record("GET", `${EXPENSES}?grupo=${home.id}`, ana);
            await record("POST", EXPENSES, ana, expenseInput());
            await record("POST", EXPENSES, ana, expenseInput({ categoryId: stranger }));
            await record("GET", `${EXPENSES}/${seeded.id}`, ana);
            await record("PATCH", `${EXPENSES}/${seeded.id}`, ana, { description: "Editado" });
            await record("PATCH", `${EXPENSES}/${stranger}`, actors.admin, { description: "x" });
            await record("PATCH", `${EXPENSES}/${seeded.id}`, ana, { categoryId: stranger });
            await record("POST", `${EXPENSES}/repartir`, ana, split());
            await record(
                "POST",
                `${EXPENSES}/repartir`,
                ana,
                split({ splitType: "percentage", participants: [{ userId: ana.user.id, basisPoints: 9000 }] }),
            );
            exhaustRetries = true;
            await record("POST", `${EXPENSES}/repartir`, ana, split());
            exhaustRetries = false;
            exhaustTransactions = true;
            await record("POST", EXPENSES, ana, expenseInput());
            await record("PATCH", `${EXPENSES}/${seeded.id}`, ana, { description: "Editado" });
            await record("DELETE", `${EXPENSES}/${seeded.id}`, ana);
            exhaustTransactions = false;
            await record("DELETE", `${EXPENSES}/${seeded.id}`, ana);

            const person = actors.member;
            const mine = (path: string): string => `/api/v1/cuentas${path}`;
            const accountReply = await app.call("POST", mine(""), person, { name: "Cartera", type: "CASH" });
            observed.record("POST", mine(""), accountReply.status);
            const accountId = String(accountReply.body.id);
            const emptyReply = await app.call("POST", mine(""), person, { name: "Vacia", type: "CASH" });
            const emptyId = String(emptyReply.body.id);
            const movementsPath = mine(`/${accountId}/movimientos`);
            const income = await app.call("POST", movementsPath, person, {
                type: "INCOME",
                amountInCents: 1000,
                description: "Nomina",
            });
            observed.record("POST", movementsPath, income.status);
            const incomeId = String(income.body.id);
            const spend = await app.call("POST", movementsPath, person, {
                type: "EXPENSE",
                amountInCents: 900,
                description: "Renta",
            });
            const spendId = String(spend.body.id);
            const fullEdit = (extra: Record<string, unknown> = {}) => ({
                type: "INCOME",
                amountInCents: 1000,
                accountId,
                description: "Nomina",
                date: String(income.body.date),
                ...extra,
            });
            const cardReply = await app.call("POST", mine(""), person, {
                name: "Tarjeta",
                type: "CREDIT",
                creditLimitInCents: 100_000,
            });
            observed.record("POST", mine(""), cardReply.status);
            const purchase = await seedInstallmentPurchase(app.repos, {
                accountId: String(cardReply.body.id),
                description: "Laptop",
                totalAmountInCents: 12_000,
                totalInstallments: 12,
                monthlyPaymentInCents: 1_000,
            });
            await app.repos.installmentPurchaseRepository.save(purchase);
            const cancelPath = (id: string) => `/api/v1/compras-plazos/${id}/cancelar`;
            const personal: [string, string, Actor, unknown?][] = [
                ["GET", mine(""), person],
                ["GET", mine(`/${accountId}`), person],
                ["PATCH", mine(`/${accountId}`), person],
                ["PUT", mine(`/${accountId}`), person, { name: "Renombrada" }],
                ["PUT", mine(`/${stranger}`), person, { name: "Renombrada" }],
                ["PUT", mine(`/${accountId}`), person, { name: "Renombrada", type: "DEBIT" }],
                ["DELETE", mine(`/${accountId}`), person],
                ["PATCH", movementsPath, person],
                ["GET", movementsPath, person],
                [
                    "POST",
                    mine(`/${stranger}/movimientos`),
                    person,
                    { type: "INCOME", amountInCents: 5, description: "x" },
                ],
                [
                    "POST",
                    movementsPath,
                    person,
                    { type: "EXPENSE", amountInCents: 5_000_000, description: "Sobregiro" },
                ],
                ["GET", `${movementsPath}/${incomeId}`, person],
                ["PATCH", `${movementsPath}/${incomeId}`, person],
                ["PUT", `${movementsPath}/${spendId}`, person, fullEdit({ type: "EXPENSE", amountInCents: 800 })],
                ["PUT", `${movementsPath}/${stranger}`, person, fullEdit()],
                ["PUT", `${movementsPath}/${incomeId}`, person, fullEdit({ amountInCents: 10 })],
                ["DELETE", `${movementsPath}/${incomeId}`, person],
                ["DELETE", `${movementsPath}/${spendId}`, person],
                ["DELETE", `${movementsPath}/${stranger}`, person],
                ["GET", cancelPath(purchase.id), person],
                ["POST", cancelPath(purchase.id), person, {}],
                ["POST", cancelPath(purchase.id), person, {}],
                ["POST", cancelPath(stranger), person, {}],
                ["DELETE", mine(`/${emptyId}`), person],
            ];
            for (const [method, path, who, body] of personal) await record(method, path, who, body);

            await record("GET", `/api/v1/grupos/${home.id}/balances`, ana);
            await record("GET", `/api/v1/grupos/${home.id}/deudas`, ana);
            await record("GET", `/api/v1/grupos/${stranger}/balances`, actors.admin);
            await record("GET", `/api/v1/grupos/${stranger}/deudas`, actors.admin);
            await record("GET", `/api/v1/grupos/${group.id}/balances`, ana);
            await record("GET", `/api/v1/grupos/${group.id}/deudas`, beto);
            await record("GET", `/api/v1/grupos/${home.id}/libreta`, ana);
            await record("GET", `/api/v1/grupos/${stranger}/libreta`, actors.admin);
            await record("GET", `/api/v1/grupos/${group.id}/libreta`, beto);
            await record("GET", `/api/v1/grupos/${home.id}/libreta?limit=0`, ana);
            await record("POST", `/api/v1/grupos/${home.id}/libreta`, ana, {});
            await record("GET", `/api/v1/grupos/${home.id}/limites`, ana);
            await record("GET", `/api/v1/grupos/${home.id}/resumen`, ana);
            await record("GET", `/api/v1/grupos/${group.id}/resumen`, ana);
            await record("GET", `/api/v1/grupos/${stranger}/resumen`, actors.admin);

            const REPORTS = [
                "balance",
                "distribucion-gastos",
                "gasto-vs-presupuesto",
                "analitica",
                "exportar/excel",
                "exportar/pdf",
                "exportar/csv",
            ];
            const quiet = await app.seedGroup(ana.user);
            const ask = async (groupId: string): Promise<void> => {
                for (const report of REPORTS) await record("GET", `/api/v1/reportes/${report}?grupo=${groupId}`, ana);
                await record("GET", `/api/v1/reportes/exportar/csv?grupo=${groupId}`, ana);
            };
            await ask(quiet.id);
            poolMode = "saturated";
            await ask(quiet.id);
            poolMode = "timeout";
            await ask(quiet.id);
            poolMode = "ok";
            // home acumula varios gastos y el tope inyectado es 1
            await ask(home.id);

            const personalReports = ["balance", "distribucion-gastos"].map(
                (report) => `/api/v1/reportes/personal/${report}`,
            );
            const askPersonal = async (who: Actor): Promise<void> => {
                for (const path of personalReports) await record("GET", path, who);
            };
            const spender = await app.actor();
            const spentFrom = await addAccount(app.repos, { userId: spender.user.id, name: "Gasto" });
            for (const amountInCents of [100, 200]) await addMovement(app.repos, spentFrom.id, { amountInCents });
            await askPersonal(ana);
            await record("GET", "/api/v1/reportes/personal/distribucion-gastos?mes=2026-11", spender);
            poolMode = "saturated";
            await askPersonal(ana);
            poolMode = "timeout";
            await askPersonal(ana);
            poolMode = "ok";

            const monthly = "/api/v1/reportes/mensual";
            await record("GET", `${monthly}?mes=2026-11`, ana);
            await record("GET", `${monthly}?mes=2026-13`, ana);
            await record("GET", monthly);
            await record("GET", `${monthly}?grupo=${stranger}`, ana);
            await record("GET", `${monthly}?grupo=${stranger}`, actors.admin);
            await record("POST", monthly, ana, {});
            await record("GET", `${monthly}?grupo=${home.id}`, ana);
        },
        (repos) => ({
            computePool: togglingPool,
            reportMaxFacts: 1,
            unitOfWork: {
                run: (operation) =>
                    exhaustTransactions
                        ? Promise.reject(new TransactionRetriesExhaustedError(3, "40001"))
                        : repos.unitOfWork.run(operation),
                afterCommit: (hook) => {
                    repos.unitOfWork.afterCommit(hook);
                },
            },
            crossBalanceRepository: new Proxy(repos.crossBalanceRepository, {
                get(target, property) {
                    if (property === "applyDeltas" && exhaustRetries) {
                        return () => Promise.reject(new TransactionRetriesExhaustedError(3, "40001"));
                    }
                    const value: unknown = Reflect.get(target, property, target);
                    return typeof value === "function"
                        ? (value as (...args: unknown[]) => unknown).bind(target)
                        : value;
                },
            }),
        }),
    );

    await withContactWorld(
        async (world, app) => {
            const luis = await world.contact(world.ana, { name: "Luis", email: "luis@example.com" });
            const one = `${CONTACTS}/${String(luis.id)}`;
            for (const [method, path, body] of [
                ["DELETE", one, undefined],
                ["POST", `${one}/archivar`, {}],
                ["PATCH", one, { email: "otro@example.com" }],
            ] as const) {
                const reply = await app.call(method, path, world.ana, body);
                observed.record(method, path, reply.status);
            }
        },
        { contactUsage: { hasOpenDebts: () => Promise.resolve(true), hasAnyDebt: () => Promise.resolve(true) } },
    );

    await withRecurringWorld(async (world, app) => {
        const accountId = await world.account(world.ana);
        await world.fund(world.ana, accountId);
        const record = async (method: string, path: string, who: Actor, body?: unknown): Promise<void> => {
            const reply = await app.call(method, path, who, body);
            observed.record(method, path, reply.status);
        };
        const created = await app.call(
            "POST",
            RECURRING,
            world.ana,
            paymentBody(accountId, { startDate: "2026-10-01" }),
        );
        observed.record("POST", RECURRING, created.status);
        const one = `${RECURRING}/${String(created.body.id)}`;
        await record("POST", RECURRING, world.ana, paymentBody(crypto.randomUUID()));
        await record("GET", one, world.ana);
        await record("GET", `${RECURRING}?accountId=${crypto.randomUUID()}`, world.ana);
        await record(
            "GET",
            `${RECURRING}/ocurrencias?from=2026-12-01&to=2027-01-01&paymentId=${crypto.randomUUID()}`,
            world.ana,
        );
        await record("GET", `${RECURRING}/ocurrencias?from=2026-12-01&to=2027-01-01`, world.ana);
        await record("PUT", one, world.ana, paymentBody(accountId, { name: "Fibra", startDate: "2026-10-01" }));
        await record("PUT", one, world.beto, paymentBody(accountId));
        await record("POST", `${one}/confirmaciones`, world.beto, { occurrenceDate: "2026-12-12" });
        await record("POST", `${one}/confirmaciones`, world.ana, { occurrenceDate: "2026-12-12" });
        await record("POST", `${one}/confirmaciones`, world.ana, { occurrenceDate: "2026-12-12" });
        await record("DELETE", one, world.ana);
        const betoAccount = await world.account(world.beto);
        for (let index = 0; index < 100; index += 1) {
            await app.repos.recurringPaymentRepository.save(
                RecurringPayment.create({
                    id: crypto.randomUUID(),
                    userId: world.beto.user.id,
                    name: `Seed ${String(index)}`,
                    amountInCents: 100,
                    frequency: RecurringFrequency.MONTHLY,
                    payDay: 5,
                    payMonth: null,
                    startDate: { year: 2026, month: 9, day: 1 },
                    accountId: betoAccount,
                    category: null,
                    processingDays: 0,
                }),
            );
        }
        await record("POST", RECURRING, world.beto, paymentBody(betoAccount));
    });

    await withPreferencesWorld(async (world, app) => {
        const record = async (method: string, path: string, who: Actor, body?: unknown): Promise<void> => {
            const reply = await app.call(method, path, who, body);
            observed.record(method, path, reply.status);
        };
        const own = preferencesPath(world.ana.user.id);
        await record("GET", own, world.ana);
        await record("PATCH", own, world.ana, { currency: "USD" });
        await record("PATCH", own, world.beto, { currency: "USD" });
        await record("GET", CURRENCIES, world.ana);
        await record("GET", LOCALES, world.ana);
    });

    await withDebtWorld(async (w) => {
        const record = async (
            method: string,
            path: string,
            who: Actor,
            body?: unknown,
        ): Promise<Record<string, unknown>> => {
            const reply = await w.call(method, path, who, body);
            observed.record(method, path, reply.status);
            return reply.body;
        };
        const cash = await w.account(w.ana, AccountType.CASH, 1_000);
        const card = await w.account(w.ana, AccountType.CREDIT);
        const contact = await w.contact(w.ana);
        const loan = (accountId: string, contactId = contact) => ({
            contactId,
            concept: "Prestamo",
            amountInCents: 100,
            source: { type: "CASH_LOAN", accountId },
        });
        const debt = await record("POST", DEBTS, w.ana, loan(cash));
        const one = `${DEBTS}/${String(debt.id)}`;
        const stranger = "00000000-0000-4000-8000-000000000000";
        await record("POST", DEBTS, w.ana, loan(cash, stranger));
        await record("POST", DEBTS, w.ana, loan(card));
        await record("POST", DEBTS, w.ana, { ...loan(cash), amountInCents: 5_000 });
        await record("GET", `${DEBTS}?contactId=${stranger}`, w.ana);
        await record("GET", `${one}/cobros`, w.ana);
        await record("POST", `${one}/cobros`, w.ana, { amountInCents: 40 });
        await record("POST", `${DEBTS}/${stranger}/cobros`, w.ana, { amountInCents: 40 });
        await record("POST", `${one}/cobros`, w.ana, { amountInCents: 9_999 });
        await record("PATCH", `${one}/vencimiento`, w.ana, { dueDate: null });
        await record("PATCH", `${one}/vencimiento`, w.ana, {});
        await record("PATCH", `${DEBTS}/${stranger}/vencimiento`, w.ana, { dueDate: null });
        await record("POST", `${one}/anular`, w.ana, {});
        await record("PATCH", `${one}/vencimiento`, w.ana, { dueDate: null });
        await w.account(w.ana, AccountType.DEBIT, 0, "Segunda");
        const charge = await w.movement(w.ana, card, {
            type: "EXPENSE",
            amountInCents: 10,
            description: "g",
            category: "OTHER",
        });
        const viaCard = await record("POST", DEBTS, w.ana, {
            contactId: contact,
            concept: "x",
            amountInCents: 10,
            source: { type: "MOVEMENT", movementId: charge.id },
        });
        await record("POST", `${DEBTS}/${String(viaCard.id)}/cobros`, w.ana, { amountInCents: 10, accountId: card });
        await record("POST", `${DEBTS}/${String(viaCard.id)}/anular`, w.ana, {});
        await record("PATCH", `${DEBTS}/${String(viaCard.id)}/vencimiento`, w.ana, { dueDate: null });

        const receivable = receivablePaths(contact);
        const view = await record("GET", receivable.view, w.ana);
        await record("GET", receivablePaths(stranger).view, w.ana);
        const collection = { accountId: cash, amountInCents: 1, snapshot: view.snapshot };
        const key = { "Idempotency-Key": "matriz-lote-1" };
        for (let index = 0; index < 2; index += 1) {
            const reply = await w.call("POST", receivable.collect, w.ana, collection, key);
            observed.record("POST", receivable.collect, reply.status);
        }
        await record("POST", receivable.collect, w.ana, collection);
        await record("POST", receivable.collect, w.ana, { ...collection, accountId: card });
        await record("POST", receivablePaths(stranger).collect, w.ana, collection);
    });

    await deletedHouseholdFlow(observed);
    await invitationFlow(observed);

    await withHouseholdDebtWorld(async (w, app) => {
        const record = async (method: string, path: string, who: Actor, body?: unknown) => {
            const reply = await app.call(method, path, who, body);
            observed.record(method, path, reply.status);
            return reply.body;
        };
        const debt = await record("POST", HOUSEHOLD_DEBTS, w.beto, w.newExpenseBody());
        const one = `${HOUSEHOLD_DEBTS}/${String(debt.id)}`;
        await record("POST", HOUSEHOLD_DEBTS, w.beto, w.newExpenseBody({ debtorId: w.ajeno.user.id }));
        await record("POST", HOUSEHOLD_DEBTS, w.beto, w.newExpenseBody({ amountInCents: 9_001 }));
        await record("GET", `${HOUSEHOLD_DEBTS}?grupo=${w.group.id}`, w.beto);
        await record("GET", `${HOUSEHOLD_DEBTS}/resumen?grupo=${w.group.id}`, w.beto);
        await record("GET", one, w.beto);
        await record("GET", one, w.dora);
        await record("GET", `${one}/cobros`, w.beto);
        const expense = await w.app.seedExpense({ group: w.group, paidBy: w.beto.user, amountInCents: 1_000 });
        const onExpense = {
            groupId: w.group.id,
            debtorId: w.carla.user.id,
            concept: "x",
            amountInCents: 100,
            source: { type: "EXPENSE", expenseId: expense.id },
        };
        await record("POST", HOUSEHOLD_DEBTS, w.beto, onExpense);
        await record("POST", HOUSEHOLD_DEBTS, w.beto, onExpense);
        await record("POST", `${one}/cobros`, w.dora, { amountInCents: 1 });
        await record("POST", `${one}/disputar`, w.dora, { reason: "x" });
        await record("POST", `${one}/resolver-disputa`, w.dora, { action: "KEEP" });
        await record("POST", `${one}/cobros`, w.carla, { amountInCents: 1 });
        await record("POST", `${one}/cobros`, w.beto, { amountInCents: 100 });
        await record("POST", `${one}/cobros`, w.beto, { amountInCents: 99_999 });
        await record("POST", `${one}/retirar-disputa`, w.carla, {});
        await record("POST", `${one}/resolver-disputa`, w.beto, { action: "KEEP" });
        await record("POST", `${one}/disputar`, w.beto, { reason: "x" });
        await record("POST", `${one}/disputar`, w.carla, { reason: "x" });
        await record("POST", `${one}/disputar`, w.carla, { reason: "x" });
        await record("POST", `${one}/retirar-disputa`, w.carla, {});
        await record("POST", `${one}/disputar`, w.carla, { reason: "y" });
        await record("POST", `${one}/resolver-disputa`, w.beto, { action: "KEEP" });
        await record("POST", `${one}/disputar`, w.carla, { reason: "z" });
        await record("PATCH", `${one}/vencimiento`, w.beto, { dueDate: null });
        await record("PATCH", `${one}/vencimiento`, w.carla, { dueDate: null });
        await record("PATCH", `${one}/vencimiento`, w.beto, {});
        await record("PATCH", `${one}/vencimiento`, w.dora, { dueDate: null });
        await record("POST", `${one}/anular`, w.beto, {});
        const second = await record("POST", HOUSEHOLD_DEBTS, w.beto, w.newExpenseBody());
        const other = `${HOUSEHOLD_DEBTS}/${String(second.id)}`;
        await record("POST", `${other}/anular`, w.beto, {});
        await record("POST", `${other}/anular`, w.beto, {});
        await record("POST", `${other}/resolver-disputa`, w.beto, { action: "CANCEL" });
        await record("PATCH", `${other}/vencimiento`, w.beto, { dueDate: null });
    });

    await withMyShareWorld(async (w, app) => {
        const record = async (method: string, path: string, who?: Actor): Promise<void> => {
            const reply = await app.call(method, path, who);
            observed.record(method, path, reply.status);
        };
        for (const suffix of ["", "/detalle"]) {
            await record("GET", w.path(suffix), w.ana);
            await record("GET", w.path(suffix));
            await record("GET", w.path(suffix), w.ajeno);
            await record("GET", w.path(suffix, randomUUID()), w.ana);
            await record("POST", w.path(suffix), w.ana);
        }
        await record("GET", `${w.path()}?x=1`, w.ana);
        await record("GET", `${w.path("/detalle")}?origin=NOPE`, w.ana);
    });

    const missing: string[] = [];
    for (const operation of NEW_OPERATIONS) {
        const codes = observed.codes(operation);
        for (const status of [operation.success.status, ...operation.errors]) {
            if (!codes.has(status)) missing.push(`${key(operation)} declara ${String(status)} y no se observó`);
        }
    }
    assert.deepEqual(missing, []);
});

void test("toda respuesta de toda operación documentada declara la cabecera X-Request-Id", () => {
    const document = buildOpenApiDocument();
    const REF = "#/components/headers/RequestId";
    assert.equal(
        (document.components.headers.RequestId.schema as { pattern: string }).pattern,
        "^[A-Za-z0-9._-]{8,64}$",
    );
    const missing: string[] = [];
    let checked = 0;
    for (const [path, item] of Object.entries(document.paths)) {
        for (const [method, operation] of Object.entries(
            item as Record<string, { responses: Record<string, unknown> }>,
        )) {
            for (const [status, response] of Object.entries(operation.responses)) {
                const ref = (response as { $ref?: string }).$ref;
                const resolved = ref
                    ? document.components.responses[ref.replace("#/components/responses/", "")]
                    : (response as Record<string, unknown>);
                const headers = (resolved.headers ?? {}) as Record<string, { $ref?: string } | undefined>;
                checked += 1;
                if (headers["X-Request-Id"]?.$ref !== REF) missing.push(`${method.toUpperCase()} ${path} ${status}`);
            }
        }
    }
    assert.ok(checked > 500, String(checked));
    assert.deepEqual(missing, []);
    for (const [name, response] of Object.entries(document.components.responses)) {
        assert.equal((response.headers as Record<string, { $ref: string }>)["X-Request-Id"].$ref, REF, name);
    }
});

void test("la descripción del documento explica la correlación, el formato del id y LOG_LEVEL", () => {
    const { description } = buildOpenApiDocument().info;
    for (const text of ["X-Request-Id", "^[A-Za-z0-9._-]{8,64}$", "UUID v4", "requestId", "LOG_LEVEL"]) {
        assert.ok(description.includes(text), text);
    }
});
