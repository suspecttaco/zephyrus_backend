export interface CapacityShare {
    userId: string;
    amountInCents: number;
}

// La participación del propio pagador no consume capacidad: no genera saldo cruzado, y el alta con gasto nuevo la usa
// para repartir el total completo al pagador.
export function expenseDebtCapacity(input: {
    amountInCents: number;
    paidBy: string;
    participations: readonly CapacityShare[];
    openDebtsInCents: number;
}): number {
    const payer = input.paidBy.toLowerCase();
    const others = input.participations
        .filter((share) => share.userId.toLowerCase() !== payer)
        .reduce((sum, share) => sum + share.amountInCents, 0);
    return input.amountInCents - others - input.openDebtsInCents;
}
