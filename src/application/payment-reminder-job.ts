export const PAYMENT_REMINDER_JOB = "notification.payment-reminders";

export const paymentReminderJobId = (userId: string, now: Date): string =>
    `reminders-${userId}-${now.toISOString().slice(0, 10)}`;
