import { SUPPORTED_CURRENCIES } from "../../../domain/currency-catalog.js";
import type { SupportedCurrency } from "../../../domain/currency-catalog.js";
import { Permission, assertPermission } from "../../../domain/permissions.js";
import type { AuthenticatedContext } from "../../request-context.js";

export class ListCurrencies {
    execute(input: { context: AuthenticatedContext }): SupportedCurrency[] {
        assertPermission(input.context.role, Permission.PROFILE_READ);
        return SUPPORTED_CURRENCIES.map((currency) => ({ ...currency }));
    }
}
