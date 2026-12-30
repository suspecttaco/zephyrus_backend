export type RouteMethod = "GET" | "POST" | "PATCH" | "DELETE";

export interface RouteLine {
    method: RouteMethod;
    path: string;
    body?: Record<string, never>;
}

export interface AllowedRouteLine extends RouteLine {
    allowed: readonly number[];
}

const E12_RESOURCES = [
    "grupohogares",
    "usuarios",
    "categoriagastos",
    "gastos",
    "participaciongastos",
    "liquidaciones",
] as const;

// Las listas de gastos, participaciones y liquidaciones exigen groupId o expenseId: sin él, con token, responden 400.
const REQUIRED_FILTER_LISTS = new Set<string>(["gastos", "participaciongastos", "liquidaciones"]);

// Las categorías globales quedaron de solo lectura.
const READ_ONLY_RESOURCES = new Set<string>(["categoriagastos"]);

function resourceLines(resource: string): AllowedRouteLine[] {
    const base = `/api/v1/${resource}`;
    if (READ_ONLY_RESOURCES.has(resource)) {
        return [
            { method: "GET", path: base, allowed: [200, 401, 403] },
            { method: "POST", path: base, body: {}, allowed: [401, 405] },
            { method: "GET", path: `${base}/1`, allowed: [200, 401, 403, 404] },
            { method: "PATCH", path: `${base}/1`, body: {}, allowed: [401, 405] },
            { method: "DELETE", path: `${base}/1`, allowed: [401, 405] },
        ];
    }
    const list = REQUIRED_FILTER_LISTS.has(resource) ? [200, 400, 401, 403] : [200, 401, 403];
    return [
        { method: "GET", path: base, allowed: list },
        { method: "POST", path: base, body: {}, allowed: [201, 400, 401, 403, 409, 422] },
        { method: "GET", path: `${base}/1`, allowed: [200, 401, 403, 404] },
        { method: "PATCH", path: `${base}/1`, body: {}, allowed: [200, 400, 401, 403, 404, 422] },
        { method: "DELETE", path: `${base}/1`, allowed: [200, 204, 401, 403, 404] },
    ];
}

export const E12_LINES: readonly AllowedRouteLine[] = E12_RESOURCES.flatMap(resourceLines);

export const E21_LINES: readonly RouteLine[] = [
    { method: "GET", path: "/api/v1/gastos?grupo=1&categoria=1&mes=1" },
    { method: "GET", path: "/api/v1/gastos?page=1&limit=10&sortBy=id&order=DESC" },
    { method: "GET", path: "/api/v1/liquidaciones?pendiente=true" },
    { method: "GET", path: "/api/v1/liquidaciones?page=1&limit=10&sortBy=id&order=DESC" },
];
