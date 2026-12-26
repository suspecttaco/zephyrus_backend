import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BOLA_ROWS, ghostStatus, rowOf } from "./bola-matrix.js";
import type { BolaRow, Family } from "./bola-matrix.js";
import { execute, fingerprint, methodOf, sameResponse, send, slotsOf, substitute } from "./bola-runner.js";
import type { CellResult, Observed } from "./bola-runner.js";
import { ACTORS, HOUSEHOLD_ID_FIELDS, call, seedWorld } from "./bola-world.js";
import type { Actor, BolaHarness, HouseholdIds, IdField, World } from "./bola-world.js";

type Json = Record<string, unknown>;
type Authenticated = Exclude<Actor, "anonymous">;

const AUTHENTICATED: readonly Authenticated[] = ["owner", "member", "reader", "stranger", "admin"];
const MEMBERS_OF_A: readonly Authenticated[] = ["owner", "member", "reader"];
const OBJECT_FAMILIES: readonly Family[] = ["household", "personal", "user-self", "user-admin"];
const NOT_A_UUID = "not-a-uuid";

export const foreignIdsOf = (world: World, actor: Actor): HouseholdIds =>
    actor === "stranger" || actor === "admin" || actor === "anonymous" ? world.ids : world.foreign;

type Position = "path" | "query" | "body";

function positionOf(row: BolaRow, field: IdField): Position {
    const marks = Object.fromEntries(
        HOUSEHOLD_ID_FIELDS.map((name) => [name, `mark-${name}-`]),
    ) as unknown as HouseholdIds;
    const request = row.request(marks);
    const [path, query = ""] = request.path.split("?");
    if (path.includes(marks[field])) return "path";
    return query.includes(marks[field]) ? "query" : "body";
}

export function assertCells(results: readonly CellResult[], rows: readonly BolaRow[] = BOLA_ROWS): void {
    assert.equal(results.length, rows.length * ACTORS.length);
    assert.deepEqual(
        results
            .filter((cell) => cell.status !== cell.expected)
            .map(
                (cell) =>
                    `${cell.operation} ${cell.actor}: esperaba ${String(cell.expected)} y fue ${String(cell.status)} ${cell.text}`,
            ),
        [],
    );
}

// Reglas que no dependen de la tabla: si un literal se escribiera mal, estas lo detectarian por otro camino.
export function assertCellInvariants(results: readonly CellResult[]): void {
    const problems: string[] = [];
    for (const cell of results) {
        const row = rowOf(cell.operation);
        const ok = cell.status >= 200 && cell.status < 300;
        if (row.family !== "public" && cell.actor === "anonymous" && cell.status !== 401) {
            problems.push(`${cell.operation}: anonimo ${String(cell.status)}`);
        }
        if (OBJECT_FAMILIES.includes(row.family) && row.carriers.length > 0 && cell.actor === "stranger" && ok) {
            problems.push(`${cell.operation}: el ajeno obtuvo ${String(cell.status)}`);
        }
        if (row.family === "household" && row.write && cell.actor === "reader" && ok) {
            problems.push(`${cell.operation}: el lector escribio`);
        }
        // El aporte sale de una cuenta personal del actor: el administrador global no miembro no puede aportar (R7).
        // Disputar y retirar la disputa son solo del deudor: el gestor, aunque ve la deuda, recibe 403.
        // Mi parte es la vista personal de un miembro: sin pertenencia no hay parte que mostrar.
        const adminMayBeDenied = [
            "GET /grupos/{id}/mi-parte",
            "GET /grupos/{id}/mi-parte/detalle",
            "POST /inversiones/{id}/aportes",
            "POST /deudas-hogar/{id}/disputar",
            "POST /deudas-hogar/{id}/retirar-disputa",
        ].includes(cell.operation);
        if (row.family === "household" && cell.actor === "admin" && cell.status === 403 && !adminMayBeDenied) {
            problems.push(`${cell.operation}: el administrador global recibio 403`);
        }
    }
    assert.deepEqual(problems, []);
}

export interface EffectFloors {
    denied: number;
    changed: number;
}

// Pisos de la matriz completa; un fragmento o una muestra aplican la parte proporcional que les toca.
export const FULL_EFFECT_FLOORS: EffectFloors = { denied: 101, changed: 20 };

export function assertEffects(results: readonly CellResult[], floors: EffectFloors = FULL_EFFECT_FLOORS): void {
    const denied = results.filter((cell) => cell.effects !== "not-measured" && [401, 403, 404].includes(cell.expected));
    assert.ok(denied.length >= floors.denied, `celdas denegadas medidas: ${String(denied.length)}`);
    assert.deepEqual(
        denied.filter((cell) => cell.effects === "changed").map((cell) => `${cell.operation} ${cell.actor}`),
        [],
        "una escritura denegada cambio el estado del hogar",
    );
    const succeeded = results.filter(
        (cell) => cell.effects !== "not-measured" && cell.expected >= 200 && cell.expected < 300,
    );
    const operations = new Set(succeeded.map((cell) => cell.operation));
    const changed = new Set(succeeded.filter((cell) => cell.effects === "changed").map((cell) => cell.operation));
    assert.ok(changed.size >= floors.changed, `la huella solo detecto cambios en ${String(changed.size)} operaciones`);
    assert.deepEqual(
        [...operations].filter((operation) => !changed.has(operation)),
        [],
        "operaciones cuya celda de exito no cambia la huella (la huella no las ve)",
    );
}

export async function assertAnonymous(harness: BolaHarness, otherTokens: readonly string[]): Promise<void> {
    const world = await seedWorld(harness);
    const tokens: (string | undefined)[] = [undefined, ...otherTokens];
    const problems: string[] = [];
    let reference: Observed | undefined;
    for (const row of BOLA_ROWS.filter((entry) => entry.family !== "public")) {
        const request = row.request(world.ids);
        const variants: HouseholdIds[] = [world.ids];
        for (const field of slotsOf(row)) {
            variants.push(substitute(world.ids, field, randomUUID()), substitute(world.ids, field, NOT_A_UUID));
        }
        reference = undefined;
        for (const token of tokens) {
            for (const ids of variants) {
                const built = row.request(ids);
                const seen = await send(world, methodOf(row.operation), built.path, token, built.body);
                reference ??= seen;
                if (seen.status !== 401) problems.push(`${row.operation}: ${String(seen.status)}`);
                if (seen.wwwAuthenticate !== "Bearer") problems.push(`${row.operation}: sin WWW-Authenticate Bearer`);
                if (seen.text !== reference.text) problems.push(`${row.operation}: cuerpo distinto ${seen.text}`);
            }
        }
        if (methodOf(row.operation) === "GET") {
            const head = await send(world, "HEAD", request.path, undefined);
            if (head.status !== 401 || head.text !== "") problems.push(`HEAD ${request.path}: ${String(head.status)}`);
        }
        const put = await send(world, "PUT", request.path.split("?")[0], undefined, { accion: "tamper" });
        if (put.status !== 401) problems.push(`PUT ${request.path}: ${String(put.status)}`);
    }
    assert.deepEqual(problems, []);
    for (const token of tokens) {
        const tamper = await send(world, "PUT", "/usuarios/ffffffff-ffff-ffff-ffff-ffffffffffff", token, {
            accion: "tamper",
        });
        assert.equal(tamper.status, 401);
        const smoke = await send(world, "GET", "/grupohogares/00000000-0000-0000-0000-000000000000", token);
        assert.equal(smoke.status, 401);
    }
}

