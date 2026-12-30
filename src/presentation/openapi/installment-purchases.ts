import {
    advanceByAmountSchema,
    advanceByCountSchema,
    createInstallmentPurchaseSchema,
    editInstallmentPurchaseSchema,
    installmentPostingDateSchema,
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
    "Una compra de otro usuario, una inexistente y un id mal formado responden igual (404), también al administrador del sistema.";
const ACTION_ERRORS = [400, 401, 403, 404, 405, 409, 413, 415] as const;

const RESCHEDULE_ERRORS = [...ACTION_ERRORS, 422] as const;
const EDIT_ERRORS = [400, 401, 403, 404, 405, 409, 413, 415, 422] as const;
const EDIT_RULES = `Aplica en una sola transacción solo los campos enviados (\`description\`, \`category\`, \`totalAmountInCents\`, \`totalInstallments\`; al menos uno) y, opcionalmente, \`debtAmounts\`; un cuerpo vacío, un campo desconocido (también \`monthlyPaymentInCents\`, \`accountId\` o \`postedDate\`) o una forma inválida responden 400. Si ningún valor difiere del actual responde 200 sin escribir ni emitir eventos. La descripción se reescribe en todos los movimientos de la compra (cargos, adelantos y reembolso) conservando el prefijo de cada uno; la categoría, en sus cargos y adelantos (también de ciclos cerrados), no en el reembolso. Una categoría desconocida o archivada responde 422 (\`unknown_category\`, \`category_archived\`, campo \`category\`); repetir la actual no se revalida, salvo que la edición reactive una compra liquidada cuya categoría está archivada: responde 422 \`category_archived\` sin escribir nada si la misma petición no asigna una activa o la quita. ${NOT_FOUND_NOTE}`;

const AMOUNT_RULES = `Cambiar el total o el número de mensualidades deja la compra como si se hubiera registrado así: la mensualidad es \`ceil(total / mensualidades)\`; cada cargo hecho conserva movimiento, número y fecha y pasa a ese importe; los cargos con número mayor que las nuevas mensualidades se eliminan (bajan el saldo, sin reembolso); los adelantos no cambian y se recalcula cuántas mensualidades cubren; las vencidas que falten se cargan en la misma transacción. Si lo adelantado cubre el nuevo total la compra queda liquidada y el exceso se descuenta del último cargo. Los pagos a la tarjeta no cambian: lo pagado de más queda como saldo a favor. Una liquidada puede volver a ACTIVE (respeta el tope de compras activas, 409 \`limit_reached\`). Errores 409: \`conflict\` (\`the purchase is cancelled\` o \`the charged installments cannot be identified\`, campo \`installmentPurchase\`), \`advances_exceed_total\` (con \`minimumTotalInCents\`), \`debts_exceed_total\` (las deudas no canceladas no pueden superar el nuevo total; ajústalas con \`debtAmounts\`), \`amount_below_collected\` (con \`debtId\`) y \`credit_limit_exceeded\` si el aumento no cabe en la tarjeta (una reducción se admite siempre). \`debtAmounts\` solo admite deudas activas de la compra (422); una deuda que queda igual a lo cobrado pasa a liquidada. \`debts\` lista las deudas no canceladas, \`cardDebtChangeInCents\` la variación de saldo más reserva, y \`debtExcessInCents\` solo es mayor que 0 en la simulación, que responde 200 donde la edición respondería \`debts_exceed_total\`.`;

const EDIT_WARNINGS =
    "`warnings` es informativo y no bloquea: `CLOSED_STATEMENT_CHANGED` si cambia el importe o la existencia de algún cargo de un ciclo cerrado y `PAID_STATEMENT_CHANGED` si además el último estado cerrado estaba cubierto.";

const RESCHEDULE_RULES = `La mensualidad 1 es la fecha de asiento efectiva (\`postedDate\` o, si es null, el día de alta) y cada una de las siguientes se fecha al abrir el ciclo posterior al de la anterior. \`postedDate\` va desde 30 días antes hasta 30 días después del día de alta, ambos inclusive (400 con \`details[0].field = "postedDate"\`). Si la fecha efectiva no cambia, responde 200 con listas vacías sin escribir nada. Si cambia, en una sola transacción: las mensualidades vencidas ya cargadas cambian de fecha en el mismo movimiento, las que quedan en el futuro se deshacen (su importe vuelve del saldo a la reserva, sin reembolso) y las vencidas que faltaban se cargan; la suma de saldo y reserva no cambia. Una compra liquidada sin adelantos se puede corregir y vuelve a ACTIVE si quedan mensualidades futuras. Los pagos a la tarjeta no cambian: lo pagado de más cubre la mensualidad en su nuevo ciclo o queda como saldo a favor. 409 \`conflict\` con \`details[0] = { field: "installmentPurchase", message }\`: \`the purchase is cancelled\`, \`the purchase has advanced installments\`, \`the card has no cut-off day\` o \`the charged installments cannot be identified\`. Si el cambio reactiva una compra liquidada cuya categoría está archivada responde 422 \`category_archived\` (campo \`category\`) sin escribir nada: antes hay que asignarle una activa o quitarla con \`PATCH /compras-plazos/{id}\`. ${NOT_FOUND_NOTE}`;

const WARNING_NOTES =
    "`warnings` es informativo y no bloquea: `CLOSED_STATEMENT_CHANGED` si algún cargo entra o sale de un ciclo ya cerrado y `PAID_STATEMENT_CHANGED` si además el último estado cerrado estaba cubierto (puede dejar saldo a favor o un importe pendiente nuevo).";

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
                '`monthlyPaymentInCents` debe ser igual a `ceil(totalAmountInCents / totalInstallments)` y `totalInstallments` va de 1 a 120. Registrar la compra reserva el crédito por la deuda total (`installmentReservedInCents` de la tarjeta; si no cabe en el crédito disponible responde 409 `credit_limit_exceeded` con `details[0].availableInCents` y sin escribir nada). En una tarjeta con `cutOffDay` la primera mensualidad se carga en la misma transacción como un movimiento EXPENSE fechado hoy (la respuesta trae `paidInstallments: 1` y `nextChargeDate` igual a la apertura del ciclo siguiente; con 1 mensualidad la compra nace liquidada). Sin `cutOffDay` no se carga nada al registrar y la primera mensualidad cae un mes después. Cada mensualidad siguiente se carga sola al abrir su ciclo (con `cutOffDayPurchaseCycle` NEXT el día del corte; con CLOSING el día siguiente) como un movimiento EXPENSE «Cargo de mensualidad k/n: <descripción>», pasando el importe de la reserva al saldo sin tocar el crédito disponible; `adelantar` adelanta las últimas. Una cuenta ajena, inexistente o que no es de crédito responde 422. `postedDate` opcional (fecha de asiento) va desde 30 días antes hasta 30 días después de hoy (400 con `details[0].field = "postedDate"`) y requiere una tarjeta con `cutOffDay` (422): hoy, null u omitida se comporta como sin ella; anterior a hoy carga en la misma transacción todas las mensualidades vencidas, cada una con su fecha (la compra puede nacer liquidada); futura no carga nada hasta ese día. `category` opcional (código predeterminado, uuid de una categoría propia o null): la llevan la compra, sus cargos y sus adelantos; una desconocida o archivada responde 422 (`unknown_category`, `category_archived`, campo `category`). Para avisar antes de registrar, usar `POST /compras-plazos/simular`.',
            success: { status: 201, schema: "InstallmentPurchase", description: "Compra activa", headers: NO_STORE },
            errors: [400, 401, 403, 405, 409, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreateInstallmentPurchaseRequest" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/simular`,
            operationId: "previewInstallmentPurchase",
            summary: "Simular el alta de una compra a plazos sin registrar nada",
            description: `Mismo cuerpo, validaciones y errores que el alta; no escribe ni emite eventos. \`changes.created\` lista las mensualidades que se cargarían al registrar (\`moved\` y \`removed\` van vacías). ${WARNING_NOTES}`,
            success: {
                status: 200,
                schema: "InstallmentPurchasePreview",
                description: "Resultado que tendría el alta",
                headers: NO_STORE,
            },
            errors: [400, 401, 403, 405, 409, 413, 415, 422],
            body: { $ref: "#/components/schemas/CreateInstallmentPurchaseRequest" },
        },
        {
            ...common,
            method: "patch",
            path: `${BASE}/{id}`,
            operationId: "editInstallmentPurchase",
            summary: "Editar descripción, categoría, total o mensualidades de una compra a plazos",
            description: `${EDIT_RULES} ${AMOUNT_RULES} ${EDIT_WARNINGS}`,
            success: {
                status: 200,
                schema: "InstallmentPurchaseEditResult",
                description: "Compra editada",
                headers: NO_STORE,
            },
            errors: [...EDIT_ERRORS],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/InstallmentPurchaseEdit" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/simular`,
            operationId: "previewInstallmentPurchaseEdit",
            summary: "Simular la edición de una compra a plazos sin escribir nada",
            description: `Devuelve la misma forma y los mismos errores que \`PATCH /compras-plazos/{id}\`, sin escribir ni emitir eventos. ${NOT_FOUND_NOTE}`,
            success: {
                status: 200,
                schema: "InstallmentPurchaseEditResult",
                description: "Resultado que tendría la edición",
                headers: NO_STORE,
            },
            errors: [...EDIT_ERRORS],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/InstallmentPurchaseEdit" },
        },
        {
            ...common,
            method: "put",
            path: `${BASE}/{id}/fecha-asiento`,
            operationId: "changeInstallmentPostingDate",
            summary: "Cambiar la fecha de asiento de una compra a plazos y recalcular su calendario",
            description: `${RESCHEDULE_RULES} ${WARNING_NOTES}`,
            success: {
                status: 200,
                schema: "InstallmentPostingDateChange",
                description: "Compra recalculada y cambios aplicados",
                headers: NO_STORE,
            },
            errors: [...RESCHEDULE_ERRORS],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/InstallmentPostingDateRequest" },
        },
        {
            ...common,
            method: "post",
            path: `${BASE}/{id}/fecha-asiento/simular`,
            operationId: "previewInstallmentPostingDate",
            summary: "Simular el cambio de fecha de asiento sin escribir nada",
            description: `Devuelve la misma forma y los mismos errores que \`PUT /compras-plazos/{id}/fecha-asiento\`, sin escribir ni emitir eventos. ${NOT_FOUND_NOTE}`,
            success: {
                status: 200,
                schema: "InstallmentPostingDateChange",
                description: "Resultado que tendría el cambio",
                headers: NO_STORE,
            },
            errors: [...RESCHEDULE_ERRORS],
            pathParams: ["id"],
            body: { $ref: "#/components/schemas/InstallmentPostingDateRequest" },
        },
        {
            ...common,
            method: "get",
            path: BASE,
            operationId: "listInstallmentPurchases",
            summary:
                "Listar las compras a plazos de una tarjeta propia o de todas las propias, con el nombre de la tarjeta",
            description:
                "Con `cuenta` lista las compras de esa cuenta propia (ajena o inexistente responde 404 igual). Sin `cuenta` lista las de todas las cuentas de crédito del usuario autenticado y de ninguna otra, tampoco para el administrador del sistema: sin tarjetas responde 200 con `data: []`, nunca 404. `activa=true` deja las vigentes y `activa=false` las liquidadas o canceladas. Paginación con `page` y `limit` (máximo 100) sobre el conjunto ya filtrado y ordenado. Orden por defecto: `createdAt` descendente, con y sin `cuenta`. `sortBy=nextChargeDate` con `order=asc` pone primero las vigentes por fecha del próximo cargo ascendente (las vigentes sin fecha, de datos previos, al final de las vigentes), después las terminadas; el desempate es el alta (`createdAt`) y su orden de registro, y `order=desc` es el inverso exacto. Cada elemento trae `accountName`, el nombre de su tarjeta.",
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
                "Cifras globales sobre las compras vigentes de todas las cuentas de crédito del usuario autenticado (y de ninguna otra, tampoco para el administrador del sistema); no admite parámetros y no depende de la paginación ni de los filtros del listado. Sin tarjetas o sin compras responde 200 con ceros y `null`, nunca 404. `totalDebtInCents` suma la deuda restante (con abono parcial) de las vigentes; `activePlans` y `activeCards` cuentan compras vigentes y tarjetas distintas con al menos una. Mensualidades del mes: `monthDueInCents` suma el próximo cargo de las vigentes cuya `nextChargeDate` es menor o igual al último día del mes calendario de hoy en la zona horaria del usuario (incluye cargos atrasados aún sin procesar y excluye las de datos previos sin calendario); `monthPlans` cuenta esas compras y `month` es `AAAA-MM`. Un cargo ya aplicado mueve la fecha a la apertura del ciclo siguiente y deja de contar. `nextCharge` es el cargo más próximo (fecha, alta, id) y `followingCharge` el de la siguiente compra distinta, o `null`. `coveredInstallments` (pagadas más adelantadas) y `totalInstallments` suman solo vigentes. `counts` da compras y tarjetas distintas por filtro del listado: `active`, `finished` (liquidadas o canceladas) y `all`.",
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
            summary: "Cancelar una compra a plazos propia",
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
    const installmentNumber = { type: "integer", minimum: 1 };
    const amountInCents = { type: "integer", minimum: 1 };
    const civil = { type: "string", format: "date" };
    const datedCharges = { type: "array", items: object({ installmentNumber, amountInCents, date: civil }) };
    const changes = object({
        moved: { type: "array", items: object({ installmentNumber, amountInCents, from: civil, to: civil }) },
        removed: datedCharges,
        created: datedCharges,
    });
    const warnings = {
        type: "array",
        items: { type: "string", enum: ["CLOSED_STATEMENT_CHANGED", "PAID_STATEMENT_CHANGED"] },
    };
    const balanceInFavorInCents = { type: "integer", minimum: 0 };
    const signedCents = { type: "integer" };
    const chargeList = (props: Record<string, Json>): Json => ({ type: "array", items: object(props) });
    return {
        InstallmentPurchaseEdit: toOpenApiSchema(editInstallmentPurchaseSchema),
        InstallmentPurchaseEditResult: object({
            purchase: { $ref: "#/components/schemas/InstallmentPurchase" },
            changes: object({
                adjusted: chargeList({
                    installmentNumber,
                    date: civil,
                    fromInCents: amountInCents,
                    toInCents: amountInCents,
                }),
                removed: datedCharges,
                created: datedCharges,
            }),
            debts: chargeList({
                debtId: UUID,
                contactId: UUID,
                concept: { type: "string" },
                status: { type: "string" },
                collectedInCents: { type: "integer", minimum: 0 },
                fromInCents: amountInCents,
                toInCents: amountInCents,
            }),
            debtExcessInCents: { type: "integer", minimum: 0 },
            cardDebtChangeInCents: signedCents,
            availableCreditInCents: { type: "integer", nullable: true },
            balanceInFavorInCents,
            warnings,
        }),
        InstallmentPostingDateRequest: toOpenApiSchema(installmentPostingDateSchema),
        InstallmentPostingDateChange: object({
            purchase: { $ref: "#/components/schemas/InstallmentPurchase" },
            changes,
            warnings,
            balanceInFavorInCents,
        }),
        InstallmentPurchasePreview: object({
            paidInstallments: { type: "integer", minimum: 0 },
            status: { type: "string", enum: ["ACTIVE", "SETTLED", "CANCELLED"] },
            nextChargeDate: { ...civil, nullable: true },
            changes,
            warnings,
            balanceInFavorInCents,
        }),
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
