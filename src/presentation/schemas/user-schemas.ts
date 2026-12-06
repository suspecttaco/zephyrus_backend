import { z } from "zod";
import { UserRole } from "../../domain/enums.js";
import { listQuerySchema } from "./query-schemas.js";

// strict(): una clave desconocida en la query debe dar 400 en lugar de ignorarse en silencio.
export const userListQuerySchema = listQuerySchema({
    sortable: ["createdAt", "email", "name"] as const,
    defaultSortBy: "createdAt",
}).strict();

export const changeUserRoleSchema = z.strictObject({ role: z.enum(UserRole) });