export async function assertUniformity(harness: BolaHarness): Promise<number> {
    const world = await seedWorld(harness);
    const problems: string[] = [];
    let comparisons = 0;
    const rows = BOLA_ROWS.filter((row) => OBJECT_FAMILIES.includes(row.family) && row.carriers.length > 0);
    for (const row of rows) {
        const slots = slotsOf(row);
        for (const actor of MEMBERS_OF_A.concat("stranger")) {
            const foreign = foreignIdsOf(world, actor);
            const baseline = await execute(world, row, actor, foreign);
            comparisons += 1;
            const want = ghostStatus(row, actor);
            if (baseline.status !== want)
                problems.push(`${row.operation} ${actor} ajeno: ${String(baseline.status)} en vez de ${String(want)}`);
            for (const field of slots) {
                const position = positionOf(row, field);
                const tag = `${row.operation} ${actor} ${field}(${position})`;
                comparisons += 3;
                const ghost = await execute(world, row, actor, substitute(foreign, field, randomUUID()));
                for (const diff of sameResponse(baseline, ghost)) problems.push(`${tag} fantasma: ${diff}`);
                const upper = await execute(
                    world,
                    row,
                    actor,
                    substitute(foreign, field, foreign[field].toUpperCase()),
                );
                for (const diff of sameResponse(baseline, upper)) problems.push(`${tag} mayusculas: ${diff}`);
                const malformed = await execute(world, row, actor, substitute(foreign, field, NOT_A_UUID));
                if (position === "path") {
                    for (const diff of sameResponse(baseline, malformed)) problems.push(`${tag} mal formado: ${diff}`);
                } else if (!(baseline.status === 403 && row.family === "user-admin")) {
                    // Una validacion de formato responde igual a todos y antes de mirar la pertenencia.
                    const reference = await execute(world, row, "owner", substitute(world.ids, field, NOT_A_UUID));
                    if (malformed.status !== reference.status || malformed.text !== reference.text)
                        problems.push(`${tag} mal formado: ${malformed.text} != ${reference.text}`);
                }
            }
        }
        for (const actor of AUTHENTICATED) {
            const primary = row.primary;
            if (!primary) continue;
            const seen = await execute(world, row, actor, substitute(world.ids, primary, randomUUID()));
            const want = ghostStatus(row, actor);
            if (seen.status !== want)
                problems.push(
                    `${row.operation} ${actor} ${primary} inexistente: ${String(seen.status)} en vez de ${String(want)}`,
                );
        }
    }
    assert.deepEqual(problems, []);

    const emptyOwned = world.ids.emptyGroup;
    assert.equal((await send(world, "DELETE", `/grupohogares/${emptyOwned}`, world.tokens.owner)).status, 204);
    const deletedForStranger = await send(world, "GET", `/grupohogares/${emptyOwned}`, world.tokens.stranger);
    const ghostForStranger = await send(world, "GET", `/grupohogares/${randomUUID()}`, world.tokens.stranger);
    assert.deepEqual(sameResponse(deletedForStranger, ghostForStranger), []);
    assert.equal(deletedForStranger.status, 403);
    assert.equal((await send(world, "GET", `/grupohogares/${emptyOwned}`, world.tokens.owner)).status, 404);
    return comparisons;
}

interface BodyCase {
    title: string;
    method: string;
    request: (ids: HouseholdIds, foreign: HouseholdIds, ghost: string) => { path: string; body?: unknown };
    expect: readonly [number, number, number, number, number];
    isolate?: boolean;
}

function edit(
    operation: string,
    change: (request: { path: string; body: Json }, ids: HouseholdIds, foreign: HouseholdIds, ghost: string) => void,
): BodyCase["request"] {
    return (ids, foreign, ghost) => {
        const request = structuredClone(rowOf(operation).request(ids)) as { path: string; body: Json };
        change(request, ids, foreign, ghost);
        return request;
    };
}

const EXPENSE_BODY_USERS = (body: Json, value: string, key: "split" | "participants"): void => {
    (body[key] as Json[])[0].userId = value;
};

function expenseCases(operation: string, key: "split" | "participants"): BodyCase[] {
    const method = "POST";
    return [
        {
            title: `${operation}: hogar ajeno existente`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.groupId = foreign.group)),
            expect: [403, 403, 403, 422, 422],
        },
        {
            title: `${operation}: hogar inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.groupId = ghost)),
            expect: [403, 403, 403, 403, 422],
        },
        {
            title: `${operation}: categoria inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.categoryId = ghost)),
            expect: [422, 422, 403, 403, 422],
        },
        {
            title: `${operation}: participante de otro hogar`,
            method,
            request: edit(operation, (r, _i, foreign) => {
                EXPENSE_BODY_USERS(r.body, foreign.owner, key);
            }),
            expect: [422, 422, 403, 403, 422],
        },
        {
            title: `${operation}: participante inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => {
                EXPENSE_BODY_USERS(r.body, ghost, key);
            }),
            expect: [422, 422, 403, 403, 422],
        },
        {
            title: `${operation}: pagador distinto de si mismo`,
            method,
            request: edit(operation, (r, ids) => (r.body.paidBy = ids.member)),
            expect: [201, 403, 403, 403, 201],
        },
        {
            title: `${operation}: pagador de otro hogar`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.paidBy = foreign.owner)),
            expect: [422, 403, 403, 403, 422],
        },
        {
            title: `${operation}: pagador inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.paidBy = ghost)),
            expect: [422, 403, 403, 403, 422],
        },
    ];
}

function settlementCases(operation: string): BodyCase[] {
    const method = "POST";
    return [
        {
            title: `${operation}: hogar ajeno existente`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.groupId = foreign.group)),
            expect: [403, 403, 403, 422, 422],
        },
        {
            title: `${operation}: hogar inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.groupId = ghost)),
            expect: [403, 403, 403, 403, 422],
        },
        {
            title: `${operation}: deudor de otro hogar`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.fromUserId = foreign.owner)),
            expect: [422, 403, 403, 403, 422],
        },
        {
            title: `${operation}: deudor inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.fromUserId = ghost)),
            expect: [422, 403, 403, 403, 422],
        },
        {
            title: `${operation}: acreedor de otro hogar`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.toUserId = foreign.owner)),
            expect: [422, 422, 403, 403, 422],
        },
        {
            title: `${operation}: acreedor inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.toUserId = ghost)),
            expect: [422, 422, 403, 403, 422],
        },
    ];
}

function budgetCases(operation: string): BodyCase[] {
    const method = "POST";
    return [
        {
            title: `${operation}: hogar ajeno existente`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.groupId = foreign.group)),
            expect: [403, 403, 403, 201, 201],
        },
        {
            title: `${operation}: hogar inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.groupId = ghost)),
            expect: [403, 403, 403, 403, 404],
        },
        {
            title: `${operation}: categoria inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.categoryId = ghost)),
            expect: [422, 403, 403, 403, 422],
        },
    ];
}

function loanCases(operation: string): BodyCase[] {
    const method = "POST";
    return [
        {
            title: `${operation}: hogar ajeno existente`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.groupId = foreign.group)),
            expect: [403, 403, 403, 422, 422],
        },
        {
            title: `${operation}: hogar inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.groupId = ghost)),
            expect: [403, 403, 403, 403, 422],
        },
        {
            title: `${operation}: prestamista de otro hogar`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.lenderId = foreign.owner)),
            expect: [422, 422, 403, 403, 422],
        },
        {
            title: `${operation}: prestamista inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.lenderId = ghost)),
            expect: [422, 422, 403, 403, 422],
        },
        {
            title: `${operation}: prestatario de otro hogar`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.borrowerId = foreign.owner)),
            expect: [422, 403, 403, 403, 422],
        },
        {
            title: `${operation}: prestatario inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.borrowerId = ghost)),
            expect: [422, 403, 403, 403, 422],
        },
        {
            title: `${operation}: la misma persona como prestamista y prestatario`,
            method,
            request: edit(operation, (r, ids) => (r.body.borrowerId = ids.owner)),
            expect: [422, 403, 403, 403, 422],
        },
        {
            title: `${operation}: entre dos miembros que no son quien registra`,
            method,
            request: edit(operation, (r, ids) => {
                r.body.lenderId = ids.member;
                r.body.borrowerId = ids.spare;
            }),
            expect: [201, 201, 403, 403, 201],
        },
        {
            title: `${operation}: un miembro ajeno a las partes no registra`,
            method,
            request: edit(operation, (r, ids) => (r.body.borrowerId = ids.spare)),
            expect: [201, 403, 403, 403, 201],
        },
    ];
}

