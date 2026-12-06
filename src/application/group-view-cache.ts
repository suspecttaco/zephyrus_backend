export type GroupView = "balance" | "net-balances" | "debts" | "ledger";

// Solo para el cálculo por hogar, posterior a la autorización: nunca se cachea nada que dependa del solicitante.
export interface GroupViewCache {
    read<T>(input: { groupId: string; view: GroupView }, load: () => Promise<T>): Promise<T>;
}

export const passThroughGroupViewCache: GroupViewCache = {
    read: (_input, load) => load(),
};
