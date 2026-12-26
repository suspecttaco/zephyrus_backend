import { AccountType, MovementCategory, MovementType } from "../../domain/enums.js";
import { createAccountSchema, updateAccountSchema } from "../schemas/account-schemas.js";
import { cardPaymentListQuerySchema, createCardPaymentSchema } from "../schemas/card-payment-schemas.js";
import { createMovementSchema, movementListQuerySchema, updateMovementSchema } from "../schemas/movement-schemas.js";
import { MOVEMENT_TOTALS_SCHEMA, SEARCH_TOTALS_NOTE, pageWithTotals } from "./movement-totals.js";
import { pageOf, toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const NULLABLE_INTEGER = { type: "integer", nullable: true };
const PAYMENT_DUE_DAYS = {
    type: "integer",
    minimum: 1,
    maximum: 28,
    nullable: true,
    description: "Días naturales después del corte para pagar; solo en tarjetas CREDIT con cutOffDay.",
};
const NEXT_PAYMENT_DUE_DATE = {
    type: "string",
    format: "date",
    nullable: true,
    description:
        "Fecha civil YYYY-MM-DD del límite de pago del próximo corte (próximo corte + paymentDueDays); null sin paymentDueDays.",
};
const CURRENT_PAYMENT_DUE_DATE = {
    type: "string",
    format: "date",
    nullable: true,
    description:
        "Fecha civil YYYY-MM-DD del límite de pago del corte vigente (el último corte anterior a hoy) mientras la ventana siga abierta; null si ya cerró o sin paymentDueDays.",
};
const DAYS_UNTIL_PAYMENT_DUE = {
    type: "integer",
    minimum: 0,
    nullable: true,
    description: "Días que quedan hasta currentPaymentDueDate (0 = hoy es el último día); null con la ventana cerrada.",
};
const STATEMENT_NOTE =
    " null en una tarjeta sin cutOffDay, si la franja de movimientos desborda el tope de cálculo o, en las fechas, sin paymentDueDays.";
const STATEMENT_FIELDS: Record<string, Json> = {
    statementCutOffDate: {
        type: "string",
        format: "date",
        nullable: true,
        description: `Fecha civil YYYY-MM-DD del último estado cerrado: el corte inmediatamente anterior al ciclo vigente de hoy (con NEXT el día del corte ya está cerrado; con CLOSING sigue abierto).${STATEMENT_NOTE}`,
    },
    statementDueDate: {
        type: "string",
        format: "date",
        nullable: true,
        description: `Fecha límite del último estado cerrado: statementCutOffDate + paymentDueDays.${STATEMENT_NOTE}`,
    },
    daysUntilStatementDue: {
        type: "integer",
        nullable: true,
        description: `Días de hoy a statementDueDate; negativo si el estado ya venció sin pagarse.${STATEMENT_NOTE}`,
    },
    statementBalanceInCents: {
        type: "integer",
        minimum: 0,
        nullable: true,
        description: `Saldo al corte del último estado cerrado, con piso en 0.${STATEMENT_NOTE}`,
    },
    statementPaidInCents: {
        type: "integer",
        minimum: 0,
        nullable: true,
        description: `Lo pagado del estado con transferencias hacia la tarjeta posteriores al corte (un ingreso o reembolso no cuenta como pago), sin pasar de statementBalanceInCents.${STATEMENT_NOTE}`,
    },
    payableInCents: {
        type: "integer",
        minimum: 0,
        nullable: true,
        description: `Lo que falta por pagar del último estado cerrado: nunca incluye cargos posteriores al corte ni excede la deuda cargada max(balanceInCents, 0). Ejemplo: estado cerrado el 6 dic en cero y 182483 de cargos posteriores, saldo 182483 -> payableInCents 0 y unbilledInCents 182483.${STATEMENT_NOTE}`,
    },
    unbilledInCents: {
        type: "integer",
        minimum: 0,
        nullable: true,
        description: `Deuda cargada que aún no está en un estado cerrado (cargos posteriores al corte): payableInCents + unbilledInCents = max(balanceInCents, 0).${STATEMENT_NOTE}`,
    },
};
const NULLABLE_DATE = { type: "string", format: "date", nullable: true, description: "Fecha civil YYYY-MM-DD." };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const WRITE_ERRORS = [400, 401, 403, 404, 405, 409, 413, 415] as const;
const NOT_FOUND_NOTE =
    "Un recurso de otro usuario, uno inexistente y un id mal formado responden igual (404), también al administrador global.";

export function personalFinanceOperations(): DocumentedOperation[] {
    const account = { tag: "Cuentas", public: false } as const;
    const movement = { tag: "Movimientos", public: false } as const;
    const ACCOUNT = "/accounts/{id}";
    const MOVEMENTS = "/accounts/{accountId}/movements";
    const MOVEMENT = `${MOVEMENTS}/{movementId}`;
    return [
        {
            ...account,
            method: "get",
            path: "/accounts",
            operationId: "listAccounts",
            summary: "Listar las cuentas del usuario autenticado",
            description: "Arreglo sin paginar con solo las cuentas propias.",
            success: { status: 200, schema: "AccountList", description: "Cuentas propias" },
            errors: [401, 405],
        },
        {
            ...account,
            method: "post",
            path: "/accounts",
            operationId: "createAccount",
            summary: "Crear una cuenta propia",
            description:
                "El dueño es el usuario del token; userId no se acepta en el cuerpo. paymentDueDays (entero 1 a 28, opcional) fija los días naturales para pagar después del corte y solo se acepta en una tarjeta CREDIT con cutOffDay; en cualquier otro caso, o fuera de rango, responde 400.",
            success: { status: 201, schema: "Account", description: "Cuenta creada" },
            errors: [400, 401, 403, 405, 409, 413, 415],
            body: { $ref: "#/components/schemas/CreateAccountRequest" },
        },
        {
            ...account,
            method: "get",
            path: ACCOUNT,
            operationId: "getAccount",
            summary: "Obtener una cuenta propia",
            description: NOT_FOUND_NOTE,
            success: { status: 200, schema: "Account", description: "Cuenta" },
            errors: [401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...account,
            method: "get",
            path: "/cuentas/cortes",
            operationId: "listCardCutoffs",
            summary: "Listar los próximos cortes de las cuentas propias con fecha de corte",
            description: `Arreglo sin paginar y sin envelope, con una fila por cuenta propia que tenga cutOffDay (de cualquier tipo), ordenado por nextCutOffDate y luego por name y accountId; [] si ninguna lo tiene. La fecha de hoy es la civil en la zona del usuario (\`timeZone\` de sus preferencias; \`America/Mexico_City\` por defecto): un corte que cae hoy es el próximo (daysUntilCutOff = 0) y un día 29, 30 o 31 en un mes corto se ajusta a su último día. dias (0 a 366) limita a las cuentas con daysUntilCutOff <= dias. Solo devuelve cuentas del propio usuario, también al administrador global y al lector (lista vacía si no tiene). Con paymentDueDays cada fila trae nextPaymentDueDate (próximo corte + paymentDueDays), currentPaymentDueDate y daysUntilPaymentDue (la ventana de pago del último corte anterior a hoy, abierta hasta su fecha límite inclusive; la misma zona del usuario); sin paymentDueDays (o en débito) los cuatro campos son null, y dias sigue filtrando solo por daysUntilCutOff. El aviso con plazo menciona los días y la fecha límite en su mensaje. Los avisos de pago con anticipación llegan a la bandeja como notificaciones CARD_CUTOFF_REMINDER (GET /notificaciones), una por tarjeta y fecha de corte. Cada fila trae además el último estado cerrado (statementCutOffDate, statementDueDate, daysUntilStatementDue) y lo que se debe por él: statementBalanceInCents (saldo al corte), statementPaidInCents (pagos posteriores al corte: solo las transferencias hacia la tarjeta; un ingreso o reembolso no es pago), payableInCents (lo que falta pagar de ese estado, sin cargos posteriores al corte) y unbilledInCents (lo cargado después del corte); los campos anteriores (balanceInCents, currentPaymentDueDate, nextPaymentDueDate...) no cambian. Se calcula con una sola lectura de movimientos para todas las tarjetas; si supera el tope, los siete campos son null. Cualquier otro parámetro de consulta, o dias inválido o repetido, responde 400.`,
            success: { status: 200, schema: "CardCutoffList", description: "Próximos cortes propios" },
            errors: [400, 401, 405],
            query: {
                type: "object",
                properties: { dias: { type: "integer", minimum: 0, maximum: 366 } },
            },
        },
        {
            ...account,
            method: "get",
            path: "/cuentas/{id}/resumen",
            operationId: "getAccountSummary",
            summary: "Resumen de una cuenta propia: saldo, crédito disponible, deuda total y próximas parcialidades",
            description: `En una tarjeta (CREDIT), balanceInCents es la deuda ya cargada (negativa si hay saldo a favor, que se muestra en balanceInFavorInCents); installmentDebtInCents es la reserva: la deuda restante de las compras a plazos activas aún no cargada; totalDebtInCents = max(balanceInCents, 0) + installmentDebtInCents, por lo que cargar una mensualidad no la cambia; availableCreditInCents = límite - max(saldo, 0) - reserva. En DEBIT y CASH totalDebtInCents es 0 y los campos de crédito son null. nextCutOffDate y daysUntilCutOff dan el próximo corte (null sin cutOffDay; ver GET /cuentas/cortes). paymentDueDays, nextPaymentDueDate, currentPaymentDueDate y daysUntilPaymentDue describen la ventana de pago tras el corte (null sin paymentDueDays; ver GET /cuentas/cortes). pendingInstallments lista solo compras activas, por fecha de alta y luego por id; nextInstallmentsTotalInCents suma lo que se cargará hasta la próxima apertura de ciclo, incluida (compras con nextChargeDate no posterior a ella, también las vencidas sin procesar, cada una por su nextChargeAmountInCents; sin cutOffDay, hasta el próximo día de cargo); la deuda restante de una compra descuenta el abono parcial de un adelanto por monto. owedToMeInCents suma lo que otras personas aún te deben de tus deudas personales ACTIVE ligadas a la cuenta (incluye préstamos de efectivo en DEBIT y CASH) y ownShareInCents = max(0, totalDebtInCents - owedToMeInCents) solo en CREDIT (null en DEBIT y CASH, sin restar el saldo); ambas son informativas y no cambian las demás cifras. Es una lectura sin caché: la cuenta, las compras y las deudas se leen sin bloqueo, no en una instantánea transaccional. No acepta parámetros de consulta (400). ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "AccountSummary", description: "Resumen de la cuenta" },
            errors: [400, 401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...account,
            method: "post",
            path: "/cuentas/{id}/pagos",
            operationId: "registerCardPayment",
            summary:
                "Abonar parcial o totalmente a una tarjeta de crédito propia desde una cuenta de débito o efectivo",
            description: `Crea en una sola transacción un movimiento TRANSFER (sin categoría) de la cuenta de origen sourceAccountId a la tarjeta {id}, resta amountInCents del origen y de la deuda cargada de la tarjeta y emite movement.created. Sin description, el movimiento se describe «Pago de tarjeta: <nombre de la tarjeta>». El origen debe ser una cuenta propia DEBIT o CASH. El pago nunca es ingreso ni gasto: GET /reportes/mensual lo suma solo en cardPayments. Es de monto libre y se aplica al saldo de la tarjeta, no a compras individuales ni a la mensualidad de una compra a meses: la reserva de compras a meses no es deuda pagable y su mensualidad se sigue cobrando completa en su ciclo. Tope: amountInCents no puede superar la deuda cargada max(balanceInCents, 0) de la tarjeta; el máximo pagable es esa deuda (consúltala en GET /accounts/{id} o /cuentas/{id}/resumen) y un pago exacto deja el saldo en 0. Responde 409 sin cambios en cada rechazo: tarjeta que no es CREDIT, origen CREDIT o igual a la tarjeta, tarjeta sin deuda, o monto mayor que la deuda (409 \`conflict\` de mensaje fijo, sin el máximo), y saldo del origen insuficiente (409 \`insufficient_funds\` con \`details[0].availableInCents\` del origen). Sin Idempotency-Key: dos envíos iguales son dos pagos mientras quepan en la deuda, y repetir un pago total responde 409. Un aviso de corte ya emitido no se retira. La transferencia ordinaria por POST /accounts/{accountId}/movements sigue existiendo sin tope. Orden de validación: 400 (cuerpo o id) antes que 404 (tarjeta u origen que no son propios, también al administrador global) y 409. ${NOT_FOUND_NOTE}`,
            success: {
                status: 201,
                schema: "CardPaymentResult",
                description: "Pago registrado con los saldos resultantes",
            },
            errors: WRITE_ERRORS,
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/CardPaymentRequest" },
        },
        {
            ...account,
            method: "get",
            path: "/cuentas/{id}/pagos",
            operationId: "listCardPayments",
            summary: "Listar los pagos recibidos por una tarjeta de crédito propia",
            description: `Página { data, page, limit, total, totalPages } con las transferencias entrantes a la tarjeta, también las creadas por POST /accounts/{accountId}/movements antes de existir esta ruta. Orden por defecto: date descendente con id como desempate estable; sortBy admite id, date, amountInCents y createdAt; from se incluye y to se excluye (ISO con zona). Una página mayor que totalPages responde 200 con data vacío. Una consulta inválida o desconocida responde 400 antes de comprobar la propiedad de la cuenta; una cuenta propia que no es CREDIT responde 409. Es una lectura sin caché. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "CardPaymentPage", description: "Página de pagos de la tarjeta" },
            errors: [400, 401, 404, 405, 409],
            pathParams: ["id"],
            query: toOpenApiSchema(cardPaymentListQuerySchema),
        },
        {
            ...account,
            method: "put",
            path: ACCOUNT,
            operationId: "updateAccount",
            summary: "Actualizar nombre, límite de crédito, día de corte y días para pagar de una cuenta propia",
            description: `El tipo es inmutable: si llega y difiere del actual responde 409. paymentDueDays (1 a 28) se conserva si se omite y se borra con null; en una cuenta que no es CREDIT, sin cutOffDay resultante, o al quitar cutOffDay conservando paymentDueDays, responde 409; un valor fuera de rango o no entero responde 400. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "Account", description: "Cuenta actualizada" },
            errors: WRITE_ERRORS,
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/UpdateAccountRequest" },
        },
        {
            ...account,
            method: "delete",
            path: ACCOUNT,
            operationId: "deleteAccount",
            summary: "Eliminar una cuenta propia sin movimientos, compras a meses ni saldo",
            description: `Con dependencias o saldo responde 409. ${NOT_FOUND_NOTE}`,
            success: { status: 204, description: "Cuenta eliminada" },
            errors: [401, 403, 404, 405, 409],
            pathParams: ["id"],
        },
        {
            ...movement,
            method: "get",
            path: MOVEMENTS,
            operationId: "listAccountMovements",
            summary: "Listar los movimientos de una cuenta propia",
            description: `Página de movimientos de la cuenta con la forma { data, page, limit, total, totalPages }. Orden por defecto: date descendente, con desempate por orden de inserción; sortBy admite id, date, amountInCents y createdAt. Los filtros type, category, from y to se combinan con AND; from se incluye y to se excluye. ${SEARCH_TOTALS_NOTE} Una transferencia aparece en la lista de ambas cuentas (origen y destino); \`GET /movimientos\` la devuelve una sola vez con los nombres de las dos cuentas. Una página mayor que totalPages responde 200 con data vacío. Una consulta inválida responde 400 antes de comprobar la propiedad de la cuenta. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "MovementPage", description: "Página de movimientos de la cuenta" },
            errors: [400, 401, 404, 405],
            pathParams: ["accountId"],
            query: toOpenApiSchema(movementListQuerySchema),
        },
        {
            ...movement,
            method: "post",
            path: MOVEMENTS,
            operationId: "createMovement",
            summary: "Registrar un ingreso, gasto o transferencia en una cuenta propia",
            description: `La cuenta destino de una transferencia también debe ser propia; una ajena responde 404. Saldo insuficiente en una cuenta que no es de crédito: 409 \`insufficient_funds\`; cargo que supera el límite de una tarjeta: 409 \`credit_limit_exceeded\`; ambos con \`details[0] = { field: "amountInCents", message, availableInCents }\` del propio dueño (el saldo, o el crédito libre, en el paso que falla). TRANSFER sin destino, con la misma cuenta o con categoría, y destino en un ingreso o gasto, responden 400 \`invalid_request\` con \`details\` de un campo (\`destinationAccountId\` o \`category\`), antes del 404 y de todo 409. ${NOT_FOUND_NOTE}`,
            success: { status: 201, schema: "Movement", description: "Movimiento registrado" },
            errors: WRITE_ERRORS,
            pathParams: ["accountId"],
            body: { $ref: "#/components/schemas/CreateMovementRequest" },
        },
        {
            ...movement,
            method: "get",
            path: MOVEMENT,
            operationId: "getMovement",
            summary: "Obtener un movimiento de una cuenta propia",
            description: NOT_FOUND_NOTE,
            success: { status: 200, schema: "Movement", description: "Movimiento" },
            errors: [401, 404, 405],
            pathParams: ["accountId", "movementId"],
        },
        {
            ...movement,
            method: "put",
            path: MOVEMENT,
            operationId: "updateMovement",
            summary: "Reemplazar un movimiento de una cuenta propia",
            description: `Reaplica los saldos de las cuentas afectadas (los abonos antes que los cargos; el disponible reportado es el del paso que falla). Saldo insuficiente en una cuenta que no es de crédito: 409 \`insufficient_funds\`; cargo que supera el límite de una tarjeta: 409 \`credit_limit_exceeded\`; ambos con \`details[0] = { field: "amountInCents", message, availableInCents }\` del propio dueño (el saldo, o el crédito libre, en el paso que falla). TRANSFER sin destino, con la misma cuenta o con categoría, y destino en un ingreso o gasto, responden 400 \`invalid_request\` con \`details\` de un campo (\`destinationAccountId\` o \`category\`), antes del 404 y de todo 409. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "Movement", description: "Movimiento actualizado" },
            errors: WRITE_ERRORS,
            pathParams: ["accountId", "movementId"],
            body: { $ref: "#/components/schemas/UpdateMovementRequest" },
        },
        {
            ...movement,
            method: "delete",
            path: MOVEMENT,
            operationId: "deleteMovement",
            summary: "Eliminar un movimiento de una cuenta propia y revertir su efecto en el saldo",
            description: `Si revertir un ingreso deja la cuenta sin saldo responde 409 \`insufficient_funds\` con \`details[0].availableInCents\` y no cambia nada. ${NOT_FOUND_NOTE}`,
            success: { status: 204, description: "Movimiento eliminado" },
            errors: [401, 403, 404, 405, 409],
            pathParams: ["accountId", "movementId"],
        },
        {
            tag: "Compras a meses",
            public: false,
            method: "post",
            path: "/installment-purchases/{id}/cancel",
            operationId: "cancelInstallmentPurchase",
            summary: "Cancelar una compra a meses propia",
            description: `Una compra ya cancelada o liquidada responde 409. Libera la reserva y, si ya hubo mensualidades cargadas o adelantadas, abona su importe con un movimiento INCOME "Reembolso: <descripción>" sin borrar ni editar los cargos hechos (un reembolso mayor que la deuda deja saldo a favor). No es un ingreso real del usuario: es el abono que anula lo cargado. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "InstallmentPurchase", description: "Compra cancelada" },
            errors: WRITE_ERRORS,
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/EmptyObject" },
        },
    ];
}

export function personalFinanceSchemas(): Record<string, Json> {
    const account = object({
        id: UUID,
        userId: UUID,
        name: { type: "string" },
        type: { type: "string", enum: Object.values(AccountType) },
        balanceInCents: { type: "integer" },
        creditLimitInCents: NULLABLE_INTEGER,
        availableCreditInCents: NULLABLE_INTEGER,
        cutOffDay: NULLABLE_INTEGER,
        paymentDueDays: PAYMENT_DUE_DAYS,
        cutOffDayPurchaseCycle: {
            type: "string",
            enum: ["NEXT", "CLOSING", null],
            nullable: true,
            description:
                "Ciclo al que entra una compra a meses hecha el día del corte: NEXT (el siguiente) o CLOSING (el que cierra ese día). Solo tiene efecto en tarjetas con cutOffDay; null en el resto de cuentas.",
        },
        installmentReservedInCents: {
            type: "integer",
            minimum: 0,
            description:
                "Crédito reservado por compras a meses activas (deuda aún no cargada); 0 fuera de CREDIT. availableCreditInCents = límite - max(saldo, 0) - reserva.",
        },
        createdAt: DATE_TIME,
    });
    const movement = object({
        id: UUID,
        accountId: UUID,
        destinationAccountId: { ...UUID, nullable: true },
        type: { type: "string", enum: Object.values(MovementType) },
        amountInCents: { type: "integer", minimum: 1 },
        category: { type: "string", enum: [...Object.values(MovementCategory), null], nullable: true },
        description: { type: "string" },
        date: DATE_TIME,
        createdAt: DATE_TIME,
        postedDate: {
            ...NULLABLE_DATE,
            description:
                "Fecha civil en que el banco asienta el movimiento; null si es la misma del pago. No aplica a TRANSFER. En una tarjeta con corte, el ciclo al que cuenta se deriva de esta fecha.",
        },
        recurringPaymentId: {
            ...UUID,
            nullable: true,
            description: "Pago recurrente cuya ocurrencia confirmó este egreso; null en cualquier otro.",
        },
        occurrenceDate: { ...NULLABLE_DATE, description: "Fecha civil de la ocurrencia confirmada; null sin vínculo." },
        receivable: {
            type: "array",
            description: "Deudas personales no anuladas cuyo origen es este movimiento (gasto o salida de préstamo).",
            items: object({
                debtId: UUID,
                contactName: { type: "string" },
                amountInCents: { type: "integer", minimum: 1 },
                remainingInCents: { type: "integer", minimum: 0 },
                status: { type: "string", enum: ["ACTIVE", "SETTLED"] },
            }),
        },
        reimbursement: {
            ...object({
                debtId: UUID,
                collectionId: UUID,
                kind: { type: "string", enum: ["EXPENSE", "CASH_LOAN"] },
            }),
            nullable: true,
            description: "Presente en el INCOME que creó el cobro de una deuda personal; null en cualquier otro.",
        },
        cashLoan: {
            ...object({ debtId: UUID }),
            nullable: true,
            description: "Presente en la salida de un préstamo de efectivo; null en cualquier otro.",
        },
    });
    const purchase = object({
        id: UUID,
        accountId: UUID,
        description: { type: "string" },
        totalAmountInCents: { type: "integer" },
        totalInstallments: { type: "integer" },
        paidInstallments: { type: "integer" },
        advancedInstallments: { type: "integer" },
        monthlyPaymentInCents: { type: "integer" },
        partialPaidInCents: {
            type: "integer",
            minimum: 0,
            description:
                "Abono ya aplicado a la última mensualidad restante (menor que la mensualidad); lo deja un adelanto por monto.",
        },
        nextChargeAmountInCents: {
            type: "integer",
            minimum: 1,
            description:
                "Lo que cargará la próxima apertura de ciclo: la mensualidad, o mensualidad menos abono parcial cuando solo queda la última.",
        },
        remainingInstallments: { type: "integer" },
        remainingDebtInCents: {
            type: "integer",
            description: "Mensualidad por mensualidades restantes menos el abono parcial.",
        },
        active: { type: "boolean" },
        status: { type: "string", enum: ["ACTIVE", "SETTLED", "CANCELLED"] },
        nextChargeDate: {
            ...NULLABLE_DATE,
            description: "Fecha civil del próximo cargo automático; null si la compra ya no está activa.",
        },
        startDate: DATE_TIME,
        createdAt: DATE_TIME,
        postedDate: {
            ...NULLABLE_DATE,
            description:
                "Fecha de asiento indicada para la compra; null si es la del día de alta. La mensualidad 1 se fecha en ella y las siguientes al abrir cada ciclo posterior.",
        },
    });
    const pendingInstallment = {
        ...object({
            purchaseId: UUID,
            description: { type: "string" },
            totalInstallments: { type: "integer" },
            paidInstallments: { type: "integer" },
            advancedInstallments: { type: "integer" },
            remainingInstallments: { type: "integer" },
            monthlyPaymentInCents: { type: "integer" },
            partialPaidInCents: { type: "integer", minimum: 0 },
            nextChargeAmountInCents: { type: "integer", minimum: 1 },
            remainingDebtInCents: { type: "integer" },
            startDate: DATE_TIME,
            nextChargeDate: NULLABLE_DATE,
        }),
        additionalProperties: false,
    };
    const accountSummary = {
        ...object({
            accountId: UUID,
            name: { type: "string" },
            type: { type: "string", enum: Object.values(AccountType) },
            balanceInCents: { type: "integer" },
            balanceInFavorInCents: {
                type: "integer",
                minimum: 0,
                description: "max(-saldo, 0): abono que excede la deuda de una tarjeta (p. ej. por un reembolso).",
            },
            creditLimitInCents: NULLABLE_INTEGER,
            availableCreditInCents: NULLABLE_INTEGER,
            installmentDebtInCents: { type: "integer", minimum: 0 },
            totalDebtInCents: { type: "integer" },
            cutOffDay: NULLABLE_INTEGER,
            nextCutOffDate: NULLABLE_DATE,
            daysUntilCutOff: { type: "integer", minimum: 0, nullable: true },
            paymentDueDays: PAYMENT_DUE_DAYS,
            nextPaymentDueDate: NEXT_PAYMENT_DUE_DATE,
            currentPaymentDueDate: CURRENT_PAYMENT_DUE_DATE,
            daysUntilPaymentDue: DAYS_UNTIL_PAYMENT_DUE,
            nextInstallmentsTotalInCents: { type: "integer", minimum: 0 },
            pendingInstallments: { type: "array", items: { $ref: "#/components/schemas/PendingInstallment" } },
            owedToMeInCents: {
                type: "integer",
                minimum: 0,
                description:
                    "Lo que otras personas aún te deben de las deudas personales ACTIVE ligadas a esta cuenta (gastos, compras a plazos y préstamos de efectivo), lo pendiente hoy: suma de lo que resta de cada deuda; las liquidadas, las canceladas y las de otra cuenta, otro usuario u hogar no cuentan. Es informativo: no cambia ninguna otra cifra y no se suma a owed.*. Las lecturas no forman una instantánea.",
            },
            ownShareInCents: {
                type: "integer",
                minimum: 0,
                nullable: true,
                description:
                    "Tu parte de la deuda de la tarjeta: max(0, totalDebtInCents - owedToMeInCents), con piso en 0. null en DEBIT y CASH: no hay parte propia ni se resta el saldo.",
            },
        }),
        additionalProperties: false,
    };
    const cardCutoff = {
        ...object({
            accountId: UUID,
            name: { type: "string" },
            type: { type: "string", enum: Object.values(AccountType) },
            cutOffDay: { type: "integer", minimum: 1, maximum: 31 },
            nextCutOffDate: {
                type: "string",
                format: "date",
                description: "Fecha civil YYYY-MM-DD del próximo corte.",
            },
            daysUntilCutOff: { type: "integer", minimum: 0 },
            balanceInCents: { type: "integer" },
            creditLimitInCents: NULLABLE_INTEGER,
            availableCreditInCents: NULLABLE_INTEGER,
            installmentsDueAtCutOffInCents: {
                type: "integer",
                minimum: 0,
                description:
                    "Mensualidades de compras a meses activas que se cargarán hasta la próxima apertura de ciclo, incluida (también las vencidas sin procesar); sin corte, hasta el próximo día de cargo.",
            },
            paymentDueDays: PAYMENT_DUE_DAYS,
            nextPaymentDueDate: NEXT_PAYMENT_DUE_DATE,
            currentPaymentDueDate: CURRENT_PAYMENT_DUE_DATE,
            daysUntilPaymentDue: DAYS_UNTIL_PAYMENT_DUE,
            ...STATEMENT_FIELDS,
        }),
        additionalProperties: false,
    };
    const cardPayment = object({
        id: UUID,
        sourceAccountId: UUID,
        amountInCents: { type: "integer", minimum: 1 },
        description: { type: "string" },
        date: DATE_TIME,
        createdAt: DATE_TIME,
    });
    const cardPaymentResult = object({
        payment: { $ref: "#/components/schemas/Movement" },
        card: object({
            accountId: UUID,
            balanceInCents: { type: "integer", description: "Deuda cargada que queda tras el pago." },
            balanceInFavorInCents: { type: "integer", minimum: 0 },
            availableCreditInCents: NULLABLE_INTEGER,
            installmentReservedInCents: { type: "integer", minimum: 0 },
        }),
        sourceAccount: object({ accountId: UUID, balanceInCents: { type: "integer" } }),
    });
    return {
        Account: account,
        CardPayment: cardPayment,
        CardPaymentPage: pageOf("CardPayment"),
        CardPaymentRequest: toOpenApiSchema(createCardPaymentSchema),
        CardPaymentResult: cardPaymentResult,
        AccountSummary: accountSummary,
        CardCutoff: cardCutoff,
        CardCutoffList: { type: "array", items: { $ref: "#/components/schemas/CardCutoff" } },
        PendingInstallment: pendingInstallment,
        AccountList: { type: "array", items: { $ref: "#/components/schemas/Account" } },
        Movement: movement,
        MovementPage: pageWithTotals("Movement"),
        MovementTotals: MOVEMENT_TOTALS_SCHEMA,
        InstallmentPurchase: purchase,
        CreateAccountRequest: toOpenApiSchema(createAccountSchema),
        UpdateAccountRequest: toOpenApiSchema(updateAccountSchema),
        CreateMovementRequest: toOpenApiSchema(createMovementSchema),
        UpdateMovementRequest: toOpenApiSchema(updateMovementSchema),
    };
}
