import {
    advanceByAmountSchema,
    advanceByCountSchema,
    createInstallmentPurchaseSchema,
    installmentPurchaseListQuerySchema,
} from "../schemas/installment-purchase-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const UUID = { type: "string", format: "uuid" };
const COUNT_PAIR = { $ref: "#/components/schemas/InstallmentCountPair" };

const BASE = "/compras-plazos";
const NOT_FOUND_NOTE =
    "Una compra de otro usuario, una inexistente y un id mal formado responden igual (404), también al administrador global.";
const ACTION_ERRORS = [400, 401, 403, 404, 405, 409, 413, 415] as const;

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: saldos y contadores cambian con cada pago y no pasan por la caché de lectura.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

export function installmentPurchaseOperations(): DocumentedOperation[] {
    const common = { tag: "Compras a meses", public: false } as const;
    return [
        {
            ...common,
            method: "post",
            path: BASE,
            operationId: "createInstallmentPurchase",
            summary: "Registrar una compra a plazos sobre una tarjeta de crédito propia",
            description:
                "`monthlyPaymentInCents` debe ser igual a `ceil(totalAmountInCents / totalInstallments)` y `totalInstallments` va de 1 a 120. Registrar la compra no mueve el saldo ni crea movimientos: reserva el crédito por la deuda total (`installmentReservedInCents` de la tarjeta; si no cabe en el crédito disponible responde 409 `credit_limit_exceeded` con `details[0].availableInCents` y sin escribir nada) y agenda el primer cargo automático en `nextChargeDate` según `cutOffDay` y `cutOffDayPurchaseCycle` de la tarjeta (sin `cutOffDay`, el día de la compra). Cada mensualidad se carga sola en su corte como un movimiento EXPENSE con la fecha del corte (sin tocar el crédito disponible, que ya la reservaba); `pagar` y `adelantar` son adelantos manuales. Una cuenta ajena, inexistente o que no es de crédito responde 422.",
            success: { status: 201, schema: "InstallmentPurchase", description: "Compra activa", headers: NO_STORE },
            errors: [400, 401, 403, 405, 409, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreateInstallmentPurchaseRequest" },
        },
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listInstallmentPurchases",
            summary:
                "Listar las compras a plazos de una tarjeta propia o de todas las propias, con el nombre de la tarjeta",
            description:
                "Con `cuenta` lista las compras de esa cuenta propia (ajena o inexistente responde 404 igual). Sin `cuenta` lista las de todas las cuentas de crédito del usuario autenticado y de ninguna otra, tampoco para el administrador global: sin tarjetas responde 200 con `data: []`, nunca 404. `activa=true` deja las vigentes y `activa=false` las liquidadas o canceladas. Paginación con `page` y `limit` (máximo 100) sobre el conjunto ya filtrado y ordenado. Orden por defecto: `createdAt` descendente, con y sin `cuenta`. `sortBy=nextChargeDate` con `order=asc` pone primero las vigentes por fecha del próximo cargo ascendente (las vigentes sin fecha, de datos previos, al final de las vigentes), después las terminadas; el desempate es el alta (`createdAt`) y su orden de registro, y `order=desc` es el inverso exacto. Cada elemento trae `accountName`, el nombre de su tarjeta.",
            success: {
                status: 200,
                schema: "InstallmentPurchasePage",
                description: "Página de compras",
                headers: NO_STORE,
            },
            errors: [400, 401, 404, 405],
            query: toOpenApiSchema(installmentPurchaseListQuerySchema),
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/resumen`,
            operationId: "getInstallmentPurchasesSummary",
            summary: "Resumen de las compras a plazos de todas las tarjetas propias",
            description:
                "Cifras globales sobre las compras vigentes de todas las cuentas de crédito del usuario autenticado (y de ninguna otra, tampoco para el administrador global); no admite parámetros y no depende de la paginación ni de los filtros del listado. Sin tarjetas o sin compras responde 200 con ceros y `null`, nunca 404. `totalDebtInCents` suma la deuda restante (con abono parcial) de las vigentes; `activePlans` y `activeCards` cuentan compras vigentes y tarjetas distintas con al menos una. Mensualidades del mes: `monthDueInCents` suma el próximo cargo de las vigentes cuya `nextChargeDate` es menor o igual al último día del mes calendario de hoy en la zona horaria del usuario (incluye cargos atrasados aún sin procesar y excluye las de datos previos sin calendario); `monthPlans` cuenta esas compras y `month` es `AAAA-MM`. Un cargo ya aplicado mueve la fecha al mes siguiente y deja de contar. `nextCharge` es el cargo más próximo (fecha, alta, id) y `followingCharge` el de la siguiente compra distinta, o `null`. `coveredInstallments` (pagadas más adelantadas) y `totalInstallments` suman solo vigentes. `counts` da compras y tarjetas distintas por filtro del listado: `active`, `finished` (liquidadas o canceladas) y `all`.",
            success: {
                status: 200,
                schema: "InstallmentPurchaseSummary",
                description: "Resumen global",
                headers: NO_STORE,
            },
            errors: [400, 401, 405],
        },
        {
            ...common,
            method: "get",
            path: `${BASE}/{id}`,
            operationId: "getInstallmentPurchase",
            summary: "Consultar una compra a plazos con sus contadores y su deuda restante",
            description: NOT_FOUND_NOTE,
            success: { status: 200, schema: "InstallmentPurchase", description: "Compra", headers: NO_STORE },
            errors: [401, 404, 405],
            pathParams: ["id"],
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/pagar`,
            operationId: "payInstallment",
            summary: "Pagar la mensualidad del mes como egreso a la tarjeta",
            description: `Cuerpo vacío. Carga la mensualidad del ciclo en curso: crea un movimiento EXPENSE con \`installmentNumber\`, pasa esa mensualidad de la reserva al saldo, sube \`paidInstallments\` y la compra se liquida al quedar sin mensualidades pendientes. Solo una vez por ciclo de corte. Ventana de pago: mientras la mensualidad no se haya cargado, se puede pagar desde el día del corte en que abre su ciclo hasta el siguiente corte inclusive; con \`cutOffDayPurchaseCycle\` NEXT una compra hecha el día del corte (primer cargo en el corte siguiente) y sin ninguna mensualidad cargada (\`paidInstallments\` 0) ya se puede pagar ese mismo día (por ejemplo, corte 18: compra y pago el 18 de diciembre dejan \`nextChargeDate\` en el 18 de febrero). El día del corte es el día civil en la zona horaria del usuario (\`timeZone\` de las preferencias; por defecto America/Mexico_City). La mensualidad pagada el día del corte es un movimiento real fechado ese día y cuenta al ciclo que cierra ese mismo día en \`/cuentas/{id}/ciclos\`; los totales de deuda, \`owedToMeInCents\` y \`ownShareInCents\` de la cuenta no cambian, y los campos de las mensualidades adelantadas (\`advancedInstallments\`, ruta \`/adelantar\`) tampoco: solo se paga la mensualidad programada. Si la mensualidad del ciclo ya está cargada (manual o automáticamente) responde 409 \`conflict\` con \`details[0] = { field: "installmentPurchase", message }\`: «the installment of the current cycle is already charged» (hoy no es día de corte y la próxima fecha cae después del siguiente corte) o «an installment of this purchase was already charged for the cycle that closes today» (hoy es día de corte y ya se cargó una mensualidad). Una compra cancelada o liquidada responde 409 sin \`details\`. Nada se escribe en un 409. Dos solicitudes simultáneas cargan una sola mensualidad. ${NOT_FOUND_NOTE}`,
            success: {
                status: 200,
                schema: "InstallmentPaymentResult",
                description: "Compra actualizada y movimiento creado",
                headers: NO_STORE,
            },
            errors: [...ACTION_ERRORS],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/EmptyObject" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/adelantar`,
            operationId: "advanceInstallments",
            summary: "Adelantar mensualidades (por cantidad o por monto libre) quitando las últimas del plan",
            description: `El cuerpo lleva exactamente una clave. \`{ "count": 2 }\` (1 a 120) cubre las últimas \`count\` mensualidades: crea un movimiento EXPENSE por la mensualidad multiplicada por \`count\` menos el abono parcial que ya tuviera la última, y pasa ese importe de la reserva al saldo, sin exigir crédito adicional; más mensualidades de las que faltan responde 409. \`{ "amountInCents": 2600 }\` (entero >= 1) aplica un monto libre desde el final: \`k = floor((monto + abono) / mensualidad)\` mensualidades completas se quitan del final y el resto (\`partialPaidInCents\`, menor que la mensualidad) queda como abono a la nueva última; crea un movimiento EXPENSE \`Adelanto por monto: <descripción>\` por el monto. La mensualidad vigente nunca baja ni cambia \`nextChargeDate\`: un monto mayor que lo adelantable (todas las mensualidades restantes menos la vigente, menos el abono) o con una sola mensualidad restante responde 409 sin escribir nada; para liquidar todo se usa \`count\` igual a las restantes. Ejemplo: 3000 a 10 meses (mensualidad 300) con \`{ "amountInCents": 2600 }\` deja 8 adelantadas y un abono de 200: quedan dos mensualidades por cargar, de 300 y de 100 (\`nextChargeAmountInCents\` pasa a 100 cuando solo queda la última). Una compra inactiva responde 409. El cuerpo \`{ "count": 2 }\` sigue igual. ${NOT_FOUND_NOTE}`,
            success: {
                status: 200,
                schema: "InstallmentPaymentResult",
                description: "Compra actualizada y movimiento creado",
                headers: NO_STORE,
            },
            errors: [...ACTION_ERRORS],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/AdvanceInstallmentsRequest" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/cancelar`,
            operationId: "cancelInstallmentPurchaseEs",
            summary: "Cancelar una compra a plazos propia (equivale a POST /installment-purchases/{id}/cancel)",
            description: `Libera la reserva y abona con un movimiento INCOME "Reembolso: <descripción>" lo ya cargado o adelantado (mensualidades completas más el abono parcial de un adelanto por monto), sin borrar ni editar los cargos hechos (un reembolso mayor que la deuda deja saldo a favor). No es un ingreso real del usuario: es el abono que anula lo cargado. Una compra ya cancelada o liquidada responde 409. ${NOT_FOUND_NOTE}`,
            success: {
                status: 200,
                schema: "InstallmentPurchase",
                description: "Compra cancelada",
                headers: NO_STORE,
            },
            errors: [...ACTION_ERRORS],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/EmptyObject" },
        },
    ];
}

