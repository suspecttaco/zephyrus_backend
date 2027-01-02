import type { CategoryScope } from "../../src/domain/category-list.js";
import { randomBytes, randomUUID } from "node:crypto";
import { todayIn } from "../../src/application/business-date.js";
import { addDays, civilToIso } from "../../src/domain/civil-date.js";
import { DEFAULT_TIME_ZONE } from "../../src/domain/time-zone-catalog.js";
import { MovementType } from "../../src/domain/enums.js";
import { Money } from "../../src/domain/value-objects/money.js";
import { call } from "./bola-world.js";
import { nextReleaseNoteDate } from "./release-note-support.js";
import type { Actor, HouseholdIds, IdField, World } from "./bola-world.js";

export type Family = "household" | "personal" | "user-self" | "user-admin" | "catalog" | "public" | "self";
export type Carrier = "path" | "query" | "body";

export interface BolaRow {
    operation: string;
    family: Family;
    carriers: readonly Carrier[];
    request: (ids: HouseholdIds) => { path: string; body?: unknown };
    prepare?: (world: World) => Promise<void>;
    expect: Readonly<Record<Actor, number>>;
    write: boolean;
    // Operaciones que no tocan ningun hogar (altas publicas): un solo mundo compartido basta.
    sharedWorld?: boolean;
    // Estado que recibe el administrador del sistema cuando el id principal no existe, fuera de los hogares.
    adminGhost?: number;
    // Estado de un id ajeno o inexistente en una fila personal cuya alta no responde 404 (cuenta citada en el cuerpo).
    personalGhost?: number;
    primary?: IdField;
    // Estado que recibe un miembro de algun hogar (incluido el ajeno) ante un id inexistente, mal formado o de un hogar
    // que no es el suyo: las deudas del hogar no distinguen estos casos de una deuda oculta (404 en vez de 403).
    hiddenGhost?: number;
}

const by = (
    owner: number,
    member: number,
    reader: number,
    stranger: number,
    admin: number,
    anonymous: number,
): Record<Actor, number> => ({ owner, member, reader, stranger, admin, anonymous });

const EVERYONE_OK = by(200, 200, 200, 200, 200, 200);
const AUTHENTICATED_OK = by(200, 200, 200, 200, 200, 401);
const HOUSEHOLD_READ = by(200, 200, 200, 403, 403, 401);
const MANAGER_ONLY_200 = by(200, 403, 403, 403, 403, 401);
const MANAGER_ONLY_201 = by(201, 403, 403, 403, 403, 401);
const MANAGER_ONLY_204 = by(204, 403, 403, 403, 403, 401);
const DEBTOR_WRITES_201 = by(201, 201, 403, 403, 403, 401);
const OWN_OR_MANAGER_200 = by(200, 200, 403, 403, 403, 401);
const OWN_OR_MANAGER_204 = by(204, 204, 403, 403, 403, 401);
const ONLY_ADMIN_200 = by(403, 403, 403, 403, 200, 401);
const ONLY_ADMIN_201 = by(403, 403, 403, 403, 201, 401);
const ONLY_ADMIN_204 = by(403, 403, 403, 403, 204, 401);
const OWNER_OF_NOTIFICATION = by(200, 404, 404, 404, 404, 401);

const PASSWORD = "Clave-Centinela-1234";
const unique = (): string => randomUUID().slice(0, 8);

const group = (ids: HouseholdIds): string => `/grupohogares/${ids.group}`;
const withGroup = (path: string) => (ids: HouseholdIds) => ({ path: `${path}?grupo=${ids.group}` });
const report = (path: string) => (ids: HouseholdIds) => ({ path: `${path}?grupo=${ids.group}&mes=2026-11` });
const read = (path: (ids: HouseholdIds) => string) => (ids: HouseholdIds) => ({ path: path(ids) });
const patch = (path: (ids: HouseholdIds) => string, body: unknown) => (ids: HouseholdIds) => ({
    path: path(ids),
    body,
});

const OWN_ONLY = (owner: number): Record<Actor, number> => by(owner, 404, 404, 404, 404, 401);
const EVERYONE_CREATES = by(201, 201, 201, 201, 201, 401);
const INSTANT = "2026-11-05T10:00:00.000Z";

const installmentBody = (ids: HouseholdIds) => ({
    accountId: ids.card,
    description: "Televisor",
    totalAmountInCents: 6_000,
    totalInstallments: 6,
    monthlyPaymentInCents: 1_000,
});

// La tarjeta sembrada no tiene deuda cargada (su reserva MSI no es pagable): un pago necesita saldo que abonar.
async function giveCardDebt(world: World): Promise<void> {
    const { accountRepository } = world.harness.repos;
    const card = await accountRepository.findById(world.ids.card);
    if (!card || card.currentBalance.amountInCents > 0) return;
    card.applyMovement(MovementType.EXPENSE, Money.fromCents(5_000));
    await accountRepository.save(card);
}

// El cargo sembrado a mano no corresponde a ninguna mensualidad: con él el cambio de asiento sería un conflicto.
async function dropSeededCharge(world: World): Promise<void> {
    const { movementRepository } = world.harness.repos;
    for (const movement of await movementRepository.findByInstallmentPurchase(world.ids.purchase)) {
        await movementRepository.delete(movement.id);
    }
}

