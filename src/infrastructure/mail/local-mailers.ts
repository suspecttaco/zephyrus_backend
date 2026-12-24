import { randomUUID } from "node:crypto";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { MailMessage, Mailer } from "../../application/mailer.js";

export const noneMailer: Mailer = {
    driver: "none",
    send: () => Promise.resolve(),
};

export class ConsoleMailer implements Mailer {
    readonly driver = "console";

    constructor(private readonly write: (chunk: string) => void = (chunk) => void process.stdout.write(chunk)) {}

    // Escribe directo a stdout: el logger censura los tokens y aquí el enlace es justo lo que se quiere ver.
    send(message: MailMessage): Promise<void> {
        this.write(`--- correo ---\nPara: ${message.to}\nAsunto: ${message.subject}\n\n${message.text}\n---\n`);
        return Promise.resolve();
    }
}

export class FileMailer implements Mailer {
    readonly driver = "file";

    constructor(private readonly directory: string) {}

    async send(message: MailMessage): Promise<void> {
        await mkdir(this.directory, { recursive: true, mode: 0o700 });
        const target = join(this.directory, `${String(Date.now())}-${randomUUID()}.json`);
        // El renombrado evita que un lector vea el archivo a medias.
        await writeFile(`${target}.tmp`, JSON.stringify(message), { mode: 0o600 });
        await rename(`${target}.tmp`, target);
    }
}

export class MemoryMailer implements Mailer {
    readonly driver = "memory";
    readonly sent: MailMessage[] = [];

    send(message: MailMessage): Promise<void> {
        this.sent.push(message);
        return Promise.resolve();
    }
}
