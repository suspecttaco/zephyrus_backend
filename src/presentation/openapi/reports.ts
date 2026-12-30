import { CATEGORY_NAME, PERSONAL_CATEGORY } from "./personal-category.js";
import {
    ANALYTICS_DEFAULT_MONTHS,
    MAX_EXPORT_BYTES,
    MAX_EXPORT_ROWS,
    MAX_REPORT_FACTS,
    MAX_REPORT_RANGE_DAYS,
} from "../../application/report-period.js";
import { monthlyReportQuerySchema, personalPeriodQuerySchema, reportQuerySchema } from "../schemas/report-schemas.js";
import type { DocumentedOperation } from "./openapi.js";
import { toOpenApiSchema } from "./openapi.js";

type Json = Record<string, unknown>;

const UUID = { type: "string", format: "uuid" };
const DATE_TIME = { type: "string", format: "date-time" };
const COUNT = { type: "integer", minimum: 0 };
const CENTS = { type: "integer", description: "Importe en centavos enteros." };
const NULLABLE_CENTS = { ...CENTS, nullable: true };
const PERCENT = { type: "number", description: "Porcentaje con 2 decimales." };
const NULLABLE_PERCENT = { ...PERCENT, nullable: true };

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

function closed(props: Record<string, Json>): Json {
    return { ...object(props), additionalProperties: false };
}

function list(items: Json): Json {
    return { type: "array", items };
}

const PERIOD_FILTERS =
    "como máximo uno de `mes` (AAAA-MM o 1 a 12) o la pareja `from` + `to` (semiabierto [from, to), ISO 8601 con zona, máximo " +
    String(MAX_REPORT_RANGE_DAYS) +
    " días). Sin `mes` ni rango el periodo es el mes en curso en la zona del usuario (`timeZone` de sus preferencias; `America/Mexico_City` por defecto).";

const FILTERS = `Filtros: \`grupo\` (UUID, obligatorio) y ${PERIOD_FILTERS}`;

const ANALYTICS_FILTERS = FILTERS.replace(
    "Sin `mes` ni rango el periodo es el mes en curso en la zona del usuario (`timeZone` de sus preferencias; `America/Mexico_City` por defecto).",
    `Sin \`mes\` ni rango la ventana son los últimos ${String(ANALYTICS_DEFAULT_MONTHS)} meses calendario terminando en el mes en curso en la zona del usuario (\`timeZone\` de sus preferencias; \`America/Mexico_City\` por defecto) (a diferencia de los demás reportes).`,
);

const ANALYTICS_PRIVACY =
    "Solo hogar: no incluye datos personales (cuentas, saldos ni movimientos de nadie) y solo expone ids de usuario. " +
    "Autorización: cualquier miembro del hogar (incluido el lector); sin sesión 401 antes de validar. " +
    "El cálculo se cachea en el servidor con invalidación al escribir (el indicador `complete` se fija al calcular y puede tardar hasta el TTL en cambiar); el cliente recibe siempre `Cache-Control: no-store`. " +
    `Con más de ${MAX_REPORT_FACTS.toLocaleString("en-US")} filas de hechos responde 422 (acotar el periodo); 503 si el pool de cómputo está saturado o cerrado (con Retry-After: 1 si está saturado) y 504 si la tarea excede su tiempo límite.`;

const PRIVACY =
    "Autorización: cualquier miembro del hogar (incluido el lector); sin sesión 401 antes de validar. El bloque `household` solo expone ids de usuario. El bloque `personal` contiene únicamente las cuentas y movimientos del solicitante, también para el administrador del sistema y los administradores del hogar. El cálculo del hogar se cachea en el servidor con invalidación al escribir; el cliente recibe siempre `Cache-Control: no-store`. Con más de " +
    MAX_REPORT_FACTS.toLocaleString("en-US") +
    " filas de hechos responde 422 (acotar el periodo); 503 si el pool de cómputo está saturado o cerrado (con Retry-After: 1 si está saturado) y 504 si la tarea excede su tiempo límite.";

const PERSONAL_PRIVACY =
    "No pide ni consulta ningún hogar: sirve aunque el usuario no pertenezca a ninguno. " +
    "Autorización: cualquier usuario autenticado (incluido el lector), solo con sus propios datos, también para el administrador del sistema; sin sesión 401 antes de validar. " +
    "No se cachea en el servidor y el cliente recibe siempre `Cache-Control: no-store`. " +
    "503 si el pool de cómputo está saturado o cerrado (con Retry-After: 1 si está saturado) y 504 si la tarea excede su tiempo límite.";

