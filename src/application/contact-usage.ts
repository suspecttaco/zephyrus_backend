// Puerto hacia las deudas: en N48 no existe ningún consumidor, así que el adaptador por defecto responde "sin uso".
export interface ContactUsage {
    hasOpenDebts(contactId: string): Promise<boolean>;
    hasAnyDebt(contactId: string): Promise<boolean>;
}

export const noContactUsage: ContactUsage = {
    hasOpenDebts: () => Promise.resolve(false),
    hasAnyDebt: () => Promise.resolve(false),
};
