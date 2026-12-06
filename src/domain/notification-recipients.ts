export interface NotificationParties {
    debtorId: string;
    creditorId: string;
    actorUserId: string;
}

// Las partes menos el actor; un administrador ajeno a la liquidación no está entre ellas, así que avisa a ambas.
export function notificationRecipients({ debtorId, creditorId, actorUserId }: NotificationParties): string[] {
    return [debtorId, creditorId].filter((id, index, ids) => id !== actorUserId && ids.indexOf(id) === index);
}
