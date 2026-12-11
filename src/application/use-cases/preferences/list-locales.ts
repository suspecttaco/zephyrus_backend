import { SUPPORTED_LOCALES } from "../../../domain/locale-catalog.js";
import type { SupportedLocale } from "../../../domain/locale-catalog.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListLocales {
    execute(input: { context: AuthenticatedContext }): SupportedLocale[] {
        assertPermission(input.context.role, Permission.PROFILE_READ);
        return SUPPORTED_LOCALES.map((locale) => ({ ...locale }));
    }
}