const BALANCE_PERSONAL_FIELDS =
    "Solo las cuentas del solicitante; `assetsInCents` suma saldos DEBIT y CASH, `creditUsedInCents` la suma de max(saldo, 0) de las tarjetas (deuda ya cargada), `creditBalanceInFavorInCents` la de max(-saldo, 0) (saldo a favor, p. ej. por un reembolso), `netWorthInCents = assetsInCents + creditBalanceInFavorInCents - creditUsedInCents` e `installmentDebtInCents` es la reserva: la deuda restante de compras a plazos activas aún no cargada, que ya reduce `availableCreditInCents` (límite - usado - reserva) y cuenta en `creditUtilizationPercent` ((usado + reserva) / límite).";

const SUCCESS_HEADERS = {
    "Cache-Control": {
        description: "Siempre no-store: la caché es del servidor.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

const EXPORT_PRIVACY =
    "Solo hogar: no incluye cuentas, saldos ni movimientos personales de nadie (ni del solicitante ni del administrador del sistema); " +
    "los miembros aparecen por nombre visible, nunca por correo, y quien ya no es miembro como `Ex miembro (<8 primeros caracteres del id>)`. " +
    "Autorización: cualquier miembro del hogar (incluido el lector); sin sesión 401 antes de validar. " +
    "Los datos se leen con los mismos casos de uso y la misma caché del servidor que las rutas JSON; el archivo en sí no se cachea (lleva la fecha de generación) y el cliente recibe siempre `Cache-Control: no-store`. " +
    "El archivo se genera en un hilo de trabajo del pool de cómputo. " +
    `Con más de ${MAX_REPORT_FACTS.toLocaleString("en-US")} filas de hechos, más de ${MAX_EXPORT_ROWS.toLocaleString("en-US")} filas en las tablas del documento o un archivo mayor de ${String(MAX_EXPORT_BYTES / (1024 * 1024))} MiB responde 422 (acotar el periodo) y nunca un archivo parcial; ` +
    "503 si el pool está saturado o cerrado (con Retry-After: 1 si está saturado) y 504 si la generación excede su tiempo límite. " +
    "Solo se admite GET: HEAD y los demás métodos responden 405 con Allow: GET.";

const EXPORT_FILTERS = ANALYTICS_FILTERS.replace(
    "(a diferencia de los demás reportes)",
    "(a diferencia de balance, distribucion-gastos y gasto-vs-presupuesto; todos los bloques del archivo usan esa misma ventana)",
);

const EXPORT_HEADERS = {
    "Content-Disposition": {
        description:
            'attachment; filename="reporte-ejecutivo-AAAAMMDD-AAAAMMDD.<ext>": primer y último día incluido de la ventana en la zona del usuario (`timeZone` de sus preferencias; `America/Mexico_City` por defecto).',
        schema: {
            type: "string",
            pattern: '^attachment; filename="reporte-ejecutivo-\\d{8}-\\d{8}\\.(xlsx|pdf|csv)"$',
        },
    },
    "Content-Length": {
        description: "Número de bytes del archivo.",
        schema: { type: "integer", minimum: 1 },
    },
    "Cache-Control": SUCCESS_HEADERS["Cache-Control"],
};

const XLSX_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

const CSV_DESCRIPTION = `${EXPORT_FILTERS} CSV en UTF-8 con marca BOM (\`EF BB BF\`, para que Excel lea bien tildes y \`ñ\`), filas terminadas en \`\\r\\n\`, coma como separador y los mismos datos del libro .xlsx. Orden: título y subtítulo del documento (hogar, periodo, fecha de generación) y, por sección, una fila con su título seguida de sus bloques: \`Resumen\`, \`Balance\`, \`Distribución\`, \`Presupuesto\`, \`Analítica\` y \`Deudas\`; un dato es una fila \`etiqueta,valor\`, una tabla lleva encabezados, filas y totales, una lista un elemento por fila, y una fila vacía separa bloques. Los importes salen en pesos con punto decimal y dos decimales, sin símbolo ni separador de miles (\`-1234.56\`), calculados desde los centavos enteros; los porcentajes con dos decimales sin \`%\`; un valor nulo es un campo vacío. Escapado RFC 4180: un campo con comillas, comas, saltos de línea o espacios en los extremos va entre comillas y las comillas internas se duplican. Guarda contra inyección de fórmulas: un texto que empiece por \`=\`, \`+\`, \`-\`, \`@\`, tabulador o retorno de carro lleva un apóstrofo delante (los importes numéricos no). Un hogar sin datos produce igualmente un archivo válido con la nota \`Sin datos en el periodo\`. La respuesta se envía completa (sin streaming) y no se cachea. Esta operación y su alias \`/reportes/exportar/csv\` son equivalentes. ${EXPORT_PRIVACY}`;

const ERRORS = [400, 401, 403, 404, 405, 422, 503, 504] as const;

const PERSONAL_BALANCE_ERRORS = [400, 401, 405, 503, 504] as const;

const PERSONAL_DISTRIBUTION_ERRORS = [400, 401, 405, 422, 503, 504] as const;

const MONTHLY_ERRORS = [400, 401, 403, 404, 405, 422] as const;

const MONTHLY_DESCRIPTION =
    "Filtros: `mes` (AAAA-MM o 1 a 12; sin él, el mes en curso) y `grupo` (UUID, opcional); cualquier otro parámetro responde 400. " +
    "El mes es el calendario de la zona del usuario (`timeZone` de sus preferencias; `America/Mexico_City` por defecto), intervalo semiabierto [`from`, `to`) devuelto en UTC junto con `timeZone`. " +
    "Solo cuentas propias del solicitante, también para el administrador del sistema y el lector global; sin cuentas devuelve ceros y arreglos vacíos. " +
    "`totalIncomeInCents` suma los INCOME (salvo los cobros de deudas personales) y `totalExpensesInCents` los EXPENSE (salvo las salidas de préstamos de efectivo; incluidas las mensualidades de compras a plazos); las transferencias no suman a ninguno y `netInCents` es ingresos menos gastos. Un INCOME sobre una tarjeta cuenta como ingreso. Los cobros de deudas personales no son ingresos: el cobro de un gasto suma a `reimbursementsInCents` y la devolución de un préstamo de efectivo a `loanRepaymentsInCents`; la salida de un préstamo no es gasto y suma a `cashLoansInCents`; `netAfterReimbursementsInCents = netInCents + reimbursementsInCents` y `netCashInCents = netAfterReimbursementsInCents - cashLoansInCents + loanRepaymentsInCents` (la caja real). " +
    "`byCategory`: gastos por categoría personal (sin categoría = OTHER; cada propia por separado, con su nombre vigente), de mayor a menor. `byAccount`: ingresos y gastos de cada cuenta con actividad. " +
    "`byPerson`: solo con `grupo`, pagado y debido por persona en los gastos del hogar del mes (misma definición que distribucion-gastos); sin `grupo` es `[]`, y las cifras personales no dependen de `grupo`. " +
    "`cardPayments`: abonos del mes, es decir transferencias hacia una tarjeta propia (no son ingreso ni gasto), con total y desglose por tarjeta. " +
    "`cards`: una fila por tarjeta propia, con cargos y abonos del mes y la deuda al momento de la consulta (`balanceInCents` saldo usado, `installmentDebtInCents` deuda restante de compras a plazos activas y `totalDebtInCents` su suma, igual que /cuentas/{id}/resumen), no al cierre del mes. " +
    `Con más de ${MAX_REPORT_FACTS.toLocaleString("en-US")} filas de hechos responde 422 (acotar el mes). Un grupo inexistente, ajeno o mal formado responde como los demás reportes; sin sesión 401 antes de validar. Importes en centavos. El cliente recibe siempre \`Cache-Control: no-store\`.`;

export function reportOperations(): DocumentedOperation[] {
    const query = toOpenApiSchema(reportQuerySchema);
    const common = { public: false, errors: ERRORS, query, tag: "Reportes" } as const;
    return [
        {
            ...common,
            method: "get",
            path: "/reportes/balance",
            operationId: "getBalanceReport",
            summary: "Balance patrimonial: deudas del hogar y cuentas, deudas y crédito del solicitante",
            description: `${FILTERS} \`household\`: saldo neto de cada miembro desde saldos_cruzados (positivo: le deben; negativo: debe; suma 0) y gasto del hogar en el periodo. \`personal\`: solo las cuentas del solicitante; \`assetsInCents\` suma saldos DEBIT y CASH, \`creditUsedInCents\` la suma de max(saldo, 0) de las tarjetas (deuda ya cargada), \`creditBalanceInFavorInCents\` la de max(-saldo, 0) (saldo a favor, p. ej. por un reembolso), \`netWorthInCents = assetsInCents + creditBalanceInFavorInCents - creditUsedInCents\` e \`installmentDebtInCents\` es la reserva: la deuda restante de compras a plazos activas aún no cargada, que ya reduce \`availableCreditInCents\` (límite - usado - reserva) y cuenta en \`creditUtilizationPercent\` ((usado + reserva) / límite); cada mensualidad pasa de la reserva al crédito usado al cargarse, sin cambiar el disponible. Los saldos de cuentas y deudas son el estado vigente al instante \`asOf\`, no una fecha elegida. Importes en centavos. ${PRIVACY}`,
            success: { status: 200, schema: "BalanceReport", description: "Balance", headers: SUCCESS_HEADERS },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/distribucion-gastos",
            operationId: "getDistributionReport",
            summary: "Distribución de gastos por categoría, persona y cuenta",
            description: `${FILTERS} \`household\`: gastos del hogar no eliminados en el periodo por categoría y por persona (\`paidInCents\` lo que pagó; \`owedInCents\` su parte: participaciones más la parte no asignada de los gastos que pagó; ambas columnas suman el total). \`personal\`: movimientos EXPENSE de las cuentas del solicitante por cuenta y por categoría de movimiento (sin categoría = OTHER; taxonomía distinta a la del hogar). El porcentaje se redondea a 2 decimales, así que la suma puede no ser exactamente 100. ${PRIVACY}`,
            success: {
                status: 200,
                schema: "DistributionReport",
                description: "Distribución",
                headers: SUCCESS_HEADERS,
            },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/personal/balance",
            operationId: "getPersonalBalanceReport",
            query: undefined,
            errors: PERSONAL_BALANCE_ERRORS,
            summary: "Balance patrimonial personal: cuentas, deudas y crédito del solicitante",
            description: `Sin parámetros: cualquier parámetro responde 400. \`personal\` es igual al de /reportes/balance. ${BALANCE_PERSONAL_FIELDS} Los saldos son el estado vigente al instante \`asOf\`, no una fecha elegida. Importes en centavos. ${PERSONAL_PRIVACY}`,
            success: {
                status: 200,
                schema: "PersonalBalanceReport",
                description: "Balance personal",
                headers: SUCCESS_HEADERS,
            },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/personal/distribucion-gastos",
            operationId: "getPersonalDistributionReport",
            query: toOpenApiSchema(personalPeriodQuerySchema),
            errors: PERSONAL_DISTRIBUTION_ERRORS,
            summary: "Distribución de los gastos propios por cuenta y categoría",
            description: `Filtros: ${PERIOD_FILTERS} \`personal\` es igual al de /reportes/distribucion-gastos: movimientos EXPENSE de las cuentas del solicitante por cuenta y por categoría (sin categoría = OTHER), de mayor a menor y solo con gasto; las salidas de préstamos de efectivo no cuentan. Sin gastos o sin cuentas responde total 0 y arreglos vacíos. Con más de ${MAX_REPORT_FACTS.toLocaleString("en-US")} filas de hechos responde 422 (acotar el periodo), sin respuesta parcial. Importes en centavos. ${PERSONAL_PRIVACY}`,
            success: {
                status: 200,
                schema: "PersonalDistributionReport",
                description: "Distribución personal",
                headers: SUCCESS_HEADERS,
            },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/gasto-vs-presupuesto",
            operationId: "getBudgetReport",
            summary: "Gasto real contra presupuesto por categoría y periodo",
            description: `${FILTERS} Una fila por presupuesto del hogar cuyo periodo solapa el filtro. \`consumedInCents\` suma los gastos de esa categoría en el periodo propio del presupuesto (no recortado al filtro) para que \`usedPercent\` sea comparable con el límite; \`deviationInCents = consumed - limit\` (positivo: excedido) y \`exceeded\` es true solo si consumed > limit. \`unbudgeted\` lista las categorías con gasto en el periodo filtrado y sin presupuesto solapado. ${PRIVACY}`,
            success: {
                status: 200,
                schema: "BudgetReport",
                description: "Gasto contra presupuesto",
                headers: SUCCESS_HEADERS,
            },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/analitica",
            operationId: "getAnalyticsReport",
            summary:
                "Analítica del gasto del hogar: serie mensual, promedios, tendencia, comparativa por miembro y gráfico de deudas",
            description: `${ANALYTICS_FILTERS} \`series\`: una fila por mes calendario de la zona del usuario (\`timeZone\` de sus preferencias; \`America/Mexico_City\` por defecto) que toca la ventana, con ceros en los meses sin gasto (\`changePercent\` es la variación del total respecto del mes anterior; null si el anterior es 0). Un mes es \`complete\` si cabe entero en la ventana y ya terminó; el mes en curso y los meses recortados por un rango libre no lo son. \`summary\`: promedio, mediana, mes mayor y menor sobre los meses completos, y media, p50, p90 (rango más cercano) y máximo por gasto sobre toda la ventana. \`trend\`: regresión lineal de mínimos cuadrados sobre los totales de los meses completos (mínimo 3 puntos; \`flat\` si la pendiente es menor al 5% de la media). \`members\`: pagado, debido (participaciones más la parte no asignada de lo que pagó, igual que distribucion-gastos), saldo y desglose por mes alineado con \`series\`; incluye a los miembros actuales y a quien tenga actividad en la ventana. \`debts\`: datos del gráfico de deudas netas simplificadas; es el estado vigente de saldos_cruzados, independiente de la ventana, e idéntico a GET /grupos/{id}/deudas en \`edges\`. Importes en centavos. ${ANALYTICS_PRIVACY}`,
            success: {
                status: 200,
                schema: "AnalyticsReport",
                description: "Analítica",
                headers: SUCCESS_HEADERS,
            },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/mensual",
            operationId: "getMonthlyReport",
            query: toOpenApiSchema(monthlyReportQuerySchema),
            errors: MONTHLY_ERRORS,
            summary:
                "Reporte mensual personal: ingresos y gastos sin transferencias, desglose, abonos y deuda por tarjeta",
            description: MONTHLY_DESCRIPTION,
            success: { status: 200, schema: "MonthlyReport", description: "Reporte mensual", headers: SUCCESS_HEADERS },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/exportar/excel",
            operationId: "exportExcelReport",
            summary: "Reporte ejecutivo del hogar en Excel (.xlsx)",
            description: `${EXPORT_FILTERS} Libro con seis hojas, en este orden: \`Resumen\`, \`Balance\`, \`Distribución\`, \`Presupuesto\`, \`Analítica\` y \`Deudas\`, con los bloques del hogar de balance, distribucion-gastos, gasto-vs-presupuesto y analitica (incluidas las deudas netas simplificadas). Los importes son celdas numéricas en pesos con formato de moneda (derivados de los centavos enteros), los porcentajes celdas numéricas y los textos siempre cadenas (nunca fórmulas); un valor nulo es una celda vacía. Las columnas \`Id de usuario\` y el desglose mensual por miembro solo van en el .xlsx. Un hogar sin datos produce igualmente un archivo válido. ${EXPORT_PRIVACY}`,
            success: {
                status: 200,
                binary: { contentType: XLSX_CONTENT_TYPE },
                description: "Archivo .xlsx",
                headers: EXPORT_HEADERS,
            },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/exportar/pdf",
            operationId: "exportPdfReport",
            summary: "Reporte ejecutivo del hogar en PDF",
            description: `${EXPORT_FILTERS} PDF A4 vertical con fuente estándar, encabezado con título, hogar, periodo y fecha de generación, pie \`Página n de m\` y las secciones Resumen ejecutivo, Balance del hogar, Distribución del gasto, Gasto contra presupuesto, Analítica y Deudas netas simplificadas (lista \`<deudor> paga <monto> a <acreedor>\` o \`Hogar saldado\`). Importes como \`$1,234.56\`, fechas \`dd/mm/aaaa\` en America/Mexico_City. Las fuentes estándar solo cubren Latin-1: los caracteres fuera de él (por ejemplo emoji o CJK en nombres) se sustituyen por \`?\`. Los metadatos solo llevan título y asunto fijos y la fecha de generación, sin autor. Un hogar sin datos produce igualmente un archivo válido. ${EXPORT_PRIVACY}`,
            success: {
                status: 200,
                binary: { contentType: "application/pdf" },
                description: "Archivo PDF",
                headers: EXPORT_HEADERS,
            },
        },
        {
            ...common,
            method: "get",
            path: "/reportes/exportar/csv",
            operationId: "exportCsvReport",
            summary: "Reporte ejecutivo del hogar en CSV",
            description: CSV_DESCRIPTION,
            success: {
                status: 200,
                text: { contentType: "text/csv" },
                description: "Archivo CSV (UTF-8 con BOM)",
                headers: EXPORT_HEADERS,
            },
        },
    ];
}

export function reportSchemas(): Record<string, Json> {
    const accountBalance = object({
        id: UUID,
        name: { type: "string" },
        type: { type: "string", enum: ["DEBIT", "CREDIT", "CASH"] },
        balanceInCents: CENTS,
        creditLimitInCents: NULLABLE_CENTS,
        installmentReservedInCents: CENTS,
        usedCreditInCents: NULLABLE_CENTS,
        balanceInFavorInCents: NULLABLE_CENTS,
        availableCreditInCents: NULLABLE_CENTS,
    });
    const monthTotal = object({ month: { type: "string", pattern: "^\\d{4}-\\d{2}$" }, totalInCents: CENTS });
    const person = closed({ userId: UUID, paidInCents: CENTS, owedInCents: CENTS });
    const paymentRow = closed({ accountId: UUID, name: { type: "string" }, totalInCents: CENTS, count: COUNT });
    const personalBalance = object({
        accounts: list(accountBalance),
        assetsInCents: CENTS,
        creditUsedInCents: CENTS,
        creditBalanceInFavorInCents: CENTS,
        creditLimitInCents: CENTS,
        availableCreditInCents: CENTS,
        creditUtilizationPercent: NULLABLE_PERCENT,
        installmentDebtInCents: CENTS,
        netWorthInCents: CENTS,
        receivableInCents: CENTS,
        receivableDueNowInCents: CENTS,
        cashLoanReceivableInCents: CENTS,
    });
    const personalDistribution = object({
        totalInCents: CENTS,
        byAccount: list(object({ accountId: UUID, name: { type: "string" }, totalInCents: CENTS, percent: PERCENT })),
        byCategory: list(
            object({
                category: PERSONAL_CATEGORY,
                categoryName: CATEGORY_NAME,
                totalInCents: CENTS,
                percent: PERCENT,
            }),
        ),
    });
    return {
        PersonalBalanceReport: object({ data: object({ asOf: DATE_TIME, personal: personalBalance }) }),
        PersonalDistributionReport: object({
            data: object({ period: object({ from: DATE_TIME, to: DATE_TIME }), personal: personalDistribution }),
        }),
        MonthlyReport: closed({
            data: closed({
                month: { type: "string", pattern: "^\\d{4}-\\d{2}$" },
                from: DATE_TIME,
                to: DATE_TIME,
                timeZone: {
                    type: "string",
                    description: "Zona IANA del usuario (`timeZone` de sus preferencias) con la que se calculó el mes.",
                },
                totalIncomeInCents: CENTS,
                totalExpensesInCents: CENTS,
                netInCents: CENTS,
                reimbursementsInCents: CENTS,
                cashLoansInCents: CENTS,
                loanRepaymentsInCents: CENTS,
                netAfterReimbursementsInCents: { type: "integer" },
                netCashInCents: { type: "integer" },
                byCategory: list(
                    closed({
                        category: PERSONAL_CATEGORY,
                        categoryName: CATEGORY_NAME,
                        totalInCents: CENTS,
                    }),
                ),
                byAccount: list(
                    closed({
                        accountId: UUID,
                        name: { type: "string" },
                        type: { type: "string", enum: ["DEBIT", "CREDIT", "CASH"] },
                        incomeInCents: CENTS,
                        expensesInCents: CENTS,
                        reimbursementsInCents: CENTS,
                        cashLoansInCents: CENTS,
                        loanRepaymentsInCents: CENTS,
                    }),
                ),
                byPerson: list(person),
                cardPayments: closed({ totalInCents: CENTS, payments: list(paymentRow) }),
                cards: list(
                    closed({
                        accountId: UUID,
                        name: { type: "string" },
                        chargesInCents: CENTS,
                        paymentsInCents: CENTS,
                        balanceInCents: CENTS,
                        creditLimitInCents: NULLABLE_CENTS,
                        installmentDebtInCents: CENTS,
                        totalDebtInCents: CENTS,
                    }),
                ),
            }),
        }),
        AnalyticsReport: object({
            data: object({
                groupId: UUID,
                asOf: DATE_TIME,
                period: object({ from: DATE_TIME, to: DATE_TIME }),
                series: list(
                    object({
                        month: { type: "string", pattern: "^\\d{4}-\\d{2}$" },
                        from: DATE_TIME,
                        to: DATE_TIME,
                        complete: { type: "boolean" },
                        expenseCount: COUNT,
                        totalInCents: CENTS,
                        averageExpenseInCents: CENTS,
                        changePercent: NULLABLE_PERCENT,
                    }),
                ),
                summary: object({
                    expenseCount: COUNT,
                    totalInCents: CENTS,
                    monthsCounted: COUNT,
                    averageMonthlyInCents: NULLABLE_CENTS,
                    medianMonthlyInCents: NULLABLE_CENTS,
                    highestMonth: { ...monthTotal, nullable: true },
                    lowestMonth: { ...monthTotal, nullable: true },
                    expense: object({
                        averageInCents: CENTS,
                        p50InCents: CENTS,
                        p90InCents: CENTS,
                        maxInCents: CENTS,
                    }),
                }),
                trend: object({
                    method: { type: "string", enum: ["linear-regression"] },
                    points: COUNT,
                    direction: { type: "string", enum: ["up", "down", "flat", "insufficient_data"] },
                    slopeInCentsPerMonth: NULLABLE_CENTS,
                    slopePercentOfMean: NULLABLE_PERCENT,
                }),
                members: list(
                    object({
                        userId: UUID,
                        paidInCents: CENTS,
                        owedInCents: CENTS,
                        balanceInCents: CENTS,
                        paidPercent: PERCENT,
                        owedPercent: PERCENT,
                        expenseCount: COUNT,
                        averageMonthlyPaidInCents: NULLABLE_CENTS,
                        paidByMonthInCents: list(CENTS),
                        owedByMonthInCents: list(CENTS),
                    }),
                ),
                debts: object({
                    nodes: list(object({ userId: UUID, netInCents: CENTS })),
                    edges: list(object({ debtorId: UUID, creditorId: UUID, amountInCents: CENTS })),
                    totalTransferInCents: CENTS,
                    transferCount: COUNT,
                    settled: { type: "boolean" },
                }),
            }),
        }),
        BalanceReport: object({
            data: object({
                groupId: UUID,
                asOf: DATE_TIME,
                period: object({
                    from: DATE_TIME,
                    to: DATE_TIME,
                    expenseCount: COUNT,
                    expensesInCents: CENTS,
                }),
                household: object({
                    members: list(object({ userId: UUID, netInCents: CENTS })),
                    totalOwedInCents: CENTS,
                    openDebtsInCents: CENTS,
                    disputedDebtsInCents: CENTS,
                }),
                personal: personalBalance,
            }),
        }),
        DistributionReport: object({
            data: object({
                groupId: UUID,
                period: object({ from: DATE_TIME, to: DATE_TIME }),
                household: object({
                    expenseCount: COUNT,
                    totalInCents: CENTS,
                    byCategory: list(
                        object({
                            categoryId: UUID,
                            categoryName: { type: "string" },
                            count: COUNT,
                            totalInCents: CENTS,
                            percent: PERCENT,
                        }),
                    ),
                    byPerson: list(object({ userId: UUID, paidInCents: CENTS, owedInCents: CENTS })),
                }),
                personal: personalDistribution,
            }),
        }),
        BudgetReport: object({
            data: object({
                groupId: UUID,
                period: object({ from: DATE_TIME, to: DATE_TIME }),
                rows: list(
                    object({
                        budgetId: UUID,
                        categoryId: UUID,
                        categoryName: { type: "string" },
                        periodStart: DATE_TIME,
                        periodEnd: DATE_TIME,
                        limitInCents: CENTS,
                        consumedInCents: CENTS,
                        remainingInCents: CENTS,
                        deviationInCents: CENTS,
                        usedPercent: PERCENT,
                        exceeded: { type: "boolean" },
                    }),
                ),
                unbudgeted: list(object({ categoryId: UUID, categoryName: { type: "string" }, spentInCents: CENTS })),
                totals: object({
                    limitInCents: CENTS,
                    consumedInCents: CENTS,
                    deviationInCents: CENTS,
                    usedPercent: NULLABLE_PERCENT,
                }),
            }),
        }),
    };
}
