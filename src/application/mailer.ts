export type MailDriver = "none" | "console" | "file" | "memory" | "gmail";

export interface MailMessage {
    to: string;
    subject: string;
    text: string;
    html: string;
}

export interface Mailer {
    readonly driver: MailDriver;
    send(message: MailMessage): Promise<void>;
    // Comprueba que la credencial siga sirviendo; solo la tienen los adaptadores con secreto.
    verify?(): Promise<void>;
}

// El proveedor rechazó el mensaje o la credencial: repetirlo no cambia nada.
export class MailRejectedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MailRejectedError";
    }
}

export class MailUnavailableError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MailUnavailableError";
    }
}
