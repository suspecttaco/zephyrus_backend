export const CARD_CUTOFF_JOB = "notification.card-cutoff";

export const cardCutOffJobId = (accountId: string, cutOffDate: string): string => `cutoff-${accountId}-${cutOffDate}`;
