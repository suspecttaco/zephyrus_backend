import type { SettlementTransition } from "../entities/settlement-transition.js";

// Sin update ni delete: la inmutabilidad del historial es una propiedad del puerto.
export interface ISettlementHistoryRepository {
    append(entry: SettlementTransition): Promise<void>;
    // Orden cronológico ascendente; en empate de instante, el de inserción.
    findBySettlement(settlementId: string): Promise<SettlementTransition[]>;
    findById(id: string): Promise<SettlementTransition | null>;
    // after <= createdAt < before, en orden cronológico; lo usa el repositorio en memoria de notificaciones.
    findCreatedBetween(after: Date, before: Date): Promise<SettlementTransition[]>;
}
