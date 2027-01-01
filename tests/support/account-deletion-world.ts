import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { joinByInvitation } from "./invitations.js";

export const DELETION_PASSWORD = "Clave-segura-1";

export interface DeletionReply {
    status: number;
    body: Record<string, unknown>;
}

export type DeletionApi = (
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    headers?: Record<string, string>,
) => Promise<DeletionReply>;

export interface Member {
    id: string;
    email: string;
    name: string;
    token: string;
    refresh: string;
}

export function fetchApi(base: string): DeletionApi {
    return async (method, path, token, body, headers = {}) => {
        const response = await fetch(`${base}/api/v1${path}`, {
            method,
            headers: {
                ...(body === undefined ? {} : { "content-type": "application/json" }),
                ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
                ...headers,
            },
            body: body === undefined ? undefined : JSON.stringify(body),
        });
        const text = await response.text();
        return { status: response.status, body: (text ? JSON.parse(text) : {}) as Record<string, unknown> };
    };
}

export const reasonsOf = (body: Record<string, unknown>): { reason?: string; groupId?: string }[] =>
    (body.error as { details?: { reason?: string; groupId?: string }[] } | undefined)?.details ?? [];

async function ok(api: DeletionApi, method: string, path: string, token: string | undefined, body?: unknown) {
    const reply = await api(method, path, token, body, { "Idempotency-Key": randomUUID() });
    assert.ok(reply.status < 300, `${method} ${path}: ${String(reply.status)} ${JSON.stringify(reply.body)}`);
    return reply.body;
}

const idOf = async (promise: Promise<Record<string, unknown>>): Promise<string> => {
    const body = await promise;
    const nested = Object.values(body).find(
        (value): value is { id: string } => typeof value === "object" && value !== null && "id" in value,
    );
    const id = typeof body.id === "string" ? body.id : nested?.id;
    assert.ok(id, JSON.stringify(body));
    return id;
};

export async function signUp(api: DeletionApi, name: string): Promise<Member> {
    const email = `${name.toLowerCase()}-${randomUUID().slice(0, 8)}@example.test`;
    const body = await ok(api, "POST", "/auth/register", undefined, { email, password: DELETION_PASSWORD, name });
    return {
        id: (body.user as { id: string }).id,
        email,
        name,
        token: String(body.accessToken),
        refresh: String(body.refreshToken),
    };
}

export type DeletionWorld = Awaited<ReturnType<typeof deletionWorld>>;