export function installmentPurchaseSchemas(): Record<string, Json> {
    const chargeRef = object({
        purchaseId: UUID,
        accountId: UUID,
        accountName: { type: "string" },
        description: { type: "string" },
        date: { type: "string", format: "date", description: "Fecha civil YYYY-MM-DD del cargo." },
        amountInCents: { type: "integer", minimum: 1 },
    });
    return {
        InstallmentPurchasePage: {
            type: "object",
            required: ["data", "page", "limit", "total", "totalPages"],
            properties: {
                data: { type: "array", items: { $ref: "#/components/schemas/InstallmentPurchaseListItem" } },
                page: { type: "integer" },
                limit: { type: "integer" },
                total: { type: "integer" },
                totalPages: { type: "integer" },
            },
        },
        InstallmentPurchaseListItem: {
            description: "Compra a plazos con el nombre de su tarjeta; solo los elementos del listado lo llevan.",
            allOf: [
                { $ref: "#/components/schemas/InstallmentPurchase" },
                object({ accountName: { type: "string", description: "Nombre de la cuenta (`accountId`)." } }),
            ],
        },
        InstallmentChargeRef: chargeRef,
        InstallmentCountPair: object({
            purchases: { type: "integer", minimum: 0 },
            cards: { type: "integer", minimum: 0, description: "Tarjetas distintas con al menos una de esas compras." },
        }),
        InstallmentPurchaseSummary: object({
            totalDebtInCents: { type: "integer", minimum: 0 },
            activePlans: { type: "integer", minimum: 0 },
            activeCards: { type: "integer", minimum: 0 },
            month: { type: "string", pattern: "^\\d{4}-\\d{2}$", description: "Mes calendario de hoy, AAAA-MM." },
            monthDueInCents: { type: "integer", minimum: 0 },
            monthPlans: { type: "integer", minimum: 0 },
            nextCharge: { ...chargeRef, nullable: true },
            followingCharge: { ...chargeRef, nullable: true },
            coveredInstallments: { type: "integer", minimum: 0 },
            totalInstallments: { type: "integer", minimum: 0 },
            counts: object({ active: COUNT_PAIR, finished: COUNT_PAIR, all: COUNT_PAIR }),
        }),
        CreateInstallmentPurchaseRequest: toOpenApiSchema(createInstallmentPurchaseSchema),
        AdvanceInstallmentsByCountRequest: { ...toOpenApiSchema(advanceByCountSchema), example: { count: 2 } },
        AdvanceInstallmentsByAmountRequest: {
            ...toOpenApiSchema(advanceByAmountSchema),
            example: { amountInCents: 2600 },
        },
        AdvanceInstallmentsRequest: {
            description:
                "Exactamente una de las dos claves: `count` (mensualidades completas) o `amountInCents` (monto libre). Ambas, ninguna o claves extra responden 400.",
            oneOf: [
                { $ref: "#/components/schemas/AdvanceInstallmentsByCountRequest" },
                { $ref: "#/components/schemas/AdvanceInstallmentsByAmountRequest" },
            ],
        },
        InstallmentPaymentResult: {
            type: "object",
            required: ["purchase", "movement"],
            properties: {
                purchase: { $ref: "#/components/schemas/InstallmentPurchase" },
                movement: { $ref: "#/components/schemas/Movement" },
            },
        },
    };
}