function householdDebtCases(): BodyCase[] {
    const operation = "POST /deudas-hogar";
    const method = "POST";
    return [
        {
            title: `${operation}: hogar ajeno existente`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.groupId = foreign.group)),
            expect: [403, 403, 403, 422, 422],
        },
        {
            title: `${operation}: hogar inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.groupId = ghost)),
            expect: [403, 403, 403, 403, 422],
        },
        {
            title: `${operation}: deudor de otro hogar`,
            method,
            request: edit(operation, (r, _i, foreign) => (r.body.debtorId = foreign.owner)),
            expect: [422, 422, 403, 403, 422],
        },
        {
            title: `${operation}: deudor inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => (r.body.debtorId = ghost)),
            expect: [422, 422, 403, 403, 422],
        },
        {
            title: `${operation}: la misma persona como acreedor y deudor`,
            method,
            request: edit(operation, (r, ids) => (r.body.debtorId = ids.owner)),
            expect: [422, 201, 403, 403, 422],
        },
        {
            title: `${operation}: pagador ajeno solo para un gestor`,
            method,
            request: edit(operation, (r, ids) => {
                r.body.debtorId = ids.member;
                (r.body.source as Json).paidBy = ids.spare;
            }),
            expect: [201, 403, 403, 403, 201],
        },
        {
            title: `${operation}: categoria inexistente`,
            method,
            request: edit(operation, (r, _i, _f, ghost) => ((r.body.source as Json).categoryId = ghost)),
            expect: [422, 422, 403, 403, 422],
        },
    ];
}

function investmentCases(): BodyCase[] {
    const create = "POST /inversiones";
    const contribute = "POST /inversiones/{id}/aportes";
    return [
        {
            title: `${create}: hogar ajeno existente`,
            method: "POST",
            request: edit(create, (r, _i, foreign) => (r.body.groupId = foreign.group)),
            expect: [403, 403, 403, 201, 201],
        },
        {
            title: `${create}: hogar inexistente`,
            method: "POST",
            request: edit(create, (r, _i, _f, ghost) => (r.body.groupId = ghost)),
            expect: [403, 403, 403, 403, 422],
        },
        {
            title: `${contribute}: cuenta inexistente`,
            method: "POST",
            request: edit(contribute, (r, _i, _f, ghost) => (r.body.accountId = ghost)),
            expect: [422, 422, 403, 403, 403],
        },
        {
            title: `${contribute}: inversion de otro hogar con una cuenta que no es suya`,
            method: "POST",
            request: (ids, foreign) => ({
                path: `/inversiones/${foreign.investment}/aportes`,
                body: { accountId: ids.account, amountInCents: 100 },
            }),
            expect: [403, 403, 403, 422, 403],
        },
    ];
}

function shoppingListCases(): BodyCase[] {
    const create = "POST /listas-compras";
    const purchase = "POST /listas-compras/{id}/items/{itemId}/comprar";
    const buy = (ids: HouseholdIds, itemId: string) => ({
        path: `/listas-compras/${ids.shoppingList}/items/${itemId}/comprar`,
        body: { priceInCents: 250 },
    });
    return [
        {
            title: `${create}: hogar ajeno existente`,
            method: "POST",
            request: edit(create, (r, _i, foreign) => (r.body.groupId = foreign.group)),
            expect: [403, 403, 403, 201, 201],
        },
        {
            title: `${create}: hogar inexistente`,
            method: "POST",
            request: edit(create, (r, _i, _f, ghost) => (r.body.groupId = ghost)),
            expect: [403, 403, 403, 403, 422],
        },
        {
            title: `${purchase}: item de otra lista`,
            method: "POST",
            request: (ids, foreign) => buy(ids, foreign.shoppingItem),
            expect: [404, 404, 403, 403, 404],
        },
        {
            title: `${purchase}: item inexistente`,
            method: "POST",
            request: (ids, _foreign, ghost) => buy(ids, ghost),
            expect: [404, 404, 403, 403, 404],
        },
        {
            title: `${purchase}: lista de otro hogar con un item propio`,
            method: "POST",
            request: (ids, foreign) => ({
                path: `/listas-compras/${foreign.shoppingList}/items/${ids.shoppingItem}/comprar`,
                body: { priceInCents: 250 },
            }),
            expect: [403, 403, 403, 404, 404],
        },
    ];
}

function installmentPurchaseCases(): BodyCase[] {
    const create = "POST /compras-plazos";
    const act =
        (action: string, body: Json, target: "foreign" | "ghost" = "foreign") =>
        (_ids: HouseholdIds, foreign: HouseholdIds, ghost: string) => ({
            path: `/compras-plazos/${target === "foreign" ? foreign.purchase : ghost}/${action}`,
            body,
        });
    return [
        {
            title: `${create}: tarjeta de otro usuario`,
            method: "POST",
            request: edit(create, (r, _i, foreign) => (r.body.accountId = foreign.card)),
            expect: [422, 422, 422, 201, 422],
        },
        {
            title: `${create}: tarjeta inexistente`,
            method: "POST",
            request: edit(create, (r, _i, _f, ghost) => (r.body.accountId = ghost)),
            expect: [422, 422, 422, 422, 422],
        },
        {
            title: "POST /compras-plazos/simular: tarjeta de otro usuario",
            method: "POST",
            request: edit("POST /compras-plazos/simular", (r, _i, foreign) => (r.body.accountId = foreign.card)),
            expect: [422, 422, 422, 200, 422],
        },
        {
            title: "PUT /compras-plazos/{id}/fecha-asiento: compra de otro usuario",
            method: "PUT",
            request: act("fecha-asiento", { postedDate: null }),
            expect: [404, 404, 404, 200, 404],
        },
        {
            title: "POST /compras-plazos/{id}/fecha-asiento/simular: compra de otro usuario",
            method: "POST",
            request: act("fecha-asiento/simular", { postedDate: null }),
            expect: [404, 404, 404, 200, 404],
        },
        {
            title: "POST /compras-plazos/{id}/pagar: compra de otro usuario",
            method: "POST",
            request: act("pagar", {}),
            expect: [404, 404, 404, 409, 404],
        },
        {
            title: "POST /compras-plazos/{id}/adelantar: compra de otro usuario",
            method: "POST",
            request: act("adelantar", { count: 1 }),
            expect: [404, 404, 404, 200, 404],
        },
        {
            title: "POST /compras-plazos/{id}/adelantar por monto: compra de otro usuario",
            method: "POST",
            request: act("adelantar", { amountInCents: 100 }),
            expect: [404, 404, 404, 200, 404],
        },
        {
            title: "POST /compras-plazos/{id}/adelantar por monto: compra inexistente",
            method: "POST",
            request: act("adelantar", { amountInCents: 100 }, "ghost"),
            expect: [404, 404, 404, 404, 404],
        },
        {
            title: "POST /compras-plazos/{id}/adelantar por monto: monto sobre el maximo en compra de otro usuario",
            method: "POST",
            request: act("adelantar", { amountInCents: 999_999 }),
            expect: [404, 404, 404, 409, 404],
        },
        {
            title: "POST /compras-plazos/{id}/adelantar por monto: cuerpo invalido antes que 404",
            method: "POST",
            request: act("adelantar", { amountInCents: 0 }),
            expect: [400, 400, 400, 400, 400],
        },
        {
            title: "POST /compras-plazos/{id}/cancelar: compra de otro usuario",
            method: "POST",
            request: act("cancelar", {}),
            expect: [404, 404, 404, 200, 404],
        },
        {
            title: "POST /compras-plazos/{id}/pagar: compra inexistente",
            method: "POST",
            request: act("pagar", {}, "ghost"),
            expect: [404, 404, 404, 404, 404],
        },
    ];
}

