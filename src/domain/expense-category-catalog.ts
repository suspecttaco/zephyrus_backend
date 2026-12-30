export const BASE_CATALOG_CREATED_AT = new Date("2026-11-01T00:00:00.000Z");

export const UTILITIES_CATEGORY_ID = "c0000000-0000-4000-8000-000000000003";

export const OTHERS_CATEGORY_ID = "c0000000-0000-4000-8000-000000000007";

export const BASE_EXPENSE_CATEGORIES: readonly { readonly id: string; readonly name: string }[] = [
    { id: "c0000000-0000-4000-8000-000000000001", name: "Alimentos" },
    { id: "c0000000-0000-4000-8000-000000000002", name: "Renta" },
    { id: UTILITIES_CATEGORY_ID, name: "Servicios" },
    { id: "c0000000-0000-4000-8000-000000000004", name: "Transporte" },
    { id: "c0000000-0000-4000-8000-000000000005", name: "Entretenimiento" },
    { id: "c0000000-0000-4000-8000-000000000006", name: "Salud" },
    { id: OTHERS_CATEGORY_ID, name: "Otros" },
];
