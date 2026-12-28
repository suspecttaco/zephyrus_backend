import { MY_SHARE_DIRECTIONS, MY_SHARE_ORIGINS, MY_SHARE_SOURCE_TYPES } from "../../domain/my-share.js";
import { myShareDetailQuerySchema } from "../schemas/my-share-schemas.js";
import { pageOf, toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const SIGNED_CENTS = { type: "integer" };
const CENTS = { type: "integer", minimum: 0 };

function object(props: Record<string, Json>, example?: Json): Json {
    return { type: "object", required: Object.keys(props), properties: props, ...(example && { example }) };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: la vista es personal y depende de los saldos del momento.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const PERSONAL_NOTE =
    "Es la parte del solicitante (no hay parámetro de usuario ni vista de terceros). Exige pertenecer al hogar: quien no pertenece, incluido un administrador del sistema, recibe 403; un hogar inexistente o borrado, 404 para quien pertenece. Con id mal formado se comporta como un hogar inexistente. Nunca incluye notas ni el motivo de una disputa, ni deudas ajenas.";

export function myShareOperations(): DocumentedOperation[] {
    const common = { tag: "Hogares", public: false } as const;
    return [
        {
            ...common,
            method: "get",
            path: "/grupos/{id}/mi-parte",
            operationId: "getMyShare",
            summary: "Consultar mi parte del hogar: neto, por persona, por origen y a quién pagar",
            description: `Resumen del solicitante. \`netInCents\` = \`owedToMeInCents\` - \`iOweInCents\` (positivo: me deben), neteado por contraparte igual que los saldos cruzados y con el mismo signo que /grupos/{id}/balances. \`counterparties\` lista a cada persona con neto distinto de cero por valor absoluto descendente y userId ascendente. \`byOrigin\` trae siempre las seis entradas (EXPENSE, SHOPPING_LIST, UTILITY, HOUSEHOLD_DEBT, LOAN, PAYMENT) y su neto suma \`netInCents\`; PAYMENT reúne abonos de préstamo, cobros de deudas y liquidaciones verificadas, de signo contrario a lo que reducen. \`pendingPayments\` es el plan de /grupos/{id}/deudas filtrado por el solicitante. \`reconciled\` es true cuando lo derivado de las fuentes coincide con los saldos cruzados; si una escritura concurrente lo impide tras 3 lecturas se responde 200 con false (nunca 500). Sin parámetros de consulta (cualquiera es 400). ${PERSONAL_NOTE}`,
            success: { status: 200, schema: "MyShareSummary", description: "Mi parte del hogar", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "get",
            path: "/grupos/{id}/mi-parte/detalle",
            operationId: "getMyShareDetail",
            summary: "Listar las líneas de mi parte con origen y contraparte",
            description: `Líneas paginadas, de la más nueva a la más vieja con desempate fijo (type, refId, counterpartyUserId). \`direction\`: owed_to_me (la contraparte me debe) o i_owe (yo le debo); \`amountInCents\` siempre positivo. Filtros combinables: \`origin\`, \`type\`, \`counterpartyId\` (si no es miembro devuelve página vacía), \`direction\` y \`from\`/\`to\` sobre la fecha de la línea (ISO con zona, \`from\` <= \`to\`). \`total\` cuenta las líneas filtradas. La query se valida antes de autorizar. ${PERSONAL_NOTE}`,
            success: { status: 200, schema: "MyShareLinePage", description: "Página de líneas", headers: NO_STORE },
            errors: [400, 401, 403, 404, 405],
            pathParams: ["id"],
            query: toOpenApiSchema(myShareDetailQuerySchema),
        },
    ];
}

export function myShareSchemas(): Record<string, Json> {
    return {
        MyShareOrigin: { type: "string", enum: [...MY_SHARE_ORIGINS], example: "SHOPPING_LIST" },
        MyShareSourceType: { type: "string", enum: [...MY_SHARE_SOURCE_TYPES], example: "expense" },
        MyShareLine: object(
            {
                type: { $ref: "#/components/schemas/MyShareSourceType" },
                origin: { $ref: "#/components/schemas/MyShareOrigin" },
                refId: UUID,
                counterpartyUserId: UUID,
                direction: { type: "string", enum: [...MY_SHARE_DIRECTIONS] },
                amountInCents: { type: "integer", minimum: 1 },
                description: { type: "string" },
                date: DATE_TIME,
                status: {
                    type: "string",
                    nullable: true,
                    description:
                        "Solo household_debt (ACTIVE, DISPUTED, SETTLED) y loan (ACTIVE, PAID); null en el resto.",
                },
                categoryId: { ...UUID, nullable: true, description: "Solo gastos." },
                shoppingListId: { ...UUID, nullable: true, description: "Solo origen SHOPPING_LIST." },
                shoppingListName: { type: "string", nullable: true, description: "Solo origen SHOPPING_LIST." },
            },
            {
                type: "expense",
                origin: "SHOPPING_LIST",
                refId: "7b1f2c34-5d6e-4f70-8a91-b2c3d4e5f607",
                counterpartyUserId: "0c1d2e3f-4a5b-4c6d-8e7f-a0b1c2d3e4f5",
                direction: "i_owe",
                amountInCents: 3200,
                description: "Despensa",
                date: "2026-12-05T18:00:00.000Z",
                status: null,
                categoryId: "c0000000-0000-4000-8000-000000000001",
                shoppingListId: "d1e2f3a4-b5c6-4d7e-8f90-a1b2c3d4e5f6",
                shoppingListName: "Despensa semanal",
            },
        ),
        MyShareLinePage: pageOf("MyShareLine"),
        MyShareSummary: object(
            {
                data: object({
                    groupId: UUID,
                    userId: UUID,
                    netInCents: SIGNED_CENTS,
                    iOweInCents: CENTS,
                    owedToMeInCents: CENTS,
                    counterparties: {
                        type: "array",
                        items: object({ userId: UUID, netInCents: SIGNED_CENTS }),
                    },
                    byOrigin: {
                        type: "array",
                        minItems: 6,
                        maxItems: 6,
                        items: object({
                            origin: { $ref: "#/components/schemas/MyShareOrigin" },
                            owedToMeInCents: CENTS,
                            iOweInCents: CENTS,
                            netInCents: SIGNED_CENTS,
                            lineCount: { type: "integer", minimum: 0 },
                        }),
                    },
                    pendingPayments: {
                        type: "array",
                        items: object({
                            debtorId: UUID,
                            creditorId: UUID,
                            amountInCents: { type: "integer", minimum: 1 },
                            role: { type: "string", enum: ["debtor", "creditor"] },
                        }),
                    },
                    reconciled: { type: "boolean" },
                    generatedAt: DATE_TIME,
                }),
            },
            {
                data: {
                    groupId: "5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d",
                    userId: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
                    netInCents: 4000,
                    iOweInCents: 0,
                    owedToMeInCents: 4000,
                    counterparties: [
                        { userId: "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e", netInCents: 3500 },
                        { userId: "3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f", netInCents: 500 },
                    ],
                    byOrigin: [
                        { origin: "EXPENSE", owedToMeInCents: 6000, iOweInCents: 0, netInCents: 6000, lineCount: 2 },
                        {
                            origin: "SHOPPING_LIST",
                            owedToMeInCents: 0,
                            iOweInCents: 1500,
                            netInCents: -1500,
                            lineCount: 1,
                        },
                        { origin: "UTILITY", owedToMeInCents: 0, iOweInCents: 1000, netInCents: -1000, lineCount: 1 },
                        {
                            origin: "HOUSEHOLD_DEBT",
                            owedToMeInCents: 2000,
                            iOweInCents: 0,
                            netInCents: 2000,
                            lineCount: 1,
                        },
                        { origin: "LOAN", owedToMeInCents: 0, iOweInCents: 1000, netInCents: -1000, lineCount: 1 },
                        { origin: "PAYMENT", owedToMeInCents: 0, iOweInCents: 500, netInCents: -500, lineCount: 1 },
                    ],
                    pendingPayments: [
                        {
                            debtorId: "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e",
                            creditorId: "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d",
                            amountInCents: 4000,
                            role: "creditor",
                        },
                    ],
                    reconciled: true,
                    generatedAt: "2026-12-05T18:00:00.000Z",
                },
            },
        ),
    };
}