export const BODY_CASES: readonly BodyCase[] = [
    ...expenseCases("POST /gastos", "split"),
    ...expenseCases("POST /gastos/repartir", "participants"),
    {
        title: "POST /participaciongastos: gasto de otro hogar",
        method: "POST",
        request: edit("POST /participaciongastos", (r, _i, foreign) => (r.body.expenseId = foreign.expense)),
        expect: [403, 403, 403, 422, 422],
    },
    {
        title: "POST /participaciongastos: gasto inexistente",
        method: "POST",
        request: edit("POST /participaciongastos", (r, _i, _f, ghost) => (r.body.expenseId = ghost)),
        expect: [403, 403, 403, 403, 422],
    },
    {
        title: "POST /participaciongastos: usuario de otro hogar",
        method: "POST",
        request: edit("POST /participaciongastos", (r, _i, foreign) => (r.body.userId = foreign.owner)),
        expect: [422, 403, 403, 403, 422],
    },
    {
        title: "POST /participaciongastos: usuario inexistente",
        method: "POST",
        request: edit("POST /participaciongastos", (r, _i, _f, ghost) => (r.body.userId = ghost)),
        expect: [422, 403, 403, 403, 422],
    },
    ...settlementCases("POST /liquidaciones"),
    ...settlementCases("POST /liquidacionpagos"),
    ...settlementCases("POST /liquidaciones/saldar"),
    ...budgetCases("POST /presupuestos"),
    ...budgetCases("POST /budgets"),
    ...loanCases("POST /prestamos"),
    ...householdDebtCases(),
    ...investmentCases(),
    ...shoppingListCases(),
    ...installmentPurchaseCases(),
    {
        title: "POST /grupohogares/{id}/miembros: hogar ajeno existente",
        method: "POST",
        request: edit(
            "POST /grupohogares/{id}/miembros",
            (r, ids, foreign) => (r.path = `/grupohogares/${foreign.group}/miembros`),
        ),
        expect: [403, 403, 403, 201, 201],
        isolate: true,
    },
    {
        title: "POST /grupohogares/{id}/miembros: hogar inexistente",
        method: "POST",
        request: edit(
            "POST /grupohogares/{id}/miembros",
            (r, _i, _f, ghost) => (r.path = `/grupohogares/${ghost}/miembros`),
        ),
        expect: [403, 403, 403, 403, 404],
    },
    {
        title: "POST /grupohogares/{id}/miembros: usuario inexistente",
        method: "POST",
        request: edit("POST /grupohogares/{id}/miembros", (r, _i, _f, ghost) => (r.body.userId = ghost)),
        expect: [422, 403, 403, 403, 422],
    },
    {
        title: "POST /grupohogares/{id}/miembros: usuario existente de otro hogar",
        method: "POST",
        request: edit("POST /grupohogares/{id}/miembros", (r, _i, foreign) => (r.body.userId = foreign.owner)),
        expect: [201, 403, 403, 403, 201],
        isolate: true,
    },
    {
        title: "POST /grupohogares/{id}/miembros: usuario que ya es miembro",
        method: "POST",
        request: edit("POST /grupohogares/{id}/miembros", (r, ids) => (r.body.userId = ids.member)),
        expect: [409, 403, 403, 403, 409],
    },
    {
        title: "POST /grupohogares/{id}/miembros: por correo en hogar ajeno existente",
        method: "POST",
        request: edit("POST /grupohogares/{id}/miembros", (r, _i, foreign, ghost) => {
            r.path = `/grupohogares/${foreign.group}/miembros`;
            r.body = { email: `${ghost}@example.test` };
        }),
        expect: [403, 403, 403, 422, 422],
    },
    {
        title: "POST /grupohogares/{id}/miembros: por correo en hogar inexistente",
        method: "POST",
        request: edit("POST /grupohogares/{id}/miembros", (r, _i, _f, ghost) => {
            r.path = `/grupohogares/${ghost}/miembros`;
            r.body = { email: `${ghost}@example.test` };
        }),
        expect: [403, 403, 403, 403, 404],
    },
    {
        title: "POST /grupohogares/{id}/miembros: correo sin cuenta",
        method: "POST",
        request: edit("POST /grupohogares/{id}/miembros", (r, _i, _f, ghost) => {
            r.body = { email: `${ghost}@example.test` };
        }),
        expect: [422, 403, 403, 403, 422],
    },
    {
        title: "PATCH /gastos/{id}: reparto valido",
        method: "PATCH",
        request: (ids) => ({
            path: `/gastos/${ids.expense}`,
            body: {
                split: [
                    { userId: ids.owner, amountInCents: 700 },
                    { userId: ids.member, amountInCents: 300 },
                ],
            },
        }),
        expect: [200, 403, 403, 403, 200],
    },
    {
        title: "PATCH /gastos/{id}: reparto con usuario de otro hogar",
        method: "PATCH",
        request: (ids, foreign) => ({
            path: `/gastos/${ids.expense}`,
            body: {
                split: [
                    { userId: ids.owner, amountInCents: 700 },
                    { userId: foreign.owner, amountInCents: 300 },
                ],
            },
        }),
        expect: [422, 403, 403, 403, 422],
    },
    {
        title: "PATCH /gastos/{id}: reparto con usuario inexistente",
        method: "PATCH",
        request: (ids, _foreign, ghost) => ({
            path: `/gastos/${ids.expense}`,
            body: {
                split: [
                    { userId: ids.owner, amountInCents: 700 },
                    { userId: ghost, amountInCents: 300 },
                ],
            },
        }),
        expect: [422, 403, 403, 403, 422],
    },
    {
        title: "PATCH /gastos/{id}: gasto de otro hogar con su reparto",
        method: "PATCH",
        request: (ids, foreign) => ({
            path: `/gastos/${foreign.expense}`,
            body: {
                split: [
                    { userId: ids.owner, amountInCents: 700 },
                    { userId: ids.member, amountInCents: 300 },
                ],
            },
        }),
        expect: [403, 403, 403, 422, 422],
    },
];

