import { z } from "zod";
import { UserRole } from "../../domain/enums.js";
import { registerSchema } from "./auth-schemas.js";
import { atLeastOneField } from "./entity-fields.js";

export const createUserSchema = registerSchema.extend({ role: z.enum(UserRole).optional() });

export const updateUserSchema = atLeastOneField(
    z.strictObject({
        name: registerSchema.shape.name.optional(),
        email: registerSchema.shape.email.optional(),
    }),
);
