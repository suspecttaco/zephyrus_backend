import type { User } from "../domain/entities/user.js";
import { AccountRejectedError } from "../domain/errors.js";
import type { ChangeCodeGuard } from "./change-code-guard.js";
import type { CurrentPasswordGuard, RequestOrigin } from "./current-password-guard.js";

// Sin contraseña la única prueba es el código del correo, que el llamador verifica; sin correo no hay ninguna.
export async function proveIdentity(
    guards: { currentPassword: CurrentPasswordGuard; codes: ChangeCodeGuard },
    user: User,
    password: string | undefined,
    origin: RequestOrigin,
): Promise<void> {
    if (user.hasPassword()) {
        await guards.currentPassword.assert(user, password, origin);
        return;
    }
    if (!guards.codes.required) throw new AccountRejectedError("email_code_unavailable");
}