export async function assertBodyIds(harness: BolaHarness): Promise<void> {
    const problems: string[] = [];
    let shared = await seedWorld(harness);
    for (const entry of BODY_CASES) {
        for (const [index, actor] of AUTHENTICATED.entries()) {
            const world = entry.isolate ? await seedWorld(harness) : shared;
            const request = entry.request(world.ids, world.foreign, randomUUID());
            const seen = await send(world, entry.method, request.path, world.tokens[actor], request.body);
            if (seen.status !== entry.expect[index]) {
                problems.push(
                    `${entry.title} ${actor}: esperaba ${String(entry.expect[index])} y fue ${String(seen.status)} ${seen.text}`,
                );
            }
            if (!entry.isolate && seen.status >= 200 && seen.status < 300 && actor !== "owner")
                shared = await seedWorld(harness);
        }
        if (!entry.isolate && entry.expect.some((status) => status >= 200 && status < 300))
            shared = await seedWorld(harness);
    }
    assert.deepEqual(problems, []);
}

// Estado y cuerpo de una celda ajena no dependen de que el id en el cuerpo exista: comparado con el id inexistente.
export async function assertBodyUniformity(harness: BolaHarness): Promise<void> {
    const world = await seedWorld(harness);
    const problems: string[] = [];
    const targets: [string, (r: { path: string; body: Json }, value: string) => void][] = [
        ["POST /gastos", (r, value) => (r.body.groupId = value)],
        ["POST /gastos/repartir", (r, value) => (r.body.groupId = value)],
        ["POST /participaciongastos", (r, value) => (r.body.expenseId = value)],
        ["POST /liquidaciones", (r, value) => (r.body.groupId = value)],
        ["POST /liquidacionpagos", (r, value) => (r.body.groupId = value)],
        ["POST /liquidaciones/saldar", (r, value) => (r.body.groupId = value)],
        ["POST /presupuestos", (r, value) => (r.body.groupId = value)],
        ["POST /budgets", (r, value) => (r.body.groupId = value)],
        ["POST /prestamos", (r, value) => (r.body.groupId = value)],
        ["POST /deudas-hogar", (r, value) => (r.body.groupId = value)],
        ["POST /inversiones", (r, value) => (r.body.groupId = value)],
        ["POST /listas-compras", (r, value) => (r.body.groupId = value)],
        ["POST /compras-plazos", (r, value) => (r.body.accountId = value)],
        ["POST /compras-plazos/simular", (r, value) => (r.body.accountId = value)],
    ];
    for (const [operation, change] of targets) {
        for (const actor of ["owner", "member", "reader"] as const) {
            const requestFor = (value: string) => {
                const request = structuredClone(rowOf(operation).request(world.foreign)) as {
                    path: string;
                    body: Json;
                };
                change(request, value);
                return request;
            };
            const idOfResource =
                {
                    "POST /participaciongastos": world.foreign.expense,
                    "POST /compras-plazos": world.foreign.card,
                    "POST /compras-plazos/simular": world.foreign.card,
                }[operation] ?? world.foreign.group;
            const existing = requestFor(idOfResource);
            const ghost = requestFor(randomUUID());
            const a = await send(world, "POST", existing.path, world.tokens[actor], existing.body);
            const b = await send(world, "POST", ghost.path, world.tokens[actor], ghost.body);
            for (const diff of sameResponse(a, b)) problems.push(`${operation} ${actor}: ${diff}`);
            // El alta de una compra cita una cuenta personal: el ajeno recibe 422, no 403 de hogar.
            const wanted = operation.startsWith("POST /compras-plazos") ? 422 : 403;
            if (a.status !== wanted) problems.push(`${operation} ${actor}: ${String(a.status)}`);
        }
    }
    assert.deepEqual(problems, []);
}

interface QueryCase {
    title: string;
    path: (ids: HouseholdIds, foreign: HouseholdIds, ghost: string) => string;
    expect: readonly [number, number, number, number, number];
    check?: (body: Json, actor: Authenticated, ids: HouseholdIds, foreign: HouseholdIds) => void;
}

const dataOf = (body: Json): Json[] => body.data as Json[];

const ownHouseholdOnly = (body: Json, _actor: Authenticated, ids: HouseholdIds, foreign: HouseholdIds): void => {
    for (const item of dataOf(body)) {
        for (const key of ["groupId", "expenseId", "id"]) {
            assert.notEqual(item[key], foreign.group);
            assert.notEqual(item[key], foreign.expense);
            assert.notEqual(item[key], foreign.settlement);
        }
        if ("groupId" in item) assert.equal(item.groupId, ids.group);
    }
};

