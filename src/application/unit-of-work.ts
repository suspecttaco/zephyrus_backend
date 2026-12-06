import { log } from "./logging/logger.js";

export interface UnitOfWork {
    run<T>(operation: () => Promise<T>): Promise<T>;
    // Dentro de una transacción activa encola el hook y lo ejecuta solo tras confirmar la exterior; sin transacción
    // lo ejecuta de inmediato. Si la transacción revierte, o el intento se descarta por reintento, el hook se pierde.
    afterCommit?(hook: () => void): void;
}

export const directUnitOfWork: UnitOfWork = {
    async run<T>(operation: () => Promise<T>): Promise<T> {
        return operation();
    },
    afterCommit(hook: () => void): void {
        runAfterCommitHook(hook);
    },
};

// Un hook posterior al commit nunca debe alterar el resultado ya confirmado.
export function runAfterCommitHook(hook: () => void): void {
    try {
        hook();
    } catch {
        log.error("after_commit_hook_failed");
    }
}

export function runAfterCommitHooks(hooks: readonly (() => void)[]): void {
    for (const hook of hooks) runAfterCommitHook(hook);
}
