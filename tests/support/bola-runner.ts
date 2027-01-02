import { BOLA_ROWS } from "./bola-matrix.js";
import type { BolaRow } from "./bola-matrix.js";
import { seedWorld } from "./bola-world.js";
import type { Actor, BolaHarness, HouseholdIds, IdField, World } from "./bola-world.js";
import { ACTORS } from "./bola-world.js";

export interface Observed {
    status: number;
    text: string;
    json: unknown;
    contentLength: string | null;
    etag: string | null;
    xCache: string | null;
    wwwAuthenticate: string | null;
    allow: string | null;
}

export const methodOf = (operation: string): string => operation.split(" ")[0];

export async function send(
    world: World,
    method: string,
    path: string,
    token: string | undefined,
    body?: unknown,
    rawBody?: string,
): Promise<Observed> {
    const response = await world.harness.send(method, `/api/v1${path}`, { token, body, rawBody });
    const text = await response.text();
    const json = parseJson(text);
    return {
        status: response.status,
        text,
        json,
        contentLength: response.headers.get("content-length"),
        etag: response.headers.get("etag"),
        xCache: response.headers.get("x-cache"),
        wwwAuthenticate: response.headers.get("www-authenticate"),
        allow: response.headers.get("allow"),
    };
}

function parseJson(text: string): unknown {
    try {
        return text ? JSON.parse(text) : null;
    } catch {
        return null;
    }
}

export const observedStatuses = new Map<string, Set<number>>();

export async function execute(
    world: World,
    row: BolaRow,
    actor: Actor,
    ids: HouseholdIds = world.ids,
): Promise<Observed> {
    const request = row.request(ids);
    const seen = await send(world, methodOf(row.operation), request.path, world.tokens[actor], request.body);
    const statuses = observedStatuses.get(row.operation) ?? new Set<number>();
    statuses.add(seen.status);
    observedStatuses.set(row.operation, statuses);
    return seen;
}

export function substitute(ids: HouseholdIds, field: IdField, value: string): HouseholdIds {
    return { ...ids, [field]: value };
}

// Los campos de id que usa la peticion de la fila: cada uno es una posicion (ruta, consulta o cuerpo) que se puede
// sustituir por separado.
export function slotsOf(row: BolaRow): IdField[] {
    const touched = new Set<IdField>();
    const probe = new Proxy({} as HouseholdIds, {
        get: (_target, name) => {
            touched.add(name as IdField);
            return "00000000-0000-4000-8000-000000000000";
        },
    });
    row.request(probe);
    // El token de la vista no es un id: sustituirlo solo probaría el formato del cuerpo.
    touched.delete("receivableSnapshot");
    return [...touched];
}

export function idsFor(world: World, actor: Actor): HouseholdIds {
    return actor === "stranger" || actor === "admin" || actor === "anonymous" ? world.ids : world.foreign;
}

// El resumen de mi parte sella generatedAt con el reloj real: dos lecturas iguales difieren solo en ese instante.
function withoutGeneratedAt(value: unknown): unknown {
    const data = (value as { data?: unknown } | null)?.data;
    if (typeof data !== "object" || data === null || !("generatedAt" in data)) return value;
    return { ...(value as object), data: { ...data, generatedAt: null } };
}

export function sameResponse(a: Observed, b: Observed): string[] {
    const diffs: string[] = [];
    const stamped = withoutGeneratedAt(a.json) !== a.json || withoutGeneratedAt(b.json) !== b.json;
    if (a.status !== b.status) diffs.push(`estado ${String(a.status)} != ${String(b.status)}`);
    if (JSON.stringify(sortKeys(withoutGeneratedAt(a.json))) !== JSON.stringify(sortKeys(withoutGeneratedAt(b.json))))
        diffs.push(`cuerpo ${a.text} != ${b.text}`);
    if (a.contentLength !== b.contentLength)
        diffs.push(`content-length ${String(a.contentLength)} != ${String(b.contentLength)}`);
    if (!stamped && a.etag !== b.etag) diffs.push(`etag ${String(a.etag)} != ${String(b.etag)}`);
    for (const response of [a, b]) {
        if (response.xCache !== null) diffs.push("X-Cache presente");
        const error = (response.json as { error?: { details?: unknown; reason?: unknown } } | null)?.error;
        if (error && "details" in error && response.status !== 400) diffs.push("details presente");
        if (error && "reason" in error) diffs.push("reason presente");
    }
    return diffs;
}