export const QUERY_CASES: readonly QueryCase[] = [
    ...[
        "gastos",
        "liquidaciones",
        "liquidacionpagos",
        "presupuestos",
        "budgets",
        "prestamos",
        "inversiones",
        "listas-compras",
        "eventos",
    ].flatMap((resource): QueryCase[] => [
        {
            title: `GET /${resource}: grupo propio`,
            path: (ids) => `/${resource}?grupo=${ids.group}`,
            expect: [200, 200, 200, 403, 200],
        },
        {
            title: `GET /${resource}: grupo ajeno`,
            path: (_i, foreign) => `/${resource}?grupo=${foreign.group}`,
            expect: [403, 403, 403, 200, 200],
        },
        {
            title: `GET /${resource}: grupo inexistente`,
            path: (_i, _f, ghost) => `/${resource}?grupo=${ghost}`,
            expect: [403, 403, 403, 403, 404],
        },
    ]),
    {
        title: "GET /movimientos: accountIds propia",
        path: (ids) => `/movimientos?accountIds=${ids.account}`,
        expect: [200, 404, 404, 404, 404],
        check: (body, _a, ids) => {
            for (const item of dataOf(body)) assert.equal(item.accountId, ids.account);
        },
    },
    {
        title: "GET /movimientos: accountIds de otro usuario mezclada con una propia",
        path: (ids, foreign) => `/movimientos?accountIds=${ids.account},${foreign.account}`,
        expect: [404, 404, 404, 404, 404],
    },
    {
        title: "GET /movimientos: accountIds inexistente",
        path: (_i, _f, ghost) => `/movimientos?accountIds=${ghost}`,
        expect: [404, 404, 404, 404, 404],
    },
    {
        title: "GET /movimientos: sin filtro solo lista cuentas propias",
        path: () => "/movimientos?limit=200",
        expect: [200, 200, 200, 200, 200],
        check: (body, actor, ids, foreign) => {
            const mine = [ids.account, ids.spareAccount, ids.card];
            const theirs = [foreign.account, foreign.spareAccount, foreign.card];
            for (const item of dataOf(body)) {
                const allowed = actor === "owner" ? mine : actor === "stranger" ? theirs : [];
                assert.ok(allowed.includes(String(item.accountId)), `${actor}: ${String(item.accountId)}`);
            }
        },
    },
    {
        title: "GET /compras-plazos: cuenta propia",
        path: (ids) => `/compras-plazos?cuenta=${ids.card}`,
        expect: [200, 404, 404, 404, 404],
    },
    {
        title: "GET /compras-plazos: cuenta de otro usuario",
        path: (_i, foreign) => `/compras-plazos?cuenta=${foreign.card}`,
        expect: [404, 404, 404, 200, 404],
    },
    {
        title: "GET /compras-plazos: sin cuenta solo lista las compras de tarjetas propias",
        path: () => "/compras-plazos?limit=100",
        expect: [200, 200, 200, 200, 200],
        check: (body, actor, ids, foreign) => {
            const mine = [ids.card];
            const theirs = [foreign.card];
            for (const item of dataOf(body)) {
                const allowed = actor === "owner" ? mine : actor === "stranger" ? theirs : [];
                assert.ok(allowed.includes(String(item.accountId)), `${actor}: ${String(item.accountId)}`);
            }
        },
    },
    {
        title: "GET /compras-plazos/resumen: solo cuenta lo propio",
        path: () => "/compras-plazos/resumen",
        expect: [200, 200, 200, 200, 200],
        check: (body, actor) => {
            const { activePlans } = body as unknown as { activePlans: number };
            assert.equal(activePlans, actor === "owner" || actor === "stranger" ? 1 : 0, actor);
        },
    },
    {
        title: "GET /compras-plazos: cuenta inexistente",
        path: (_i, _f, ghost) => `/compras-plazos?cuenta=${ghost}`,
        expect: [404, 404, 404, 404, 404],
    },
    {
        title: "GET /gastos: la categoria no amplia el alcance",
        path: (ids) => `/gastos?grupo=${ids.group}&categoria=${ids.category}`,
        expect: [200, 200, 200, 403, 200],
        check: ownHouseholdOnly,
    },
    {
        title: "GET /gastos: categoria inexistente",
        path: (ids, _f, ghost) => `/gastos?grupo=${ids.group}&categoria=${ghost}`,
        expect: [200, 200, 200, 403, 200],
        check: (body) => {
            assert.equal(body.total, 0);
        },
    },
    {
        title: "GET /presupuestos: categoria inexistente",
        path: (ids, _f, ghost) => `/presupuestos?grupo=${ids.group}&categoria=${ghost}`,
        expect: [200, 200, 200, 403, 200],
        check: (body) => {
            assert.equal(body.total, 0);
        },
    },
    {
        title: "GET /liquidaciones: deudor de otro hogar",
        path: (ids, foreign) => `/liquidaciones?grupo=${ids.group}&fromUserId=${foreign.owner}`,
        expect: [200, 200, 200, 403, 200],
        check: (body) => {
            assert.equal(body.total, 0);
        },
    },
    {
        title: "GET /liquidaciones: acreedor inexistente",
        path: (ids, _f, ghost) => `/liquidaciones?grupo=${ids.group}&toUserId=${ghost}`,
        expect: [200, 200, 200, 403, 200],
        check: (body) => {
            assert.equal(body.total, 0);
        },
    },
    {
        title: "GET /liquidacionpagos: deudor del hogar",
        path: (ids) => `/liquidacionpagos?grupo=${ids.group}&fromUserId=${ids.member}`,
        expect: [200, 200, 200, 403, 200],
        check: (body, _a, ids) => {
            assert.deepEqual(
                dataOf(body).map((item) => item.id),
                [ids.settlement],
            );
        },
    },
    {
        title: "GET /participaciongastos: gasto propio",
        path: (ids) => `/participaciongastos?expenseId=${ids.expense}`,
        expect: [200, 200, 200, 403, 200],
    },
    {
        title: "GET /participaciongastos: gasto ajeno",
        path: (_i, foreign) => `/participaciongastos?expenseId=${foreign.expense}`,
        expect: [403, 403, 403, 200, 200],
    },
    {
        title: "GET /participaciongastos: gasto inexistente",
        path: (_i, _f, ghost) => `/participaciongastos?expenseId=${ghost}`,
        expect: [403, 403, 403, 403, 404],
    },
    {
        title: "GET /eventos: agregadoId de un gasto del hogar",
        path: (ids) => `/eventos?agregadoId=${ids.expense}`,
        expect: [200, 200, 200, 200, 200],
        check: (body, actor) => {
            assert.equal((body.total as number) > 0, actor !== "stranger", actor);
        },
    },
    {
        title: "GET /eventos: agregadoId inexistente",
        path: (_i, _f, ghost) => `/eventos?agregadoId=${ghost}`,
        expect: [200, 200, 200, 200, 200],
        check: (body) => {
            assert.equal(body.total, 0);
        },
    },
    {
        title: "GET /eventos: el administrador nunca recibe eventos personales de otros usuarios",
        path: () => "/eventos?limit=100",
        expect: [200, 200, 200, 200, 200],
        check: (body, actor) => {
            const personal = ["account", "movement", "installment_purchase"];
            const items = body.data as { aggregate: string }[];
            if (actor === "admin") assert.ok(items.every((item) => !personal.includes(item.aggregate)));
        },
    },
    {
        title: "GET /eventos: agregado=account del administrador es 200 vacio",
        path: () => "/eventos?agregado=account",
        expect: [200, 200, 200, 200, 200],
        check: (body, actor) => {
            if (actor === "admin") assert.equal(body.total, 0);
        },
    },
    {
        title: "GET /audit-logs: entidad=account del administrador es 200 vacio",
        path: () => "/audit-logs?entidad=account",
        expect: [403, 403, 403, 403, 200],
        check: (body, actor) => {
            if (actor === "admin") assert.equal(body.total, 0);
        },
    },
    {
        title: "GET /audit-logs: entidadId",
        path: (ids) => `/audit-logs?entidadId=${ids.group}`,
        expect: [403, 403, 403, 403, 200],
    },
    {
        title: "GET /audit-logs: actor",
        path: (ids) => `/audit-logs?actor=${ids.owner}`,
        expect: [403, 403, 403, 403, 200],
    },
    {
        title: "GET /reportes/mensual: grupo ajeno",
        path: (_i, foreign) => `/reportes/mensual?grupo=${foreign.group}&mes=2026-11`,
        expect: [403, 403, 403, 200, 200],
    },
    {
        title: "GET /reportes/mensual: grupo inexistente",
        path: (_i, _f, ghost) => `/reportes/mensual?grupo=${ghost}&mes=2026-11`,
        expect: [403, 403, 403, 403, 404],
    },
    ...["balance", "distribucion-gastos", "gasto-vs-presupuesto", "analitica"].flatMap((report): QueryCase[] => [
        {
            title: `GET /reportes/${report}: grupo ajeno`,
            path: (_i, foreign) => `/reportes/${report}?grupo=${foreign.group}&mes=2026-11`,
            expect: [403, 403, 403, 200, 200],
        },
        {
            title: `GET /reportes/${report}: grupo inexistente`,
            path: (_i, _f, ghost) => `/reportes/${report}?grupo=${ghost}&mes=2026-11`,
            expect: [403, 403, 403, 403, 404],
        },
    ]),
];

export async function assertQueryIds(harness: BolaHarness): Promise<void> {
    const world = await seedWorld(harness);
    const problems: string[] = [];
    for (const entry of QUERY_CASES) {
        for (const [index, actor] of AUTHENTICATED.entries()) {
            const path = entry.path(world.ids, world.foreign, randomUUID());
            const seen = await send(world, "GET", path, world.tokens[actor]);
            if (seen.status !== entry.expect[index]) {
                problems.push(
                    `${entry.title} ${actor}: esperaba ${String(entry.expect[index])} y fue ${String(seen.status)} ${seen.text.slice(0, 200)}`,
                );
                continue;
            }
            try {
                if (seen.status === 200 && entry.check) entry.check(seen.json as Json, actor, world.ids, world.foreign);
            } catch (error) {
                problems.push(`${entry.title} ${actor}: ${(error as Error).message}`);
            }
        }
    }
    assert.deepEqual(problems, []);
}

