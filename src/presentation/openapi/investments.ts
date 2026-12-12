import { InvestmentStatus } from "../../domain/enums.js";
import {
    createInvestmentContributionSchema,
    createInvestmentReturnSchema,
    createInvestmentSchema,
    investmentContributionListQuerySchema,
    investmentListQuerySchema,
    investmentReturnListQuerySchema,
} from "../schemas/investment-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const CENTS = { type: "integer", minimum: 0, description: "Monto en centavos." };
const SIGNED_CENTS = {
    type: "integer",
    description: "Monto en centavos con signo: positivo es ganancia y negativo es pérdida.",
};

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
        description: "Siempre no-store: las inversiones cambian con cada aporte y no pasan por la caché de lectura.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const BASE = "/inversiones";

export function investmentOperations(): DocumentedOperation[] {
    const common = { tag: "Inversiones", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listInvestments",
            summary: "Listar las inversiones de un hogar, de la más nueva a la más vieja",
            success: {
                status: 200,
                schema: "InvestmentPage",
                description: "Página de inversiones",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405],
            query: toOpenApiSchema(investmentListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "createInvestment",
            summary: "Crear una inversión del hogar (solo el administrador)",
            description:
                "Solo el administrador del hogar o el global; el miembro sin rol de administrador y el lector reciben 403. `expectedReturn` es un porcentaje anual entre 0 y 1000 con a lo sumo 2 decimales. Un hogar citado que no existe responde 422.",
            success: { status: 201, schema: "Investment", description: "Inversión activa", headers: NO_STORE },
            errors: [400, 401, 403, 405, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreateInvestmentRequest" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getInvestment",
            summary: "Consultar una inversión (ajena, inexistente o mal formada dan el mismo 403)",
            success: { status: 200, schema: "Investment", description: "Inversión", headers: NO_STORE },
            errors: [401, 403, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/aportes`,
            operationId: "registerInvestmentContribution",
            summary: "Registrar un aporte propio a una inversión, descontado de una cuenta personal",
            description:
                "El aportante es siempre el usuario autenticado y debe ser miembro del hogar con permiso de escritura. El monto se descuenta de `accountId`, que debe ser una cuenta propia (cuenta ajena e inexistente dan el mismo 422). Saldo insuficiente responde 409 `insufficient_funds` y límite de crédito excedido 409 `credit_limit_exceeded` (ambos con `details[0].availableInCents` de la cuenta propia); una inversión no activa responde 409 `conflict`. La respuesta nunca incluye la cuenta ni el movimiento.",
            success: {
                status: 201,
                schema: "InvestmentContributionResult",
                description: "Aporte registrado con el total invertido resultante",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405, 409, 413, 415, 422],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/CreateInvestmentContributionRequest" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}/aportes`,
            operationId: "listInvestmentContributions",
            summary: "Listar los aportes de una inversión, del más nuevo al más viejo",
            success: {
                status: 200,
                schema: "InvestmentContributionPage",
                description: "Página de aportes",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
            query: toOpenApiSchema(investmentContributionListQuerySchema),
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/rendimientos`,
            operationId: "registerInvestmentReturn",
            summary: "Registrar el rendimiento de una inversión (solo el administrador)",
            description:
                "Registro informativo con signo (ganancia o pérdida, distinto de cero): se acumula en `totalReturnInCents` y no mueve cuentas ni saldos cruzados. Solo el administrador del hogar o el global; una inversión no activa responde 409.",
            success: {
                status: 201,
                schema: "InvestmentReturnResult",
                description: "Rendimiento registrado con el acumulado resultante",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405, 409, 413, 415],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/CreateInvestmentReturnRequest" },
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}/rendimientos`,
            operationId: "listInvestmentReturns",
            summary: "Listar los rendimientos de una inversión, del más nuevo al más viejo",
            success: {
                status: 200,
                schema: "InvestmentReturnPage",
                description: "Página de rendimientos",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
            query: toOpenApiSchema(investmentReturnListQuerySchema),
        },
    ];
}

export function investmentSchemas(): Record<string, Json> {
    const contribution: Record<string, Json> = {
        id: UUID,
        investmentId: UUID,
        groupId: UUID,
        userId: UUID,
        amountInCents: { ...CENTS, minimum: 1 },
        createdAt: DATE_TIME,
    };
    const investmentReturn: Record<string, Json> = {
        id: UUID,
        investmentId: UUID,
        groupId: UUID,
        amountInCents: SIGNED_CENTS,
        description: { type: "string", nullable: true },
        registeredBy: UUID,
        createdAt: DATE_TIME,
    };
    // Sin ejemplo, el generador de Postman toma el mínimo del rango con signo (-9007199254740991).
    const returnRequest = toOpenApiSchema(createInvestmentReturnSchema);
    const returnProperties = returnRequest.properties as Record<string, Json>;
    returnProperties.amountInCents = { ...returnProperties.amountInCents, example: 1500 };
    return {
        InvestmentStatus: { type: "string", enum: Object.values(InvestmentStatus) },
        Investment: object({
            id: UUID,
            groupId: UUID,
            name: { type: "string" },
            expectedReturn: {
                type: "number",
                nullable: true,
                minimum: 0,
                maximum: 1000,
                description: "Porcentaje anual esperado con a lo sumo 2 decimales; null si no se declaró.",
            },
            status: { $ref: "#/components/schemas/InvestmentStatus" },
            investedInCents: { ...CENTS, description: "Suma de los aportes aceptados." },
            totalReturnInCents: { ...SIGNED_CENTS, description: "Suma con signo de los rendimientos registrados." },
            date: DATE_TIME,
            createdBy: UUID,
            createdAt: DATE_TIME,
            updatedAt: DATE_TIME,
        }),
        InvestmentPage: pageOf("Investment"),
        CreateInvestmentRequest: toOpenApiSchema(createInvestmentSchema),
        InvestmentContribution: object(contribution),
        InvestmentContributionPage: pageOf("InvestmentContribution"),
        CreateInvestmentContributionRequest: toOpenApiSchema(createInvestmentContributionSchema),
        InvestmentContributionResult: object({
            ...contribution,
            investedInCents: { ...CENTS, description: "Total invertido de la inversión tras el aporte." },
        }),
        InvestmentReturn: object(investmentReturn),
        InvestmentReturnPage: pageOf("InvestmentReturn"),
        CreateInvestmentReturnRequest: returnRequest,
        InvestmentReturnResult: object({
            ...investmentReturn,
            totalReturnInCents: {
                ...SIGNED_CENTS,
                description: "Rendimiento acumulado de la inversión tras el registro.",
            },
        }),
    };
}
