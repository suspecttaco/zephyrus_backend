import { z } from "zod";
import { NotificationType } from "../../domain/enums.js";
import { pageShape } from "./entity-fields.js";
import { pendingField } from "./search-fields.js";

// pendingField ya parsea "true" | "false" de la consulta; aquí significa «leída».
export const notificationListQuerySchema = z.strictObject({
    ...pageShape,
    leida: pendingField.optional(),
    tipo: z.enum(NotificationType).optional(),
});

export const notificationMarkSchema = z.strictObject({});
