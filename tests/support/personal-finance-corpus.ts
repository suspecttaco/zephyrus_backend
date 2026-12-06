export type CorpusKind = "createAccount" | "updateAccount" | "createMovement" | "updateMovement";

export interface CorpusEntry {
    kind: CorpusKind;
    label: string;
    body: Record<string, unknown>;
    // Estado que la validación manual de las rutas heredadas devolvía para este cuerpo.
    legacy: number;
    // Solo cuando el esquema estricto se aparta deliberadamente del validador manual.
    schema?: "accept" | "reject";
}

const MOVEMENT = { type: "INCOME", amountInCents: 500, description: "Nomina" };
const UPDATE = { ...MOVEMENT, accountId: "ACCOUNT", date: "2026-11-05T10:00:00.000Z" };

export const CORPUS: readonly CorpusEntry[] = [
    { kind: "createAccount", label: "cuenta de efectivo", body: { name: "Cartera", type: "CASH" }, legacy: 201 },
    { kind: "createAccount", label: "nombre con espacios", body: { name: "  Cartera  ", type: "CASH" }, legacy: 201 },
    { kind: "createAccount", label: "débito", body: { name: "Débito", type: "DEBIT" }, legacy: 201 },
    {
        kind: "createAccount",
        label: "crédito con límite y corte",
        body: { name: "Tarjeta", type: "CREDIT", creditLimitInCents: 5000, cutOffDay: 15 },
        legacy: 201,
    },
    {
        kind: "createAccount",
        label: "corte nulo",
        body: { name: "Débito", type: "DEBIT", cutOffDay: null },
        legacy: 201,
    },
    {
        kind: "createAccount",
        label: "límite nulo en una cuenta sin crédito",
        body: { name: "Débito", type: "DEBIT", creditLimitInCents: null },
        legacy: 201,
    },
    { kind: "createAccount", label: "nombre vacío", body: { name: "", type: "CASH" }, legacy: 400 },
    { kind: "createAccount", label: "nombre solo espacios", body: { name: "   ", type: "CASH" }, legacy: 400 },
    { kind: "createAccount", label: "nombre numérico", body: { name: 7, type: "CASH" }, legacy: 400 },
    { kind: "createAccount", label: "nombre omitido", body: { type: "CASH" }, legacy: 400 },
    { kind: "createAccount", label: "tipo omitido", body: { name: "X" }, legacy: 400 },
    { kind: "createAccount", label: "tipo desconocido", body: { name: "X", type: "OTHER" }, legacy: 400 },
    {
        kind: "createAccount",
        label: "límite cero",
        body: { name: "X", type: "CREDIT", creditLimitInCents: 0 },
        legacy: 400,
    },
    {
        kind: "createAccount",
        label: "límite negativo",
        body: { name: "X", type: "CREDIT", creditLimitInCents: -5 },
        legacy: 400,
    },
    {
        kind: "createAccount",
        label: "límite decimal",
        body: { name: "X", type: "CREDIT", creditLimitInCents: 1.5 },
        legacy: 400,
    },
    {
        kind: "createAccount",
        label: "límite como texto",
        body: { name: "X", type: "CREDIT", creditLimitInCents: "100" },
        legacy: 400,
    },
    { kind: "createAccount", label: "corte cero", body: { name: "X", type: "DEBIT", cutOffDay: 0 }, legacy: 400 },
    { kind: "createAccount", label: "corte 32", body: { name: "X", type: "DEBIT", cutOffDay: 32 }, legacy: 400 },
    { kind: "createAccount", label: "corte decimal", body: { name: "X", type: "DEBIT", cutOffDay: 1.5 }, legacy: 400 },
    {
        kind: "createAccount",
        label: "corte como texto",
        body: { name: "X", type: "DEBIT", cutOffDay: "5" },
        legacy: 400,
    },

    { kind: "updateAccount", label: "solo nombre", body: { name: "Renombrada" }, legacy: 200 },
    {
        kind: "updateAccount",
        label: "nombre, límite y corte",
        body: { name: "Renombrada", creditLimitInCents: 9000, cutOffDay: 10 },
        legacy: 200,
    },
    { kind: "updateAccount", label: "tipo igual al actual", body: { name: "Renombrada", type: "CREDIT" }, legacy: 200 },
    {
        kind: "updateAccount",
        label: "límite nulo en una cuenta de crédito lo rechaza el dominio",
        body: { name: "Renombrada", creditLimitInCents: null },
        legacy: 400,
        schema: "accept",
    },
    { kind: "updateAccount", label: "corte nulo", body: { name: "Renombrada", cutOffDay: null }, legacy: 200 },
    { kind: "updateAccount", label: "nombre omitido", body: { cutOffDay: 3 }, legacy: 400 },
    { kind: "updateAccount", label: "nombre vacío", body: { name: "" }, legacy: 400 },
    { kind: "updateAccount", label: "tipo desconocido", body: { name: "X", type: "OTHER" }, legacy: 400 },
    { kind: "updateAccount", label: "límite cero", body: { name: "X", creditLimitInCents: 0 }, legacy: 400 },
    { kind: "updateAccount", label: "corte 32", body: { name: "X", cutOffDay: 32 }, legacy: 400 },
    { kind: "updateAccount", label: "tipo distinto es un conflicto", body: { name: "X", type: "CASH" }, legacy: 409 },

    { kind: "createMovement", label: "ingreso mínimo", body: { ...MOVEMENT }, legacy: 201 },
    { kind: "createMovement", label: "gasto", body: { ...MOVEMENT, type: "EXPENSE" }, legacy: 201 },
    {
        kind: "createMovement",
        label: "categoría válida",
        body: { ...MOVEMENT, type: "EXPENSE", category: "GROCERIES" },
        legacy: 201,
    },
    { kind: "createMovement", label: "categoría nula", body: { ...MOVEMENT, category: null }, legacy: 201 },
    { kind: "createMovement", label: "destino nulo", body: { ...MOVEMENT, destinationAccountId: null }, legacy: 201 },
    { kind: "createMovement", label: "fecha nula", body: { ...MOVEMENT, date: null }, legacy: 201 },
    {
        kind: "createMovement",
        label: "fecha ISO con Z",
        body: { ...MOVEMENT, date: "2026-11-05T10:00:00.000Z" },
        legacy: 201,
    },
    {
        kind: "createMovement",
        label: "fecha ISO con desfase",
        body: { ...MOVEMENT, date: "2026-11-05T10:00:00-06:00" },
        legacy: 201,
    },
    {
        kind: "createMovement",
        label: "fecha solo día",
        body: { ...MOVEMENT, date: "2026-11-05" },
        legacy: 201,
        schema: "reject",
    },
    {
        kind: "createMovement",
        label: "fecha sin desfase",
        body: { ...MOVEMENT, date: "2026-11-05T10:00:00" },
        legacy: 201,
        schema: "reject",
    },
    {
        kind: "createMovement",
        label: "fecha en prosa que Date acepta",
        body: { ...MOVEMENT, date: "Nov 5, 2026" },
        legacy: 201,
        schema: "reject",
    },
    { kind: "createMovement", label: "fecha ilegible", body: { ...MOVEMENT, date: "mañana" }, legacy: 400 },
    { kind: "createMovement", label: "fecha numérica", body: { ...MOVEMENT, date: 1700000000000 }, legacy: 400 },
    { kind: "createMovement", label: "tipo omitido", body: { amountInCents: 5, description: "x" }, legacy: 400 },
    { kind: "createMovement", label: "tipo desconocido", body: { ...MOVEMENT, type: "REFUND" }, legacy: 400 },
    { kind: "createMovement", label: "monto cero", body: { ...MOVEMENT, amountInCents: 0 }, legacy: 400 },
    { kind: "createMovement", label: "monto decimal", body: { ...MOVEMENT, amountInCents: 1.5 }, legacy: 400 },
    { kind: "createMovement", label: "monto como texto", body: { ...MOVEMENT, amountInCents: "5" }, legacy: 400 },
    { kind: "createMovement", label: "descripción omitida", body: { type: "INCOME", amountInCents: 5 }, legacy: 400 },
    { kind: "createMovement", label: "descripción numérica", body: { ...MOVEMENT, description: 7 }, legacy: 400 },
    { kind: "createMovement", label: "descripción vacía", body: { ...MOVEMENT, description: "" }, legacy: 201 },
    { kind: "createMovement", label: "categoría desconocida", body: { ...MOVEMENT, category: "LUXURY" }, legacy: 400 },
    {
        kind: "createMovement",
        label: "destino que no es UUID",
        body: { ...MOVEMENT, type: "TRANSFER", destinationAccountId: "no-es-uuid" },
        legacy: 404,
        schema: "reject",
    },
    {
        kind: "createMovement",
        label: "destino numérico",
        body: { ...MOVEMENT, type: "TRANSFER", destinationAccountId: 7 },
        legacy: 400,
    },

    { kind: "updateMovement", label: "edición completa", body: { ...UPDATE }, legacy: 200 },
    { kind: "updateMovement", label: "categoría nula", body: { ...UPDATE, category: null }, legacy: 200 },
    { kind: "updateMovement", label: "destino nulo", body: { ...UPDATE, destinationAccountId: null }, legacy: 200 },
    { kind: "updateMovement", label: "fecha omitida", body: { ...UPDATE, date: undefined }, legacy: 400 },
    { kind: "updateMovement", label: "fecha nula", body: { ...UPDATE, date: null }, legacy: 400 },
    {
        kind: "updateMovement",
        label: "fecha solo día",
        body: { ...UPDATE, date: "2026-11-05" },
        legacy: 200,
        schema: "reject",
    },
    { kind: "updateMovement", label: "monto omitido", body: { ...UPDATE, amountInCents: undefined }, legacy: 400 },
    { kind: "updateMovement", label: "tipo omitido", body: { ...UPDATE, type: undefined }, legacy: 400 },
    { kind: "updateMovement", label: "descripción omitida", body: { ...UPDATE, description: undefined }, legacy: 400 },
    { kind: "updateMovement", label: "cuenta omitida", body: { ...UPDATE, accountId: undefined }, legacy: 400 },
    { kind: "updateMovement", label: "cuenta numérica", body: { ...UPDATE, accountId: 7 }, legacy: 400 },
    {
        kind: "updateMovement",
        label: "cuenta que no es UUID",
        body: { ...UPDATE, accountId: "no-es-uuid" },
        legacy: 404,
        schema: "reject",
    },
    { kind: "updateMovement", label: "monto decimal", body: { ...UPDATE, amountInCents: 1.5 }, legacy: 400 },
    { kind: "updateMovement", label: "categoría desconocida", body: { ...UPDATE, category: "LUXURY" }, legacy: 400 },
];