export async function assertListings(harness: BolaHarness): Promise<void> {
    const world = await seedWorld(harness);
    const idsOf = async (path: string, actor: Authenticated): Promise<string[]> => {
        const seen = await send(world, "GET", path, world.tokens[actor]);
        assert.equal(seen.status, 200, `${path} ${actor}`);
        return dataOf(seen.json as Json).map((item) => String(item.id));
    };
    const { ids, foreign } = world;
    assert.deepEqual((await idsOf("/grupohogares?limit=100", "owner")).sort(), [ids.group, ids.emptyGroup].sort());
    assert.deepEqual(await idsOf("/grupohogares?limit=100", "reader"), [ids.group]);
    assert.deepEqual(
        (await idsOf("/grupohogares?limit=100", "stranger")).sort(),
        [foreign.group, foreign.emptyGroup].sort(),
    );
    const adminGroups = await idsOf("/grupohogares?limit=100&order=desc", "admin");
    for (const id of [ids.group, ids.emptyGroup, foreign.group, foreign.emptyGroup])
        assert.ok(adminGroups.includes(id));

    const cutoffIds = async (actor: Authenticated): Promise<string[]> => {
        const seen = await send(world, "GET", "/cuentas/cortes", world.tokens[actor]);
        assert.equal(seen.status, 200, `/cuentas/cortes ${actor}`);
        return (seen.json as Json[]).map((row) => String(row.accountId));
    };
    assert.deepEqual(await cutoffIds("owner"), [ids.card]);
    assert.deepEqual(await cutoffIds("stranger"), [foreign.card]);
    for (const actor of ["member", "reader", "admin"] as const) assert.deepEqual(await cutoffIds(actor), [], actor);

    const cutoffDays = async (actor: Authenticated): Promise<(number | null)[]> => {
        const seen = await send(world, "GET", "/cuentas/cortes", world.tokens[actor]);
        return (seen.json as Json[]).map((row) => row.paymentDueDays as number | null);
    };
    assert.deepEqual(await cutoffDays("owner"), [20]);
    assert.deepEqual(await cutoffDays("stranger"), [20]);
    for (const actor of ["member", "reader", "admin", "stranger"] as const) {
        const seen = await send(world, "GET", `/cuentas/${ids.card}/resumen`, world.tokens[actor]);
        assert.equal(seen.status, 404, `resumen ${actor}`);
        assert.ok(!JSON.stringify(seen.json).includes("paymentDueDays"), actor);
        const put = await send(world, "PUT", `/accounts/${ids.card}`, world.tokens[actor], {
            name: "Tarjeta",
            paymentDueDays: 1,
        });
        assert.equal(put.status, 404, `PUT ${actor}`);
    }
    const ownerSummary = await send(world, "GET", `/cuentas/${ids.card}/resumen`, world.tokens.owner);
    assert.equal((ownerSummary.json as Json).paymentDueDays, 20);

    const monthlyOf = async (actor: Authenticated): Promise<Json> => {
        const seen = await send(world, "GET", "/reportes/mensual", world.tokens[actor]);
        assert.equal(seen.status, 200, `/reportes/mensual ${actor}`);
        return (seen.json as Json).data as Json;
    };
    const own = await monthlyOf("owner");
    assert.deepEqual(
        (own.byAccount as Json[]).map((row) => row.accountId),
        [ids.account, ids.card],
    );
    assert.deepEqual(
        (own.cards as Json[]).map((row) => row.accountId),
        [ids.card],
    );
    assert.equal(own.totalIncomeInCents, 10_000);
    assert.equal(own.totalExpensesInCents, 1_000);
    assert.equal((own.cards as Json[])[0].installmentDebtInCents, 12_000);
    const foreignReport = await monthlyOf("stranger");
    assert.deepEqual(
        (foreignReport.cards as Json[]).map((row) => row.accountId),
        [foreign.card],
    );
    assert.deepEqual(
        (foreignReport.byAccount as Json[]).map((row) => row.accountId),
        [foreign.account, foreign.card],
    );
    for (const actor of ["member", "reader", "admin"] as const) {
        const empty = await monthlyOf(actor);
        assert.equal(empty.totalIncomeInCents, 0, actor);
        assert.equal(empty.totalExpensesInCents, 0, actor);
        assert.deepEqual([empty.byAccount, empty.cards, empty.byPerson], [[], [], []], actor);
    }

    const inbox = async (actor: Authenticated) => {
        const seen = await send(world, "GET", "/notificaciones", world.tokens[actor]);
        const count = await send(world, "GET", "/notificaciones/unread-count", world.tokens[actor]);
        return { ids: dataOf(seen.json as Json).map((item) => String(item.id)), count: JSON.stringify(count.json) };
    };
    assert.deepEqual((await inbox("owner")).ids, [ids.notification]);
    // La liquidacion y el aviso de la deuda del hogar que el propietario le registro.
    assert.equal((await inbox("member")).ids.length, 2);
    assert.ok(!(await inbox("member")).ids.includes(ids.notification));
    assert.deepEqual((await inbox("reader")).ids, []);
    assert.deepEqual((await inbox("stranger")).ids, [foreign.notification]);
    assert.deepEqual((await inbox("admin")).ids, []);
    assert.match((await inbox("member")).count, /2/);
    for (const actor of ["owner", "stranger"] as const) assert.match((await inbox(actor)).count, /1/);
    for (const actor of ["reader", "admin"] as const) assert.match((await inbox(actor)).count, /0/);

    for (const actor of ["member", "reader", "stranger", "admin"] as const) {
        assert.equal(
            (await send(world, "GET", `/notificaciones/${ids.notification}`, world.tokens[actor])).status,
            404,
        );
        assert.equal(
            (await send(world, "PATCH", `/notificaciones/${ids.notification}/leida`, world.tokens[actor], {})).status,
            404,
        );
    }
    const readAtOf = async () => {
        const seen = await send(world, "GET", `/notificaciones/${ids.notification}`, world.tokens.owner);
        return (seen.json as Json).readAt;
    };
    assert.equal(await readAtOf(), null);
    assert.equal((await send(world, "PATCH", "/notificaciones/leidas", world.tokens.stranger, {})).status, 200);
    assert.equal(await readAtOf(), null);
    assert.equal(
        (await send(world, "PATCH", `/notificaciones/${ids.notification}/leida`, world.tokens.owner, {})).status,
        200,
    );
    assert.notEqual(await readAtOf(), null);

    const eventGroups = async (actor: Authenticated) => {
        const seen = await send(world, "GET", "/eventos?limit=100", world.tokens[actor]);
        assert.equal(seen.status, 200);
        return new Set(dataOf(seen.json as Json).map((event) => event.groupId));
    };
    for (const actor of MEMBERS_OF_A) {
        const groups = await eventGroups(actor);
        assert.ok(!groups.has(foreign.group) && !groups.has(foreign.emptyGroup), actor);
        assert.ok(groups.has(ids.group), actor);
    }
    const strangerGroups = await eventGroups("stranger");
    assert.ok(!strangerGroups.has(ids.group) && !strangerGroups.has(ids.emptyGroup));
    assert.ok(strangerGroups.has(foreign.group));
    const adminGroupsSeen = await eventGroups("admin");
    assert.ok(adminGroupsSeen.has(ids.group) && adminGroupsSeen.has(foreign.group));

    for (const path of ["/usuarios", "/audit-logs"]) {
        for (const actor of ["owner", "member", "reader", "stranger"] as const) {
            assert.equal((await send(world, "GET", path, world.tokens[actor])).status, 403, `${path} ${actor}`);
        }
        assert.equal((await send(world, "GET", path, world.tokens.admin)).status, 200);
    }
}

