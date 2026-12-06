import type { CrossBalance } from "../entities/cross-balance.js";
import type { CrossBalanceDelta } from "../cross-balance-deltas.js";

export interface CrossBalancePair {
    userAId: string;
    userBId: string;
}

export interface ICrossBalanceRepository {
    findByGroup(groupId: string): Promise<CrossBalance[]>;
    // Debe ser lo primero que una operación crítica pide en su transacción: las FK de gastos y participaciones toman
    // KEY SHARE sobre el grupo y, si se pide después, dos transacciones se interbloquean. No falla si el grupo no existe.
    lockGroup(groupId: string): Promise<void>;
    // Devuelve solo las filas existentes (no crea) en orden ascendente de par, bloqueadas hasta cerrar la transacción.
    findPairsForUpdate(groupId: string, pairs: readonly CrossBalancePair[]): Promise<CrossBalance[]>;
    // Única vía de escritura: suma cada delta en orden ascendente de par, crea la fila si falta y conserva las que quedan
    // en 0. Los deltas llegan ya fusionados (uno por par).
    applyDeltas(groupId: string, deltas: readonly CrossBalanceDelta[]): Promise<void>;
}