function personalFinanceRows(): BolaRow[] {
    const movements = (ids: HouseholdIds): string => `/cuentas/${ids.account}/movimientos`;
    return [
        {
            operation: "GET /cuentas",
            family: "personal",
            carriers: [],
            request: () => ({ path: "/cuentas" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        ...["balance", "distribucion-gastos"].map((report): BolaRow => ({
            operation: `GET /reportes/personal/${report}`,
            family: "personal",
            carriers: [],
            request: () => ({ path: `/reportes/personal/${report}` }),
            expect: AUTHENTICATED_OK,
            write: false,
        })),
        {
            operation: "POST /cuentas",
            family: "personal",
            carriers: [],
            request: () => ({ path: "/cuentas", body: { name: "Nueva", type: "CASH" } }),
            expect: EVERYONE_CREATES,
            write: true,
        },
        {
            operation: "GET /cuentas/{id}",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `/cuentas/${ids.account}`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "account",
        },
        {
            operation: "PUT /cuentas/{id}",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `/cuentas/${ids.account}`, body: { name: "Renombrada" } }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "account",
        },
        {
            operation: "DELETE /cuentas/{id}",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `/cuentas/${ids.spareAccount}`),
            expect: OWN_ONLY(204),
            write: true,
            primary: "spareAccount",
        },
        {
            operation: "GET /cuentas/{accountId}/movimientos",
            family: "personal",
            carriers: ["path"],
            request: read(
                (ids) => `${movements(ids)}?page=1&limit=1&sortBy=amountInCents&order=asc&q=a&includeTotals=true`,
            ),
            expect: OWN_ONLY(200),
            write: false,
            primary: "account",
        },
        {
            operation: "GET /movimientos",
            family: "personal",
            carriers: ["query"],
            request: read(
                (ids) =>
                    `/movimientos?accountIds=${ids.account}&limit=1&sortBy=amountInCents&order=asc&q=a&includeTotals=true`,
            ),
            expect: OWN_ONLY(200),
            write: false,
            primary: "account",
        },
        {
            operation: "POST /cuentas/{accountId}/movimientos",
            family: "personal",
            carriers: ["path", "body"],
            request: (ids) => ({
                path: movements(ids),
                body: {
                    type: "TRANSFER",
                    amountInCents: 100,
                    description: "Traspaso",
                    destinationAccountId: ids.spareAccount,
                },
            }),
            expect: OWN_ONLY(201),
            write: true,
            primary: "account",
        },
        {
            operation: "GET /cuentas/{accountId}/movimientos/{movementId}",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `${movements(ids)}/${ids.movement}`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "movement",
        },
        {
            operation: "PUT /cuentas/{accountId}/movimientos/{movementId}",
            family: "personal",
            carriers: ["path", "body"],
            request: (ids) => ({
                path: `${movements(ids)}/${ids.movement}`,
                body: {
                    type: "INCOME",
                    amountInCents: 12_000,
                    accountId: ids.spareAccount,
                    description: "Nomina",
                    date: INSTANT,
                },
            }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "movement",
        },
        {
            operation: "DELETE /cuentas/{accountId}/movimientos/{movementId}",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `${movements(ids)}/${ids.movement}`),
            expect: OWN_ONLY(204),
            write: true,
            primary: "movement",
        },
        {
            // La cuenta ajena o la propia vista por otro actor responde 422, no 404: el alta no revela cuentas.
            operation: "POST /compras-plazos",
            family: "personal",
            carriers: ["body"],
            request: (ids) => ({ path: "/compras-plazos", body: installmentBody(ids) }),
            expect: by(201, 422, 422, 422, 422, 401),
            write: true,
            primary: "card",
            personalGhost: 422,
        },
        {
            operation: "POST /compras-plazos/simular",
            family: "personal",
            carriers: ["body"],
            request: (ids) => ({ path: "/compras-plazos/simular", body: installmentBody(ids) }),
            expect: by(200, 422, 422, 422, 422, 401),
            write: false,
            primary: "card",
            personalGhost: 422,
        },
        {
            operation: "GET /compras-plazos",
            family: "personal",
            carriers: [],
            request: read((ids) => `/compras-plazos?cuenta=${ids.card}`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "card",
        },
        {
            operation: "GET /compras-plazos/resumen",
            family: "personal",
            carriers: [],
            request: read(() => "/compras-plazos/resumen"),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "GET /cuentas/cortes",
            family: "personal",
            carriers: [],
            request: () => ({ path: "/cuentas/cortes" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "GET /tablero",
            family: "personal",
            carriers: [],
            request: () => ({ path: "/tablero" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "GET /cuentas/{id}/resumen",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `/cuentas/${ids.card}/resumen`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "card",
        },
        {
            operation: "GET /cuentas/{id}/ciclos",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `/cuentas/${ids.card}/ciclos?page=1&limit=1`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "card",
        },
        {
            operation: "POST /cuentas/{id}/pagos",
            family: "personal",
            carriers: ["path", "body"],
            request: (ids) => ({
                path: `/cuentas/${ids.card}/pagos`,
                body: { sourceAccountId: ids.account, amountInCents: 500 },
            }),
            prepare: giveCardDebt,
            expect: OWN_ONLY(201),
            write: true,
            primary: "card",
        },
        {
            operation: "GET /cuentas/{id}/pagos",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `/cuentas/${ids.card}/pagos?page=1&limit=1&sortBy=amountInCents&order=asc`),
            prepare: giveCardDebt,
            expect: OWN_ONLY(200),
            write: false,
            primary: "card",
        },
        {
            operation: "GET /compras-plazos/{id}",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `/compras-plazos/${ids.purchase}`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "purchase",
        },
        {
            operation: "PATCH /compras-plazos/{id}",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `/compras-plazos/${ids.purchase}`, body: { description: "Otra" } }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "purchase",
        },
        {
            operation: "POST /compras-plazos/{id}/simular",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `/compras-plazos/${ids.purchase}/simular`, body: { description: "Otra" } }),
            expect: OWN_ONLY(200),
            write: false,
            primary: "purchase",
        },
        {
            operation: "PUT /compras-plazos/{id}/fecha-asiento",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({
                path: `/compras-plazos/${ids.purchase}/fecha-asiento`,
                body: { postedDate: civilToIso(addDays(todayIn(new Date(), DEFAULT_TIME_ZONE), 5)) },
            }),
            prepare: dropSeededCharge,
            expect: OWN_ONLY(200),
            write: true,
            primary: "purchase",
        },
        {
            operation: "POST /compras-plazos/{id}/fecha-asiento/simular",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({
                path: `/compras-plazos/${ids.purchase}/fecha-asiento/simular`,
                body: { postedDate: null },
            }),
            expect: OWN_ONLY(200),
            write: false,
            primary: "purchase",
        },
        {
            operation: "POST /compras-plazos/{id}/adelantar",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `/compras-plazos/${ids.purchase}/adelantar`, body: { count: 2 } }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "purchase",
        },
        {
            operation: "POST /compras-plazos/{id}/cancelar",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `/compras-plazos/${ids.purchase}/cancelar`, body: {} }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "purchase",
        },
    ];
}

function recurringPaymentRows(): BolaRow[] {
    const one = (ids: HouseholdIds): string => `/pagos-recurrentes/${ids.recurringPayment}`;
    const body = (ids: HouseholdIds) => ({
        name: "Internet",
        amountInCents: 1,
        frequency: "MONTHLY",
        payDay: 12,
        startDate: "2026-01-01",
        accountId: ids.account,
    });
    return [
        {
            operation: "GET /pagos-recurrentes",
            family: "personal",
            carriers: ["query"],
            request: read((ids) => `/pagos-recurrentes?accountId=${ids.account}&sortBy=amountInCents&order=desc`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "account",
        },
        {
            operation: "POST /pagos-recurrentes",
            family: "personal",
            carriers: ["body"],
            request: (ids) => ({ path: "/pagos-recurrentes", body: body(ids) }),
            expect: OWN_ONLY(201),
            write: true,
            personalGhost: 404,
            primary: "account",
        },
        {
            operation: "GET /pagos-recurrentes/ocurrencias",
            family: "personal",
            carriers: ["query"],
            request: read(
                (ids) =>
                    `/pagos-recurrentes/ocurrencias?from=2026-01-01&to=2026-06-01&paymentId=${ids.recurringPayment}`,
            ),
            expect: OWN_ONLY(200),
            write: false,
            primary: "recurringPayment",
        },
        {
            operation: "GET /pagos-recurrentes/{id}",
            family: "personal",
            carriers: ["path"],
            request: read(one),
            expect: OWN_ONLY(200),
            write: false,
            primary: "recurringPayment",
        },
        {
            operation: "PUT /pagos-recurrentes/{id}",
            family: "personal",
            carriers: ["path", "body"],
            request: (ids) => ({ path: one(ids), body: { ...body(ids), name: "Fibra" } }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "recurringPayment",
        },
        {
            operation: "DELETE /pagos-recurrentes/{id}",
            family: "personal",
            carriers: ["path"],
            request: read(one),
            expect: OWN_ONLY(204),
            write: true,
            primary: "recurringPayment",
        },
        {
            operation: "POST /pagos-recurrentes/{id}/confirmaciones",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `${one(ids)}/confirmaciones`, body: { occurrenceDate: "2026-01-12" } }),
            expect: OWN_ONLY(201),
            write: true,
            primary: "recurringPayment",
        },
    ];
}