// El administrador global conserva el acceso a todos los hogares y el poder de administrar uno no se traslada a otro.
export async function assertAdminAsymmetry(harness: BolaHarness): Promise<void> {
    const world = await seedWorld(harness);
    for (const path of [
        `/grupohogares/${world.ids.group}`,
        `/grupohogares/${world.foreign.group}`,
        `/gastos/${world.foreign.expense}`,
    ]) {
        assert.equal((await send(world, "GET", path, world.tokens.admin)).status, 200, path);
    }
    for (const path of [
        `/grupohogares/${randomUUID()}`,
        `/gastos/${randomUUID()}`,
        `/liquidaciones/${randomUUID()}`,
        `/prestamos/${randomUUID()}`,
        `/prestamos/${randomUUID()}/abonos`,
        `/inversiones/${randomUUID()}`,
        `/inversiones/${randomUUID()}/aportes`,
        `/inversiones/${randomUUID()}/rendimientos`,
        `/listas-compras/${randomUUID()}`,
        `/listas-compras/${randomUUID()}/items`,
        `/usuarios/${randomUUID()}`,
    ]) {
        assert.equal((await send(world, "GET", path, world.tokens.admin)).status, 404, path);
        assert.equal((await send(world, "GET", path, world.tokens.owner)).status, 403, path);
    }
    for (const path of [
        `/grupohogares/${world.foreign.group}`,
        `/usuarios/${world.foreign.owner}`,
        "/audit-logs",
        "/usuarios",
    ]) {
        assert.equal((await send(world, "GET", path, world.tokens.owner)).status, 403, path);
    }
    assert.equal(
        (await send(world, "PATCH", `/grupohogares/${world.foreign.group}`, world.tokens.owner, { name: "x" })).status,
        403,
    );
    assert.equal((await send(world, "DELETE", `/gastos/${world.foreign.expense}`, world.tokens.owner)).status, 403);
    assert.equal((await send(world, "POST", "/categoriagastos", world.tokens.owner, { name: "Colada" })).status, 403);
}

// Un metodo no declarado depende solo del permiso del rol de sistema sobre la ruta (no de pertenecer al hogar ni de que
// el id exista): solo las rutas de administracion cambian la respuesta entre 403 y 405.
function unsupportedStatus(row: BolaRow, actor: Actor): number {
    if (actor === "anonymous") return 401;
    const adminRoute = row.family === "user-self" || row.family === "user-admin";
    return adminRoute && actor !== "admin" ? 403 : 405;
}

export async function assertUnsupportedMethods(harness: BolaHarness): Promise<void> {
    const world = await seedWorld(harness);
    const problems: string[] = [];
    const seenTemplates = new Set<string>();
    for (const row of BOLA_ROWS.filter((entry) => entry.carriers.includes("path"))) {
        const template = row.operation.split(" ")[1];
        if (seenTemplates.has(template)) continue;
        seenTemplates.add(template);
        const request = row.request(world.ids);
        const ghostRequest = row.request(substitute(world.ids, row.primary ?? "group", randomUUID()));
        for (const actor of ACTORS) {
            for (const method of ["PUT", "POST"]) {
                if (BOLA_ROWS.some((entry) => entry.operation === `${method} ${template}`)) continue;
                const seen = await send(world, method, request.path.split("?")[0], world.tokens[actor], {
                    accion: "tamper",
                });
                const other = await send(world, method, ghostRequest.path.split("?")[0], world.tokens[actor], {
                    accion: "tamper",
                });
                const want = unsupportedStatus(row, actor);
                if (seen.status !== want)
                    problems.push(`${method} ${template} ${actor}: ${String(seen.status)} en vez de ${String(want)}`);
                for (const diff of sameResponse(seen, other))
                    problems.push(`${method} ${template} ${actor} id inexistente: ${diff}`);
                if (want === 405 && !seen.allow) problems.push(`${method} ${template} ${actor}: sin Allow`);
                if (want !== 405 && seen.allow) problems.push(`${method} ${template} ${actor}: Allow revela la ruta`);
            }
        }
    }
    assert.deepEqual(problems, []);
}

export async function assertMemberOracle(harness: BolaHarness): Promise<void> {
    const world = await seedWorld(harness);
    const add = (actor: Actor, userId: string) =>
        send(world, "POST", `/grupohogares/${world.ids.group}/miembros`, world.tokens[actor], {
            userId,
            role: "MEMBER",
        });
    const ghost = randomUUID();
    for (const actor of ["member", "reader", "stranger"] as const) {
        const existing = await add(actor, world.ids.loner);
        const missing = await add(actor, ghost);
        assert.equal(existing.status, 403, actor);
        assert.deepEqual(sameResponse(existing, missing), [], actor);
    }
    const loner = await world.harness.repos.userRepository.findById(world.ids.loner);
    assert.ok(loner);
    const addByEmail = (actor: Actor, email: string) =>
        send(world, "POST", `/grupohogares/${world.ids.group}/miembros`, world.tokens[actor], { email });
    for (const actor of ["member", "reader", "stranger"] as const) {
        const existing = await addByEmail(actor, loner.email.toString());
        const missing = await addByEmail(actor, `${ghost}@example.test`);
        assert.equal(existing.status, 403, actor);
        assert.deepEqual(sameResponse(existing, missing), [], actor);
    }
    assert.equal((await addByEmail("owner", `${ghost}@example.test`)).status, 422);
    assert.equal((await addByEmail("owner", loner.email.toString())).status, 422);
    assert.equal((await add("owner", ghost)).status, 422);
    assert.equal((await add("owner", world.ids.loner)).status, 201);
    assert.equal((await add("owner", world.ids.loner)).status, 409);
}

export async function assertFingerprintDetectsChange(harness: BolaHarness): Promise<void> {
    const world = await seedWorld(harness);
    const before = await fingerprint(world);
    assert.equal(before, await fingerprint(world));
    await call(harness, "PATCH", `/api/v1/gastos/${world.ids.expense}`, world.tokens.owner, { description: "Otra" });
    assert.notEqual(before, await fingerprint(world));
}

// Filas eliminadas: quien pertenece al hogar recibe 404 y el ajeno el mismo 403 que ante un id inexistente.
export async function assertDeletedRows(harness: BolaHarness): Promise<void> {
    const world = await seedWorld(harness);
    const { ids } = world;
    const paths = [
        `/gastos/${ids.expense}`,
        `/participaciongastos/${ids.participation}`,
        `/liquidaciones/${ids.settlement}`,
    ];
    assert.equal((await send(world, "DELETE", `/liquidaciones/${ids.settlement}`, world.tokens.owner)).status, 204);
    assert.equal(
        (await send(world, "DELETE", `/participaciongastos/${ids.participation}`, world.tokens.owner)).status,
        204,
    );
    assert.equal((await send(world, "DELETE", `/gastos/${ids.expense}`, world.tokens.owner)).status, 204);
    for (const path of paths) {
        const ghost = await send(world, "GET", path.replace(/[0-9a-f-]{36}$/, randomUUID()), world.tokens.stranger);
        const deleted = await send(world, "GET", path, world.tokens.stranger);
        assert.deepEqual(sameResponse(deleted, ghost), [], path);
        assert.equal(deleted.status, 403, path);
        for (const actor of ["owner", "member", "reader", "admin"] as const) {
            assert.equal((await send(world, "GET", path, world.tokens[actor])).status, 404, `${path} ${actor}`);
        }
    }
}
