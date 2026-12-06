import { LoanStatus } from "../../domain/enums.js";
import {
    createLoanPaymentSchema,
    createLoanSchema,
    loanListQuerySchema,
    loanPaymentListQuerySchema,
} from "../schemas/loan-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const CENTS = { type: "integer", minimum: 0, description: "Monto en centavos." };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

function pageOf(item: string): Json {
    return object({
        data: { type: "array", items: { $ref: `#/components/schemas/${item}` } },
        page: { type: "integer" },
        limit: { type: "integer" },
        total: { type: "integer" },
        totalPages: { type: "integer" },
    });
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: los préstamos cambian con cada abono y no pasan por la caché de lectura.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const BASE = "/prestamos";

export function loanOperations(): DocumentedOperation[] {
    const common = { tag: "Prestamos", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listLoans",
            summary: "Listar los préstamos de un hogar, del más nuevo al más viejo",
            success: { status: 200, schema: "LoanPage", description: "Página de préstamos", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            query: toOpenApiSchema(loanListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "createLoan",
            summary: "Registrar un préstamo entre dos miembros del hogar",
            description:
                "El prestamista y el prestatario deben ser miembros distintos del hogar (422 en otro caso). Quien registra debe ser una de las partes o gestor del hogar. El préstamo suma al saldo cruzado del hogar: el prestatario pasa a deber el monto al prestamista.",
            success: { status: 201, schema: "Loan", description: "Préstamo activo", headers: NO_STORE },
            errors: [400, 401, 403, 405, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreateLoanRequest" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getLoan",
            summary: "Consultar un préstamo (ajeno, inexistente o mal formado dan el mismo 403)",
            success: { status: 200, schema: "Loan", description: "Préstamo", headers: NO_STORE },
            errors: [401, 403, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/liquidar`,
            operationId: "liquidateLoan",
            summary: "Liquidar un préstamo: registra un abono por el saldo restante y lo deja en PAID",
            description:
                "Solo el prestamista o un gestor del hogar. Revierte del saldo cruzado el monto que faltaba; la segunda liquidación responde 409. Si antes se redujo la deuda con POST /liquidaciones/saldar, la reversión es por el saldo del préstamo y no por la deuda neta actual.",
            success: { status: 200, schema: "Loan", description: "Préstamo liquidado", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/EmptyObject" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}/abonos`,
            operationId: "listLoanPayments",
            summary: "Listar los abonos de un préstamo, del más nuevo al más viejo",
            success: {
                status: 200,
                schema: "LoanPaymentPage",
                description: "Página de abonos",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
            query: toOpenApiSchema(loanPaymentListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/abonos`,
            operationId: "createLoanPayment",
            summary: "Registrar un abono parcial o total de un préstamo",
            description:
                "Solo el prestatario o un gestor del hogar. Un monto mayor al saldo restante o un préstamo ya liquidado responden 409. Si el abono deja el saldo en cero el préstamo pasa a PAID.",
            success: {
                status: 201,
                schema: "LoanPaymentResult",
                description: "Abono registrado con el saldo y estado resultantes",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/CreateLoanPaymentRequest" },
        },
    ];
}

export function loanSchemas(): Record<string, Json> {
    const payment: Record<string, Json> = {
        id: UUID,
        loanId: UUID,
        groupId: UUID,
        amountInCents: { ...CENTS, minimum: 1 },
        paidBy: UUID,
        remainingAfterInCents: CENTS,
        createdAt: DATE_TIME,
    };
    return {
        LoanStatus: { type: "string", enum: Object.values(LoanStatus) },
        Loan: object({
            id: UUID,
            groupId: UUID,
            lenderId: UUID,
            borrowerId: UUID,
            amountInCents: { ...CENTS, minimum: 1, description: "Monto original prestado." },
            remainingInCents: { ...CENTS, description: "Saldo por pagar; 0 cuando está PAID." },
            description: { type: "string" },
            status: { $ref: "#/components/schemas/LoanStatus" },
            date: DATE_TIME,
            createdBy: UUID,
            settledAt: { ...DATE_TIME, nullable: true },
            settledBy: { ...UUID, nullable: true },
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
        }),
        LoanPage: pageOf("Loan"),
        CreateLoanRequest: toOpenApiSchema(createLoanSchema),
        LoanPayment: object(payment),
        LoanPaymentPage: pageOf("LoanPayment"),
        CreateLoanPaymentRequest: toOpenApiSchema(createLoanPaymentSchema),
        LoanPaymentResult: object({
            ...payment,
            remainingInCents: { ...CENTS, description: "Saldo del préstamo tras el abono." },
            loanStatus: { $ref: "#/components/schemas/LoanStatus" },
        }),
    };
}