function userPreferencesRows(): BolaRow[] {
    const one = (ids: HouseholdIds): string => `/usuarios/${ids.owner}/preferencias`;
    return [
        {
            operation: "GET /usuarios/{id}/preferencias",
            family: "personal",
            carriers: ["path"],
            request: read(one),
            expect: OWN_ONLY(200),
            write: false,
            primary: "owner",
        },
        {
            operation: "PATCH /usuarios/{id}/preferencias",
            family: "personal",
            carriers: ["path"],
            request: patch(one, { currency: "USD", theme: "DARK", locale: "en-US" }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "owner",
        },
        {
            operation: "GET /monedas",
            family: "catalog",
            carriers: [],
            request: () => ({ path: "/monedas" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "GET /locales",
            family: "catalog",
            carriers: [],
            request: () => ({ path: "/locales" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "GET /zonas-horarias",
            family: "catalog",
            carriers: [],
            request: () => ({ path: "/zonas-horarias" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
    ];
}

function personalDebtRows(): BolaRow[] {
    const one = (ids: HouseholdIds): string => `/deudas-personales/${ids.debt}`;
    return [
        {
            operation: "GET /contactos/{id}/por-cobrar",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `/contactos/${ids.debtContact}/por-cobrar`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "debtContact",
        },
        {
            operation: "POST /contactos/{id}/cobros",
            family: "personal",
            carriers: ["path", "body"],
            request: (ids) => ({
                path: `/contactos/${ids.debtContact}/cobros`,
                body: {
                    accountId: ids.account,
                    creditorAccountId: ids.account,
                    amountInCents: 10,
                    snapshot: ids.receivableSnapshot,
                },
            }),
            expect: OWN_ONLY(201),
            write: true,
            primary: "debtContact",
        },
        {
            operation: "GET /deudas-personales",
            family: "personal",
            carriers: ["query"],
            request: read(
                (ids) => `/deudas-personales?estado=ACTIVE&contactId=${ids.contact}&sortBy=amountInCents&order=asc`,
            ),
            expect: OWN_ONLY(200),
            write: false,
            primary: "contact",
        },
        {
            operation: "POST /deudas-personales",
            family: "personal",
            carriers: ["body"],
            request: (ids) => ({
                path: "/deudas-personales",
                body: {
                    contactId: ids.contact,
                    concept: "Prestamo",
                    amountInCents: 100,
                    source: { type: "CASH_LOAN", accountId: ids.account },
                },
            }),
            expect: OWN_ONLY(201),
            write: true,
            personalGhost: 404,
            primary: "contact",
        },
        {
            operation: "GET /deudas-personales/resumen",
            family: "personal",
            carriers: [],
            request: read(() => "/deudas-personales/resumen"),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "GET /deudas-personales/{id}",
            family: "personal",
            carriers: ["path"],
            request: read(one),
            expect: OWN_ONLY(200),
            write: false,
            primary: "debt",
        },
        {
            operation: "GET /deudas-personales/{id}/cobros",
            family: "personal",
            carriers: ["path"],
            request: read((ids) => `${one(ids)}/cobros`),
            expect: OWN_ONLY(200),
            write: false,
            primary: "debt",
        },
        {
            operation: "POST /deudas-personales/{id}/cobros",
            family: "personal",
            carriers: ["path", "body"],
            request: (ids) => ({ path: `${one(ids)}/cobros`, body: { amountInCents: 10 } }),
            expect: OWN_ONLY(201),
            write: true,
            primary: "debt",
        },
        {
            operation: "PATCH /deudas-personales/{id}/vencimiento",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `${one(ids)}/vencimiento`, body: { dueDate: null } }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "debt",
        },
        {
            operation: "POST /deudas-personales/{id}/anular",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `${one(ids)}/anular`, body: {} }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "debt",
        },
    ];
}

function contactRows(): BolaRow[] {
    const one = (ids: HouseholdIds): string => `/contactos/${ids.contact}`;
    return [
        {
            operation: "GET /contactos",
            family: "personal",
            carriers: [],
            request: read(() => "/contactos?buscar=lu&sortBy=createdAt&order=desc"),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "POST /contactos",
            family: "personal",
            carriers: [],
            request: () => ({ path: "/contactos", body: { name: "Nuevo", email: "nuevo@example.com" } }),
            expect: EVERYONE_CREATES,
            write: true,
        },
        {
            operation: "GET /contactos/{id}",
            family: "personal",
            carriers: ["path"],
            request: read(one),
            expect: OWN_ONLY(200),
            write: false,
            primary: "contact",
        },
        {
            operation: "PATCH /contactos/{id}",
            family: "personal",
            carriers: ["path"],
            request: patch(one, { name: "Luis Renombrado" }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "contact",
        },
        {
            operation: "DELETE /contactos/{id}",
            family: "personal",
            carriers: ["path"],
            request: read(one),
            expect: OWN_ONLY(204),
            write: true,
            primary: "contact",
        },
        {
            operation: "POST /contactos/{id}/archivar",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `${one(ids)}/archivar`, body: {} }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "contact",
        },
        {
            operation: "POST /contactos/{id}/restaurar",
            family: "personal",
            carriers: ["path"],
            request: (ids) => ({ path: `/contactos/${ids.archivedContact}/restaurar`, body: {} }),
            expect: OWN_ONLY(200),
            write: true,
            primary: "archivedContact",
        },
    ];
}

function releaseNoteRows(): BolaRow[] {
    const managed = "/novedades/gestion";
    const one = (ids: HouseholdIds): string => `${managed}/${ids.releaseNote}`;
    return [
        {
            operation: "GET /novedades",
            family: "self",
            carriers: [],
            request: () => ({ path: "/novedades" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "GET /novedades/pendientes",
            family: "self",
            carriers: [],
            request: () => ({ path: "/novedades/pendientes" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "PUT /novedades/vista",
            family: "self",
            carriers: [],
            request: () => ({ path: "/novedades/vista", body: { through: new Date().toISOString() } }),
            expect: by(204, 204, 204, 204, 204, 401),
            write: true,
        },
        {
            operation: "GET /novedades/gestion",
            family: "user-admin",
            carriers: [],
            request: () => ({ path: managed }),
            expect: ONLY_ADMIN_200,
            write: false,
        },
        {
            operation: "POST /novedades/gestion",
            family: "user-admin",
            carriers: [],
            request: () => ({ path: managed, body: { date: civilToIso(nextReleaseNoteDate()), text: "Nueva" } }),
            expect: ONLY_ADMIN_201,
            write: true,
        },
        {
            operation: "PATCH /novedades/gestion/{id}",
            family: "user-admin",
            carriers: ["path"],
            request: patch(one, { text: "Corregida" }),
            expect: ONLY_ADMIN_200,
            write: true,
            primary: "releaseNote",
        },
        {
            operation: "DELETE /novedades/gestion/{id}",
            family: "user-admin",
            carriers: ["path"],
            request: read(one),
            expect: ONLY_ADMIN_204,
            write: true,
            primary: "releaseNote",
        },
    ];
}

function feedbackRows(): BolaRow[] {
    return [
        {
            operation: "POST /comentarios",
            family: "self",
            carriers: [],
            request: () => ({ path: "/comentarios", body: { type: "IDEA", message: "Una idea nueva" } }),
            expect: EVERYONE_CREATES,
            write: true,
        },
        {
            operation: "GET /comentarios",
            family: "user-admin",
            carriers: [],
            request: () => ({ path: "/comentarios?order=asc" }),
            expect: ONLY_ADMIN_200,
            write: false,
        },
        {
            operation: "PATCH /comentarios/{id}",
            family: "user-admin",
            carriers: ["path"],
            request: patch((ids) => `/comentarios/${ids.feedback}`, { status: "READ" }),
            expect: ONLY_ADMIN_200,
            write: true,
            primary: "feedback",
        },
    ];
}

const SUPPORT_BODY = { reason: "Verificado por videollamada", identityVerified: true };
const emailChangeToken = () => ({ token: randomBytes(32).toString("base64url") });

function supportRows(): BolaRow[] {
    const account = (ids: HouseholdIds): string => `/soporte/usuarios/${ids.loner}`;
    // El arnés no envía correo: al administrador las dos acciones le responden mail_disabled.
    const MAIL_DISABLED = by(403, 403, 403, 403, 422, 401);
    const PUBLIC_REJECTS = by(422, 422, 422, 422, 422, 422);
    return [
        {
            operation: "GET /soporte/usuarios/{id}",
            family: "user-admin",
            carriers: ["path"],
            request: read(account),
            expect: ONLY_ADMIN_200,
            write: false,
            primary: "loner",
        },
        {
            operation: "POST /soporte/usuarios/{id}/enlace-contrasena",
            family: "user-admin",
            carriers: ["path"],
            request: patch((ids) => `${account(ids)}/enlace-contrasena`, SUPPORT_BODY),
            expect: MAIL_DISABLED,
            write: false,
            primary: "loner",
        },
        {
            operation: "POST /soporte/usuarios/{id}/cambio-correo",
            family: "user-admin",
            carriers: ["path"],
            request: patch((ids) => `${account(ids)}/cambio-correo`, {
                ...SUPPORT_BODY,
                newEmail: "destino@example.test",
            }),
            expect: MAIL_DISABLED,
            write: false,
            primary: "loner",
        },
        {
            operation: "GET /soporte/solicitudes",
            family: "user-admin",
            carriers: ["query"],
            request: (ids) => ({ path: `/soporte/solicitudes?usuarioId=${ids.loner}` }),
            expect: ONLY_ADMIN_200,
            write: false,
            primary: "loner",
            adminGhost: 200,
        },
        {
            operation: "DELETE /soporte/solicitudes/{id}",
            family: "user-admin",
            carriers: ["path"],
            request: read((ids) => `/soporte/solicitudes/${ids.supportRequest}`),
            expect: ONLY_ADMIN_204,
            write: true,
            primary: "supportRequest",
        },
        ...["confirm", "cancel"].map((action): BolaRow => ({
            operation: `POST /auth/email-change/${action}`,
            family: "public",
            carriers: [],
            request: () => ({ path: `/auth/email-change/${action}`, body: emailChangeToken() }),
            expect: PUBLIC_REJECTS,
            write: false,
            sharedWorld: true,
        })),
        {
            operation: "GET /auth/email-change",
            family: "self",
            carriers: [],
            request: () => ({ path: "/auth/email-change" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "DELETE /auth/email-change",
            family: "self",
            carriers: [],
            request: () => ({ path: "/auth/email-change" }),
            expect: by(404, 404, 404, 404, 404, 401),
            write: false,
        },
    ];
}

const expenseBody = (ids: HouseholdIds) => ({
    groupId: ids.group,
    categoryId: ids.category,
    description: "Cena",
    amountInCents: 100,
    split: [
        { userId: ids.owner, amountInCents: 60 },
        { userId: ids.member, amountInCents: 40 },
    ],
});

const splitBody = (ids: HouseholdIds) => ({
    groupId: ids.group,
    categoryId: ids.category,
    description: "Cena",
    amountInCents: 100,
    splitType: "equal",
    participants: [{ userId: ids.owner }, { userId: ids.member }],
});

const settlementBody = (ids: HouseholdIds) => ({
    groupId: ids.group,
    fromUserId: ids.member,
    toUserId: ids.owner,
    amountInCents: 40,
});

const budgetBody = (ids: HouseholdIds) => ({
    groupId: ids.group,
    categoryId: ids.category,
    limitAmountInCents: 5000,
    periodStart: "2027-01-01T00:00:00Z",
    periodEnd: "2027-01-28T00:00:00Z",
});

// Sin hueco en el gasto no se puede crear una participacion: se libera la parte del miembro con el token del pagador.
async function freeRoomInExpense(world: World): Promise<void> {
    const owner = world.tokens.owner;
    const listed = await call(
        world.harness,
        "GET",
        `/api/v1/participaciongastos?expenseId=${world.ids.expense}`,
        owner,
    );
    const share = (listed.body.data as { id: string; userId: string }[]).find(
        (entry) => entry.userId === world.ids.member,
    );
    await call(world.harness, "DELETE", `/api/v1/participaciongastos/${share?.id ?? ""}`, owner);
}

async function moveSettlement(world: World, steps: readonly ("notificada" | "pagada_en_revision")[]): Promise<void> {
    for (const step of steps) {
        const token = step === "notificada" ? world.tokens.owner : world.tokens.member;
        await call(world.harness, "PATCH", `/api/v1/liquidaciones/${world.ids.settlement}/${step}`, token);
    }
}

const toNotified = (world: World) => moveSettlement(world, ["notificada"]);
const toUnderReview = (world: World) => moveSettlement(world, ["notificada", "pagada_en_revision"]);

function settlementRows(prefix: "liquidaciones"): BolaRow[] {
    const item = (ids: HouseholdIds, suffix = ""): string => `/${prefix}/${ids.settlement}${suffix}`;
    const transition = (
        name: string,
        expect: Record<Actor, number>,
        prepare?: (world: World) => Promise<void>,
    ): BolaRow => ({
        operation: `PATCH /${prefix}/{id}/${name}`,
        family: "household",
        carriers: ["path"],
        request: patch((ids) => item(ids, `/${name}`), {}),
        prepare,
        expect,
        write: true,
        primary: "settlement",
    });
    return [
        {
            operation: `GET /${prefix}`,
            family: "household",
            carriers: ["query"],
            request: withGroup(`/${prefix}`),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "group",
        },
        {
            operation: `POST /${prefix}`,
            family: "household",
            carriers: ["body"],
            request: (ids) => ({ path: `/${prefix}`, body: settlementBody(ids) }),
            expect: DEBTOR_WRITES_201,
            write: true,
            primary: "group",
        },
        {
            operation: `GET /${prefix}/{id}`,
            family: "household",
            carriers: ["path"],
            request: read((ids) => item(ids)),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "settlement",
        },
        {
            operation: `PATCH /${prefix}/{id}`,
            family: "household",
            carriers: ["path"],
            request: patch((ids) => item(ids), { notes: "revisada" }),
            expect: OWN_OR_MANAGER_200,
            write: true,
            primary: "settlement",
        },
        {
            operation: `DELETE /${prefix}/{id}`,
            family: "household",
            carriers: ["path"],
            request: read((ids) => item(ids)),
            expect: OWN_OR_MANAGER_204,
            write: true,
            primary: "settlement",
        },
        transition("calculada_pendiente", MANAGER_ONLY_200, toUnderReview),
        transition("notificada", MANAGER_ONLY_200),
        transition("pagada_en_revision", OWN_OR_MANAGER_200, toNotified),
        transition("verificada_liquidada", MANAGER_ONLY_200, toUnderReview),
        transition("anulada", MANAGER_ONLY_200),
        {
            operation: `PATCH /${prefix}/{id}/estado`,
            family: "household",
            carriers: ["path"],
            request: patch((ids) => item(ids, "/estado"), { estado: "NOTIFIED" }),
            expect: MANAGER_ONLY_200,
            write: true,
            primary: "settlement",
        },
        {
            operation: `GET /${prefix}/{id}/historial`,
            family: "household",
            carriers: ["path"],
            request: read((ids) => item(ids, "/historial")),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "settlement",
        },
    ];
}

function categoryRows(prefix: "categoriagastos"): BolaRow[] {
    return [
        {
            operation: `GET /${prefix}`,
            family: "catalog",
            carriers: [],
            request: () => ({ path: `/${prefix}` }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: `GET /${prefix}/{id}`,
            family: "catalog",
            carriers: ["path"],
            request: read((ids) => `/${prefix}/${ids.category}`),
            expect: AUTHENTICATED_OK,
            write: false,
            primary: "category",
        },
    ];
}

// Restaurar una categoría activa no escribe nada y la huella no lo vería.
async function archiveCategory(world: World, scope: CategoryScope, id: string): Promise<void> {
    const repo = world.harness.repos.ownCategoryRepository;
    for (const row of (await repo.listByScope(scope)).filter((entry) => entry.id === id)) {
        await repo.save({ ...row, archivedAt: new Date() });
    }
}

const archiveOwnCategory = (world: World) =>
    archiveCategory(world, { groupId: world.ids.group }, world.ids.ownCategory);

function personalCategoryRows(): BolaRow[] {
    const item = (ids: HouseholdIds): string => `/categorias/${ids.personalCategory}`;
    const managed = { family: "personal", carriers: ["path"], write: true, primary: "personalCategory" } as const;
    return [
        {
            operation: "GET /categorias",
            family: "personal",
            carriers: [],
            request: () => ({ path: "/categorias" }),
            expect: AUTHENTICATED_OK,
            write: false,
        },
        {
            operation: "POST /categorias",
            family: "personal",
            carriers: [],
            request: () => ({ path: "/categorias", body: { name: `Nueva ${unique()}` } }),
            expect: EVERYONE_CREATES,
            write: true,
        },
        {
            ...managed,
            operation: "PATCH /categorias/{categoryId}",
            request: (ids) => ({ path: item(ids), body: { name: `Renombrada ${unique()}` } }),
            expect: OWN_ONLY(200),
        },
        { ...managed, operation: "DELETE /categorias/{categoryId}", request: read(item), expect: OWN_ONLY(204) },
        {
            ...managed,
            operation: "POST /categorias/{categoryId}/restaurar",
            request: read((ids) => `${item(ids)}/restaurar`),
            prepare: (world) => archiveCategory(world, { userId: world.userIds.owner }, world.ids.personalCategory),
            expect: OWN_ONLY(200),
        },
    ];
}

function householdCategoryRows(): BolaRow[] {
    const list = (ids: HouseholdIds): string => `/grupos/${ids.group}/categorias`;
    const item = (ids: HouseholdIds): string => `${list(ids)}/${ids.ownCategory}`;
    const managed = { family: "household", carriers: ["path"], write: true, primary: "group" } as const;
    return [
        groupRead("GET /grupos/{id}/categorias", list),
        {
            ...managed,
            operation: "POST /grupos/{id}/categorias",
            request: (ids) => ({ path: list(ids), body: { name: `Nueva ${unique()}` } }),
            expect: MANAGER_ONLY_201,
        },
        {
            ...managed,
            operation: "PATCH /grupos/{id}/categorias/{categoryId}",
            request: (ids) => ({ path: item(ids), body: { name: `Renombrada ${unique()}` } }),
            expect: MANAGER_ONLY_200,
        },
        {
            ...managed,
            operation: "DELETE /grupos/{id}/categorias/{categoryId}",
            request: read(item),
            expect: MANAGER_ONLY_204,
        },
        {
            ...managed,
            operation: "POST /grupos/{id}/categorias/{categoryId}/restaurar",
            request: read((ids) => `${item(ids)}/restaurar`),
            prepare: archiveOwnCategory,
            expect: MANAGER_ONLY_200,
        },
    ];
}

function expenseRows(prefix: "gastos", splitSegment: "repartir"): BolaRow[] {
    return [
        {
            operation: `POST /${prefix}/${splitSegment}`,
            family: "household",
            carriers: ["body"],
            request: (ids) => ({ path: `/${prefix}/${splitSegment}`, body: splitBody(ids) }),
            expect: DEBTOR_WRITES_201,
            write: true,
            primary: "group",
        },
        {
            operation: `GET /${prefix}`,
            family: "household",
            carriers: ["query"],
            request: withGroup(`/${prefix}`),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "group",
        },
        {
            operation: `POST /${prefix}`,
            family: "household",
            carriers: ["body"],
            request: (ids) => ({ path: `/${prefix}`, body: expenseBody(ids) }),
            expect: DEBTOR_WRITES_201,
            write: true,
            primary: "group",
        },
        {
            operation: `GET /${prefix}/{id}`,
            family: "household",
            carriers: ["path"],
            request: read((ids) => `/${prefix}/${ids.expense}`),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "expense",
        },
        {
            operation: `PATCH /${prefix}/{id}`,
            family: "household",
            carriers: ["path", "body"],
            request: patch((ids) => `/${prefix}/${ids.expense}`, { description: "Corregido" }),
            expect: MANAGER_ONLY_200,
            write: true,
            primary: "expense",
        },
        {
            operation: `DELETE /${prefix}/{id}`,
            family: "household",
            carriers: ["path"],
            request: read((ids) => `/${prefix}/${ids.expense}`),
            expect: MANAGER_ONLY_204,
            write: true,
            primary: "expense",
        },
    ];
}

function budgetRows(prefix: "presupuestos"): BolaRow[] {
    return [
        {
            operation: `GET /${prefix}`,
            family: "household",
            carriers: ["query"],
            request: withGroup(`/${prefix}`),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "group",
        },
        {
            operation: `POST /${prefix}`,
            family: "household",
            carriers: ["body"],
            request: (ids) => ({ path: `/${prefix}`, body: budgetBody(ids) }),
            expect: MANAGER_ONLY_201,
            write: true,
            primary: "group",
        },
    ];
}

const loanBody = (ids: HouseholdIds) => ({
    groupId: ids.group,
    lenderId: ids.owner,
    borrowerId: ids.member,
    amountInCents: 500,
    description: "Prestamo",
});

function loanRows(): BolaRow[] {
    const item = (ids: HouseholdIds, suffix = ""): string => `/prestamos/${ids.loan}${suffix}`;
    return [
        {
            operation: "GET /prestamos",
            family: "household",
            carriers: ["query"],
            request: withGroup("/prestamos"),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "group",
        },
        {
            operation: "POST /prestamos",
            family: "household",
            carriers: ["body"],
            request: (ids) => ({ path: "/prestamos", body: loanBody(ids) }),
            expect: DEBTOR_WRITES_201,
            write: true,
            primary: "group",
        },
        {
            operation: "GET /prestamos/{id}",
            family: "household",
            carriers: ["path"],
            request: read((ids) => item(ids)),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "loan",
        },
        {
            operation: "POST /prestamos/{id}/liquidar",
            family: "household",
            carriers: ["path"],
            request: (ids) => ({ path: item(ids, "/liquidar"), body: {} }),
            expect: MANAGER_ONLY_200,
            write: true,
            primary: "loan",
        },
        {
            operation: "GET /prestamos/{id}/abonos",
            family: "household",
            carriers: ["path"],
            request: read((ids) => item(ids, "/abonos")),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "loan",
        },
        {
            operation: "POST /prestamos/{id}/abonos",
            family: "household",
            carriers: ["path"],
            request: (ids) => ({ path: item(ids, "/abonos"), body: { amountInCents: 100 } }),
            expect: DEBTOR_WRITES_201,
            write: true,
            primary: "loan",
        },
    ];
}

const SEES_DEBT = by(200, 200, 404, 404, 403, 401);
const CREDITOR_WRITES_200 = by(200, 403, 404, 404, 403, 401);
const CREDITOR_WRITES_201 = by(201, 403, 404, 404, 403, 401);
const DEBTOR_WRITES_200 = by(403, 200, 404, 404, 403, 401);

const householdDebtBody = (ids: HouseholdIds) => ({
    groupId: ids.group,
    debtorId: ids.spare,
    concept: "Super",
    amountInCents: 100,
    source: { type: "NEW_EXPENSE", categoryId: ids.category, description: "Super", spentInCents: 500 },
});

async function disputeDebt(world: World): Promise<void> {
    const { ids, tokens, harness } = world;
    await call(harness, "POST", `/api/v1/deudas-hogar/${ids.householdDebt}/disputar`, tokens.member, {
        reason: "monto erroneo",
    });
}

function householdDebtRows(): BolaRow[] {
    const item = (ids: HouseholdIds, suffix = ""): string => `/deudas-hogar/${ids.householdDebt}${suffix}`;
    const onDebt = {
        family: "household",
        carriers: ["path"],
        primary: "householdDebt",
        hiddenGhost: 404,
    } as const;
    return [
        {
            operation: "GET /deudas-hogar",
            family: "household",
            carriers: ["query"],
            request: withGroup("/deudas-hogar"),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "group",
        },
        {
            operation: "POST /deudas-hogar",
            family: "household",
            carriers: ["body"],
            request: (ids) => ({ path: "/deudas-hogar", body: householdDebtBody(ids) }),
            expect: DEBTOR_WRITES_201,
            write: true,
            primary: "group",
        },
        {
            operation: "GET /deudas-hogar/resumen",
            family: "household",
            carriers: ["query"],
            request: withGroup("/deudas-hogar/resumen"),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "group",
        },
        {
            ...onDebt,
            operation: "GET /deudas-hogar/{id}",
            request: read((ids) => item(ids)),
            expect: SEES_DEBT,
            write: false,
        },
        {
            ...onDebt,
            operation: "GET /deudas-hogar/{id}/cobros",
            request: read((ids) => item(ids, "/cobros")),
            expect: SEES_DEBT,
            write: false,
        },
        {
            ...onDebt,
            operation: "POST /deudas-hogar/{id}/cobros",
            request: (ids) => ({ path: item(ids, "/cobros"), body: { amountInCents: 100 } }),
            expect: CREDITOR_WRITES_201,
            write: true,
        },
        {
            ...onDebt,
            operation: "PATCH /deudas-hogar/{id}/vencimiento",
            request: (ids) => ({ path: item(ids, "/vencimiento"), body: { dueDate: null } }),
            expect: CREDITOR_WRITES_200,
            write: true,
        },
        {
            ...onDebt,
            operation: "POST /deudas-hogar/{id}/anular",
            request: (ids) => ({ path: item(ids, "/anular"), body: {} }),
            expect: CREDITOR_WRITES_200,
            write: true,
        },
        {
            ...onDebt,
            operation: "POST /deudas-hogar/{id}/disputar",
            request: (ids) => ({ path: item(ids, "/disputar"), body: { reason: "monto erroneo" } }),
            expect: DEBTOR_WRITES_200,
            write: true,
        },
        {
            ...onDebt,
            operation: "POST /deudas-hogar/{id}/retirar-disputa",
            request: (ids) => ({ path: item(ids, "/retirar-disputa"), body: {} }),
            prepare: disputeDebt,
            expect: DEBTOR_WRITES_200,
            write: true,
        },
        {
            ...onDebt,
            operation: "POST /deudas-hogar/{id}/resolver-disputa",
            request: (ids) => ({ path: item(ids, "/resolver-disputa"), body: { action: "KEEP" } }),
            prepare: disputeDebt,
            expect: CREDITOR_WRITES_200,
            write: true,
        },
    ];
}

function investmentRows(): BolaRow[] {
    const item = (ids: HouseholdIds, suffix = ""): string => `/inversiones/${ids.investment}${suffix}`;
    return [
        {
            operation: "GET /inversiones",
            family: "household",
            carriers: ["query"],
            request: withGroup("/inversiones"),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "group",
        },
        {
            operation: "POST /inversiones",
            family: "household",
            carriers: ["body"],
            request: (ids) => ({ path: "/inversiones", body: { groupId: ids.group, name: "Fondo" } }),
            expect: MANAGER_ONLY_201,
            write: true,
            primary: "group",
        },
        {
            operation: "GET /inversiones/{id}",
            family: "household",
            carriers: ["path"],
            request: read((ids) => item(ids)),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "investment",
        },
        {
            operation: "GET /inversiones/{id}/aportes",
            family: "household",
            carriers: ["path", "query"],
            request: read((ids) => item(ids, "/aportes")),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "investment",
        },
        {
            // La cuenta del cuerpo es la del propietario del mundo: solo aporta con ella (el resto da 422 o 403).
            operation: "POST /inversiones/{id}/aportes",
            family: "household",
            carriers: ["path", "body"],
            request: (ids) => ({ path: item(ids, "/aportes"), body: { accountId: ids.account, amountInCents: 100 } }),
            expect: by(201, 422, 403, 403, 403, 401),
            write: true,
            primary: "investment",
        },
        {
            operation: "GET /inversiones/{id}/rendimientos",
            family: "household",
            carriers: ["path"],
            request: read((ids) => item(ids, "/rendimientos")),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "investment",
        },
        {
            operation: "POST /inversiones/{id}/rendimientos",
            family: "household",
            carriers: ["path"],
            request: (ids) => ({ path: item(ids, "/rendimientos"), body: { amountInCents: 10 } }),
            expect: MANAGER_ONLY_201,
            write: true,
            primary: "investment",
        },
    ];
}

function shoppingListRows(): BolaRow[] {
    const list = (ids: HouseholdIds, suffix = ""): string => `/listas-compras/${ids.shoppingList}${suffix}`;
    return [
        {
            operation: "GET /listas-compras",
            family: "household",
            carriers: ["query"],
            request: withGroup("/listas-compras"),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "group",
        },
        {
            operation: "POST /listas-compras",
            family: "household",
            carriers: ["body"],
            request: (ids) => ({ path: "/listas-compras", body: { groupId: ids.group, name: "Super" } }),
            expect: DEBTOR_WRITES_201,
            write: true,
            primary: "group",
        },
        {
            operation: "GET /listas-compras/{id}",
            family: "household",
            carriers: ["path"],
            request: read((ids) => list(ids)),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "shoppingList",
        },
        {
            operation: "GET /listas-compras/{id}/items",
            family: "household",
            carriers: ["path"],
            request: read((ids) => list(ids, "/items")),
            expect: HOUSEHOLD_READ,
            write: false,
            primary: "shoppingList",
        },
        {
            operation: "POST /listas-compras/{id}/items",
            family: "household",
            carriers: ["path"],
            request: (ids) => ({ path: list(ids, "/items"), body: { name: "Pan" } }),
            expect: DEBTOR_WRITES_201,
            write: true,
            primary: "shoppingList",
        },
        {
            // Cada celda de escritura corre en un mundo nuevo, con su propio item pendiente.
            operation: "POST /listas-compras/{id}/items/{itemId}/comprar",
            family: "household",
            carriers: ["path"],
            request: (ids) => ({
                path: list(ids, `/items/${ids.shoppingItem}/comprar`),
                body: { priceInCents: 250 },
            }),
            expect: OWN_OR_MANAGER_200,
            write: true,
            primary: "shoppingList",
        },
    ];
}

const REPORTS = [
    "/reportes/balance",
    "/reportes/distribucion-gastos",
    "/reportes/gasto-vs-presupuesto",
    "/reportes/analitica",
    "/reportes/exportar/excel",
    "/reportes/exportar/pdf",
    "/reportes/exportar/csv",
];

const groupRead = (operation: string, path: (ids: HouseholdIds) => string): BolaRow => ({
    operation,
    family: "household",
    carriers: ["path"],
    request: read(path),
    expect: HOUSEHOLD_READ,
    write: false,
    primary: "group",
});

export const BOLA_ROWS: readonly BolaRow[] = [
    {
        operation: "GET /health",
        family: "public",
        carriers: [],
        request: () => ({ path: "/health" }),
        expect: EVERYONE_OK,
        write: false,
    },
    {
        operation: "GET /items",
        family: "public",
        carriers: [],
        request: () => ({ path: "/items" }),
        expect: EVERYONE_OK,
        write: false,
    },
    {
        operation: "GET /auth/providers",
        family: "public",
        carriers: [],
        request: () => ({ path: "/auth/providers" }),
        expect: EVERYONE_OK,
        write: false,
    },
    // La app de la matriz no tiene Google configurado.
    {
        operation: "GET /auth/google/start",
        family: "public",
        carriers: [],
        request: () => ({ path: "/auth/google/start" }),
        expect: by(404, 404, 404, 404, 404, 404),
        write: false,
    },
    {
        operation: "GET /auth/google/callback",
        family: "public",
        carriers: [],
        request: () => ({ path: "/auth/google/callback" }),
        expect: by(404, 404, 404, 404, 404, 404),
        write: false,
    },
    {
        operation: "POST /auth/register",
        family: "public",
        carriers: [],
        request: () => ({
            path: "/auth/register",
            body: { email: `alta-${unique()}@example.test`, password: PASSWORD, name: "Alta" },
        }),
        expect: by(201, 201, 201, 201, 201, 201),
        write: true,
        sharedWorld: true,
    },
    {
        operation: "POST /auth/login",
        family: "public",
        carriers: [],
        request: () => ({
            path: "/auth/login",
            body: { email: `nadie-${unique()}@example.test`, password: PASSWORD },
        }),
        expect: by(401, 401, 401, 401, 401, 401),
        write: false,
        sharedWorld: true,
    },
    {
        operation: "POST /auth/refresh-token",
        family: "public",
        carriers: [],
        request: () => ({
            path: "/auth/refresh-token",
            body: { refreshToken: randomBytes(32).toString("base64url") },
        }),
        expect: by(401, 401, 401, 401, 401, 401),
        write: false,
        sharedWorld: true,
    },
    {
        operation: "POST /auth/refresh-token/revoke",
        family: "public",
        carriers: [],
        request: () => ({
            path: "/auth/refresh-token/revoke",
            body: { refreshToken: randomBytes(32).toString("base64url") },
        }),
        expect: by(204, 204, 204, 204, 204, 204),
        write: false,
        sharedWorld: true,
    },
    {
        operation: "POST /auth/email-verification/confirm",
        family: "public",
        carriers: [],
        request: () => ({
            path: "/auth/email-verification/confirm",
            body: { token: randomBytes(32).toString("base64url") },
        }),
        expect: by(422, 422, 422, 422, 422, 422),
        write: false,
        sharedWorld: true,
    },
    {
        operation: "POST /auth/password-recovery",
        family: "public",
        carriers: [],
        request: () => ({ path: "/auth/password-recovery", body: { email: `nadie-${unique()}@example.test` } }),
        expect: by(202, 202, 202, 202, 202, 202),
        write: false,
        sharedWorld: true,
    },
    {
        operation: "POST /auth/password-recovery/confirm",
        family: "public",
        carriers: [],
        request: () => ({
            path: "/auth/password-recovery/confirm",
            body: { token: randomBytes(32).toString("base64url"), newPassword: PASSWORD },
        }),
        expect: by(422, 422, 422, 422, 422, 422),
        write: false,
        sharedWorld: true,
    },
    {
        operation: "POST /auth/email-verification",
        family: "self",
        carriers: [],
        request: () => ({ path: "/auth/email-verification", body: {} }),
        expect: by(202, 202, 202, 202, 202, 401),
        write: false,
    },
    {
        operation: "POST /auth/change-code",
        family: "self",
        carriers: [],
        request: () => ({
            path: "/auth/change-code",
            body: { purpose: "password", currentPassword: "no-es-la-actual-1" },
        }),
        expect: by(204, 204, 204, 204, 204, 401),
        write: false,
    },
    {
        operation: "GET /auth/account-deletion",
        family: "self",
        carriers: [],
        request: () => ({ path: "/auth/account-deletion" }),
        expect: AUTHENTICATED_OK,
        write: false,
    },
    {
        operation: "POST /auth/account-deletion",
        family: "self",
        carriers: [],
        request: () => ({ path: "/auth/account-deletion", body: { currentPassword: "no-es-la-actual-1" } }),
        expect: by(422, 422, 422, 422, 422, 401),
        write: false,
    },
    {
        operation: "POST /auth/password",
        family: "self",
        carriers: [],
        request: () => ({
            path: "/auth/password",
            body: { currentPassword: "no-es-la-actual-1", newPassword: PASSWORD },
        }),
        expect: by(422, 422, 422, 422, 422, 401),
        write: false,
    },
    // Sin Google configurado vincular no existe; desvincular sin vínculo no tiene efectos.
    {
        operation: "POST /auth/google/link",
        family: "self",
        carriers: [],
        request: () => ({ path: "/auth/google/link", body: { currentPassword: "no-es-la-actual-1" } }),
        expect: by(404, 404, 404, 404, 404, 401),
        write: false,
    },
    {
        operation: "POST /auth/google/unlink",
        family: "self",
        carriers: [],
        request: () => ({ path: "/auth/google/unlink", body: {} }),
        expect: by(204, 204, 204, 204, 204, 401),
        write: false,
    },
    {
        operation: "GET /auth/methods",
        family: "self",
        carriers: [],
        request: () => ({ path: "/auth/methods" }),
        expect: AUTHENTICATED_OK,
        write: false,
    },
    {
        operation: "GET /limites",
        family: "self",
        carriers: [],
        request: () => ({ path: "/limites" }),
        expect: AUTHENTICATED_OK,
        write: false,
    },
    {
        operation: "GET /auth/me",
        family: "self",
        carriers: [],
        request: () => ({ path: "/auth/me" }),
        expect: AUTHENTICATED_OK,
        write: false,
    },
    {
        operation: "POST /auth/logout",
        family: "self",
        carriers: [],
        request: () => ({ path: "/auth/logout" }),
        expect: by(204, 204, 204, 204, 204, 401),
        write: true,
    },
    {
        operation: "GET /usuarios",
        family: "user-admin",
        carriers: [],
        request: () => ({ path: "/usuarios" }),
        expect: ONLY_ADMIN_200,
        write: false,
    },
    {
        operation: "GET /usuarios/{id}",
        family: "user-self",
        carriers: ["path"],
        request: read((ids) => `/usuarios/${ids.owner}`),
        expect: by(200, 403, 403, 403, 200, 401),
        write: false,
        primary: "owner",
    },
    {
        operation: "PATCH /usuarios/{id}/rol",
        family: "user-admin",
        carriers: ["path"],
        request: patch((ids) => `/usuarios/${ids.loner}/rol`, { role: "READER" }),
        expect: ONLY_ADMIN_200,
        write: true,
        primary: "loner",
    },
    {
        operation: "POST /usuarios",
        family: "user-admin",
        carriers: [],
        request: () => ({
            path: "/usuarios",
            body: { email: `creado-${unique()}@example.test`, password: PASSWORD, name: "Creado" },
        }),
        expect: ONLY_ADMIN_201,
        write: true,
    },
    {
        operation: "PATCH /usuarios/{id}",
        family: "user-self",
        carriers: ["path"],
        request: patch((ids) => `/usuarios/${ids.owner}`, { name: "Renombrado" }),
        expect: by(200, 403, 403, 403, 200, 401),
        write: true,
        primary: "owner",
    },
    {
        operation: "DELETE /usuarios/{id}",
        family: "user-admin",
        carriers: ["path"],
        request: read((ids) => `/usuarios/${ids.loner}`),
        expect: ONLY_ADMIN_204,
        write: true,
        primary: "loner",
    },
    {
        operation: "GET /grupohogares",
        family: "self",
        carriers: [],
        request: () => ({ path: "/grupohogares" }),
        expect: AUTHENTICATED_OK,
        write: false,
    },
    {
        operation: "POST /grupohogares",
        family: "self",
        carriers: [],
        request: () => ({ path: "/grupohogares", body: { name: `Hogar ${unique()}` } }),
        expect: by(201, 201, 201, 201, 201, 401),
        write: true,
    },
    groupRead("GET /grupohogares/{id}", group),
    {
        operation: "PATCH /grupohogares/{id}",
        family: "household",
        carriers: ["path"],
        request: patch(group, { name: "Renombrada" }),
        expect: MANAGER_ONLY_200,
        write: true,
        primary: "group",
    },
    {
        operation: "DELETE /grupohogares/{id}",
        family: "household",
        carriers: ["path"],
        // Un hogar vacio: el de los gastos responde 409 a quien si puede borrar y taparia el 204.
        request: read((ids) => `/grupohogares/${ids.emptyGroup}`),
        expect: MANAGER_ONLY_204,
        write: true,
        primary: "emptyGroup",
    },
    groupRead("GET /grupohogares/{id}/miembros", (ids) => `${group(ids)}/miembros`),
    {
        operation: "POST /grupohogares/{id}/invitaciones",
        family: "household",
        carriers: ["path"],
        request: (ids) => ({ path: `${group(ids)}/invitaciones`, body: {} }),
        expect: MANAGER_ONLY_201,
        write: true,
        primary: "group",
    },
    {
        operation: "GET /grupohogares/{id}/invitaciones",
        family: "household",
        carriers: ["path"],
        request: read((ids) => `${group(ids)}/invitaciones`),
        expect: by(200, 403, 403, 403, 403, 401),
        write: false,
        primary: "group",
    },
    {
        operation: "DELETE /grupohogares/{id}/invitaciones/{invitationId}",
        family: "household",
        carriers: ["path"],
        request: read((ids) => `${group(ids)}/invitaciones/${ids.invitation}`),
        expect: MANAGER_ONLY_204,
        write: true,
        primary: "group",
    },
    {
        operation: "POST /invitaciones/consultar",
        family: "self",
        carriers: [],
        request: (ids) => ({ path: "/invitaciones/consultar", body: { code: ids.invitationCode } }),
        expect: AUTHENTICATED_OK,
        write: false,
    },
    {
        operation: "POST /invitaciones/aceptar",
        family: "self",
        carriers: [],
        request: (ids) => ({ path: "/invitaciones/aceptar", body: { code: ids.invitationCode } }),
        expect: by(409, 409, 409, 200, 200, 401),
        write: true,
    },
    {
        operation: "PATCH /grupohogares/{id}/miembros/{usuarioId}",
        family: "household",
        carriers: ["path"],
        request: patch((ids) => `${group(ids)}/miembros/${ids.spare}`, { role: "READER" }),
        expect: MANAGER_ONLY_200,
        write: true,
        primary: "group",
    },
    {
        operation: "DELETE /grupohogares/{id}/miembros/{usuarioId}",
        family: "household",
        carriers: ["path"],
        request: read((ids) => `${group(ids)}/miembros/${ids.spare}`),
        expect: MANAGER_ONLY_204,
        write: true,
        primary: "group",
    },
    groupRead("GET /grupos/{id}/balance", (ids) => `/grupos/${ids.group}/balance`),
    groupRead("GET /grupos/{id}/balances", (ids) => `/grupos/${ids.group}/balances`),
    groupRead("GET /grupos/{id}/deudas", (ids) => `/grupos/${ids.group}/deudas`),
    groupRead("GET /grupos/{id}/libreta", (ids) => `/grupos/${ids.group}/libreta`),
    groupRead("GET /grupos/{id}/limites", (ids) => `/grupos/${ids.group}/limites`),
    {
        ...groupRead("GET /grupos/{id}/mi-parte", (ids) => `/grupos/${ids.group}/mi-parte`),
        expect: HOUSEHOLD_READ,
    },
    {
        ...groupRead("GET /grupos/{id}/mi-parte/detalle", (ids) => `/grupos/${ids.group}/mi-parte/detalle`),
        carriers: ["path", "query"],
        request: read((ids) => `/grupos/${ids.group}/mi-parte/detalle?counterpartyId=${ids.spare}`),
        expect: HOUSEHOLD_READ,
    },
    groupRead("GET /grupos/{id}/resumen", (ids) => `/grupos/${ids.group}/resumen`),
    {
        operation: "POST /liquidaciones/saldar",
        family: "household",
        carriers: ["body"],
        request: (ids) => ({ path: "/liquidaciones/saldar", body: settlementBody(ids) }),
        expect: DEBTOR_WRITES_201,
        write: true,
        primary: "group",
    },
    ...categoryRows("categoriagastos"),
    ...householdCategoryRows(),
    ...personalCategoryRows(),
    ...expenseRows("gastos", "repartir"),
    {
        operation: "GET /participaciongastos",
        family: "household",
        carriers: ["query"],
        request: (ids) => ({ path: `/participaciongastos?expenseId=${ids.expense}` }),
        expect: HOUSEHOLD_READ,
        write: false,
        primary: "expense",
    },
    {
        operation: "POST /participaciongastos",
        family: "household",
        carriers: ["body"],
        request: (ids) => ({
            path: "/participaciongastos",
            body: { expenseId: ids.expense, userId: ids.spare, amountInCents: 50 },
        }),
        prepare: freeRoomInExpense,
        expect: MANAGER_ONLY_201,
        write: true,
        primary: "expense",
    },
    {
        operation: "GET /participaciongastos/{id}",
        family: "household",
        carriers: ["path"],
        request: read((ids) => `/participaciongastos/${ids.participation}`),
        expect: HOUSEHOLD_READ,
        write: false,
        primary: "participation",
    },
    {
        operation: "PATCH /participaciongastos/{id}",
        family: "household",
        carriers: ["path"],
        request: patch((ids) => `/participaciongastos/${ids.participation}`, { amountInCents: 650 }),
        expect: MANAGER_ONLY_200,
        write: true,
        primary: "participation",
    },
    {
        operation: "DELETE /participaciongastos/{id}",
        family: "household",
        carriers: ["path"],
        request: read((ids) => `/participaciongastos/${ids.participation}`),
        expect: MANAGER_ONLY_204,
        write: true,
        primary: "participation",
    },
    ...settlementRows("liquidaciones"),
    ...budgetRows("presupuestos"),
    ...loanRows(),
    ...householdDebtRows(),
    ...investmentRows(),
    ...shoppingListRows(),
    ...personalFinanceRows(),
    ...contactRows(),
    ...feedbackRows(),
    ...releaseNoteRows(),
    ...supportRows(),
    ...recurringPaymentRows(),
    ...userPreferencesRows(),
    ...personalDebtRows(),
    {
        operation: "GET /notificaciones",
        family: "personal",
        carriers: [],
        request: () => ({ path: "/notificaciones" }),
        expect: AUTHENTICATED_OK,
        write: false,
    },
    {
        operation: "GET /notificaciones/no-leidas",
        family: "personal",
        carriers: [],
        request: () => ({ path: "/notificaciones/no-leidas" }),
        expect: AUTHENTICATED_OK,
        write: false,
    },
    {
        operation: "GET /notificaciones/{id}",
        family: "personal",
        carriers: ["path"],
        request: read((ids) => `/notificaciones/${ids.notification}`),
        expect: OWNER_OF_NOTIFICATION,
        write: false,
        primary: "notification",
    },
    {
        operation: "PATCH /notificaciones/{id}/leida",
        family: "personal",
        carriers: ["path"],
        request: patch((ids) => `/notificaciones/${ids.notification}/leida`, {}),
        expect: OWNER_OF_NOTIFICATION,
        write: true,
        primary: "notification",
    },
    {
        operation: "PATCH /notificaciones/leidas",
        family: "personal",
        carriers: [],
        request: () => ({ path: "/notificaciones/leidas", body: {} }),
        expect: AUTHENTICATED_OK,
        write: true,
    },
    {
        operation: "GET /eventos",
        family: "household",
        carriers: ["query"],
        request: withGroup("/eventos"),
        expect: HOUSEHOLD_READ,
        write: false,
        primary: "group",
    },
    {
        operation: "GET /bitacora",
        family: "user-admin",
        carriers: ["query"],
        request: (ids) => ({ path: `/bitacora?entidadId=${ids.group}` }),
        expect: ONLY_ADMIN_200,
        write: false,
        primary: "group",
        adminGhost: 200,
    },
    {
        operation: "GET /reportes/mensual",
        family: "household",
        carriers: ["query"],
        request: report("/reportes/mensual"),
        expect: HOUSEHOLD_READ,
        write: false,
        primary: "group",
    },
    ...REPORTS.map((path): BolaRow => ({
        operation: `GET ${path}`,
        family: "household",
        carriers: ["query"],
        request: report(path),
        expect: HOUSEHOLD_READ,
        write: false,
        primary: "group",
    })),
];

// Documentacion estatica servida sin sesion por diseno; no expone recursos por id de hogar o usuario.
export const PUBLIC_DOCS_ROUTES = ["GET /api/docs", "GET /api/docs-json", "GET /api/docs/assets/:file"] as const;

// Un id no existente o ajeno responde segun la politica de la familia, no segun la existencia del recurso.
export function ghostStatus(row: BolaRow, actor: Actor): number {
    if (actor === "anonymous") return 401;
    if (row.family === "personal") return row.personalGhost ?? 404;
    if (row.family === "catalog") return row.write && actor !== "admin" ? 403 : 404;
    // En un hogar ajeno el administrador no es nadie: sin ningun hogar, ni siquiera distingue las filas ocultas.
    if (actor === "admin") return row.family === "household" ? 403 : (row.adminGhost ?? 404);
    return row.hiddenGhost ?? 403;
}

export const rowOf = (operation: string): BolaRow => {
    const row = BOLA_ROWS.find((entry) => entry.operation === operation);
    if (!row) throw new Error(`sin fila para ${operation}`);
    return row;
};
