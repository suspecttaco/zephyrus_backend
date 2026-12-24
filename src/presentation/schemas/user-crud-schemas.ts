import { z } from "zod";
import { UserRole } from "../../domain/enums.js";
import { accountCodeField, loginSchema, registerSchema } from "./auth-schemas.js";

export const createUserSchema = registerSchema.extend({ role: z.enum(UserRole).optional() });

export const updateUserSchema = z
    .strictObject({
        name: registerSchema.shape.name.optional(),
        email: registerSchema.shape.email.optional(),
        currentPassword: loginSchema.shape.password.optional(),
        code: accountCodeField.optional(),
    })
    // La contraseña sola no es un cambio: hace falta al menos un campo del perfil.
    .refine((value) => value.name !== undefined || value.email !== undefined, {
        params: { reason: "at_least_one_field" },
    });
