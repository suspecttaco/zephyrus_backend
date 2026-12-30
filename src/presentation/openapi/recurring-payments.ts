import { CATEGORY_ASSIGNMENT_NOTE, PERSONAL_CATEGORY } from "./personal-category.js";
import { RecurringFrequency } from "../../domain/enums.js";
import {
    confirmRecurringPaymentSchema,
    occurrencesQuerySchema,
    recurringPaymentListQuerySchema,
    recurringPaymentSchema,
} from "../schemas/recurring-payment-schemas.js";
import { pageOf, toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const CIVIL_DATE = { type: "string", format: "date", description: "Fecha civil YYYY-MM-DD." };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: los pagos recurrentes son personales y cambian con cada operación.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const NOT_FOUND_NOTE =
    "Un pago o una cuenta de otro usuario, inexistentes o con id mal formado responden igual (404), también al administrador del sistema.";

const REMINDER_NOTE =
    "El pago recurrente es un recordatorio: no cobra solo ni avisa. El calendario se calcula y solo la confirmación crea un movimiento.";

const BASE = "/pagos-recurrentes";

export function recurringPaymentOperations(): DocumentedOperation[] {
    const common = { tag: "PagosRecurrentes", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listRecurringPayments",
            summary: "Listar los pagos recurrentes del usuario autenticado",
            description: `${REMINDER_NOTE} Solo los propios. Filtros: \`accountId\`, \`frequency\` y \`category\`; \`sortBy\` admite name (por omisión), amountInCents, createdAt e id, con desempate por id. \`nextDueDate\` es la primera ocurrencia sin confirmar desde hoy.`,
            success: {
                status: 200,
                schema: "RecurringPaymentPage",
                description: "Página de pagos recurrentes",
                headers: NO_STORE,
            },
            errors: [400, 401, 404, 405],
            query: toOpenApiSchema(recurringPaymentListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "createRecurringPayment",
            summary: "Dar de alta un pago recurrente",
            description: `${REMINDER_NOTE} \`WEEKLY\` usa \`payDay\` 1 (lunes) a 7 (domingo); \`MONTHLY\` el día 1 a 31 de cada mes, ajustado al último día en meses cortos; \`YEARLY\` exige \`payMonth\` y un día válido para ese mes (29 de febrero cae el 28 en años no bisiestos). \`startDate\` es hoy por omisión. \`processingDays\` (0 a 10) es la demora entre el pago y el asiento en el banco. Superar 100 pagos por usuario responde 409. ${CATEGORY_ASSIGNMENT_NOTE} ${NOT_FOUND_NOTE}`,
            success: { status: 201, schema: "RecurringPayment", description: "Pago creado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 422],
            body: { $ref: "#/components/schemas/RecurringPaymentRequest" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/ocurrencias`,
            operationId: "listRecurringPaymentOccurrences",
            summary: "Calendario de ocurrencias de un rango",
            description: `Rango \`[from, to)\` con \`from < to\` y a lo sumo 366 días; filtros \`accountId\` y \`paymentId\`. Ordena por fecha, con el pago como desempate. \`status\` es CONFIRMED (con \`movementId\`, el monto real del movimiento y \`posting\`), OVERDUE (anterior a hoy, sin confirmar) o UPCOMING; las dos últimas llevan \`movementId\` y \`posting\` nulos y el monto del pago. Solo lectura. Contrato para el resumen de próximos pagos y la vista por ciclo: los próximos pagos salen de este listado (UPCOMING y OVERDUE; \`date\` es la fecha límite funcional); la vista por ciclo asigna una ocurrencia proyectada (sin confirmar) al corte que da \`statementCutOffFor(cuenta, date + processingDays)\` y un movimiento real al corte de \`postedDate\` (o de la fecha de pago si no hay), marcando \`shiftedToNextCycle\` cuando difieren. ${REMINDER_NOTE}`,
            success: {
                status: 200,
                schema: "RecurringPaymentOccurrencePage",
                description: "Página de ocurrencias",
                headers: NO_STORE,
            },
            errors: [400, 401, 404, 405],
            query: toOpenApiSchema(occurrencesQuerySchema),
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getRecurringPayment",
            summary: "Consultar un pago recurrente propio",
            description: NOT_FOUND_NOTE,
            success: { status: 200, schema: "RecurringPayment", description: "Pago", headers: NO_STORE },
            errors: [401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "put",
            path: `${BASE}/{id}`,
            operationId: "updateRecurringPayment",
            summary: "Reemplazar un pago recurrente propio",
            description: `Reemplazo completo: \`category\` y \`processingDays\` omitidos quedan en null y 0; \`startDate\` omitida conserva la actual. Los movimientos ya confirmados no cambian. ${CATEGORY_ASSIGNMENT_NOTE} Repetir la categoría actual no la vuelve a validar. ${NOT_FOUND_NOTE}`,
            success: { status: 200, schema: "RecurringPayment", description: "Pago actualizado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 413, 415, 422],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/RecurringPaymentRequest" },
        },
        {
            ...common,
            method: "delete",
            path: `${BASE}/{id}`,
            operationId: "deleteRecurringPayment",
            summary: "Dar de baja un pago recurrente propio",
            description: `Los movimientos ya confirmados se conservan y quedan desvinculados. ${NOT_FOUND_NOTE}`,
            success: { status: 204, description: "Pago eliminado", headers: NO_STORE },
            errors: [401, 403, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/confirmaciones`,
            operationId: "confirmRecurringPayment",
            summary: "Confirmar una ocurrencia: crea el egreso y aplica el saldo",
            description: `Crea en una transacción un EXPENSE en la cuenta de cargo, vinculado a la ocurrencia, y responde el movimiento, su \`posting\` y el saldo de la cuenta. La ocurrencia debe estar en el calendario y no pasar de la primera \`>= hoy\`; si no, 409. Confirmar dos veces la misma ocurrencia, o sin saldo o crédito suficiente, responde 409 sin cambios. \`paidAt\` es la fecha de pago (ahora por omisión); \`postedDate\` es la fecha de asiento (por omisión, el pago más \`processingDays\`) y debe estar entre el día del pago y 30 días después. En una tarjeta con corte, \`posting.statement\` indica el corte al que cuenta el cargo y si \`shiftedToNextCycle\` lo pasó al ciclo siguiente. ${NOT_FOUND_NOTE} El saldo insuficiente responde 409 \`insufficient_funds\` y el límite de la tarjeta excedido 409 \`credit_limit_exceeded\`, ambos con \`details[0].availableInCents\`.`,
            success: {
                status: 201,
                schema: "RecurringPaymentConfirmation",
                description: "Ocurrencia confirmada",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/RecurringPaymentConfirmationRequest" },
        },
    ];
}

export function recurringPaymentSchemas(): Record<string, Json> {
    const statementCycle = object({
        cutOffDate: { ...CIVIL_DATE, description: "Corte al que cuenta el cargo según la fecha de asiento." },
        paymentDueDate: { ...CIVIL_DATE, nullable: true, description: "Corte más paymentDueDays; null sin ese dato." },
        paidDateCutOffDate: { ...CIVIL_DATE, description: "Corte que habría contado con la fecha de pago." },
        shiftedToNextCycle: { type: "boolean", description: "true si el asiento pasó el cargo a un ciclo posterior." },
    });
    const posting = object({
        status: { type: "string", enum: ["IN_PROCESS", "POSTED"], description: "IN_PROCESS si postedDate > hoy." },
        paidDate: CIVIL_DATE,
        postedDate: { ...CIVIL_DATE, description: "Fecha de asiento efectiva; la de pago si no hay demora." },
        statement: {
            ...statementCycle,
            nullable: true,
            description: "Solo en tarjetas CREDIT con cutOffDay; null en el resto.",
        },
    });
    return {
        RecurringPayment: object({
            id: UUID,
            name: { type: "string", minLength: 1, maxLength: 200 },
            amountInCents: { type: "integer", minimum: 1 },
            frequency: { type: "string", enum: Object.values(RecurringFrequency) },
            payDay: { type: "integer", minimum: 1, maximum: 31 },
            payMonth: { type: "integer", minimum: 1, maximum: 12, nullable: true },
            startDate: CIVIL_DATE,
            accountId: UUID,
            category: { ...PERSONAL_CATEGORY, nullable: true },
            processingDays: { type: "integer", minimum: 0, maximum: 10 },
            nextDueDate: { ...CIVIL_DATE, description: "Primera ocurrencia sin confirmar desde hoy." },
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
        }),
        RecurringPaymentPage: pageOf("RecurringPayment"),
        RecurringPaymentRequest: {
            ...toOpenApiSchema(recurringPaymentSchema),
            example: {
                name: "Internet",
                amountInCents: 59900,
                frequency: "MONTHLY",
                payDay: 12,
                startDate: "2026-12-01",
                accountId: "3fa85f64-5717-4562-b3fc-2c963f66afa6",
                category: "UTILITIES",
                processingDays: 4,
            },
        },
        RecurringPaymentOccurrence: object({
            paymentId: UUID,
            name: { type: "string" },
            date: CIVIL_DATE,
            amountInCents: { type: "integer", minimum: 1 },
            accountId: UUID,
            category: { ...PERSONAL_CATEGORY, nullable: true },
            status: { type: "string", enum: ["CONFIRMED", "OVERDUE", "UPCOMING"] },
            movementId: { ...UUID, nullable: true },
            posting: { ...posting, nullable: true },
        }),
        RecurringPaymentOccurrencePage: pageOf("RecurringPaymentOccurrence"),
        RecurringPaymentConfirmationRequest: {
            ...toOpenApiSchema(confirmRecurringPaymentSchema),
            example: { occurrenceDate: "2026-12-12", postedDate: "2026-12-16" },
        },
        RecurringPaymentConfirmation: object({
            movement: { $ref: "#/components/schemas/Movement" },
            posting: { $ref: "#/components/schemas/Posting" },
            account: object({
                accountId: UUID,
                balanceInCents: { type: "integer" },
                availableCreditInCents: { type: "integer", nullable: true },
            }),
        }),
        Posting: posting,
        StatementCycle: statementCycle,
    };
}