// Ana deja datos en cada módulo; Beto comparte con ella el hogar "Casa", que administran los dos.
export async function deletionWorld(api: DeletionApi) {
    const ana = await signUp(api, "Ana");
    const beto = await signUp(api, "Beto");
    const a = ana.token;
    const b = beto.token;
    const today = new Date().toISOString().slice(0, 10);
    await ok(api, "POST", "/comentarios", a, { type: "IDEA", message: "Comentario de Ana" });
    for (const token of [a, b]) {
        await ok(api, "PUT", "/novedades/vista", token, { through: "2020-01-01T00:00:00.000Z" });
    }

    const debit = await idOf(ok(api, "POST", "/cuentas", a, { name: "Débito", type: "DEBIT" }));
    const credit = await idOf(
        ok(api, "POST", "/cuentas", a, { name: "Tarjeta", type: "CREDIT", creditLimitInCents: 500_000 }),
    );
    await ok(api, "POST", `/cuentas/${debit}/movimientos`, a, {
        type: "INCOME",
        amountInCents: 100_000,
        description: "nómina",
    });
    const contact = await idOf(ok(api, "POST", "/contactos", a, { name: "Primo" }));
    const personal = await idOf(
        ok(api, "POST", "/deudas-personales", a, {
            contactId: contact,
            concept: "cena",
            amountInCents: 2_000,
            source: { type: "NEW_EXPENSE", accountId: debit, spentInCents: 4_000, description: "cena" },
        }),
    );
    await ok(api, "POST", `/deudas-personales/${personal}/cobros`, a, { amountInCents: 500, accountId: debit });
    await ok(api, "POST", "/pagos-recurrentes", a, {
        name: "Renta",
        amountInCents: 1_000,
        frequency: "MONTHLY",
        payDay: 1,
        accountId: debit,
    });
    await ok(api, "POST", "/compras-plazos", a, {
        accountId: credit,
        description: "Laptop",
        totalAmountInCents: 12_000,
        totalInstallments: 6,
        monthlyPaymentInCents: 2_000,
    });
    await ok(api, "PATCH", `/usuarios/${ana.id}/preferencias`, a, { theme: "DARK" });
    await ok(api, "PATCH", `/usuarios/${beto.id}/preferencias`, b, { theme: "DARK" });
    const betoAccount = await idOf(ok(api, "POST", "/cuentas", b, { name: "De Beto", type: "DEBIT" }));
    await ok(api, "POST", `/cuentas/${betoAccount}/movimientos`, b, {
        type: "INCOME",
        amountInCents: 50_000,
        description: "nómina",
    });

    const house = await idOf(ok(api, "POST", "/grupohogares", a, { name: "Casa" }));
    await joinByInvitation(
        (path, body) => api("POST", path, a, body),
        (path, body) => api("POST", path, b, body),
        house,
        "MEMBER",
        "",
    );
    await ok(api, "PATCH", `/grupohogares/${house}/miembros/${beto.id}`, a, { role: "GROUP_ADMIN" });
    const solo = await idOf(ok(api, "POST", "/grupohogares", a, { name: "Solo" }));
    const other = await idOf(ok(api, "POST", "/grupohogares", b, { name: "Otra" }));
    await joinByInvitation(
        (path, body) => api("POST", path, b, body),
        (path, body) => api("POST", path, a, body),
        other,
        "MEMBER",
        "",
    );

    const categories = await ok(api, "GET", "/categoriagastos", a);
    const categoryId = (categories.data as { id: string }[])[0].id;
    const spend = (token: string, description: string, amountInCents: number) =>
        idOf(
            ok(api, "POST", "/gastos/repartir", token, {
                groupId: house,
                categoryId,
                description,
                amountInCents,
                splitType: "equal",
                participants: [{ userId: ana.id }, { userId: beto.id }],
            }),
        );
    const expense = await spend(a, "Despensa", 10_000);
    await spend(b, "Luz", 3_000);
    const loan = await idOf(
        ok(api, "POST", "/prestamos", a, {
            groupId: house,
            lenderId: ana.id,
            borrowerId: beto.id,
            amountInCents: 4_000,
            description: "préstamo",
        }),
    );
    await ok(api, "POST", `/prestamos/${loan}/abonos`, b, { amountInCents: 1_000 });
    const homeDebt = await idOf(
        ok(api, "POST", "/deudas-hogar", a, {
            groupId: house,
            debtorId: beto.id,
            concept: "internet",
            amountInCents: 2_500,
            source: { type: "NEW_EXPENSE", categoryId, description: "internet", spentInCents: 5_000 },
        }),
    );
    const list = await idOf(ok(api, "POST", "/listas-compras", a, { groupId: house, name: "Súper" }));
    await ok(api, "POST", `/listas-compras/${list}/items`, a, { name: "Café" });
    const investment = await idOf(ok(api, "POST", "/inversiones", a, { groupId: house, name: "Fondo" }));
    await ok(api, "POST", `/inversiones/${investment}/aportes`, a, { accountId: debit, amountInCents: 5_000 });
    await ok(api, "POST", `/inversiones/${investment}/rendimientos`, a, { amountInCents: 300 });
    await ok(api, "POST", "/presupuestos", a, {
        groupId: house,
        categoryId,
        limitAmountInCents: 90_000,
        periodStart: `${today.slice(0, 8)}01T00:00:00.000Z`,
        periodEnd: `${today.slice(0, 8)}28T00:00:00.000Z`,
    });

    return {
        ana,
        beto,
        house,
        solo,
        other,
        expense,
        loan,
        homeDebt,
        categoryId,
        today,
        betoAccount,
    };
}

// Todo lo que Beto ve del hogar compartido y que el borrado de Ana no puede mover.
export async function sharedFigures(api: DeletionApi, world: DeletionWorld): Promise<Record<string, unknown>> {
    const { house, beto } = world;
    const figures: Record<string, unknown> = {};
    for (const path of [
        `/grupos/${house}/balances`,
        `/grupos/${house}/deudas`,
        `/gastos?grupo=${house}`,
        `/prestamos?grupo=${house}`,
        `/inversiones?grupo=${house}`,
        `/presupuestos?grupo=${house}`,
        `/listas-compras?grupo=${house}`,
        `/deudas-hogar?grupo=${house}`,
        `/reportes/distribucion-gastos?grupo=${house}&from=${world.today.slice(0, 8)}01T00:00:00.000Z&to=${world.today.slice(0, 8)}28T00:00:00.000Z`,
        `/cuentas/${world.betoAccount}/movimientos`,
    ]) {
        figures[path] = await ok(api, "GET", path, beto.token);
    }
    return figures;
}

// Cuerpo y firma del borrado propio: con código cuando el envío de correo está activo.
export function deleteAccount(api: DeletionApi, member: Member, code?: string): Promise<DeletionReply> {
    const body = { currentPassword: DELETION_PASSWORD, ...(code === undefined ? {} : { code }) };
    return api("POST", "/auth/account-deletion", member.token, body);
}