function sortKeys(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (value && typeof value === "object") {
        return Object.fromEntries(
            Object.entries(value as Record<string, unknown>)
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([key, entry]) => [key, sortKeys(entry)]),
        );
    }
    return value;
}

export async function fingerprint(world: World): Promise<string> {
    const { ids, foreign, tokens } = world;
    const group = ids.group;
    const reads: [string | undefined, string][] = [
        [tokens.admin, `/soporte/solicitudes?limit=100`],
        // Las solicitudes sembradas comparten fecha: sin filtrar, la de este mundo puede quedar fuera de la página.
        [tokens.admin, `/soporte/solicitudes?usuarioId=${ids.loner}`],
        [tokens.owner, `/grupohogares/${group}`],
        [tokens.owner, `/grupohogares/${ids.emptyGroup}`],
        [tokens.owner, `/grupohogares/${group}/miembros`],
        [tokens.owner, `/grupohogares/${group}/invitaciones`],
        [tokens.owner, `/gastos?grupo=${group}&limit=100`],
        [tokens.owner, `/gastos/${ids.expense}`],
        [tokens.owner, `/participaciongastos?expenseId=${ids.expense}&limit=100`],
        [tokens.owner, `/participaciongastos/${ids.participation}`],
        [tokens.owner, `/liquidaciones?grupo=${group}&limit=100`],
        [tokens.owner, `/liquidaciones/${ids.settlement}`],
        [tokens.owner, `/liquidaciones/${ids.settlement}/historial`],
        [tokens.owner, `/presupuestos?grupo=${group}&limit=100`],
        [tokens.owner, `/prestamos?grupo=${group}&limit=100`],
        [tokens.owner, `/prestamos/${ids.loan}`],
        [tokens.owner, `/prestamos/${ids.loan}/abonos?limit=100`],
        [tokens.owner, `/deudas-hogar?grupo=${group}&limit=100`],
        [tokens.owner, `/deudas-hogar/${ids.householdDebt}`],
        [tokens.owner, `/deudas-hogar/${ids.householdDebt}/cobros?limit=100`],
        [tokens.owner, `/deudas-hogar/resumen?grupo=${group}`],
        [tokens.member, `/deudas-hogar?grupo=${group}&limit=100`],
        [tokens.reader, `/deudas-hogar?grupo=${group}&limit=100`],
        [tokens.stranger, `/deudas-hogar?grupo=${foreign.group}&limit=100`],
        [tokens.owner, `/inversiones?grupo=${group}&limit=100`],
        [tokens.owner, `/inversiones/${ids.investment}`],
        [tokens.owner, `/inversiones/${ids.investment}/aportes?limit=100`],
        [tokens.owner, `/inversiones/${ids.investment}/rendimientos?limit=100`],
        [tokens.owner, `/listas-compras?grupo=${group}&limit=100`],
        [tokens.owner, `/listas-compras/${ids.shoppingList}`],
        [tokens.owner, `/listas-compras/${ids.shoppingList}/items?limit=100`],
        [tokens.owner, `/grupos/${group}/balances`],
        [tokens.owner, `/grupos/${group}/deudas`],
        // Solo el detalle: el resumen lleva generatedAt y cambiaria la huella sin que el hogar cambie.
        [tokens.owner, `/grupos/${group}/mi-parte/detalle?limit=100`],
        [tokens.member, `/grupos/${group}/mi-parte/detalle?limit=100`],
        [tokens.stranger, `/grupos/${foreign.group}/mi-parte/detalle`],
        [tokens.owner, `/eventos?grupo=${group}&limit=100`],
        [tokens.owner, `/notificaciones?limit=100`],
        [tokens.member, `/notificaciones?limit=100`],
        [tokens.owner, `/grupohogares?limit=100`],
        [tokens.member, `/grupohogares?limit=100`],
        [tokens.reader, `/grupohogares?limit=100`],
        [tokens.stranger, `/grupohogares?limit=100`],
        [tokens.stranger, `/grupohogares/${foreign.group}/miembros`],
        [tokens.stranger, `/gastos?grupo=${foreign.group}&limit=100`],
        [tokens.stranger, `/eventos?grupo=${foreign.group}&limit=100`],
        [tokens.owner, `/cuentas`],
        [tokens.member, `/cuentas`],
        [tokens.stranger, `/cuentas`],
        [tokens.owner, `/cuentas/${ids.account}/movimientos`],
        [tokens.owner, `/cuentas/${ids.spareAccount}/movimientos`],
        [tokens.owner, `/cuentas/${ids.card}/movimientos`],
        [tokens.owner, `/compras-plazos?cuenta=${ids.card}&limit=100`],
        [tokens.owner, `/compras-plazos?limit=100`],
        [tokens.stranger, `/compras-plazos?limit=100`],
        [tokens.owner, `/compras-plazos/resumen`],
        [tokens.stranger, `/compras-plazos/resumen`],
        [tokens.owner, `/compras-plazos/${ids.purchase}`],
        [tokens.owner, `/cuentas/${ids.card}/resumen`],
        [tokens.owner, `/cuentas/cortes`],
        [tokens.owner, `/contactos?limit=100`],
        [tokens.owner, `/contactos?estado=ARCHIVED&limit=100`],
        [tokens.owner, `/contactos/${ids.contact}`],
        [tokens.owner, `/contactos/${ids.archivedContact}`],
        [tokens.owner, `/deudas-personales?limit=100`],
        [tokens.owner, `/deudas-personales/${ids.debt}`],
        [tokens.owner, `/deudas-personales/${ids.debt}/cobros`],
        [tokens.owner, `/deudas-personales/resumen`],
        [tokens.member, `/deudas-personales`],
        [tokens.stranger, `/deudas-personales?limit=100`],
        [tokens.stranger, `/deudas-personales/resumen`],
        [tokens.owner, `/pagos-recurrentes?limit=100`],
        [tokens.owner, `/pagos-recurrentes/${ids.recurringPayment}`],
        [tokens.owner, `/cuentas/${ids.account}/movimientos`],
        [tokens.stranger, `/pagos-recurrentes?limit=100`],
        [tokens.owner, `/usuarios/${ids.owner}/preferencias`],
        [tokens.stranger, `/usuarios/${foreign.owner}/preferencias`],
        [tokens.member, `/contactos`],
        [tokens.stranger, `/contactos?limit=100`],
        [tokens.stranger, `/contactos?estado=ARCHIVED&limit=100`],
        [tokens.stranger, `/cuentas/cortes`],
        [tokens.stranger, `/cuentas/${foreign.account}/movimientos`],
        [tokens.admin, `/usuarios/${ids.owner}`],
        [tokens.admin, `/usuarios/${ids.member}`],
        [tokens.admin, `/usuarios/${ids.loner}`],
        [tokens.admin, `/usuarios?limit=1`],
        [tokens.admin, `/categoriagastos/${ids.category}`],
        [tokens.owner, `/grupos/${group}/categorias`],
        [tokens.owner, `/categorias`],
        [tokens.stranger, `/categorias`],
        [tokens.stranger, `/grupos/${foreign.group}/categorias`],
        [tokens.admin, `/categoriagastos?limit=1`],
        [tokens.admin, `/comentarios?limit=100`],
        [tokens.admin, `/novedades/gestion?limit=100`],
        [tokens.owner, `/novedades/pendientes`],
    ];
    const parts: unknown[] = [];
    for (const [token, path] of reads) {
        const seen = await send(world, "GET", path, token);
        parts.push([path, seen.status, sortKeys(seen.json)]);
    }
    return JSON.stringify(parts);
}

export interface CellResult {
    operation: string;
    actor: Actor;
    expected: number;
    status: number;
    text: string;
    effects: "none" | "changed" | "not-measured";
}

export async function runCells(harness: BolaHarness, rows: readonly BolaRow[] = BOLA_ROWS): Promise<CellResult[]> {
    const results: CellResult[] = [];
    const sharedWorld = await seedWorld(harness);
    for (const row of rows) {
        const readWorld = row.write ? undefined : await seedWorld(harness);
        for (const actor of ACTORS) {
            const expected = row.expect[actor];
            const measure = row.write && !row.sharedWorld;
            let world: World;
            if (readWorld) world = readWorld;
            else if (row.sharedWorld) world = sharedWorld;
            else world = await seedWorld(harness);
            if (row.prepare) await row.prepare(world);
            harness.resetThrottles?.();
            const before = measure ? await fingerprint(world) : null;
            const seen = await execute(world, row, actor);
            const after = measure ? await fingerprint(world) : null;
            results.push({
                operation: row.operation,
                actor,
                expected,
                status: seen.status,
                text: seen.text.slice(0, 300),
                effects: before === null ? "not-measured" : before === after ? "none" : "changed",
            });
        }
    }
    return results;
}
