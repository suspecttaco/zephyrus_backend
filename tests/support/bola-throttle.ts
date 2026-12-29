import { noopAccountEmailDispatcher } from "../../src/application/account-email.js";
import { AccountEmailThrottle } from "../../src/application/account-email-throttle.js";
import type { LoginAttemptStore } from "../../src/application/login-attempt-store.js";
import { MemoryLoginAttemptStore } from "../../src/application/memory-login-attempt-store.js";
import type { AppDependencies } from "../../src/presentation/app.js";

// Los fallos de confirmación se cuentan por IP y toda la matriz sale de la misma: sin vaciarlo en cada celda, el
// estado de una ruta dependería de qué otras filas cayeron en su fragmento. El límite es el de producción.
export function perCellAccountEmail(): {
    accountEmail: NonNullable<AppDependencies["accountEmail"]>;
    reset: () => void;
} {
    let store = new MemoryLoginAttemptStore();
    const current: LoginAttemptStore = {
        read: (key) => store.read(key),
        increment: (key, windowMs) => store.increment(key, windowMs),
        remove: (key) => store.remove(key),
    };
    return {
        accountEmail: { dispatcher: noopAccountEmailDispatcher, throttle: new AccountEmailThrottle(current) },
        reset: () => {
            store = new MemoryLoginAttemptStore();
        },
    };
}
