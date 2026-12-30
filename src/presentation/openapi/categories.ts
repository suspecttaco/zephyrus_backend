import { MAX_ACTIVE_CATEGORIES, MAX_OWN_CATEGORY_ROWS } from "../../domain/category-list.js";
import { scopedCategoryBodySchema } from "../schemas/category-schemas.js";
import { toOpenApiSchema } from "./openapi.js";
import type { DocumentedOperation } from "./openapi.js";

type Json = Record<string, unknown>;

function object(props: Record<string, Json>): Json {
    return { type: "object", required: Object.keys(props), properties: props };
}

const NO_STORE: Json = {
    "Cache-Control": {
        description: "Siempre no-store: la lista es propia del usuario o del hogar.",
        schema: { type: "string", enum: ["no-store"] },
    },
};

interface CategoryScopeDoc {
    path: string;
    scopeParams: string[];
    // Sufijo de operationId y de los resúmenes.
    id: "Household" | "Personal";
    of: string;
    readers: string;
    writers: string;
    resource: string;
    totalResource: string;
    protectedName: string;
    records: string;
    blocking: string;
    listErrors: number[];
}

const HOUSEHOLD: CategoryScopeDoc = {
    path: "/grupos/{id}/categorias",
    scopeParams: ["id"],
    id: "Household",
    of: "del hogar",
    readers: "Cualquier miembro del hogar, con los mismos permisos y errores que leerlo.",
    writers: "Solo un administrador del hogar (`GROUP_ADMIN` con cuenta no Lectora).",
    resource: "household_categories",
    totalResource: "household_categories_total",
    protectedName: "Otros",
    records: "algún gasto o presupuesto",
    blocking: "presupuestos vigentes o futuros",
    listErrors: [400, 401, 403, 404, 405],
};

const PERSONAL: CategoryScopeDoc = {
    path: "/categorias",
    scopeParams: [],
    id: "Personal",
    of: "personal",
    readers: "Siempre las del usuario del token.",
    writers: "Siempre las del usuario del token; el rol `READER` no puede escribir.",
    resource: "personal_categories",
    totalResource: "personal_categories_total",
    protectedName: "Otro",
    records: "algún movimiento, pago recurrente o compra a plazos",
    blocking: "pagos recurrentes o compras a plazos activas",
    listErrors: [400, 401, 405],
};

export function categoryOperations(): DocumentedOperation[] {
    return [...operationsFor(PERSONAL), ...operationsFor(HOUSEHOLD)];
}

function operationsFor(scope: CategoryScopeDoc): DocumentedOperation[] {
    const common = { tag: "Categorías", public: false } as const;
    const item = `${scope.path}/{categoryId}`;
    const itemParams = [...scope.scopeParams, "categoryId"];
    const household = scope.id === "Household";
    const names = `El nombre tiene de 1 a 40 caracteres y es único en la lista sin distinguir mayúsculas ni acentos (la ñ sí). Un nombre activo responde 409 \`name_taken\` y uno de una categoría archivada 409 \`name_archived\`; ambos llevan \`categoryId\` en \`details\`.`;
    const saved = (status: 200 | 201, description: string) =>
        ({ status, schema: "ScopedCategory", description, headers: NO_STORE }) as const;
    const body = toOpenApiSchema(scopedCategoryBodySchema);
    const notFound = [403, 404];
    return [
        {
            ...common,
            method: "get",
            path: scope.path,
            operationId: `list${scope.id}Categories`,
            summary: household ? "Listar las categorías de un hogar" : "Listar las categorías personales",
            description: `${scope.readers} Sin paginar: primero las predeterminadas en su orden y después las propias por creación, activas y archivadas. \`used\` cuenta las activas y \`limit\` es su tope.`,
            success: { status: 200, schema: "ScopedCategoryList", description: "Categorías", headers: NO_STORE },
            errors: scope.listErrors,
            pathParams: scope.scopeParams,
        },
        {
            ...common,
            method: "post",
            path: scope.path,
            operationId: `create${scope.id}Category`,
            summary: `Crear una categoría ${scope.of}`,
            description: `${scope.writers} ${names} Con ${String(MAX_ACTIVE_CATEGORIES)} activas (\`${scope.resource}\`) o ${String(MAX_OWN_CATEGORY_ROWS)} propias contando las archivadas (\`${scope.totalResource}\`) responde 409 \`limit_reached\`.`,
            success: saved(201, "Categoría creada"),
            errors: household ? [400, 401, 403, 404, 405, 409, 413, 415] : [400, 401, 403, 405, 409, 413, 415],
            pathParams: scope.scopeParams,
            body,
        },
        {
            ...common,
            method: "patch",
            path: item,
            operationId: `rename${scope.id}Category`,
            summary: `Renombrar una categoría ${scope.of}`,
            description: `${scope.writers} El \`id\` no cambia. Devolver a una predeterminada su nombre original deshace el cambio. ${names}`,
            success: saved(200, "Categoría renombrada"),
            errors: [400, 401, ...notFound, 405, 409, 413, 415],
            pathParams: itemParams,
            body,
        },
        {
            ...common,
            method: "delete",
            path: item,
            operationId: `archive${scope.id}Category`,
            summary: `Quitar una categoría ${scope.of}`,
            description: `${scope.writers} Archiva la categoría si es predeterminada o ${scope.records} la usa, y la borra si es propia y sin uso; ningún registro cambia de categoría. \`${scope.protectedName}\` responde 409 \`category_protected\` y una con ${scope.blocking}, 409 \`category_in_use\` con \`count\`. Repetir sobre una archivada responde 204.`,
            success: { status: 204, description: "Categoría quitada" },
            errors: [400, 401, ...notFound, 405, 409],
            pathParams: itemParams,
        },
        {
            ...common,
            method: "post",
            path: `${item}/restaurar`,
            operationId: `restore${scope.id}Category`,
            summary: `Restaurar una categoría archivada ${scope.of}`,
            description: `${scope.writers} Con ${String(MAX_ACTIVE_CATEGORIES)} activas responde 409 \`limit_reached\`. Sobre una activa responde 200 sin cambios.`,
            success: saved(200, "Categoría restaurada"),
            errors: [400, 401, ...notFound, 405, 409],
            pathParams: itemParams,
        },
    ];
}

export function scopedCategorySchemas(): Record<string, Json> {
    const category = object({
        id: { type: "string", description: "Estable al renombrar o restaurar." },
        name: { type: "string" },
        base: { type: "boolean", description: "Predeterminada del catálogo." },
        protected: { type: "boolean", description: "No se puede quitar." },
        archived: { type: "boolean" },
    });
    return {
        ScopedCategory: category,
        ScopedCategoryList: object({
            data: { type: "array", items: { $ref: "#/components/schemas/ScopedCategory" } },
            limit: { type: "integer", minimum: 0 },
            used: { type: "integer", minimum: 0 },
        }),
    };
}
