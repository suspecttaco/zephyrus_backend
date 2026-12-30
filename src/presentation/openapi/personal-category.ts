export const PERSONAL_CATEGORY = {
    type: "string",
    description:
        "Categoría personal: GROCERIES, RENT, TRANSPORT, UTILITIES, ENTERTAINMENT, OTHER o el uuid de una categoría propia. El nombre se resuelve con GET /categorias, que incluye las archivadas.",
} as const;

export const CATEGORY_NAME = {
    type: "string",
    description: "Nombre vigente de la categoría para el usuario, también si está archivada.",
} as const;

export const CATEGORY_ASSIGNMENT_NOTE =
    "`category` admite cualquier categoría personal activa propia: una inexistente o ajena responde 422 `unknown_category` y una archivada 422 `category_archived`.";
