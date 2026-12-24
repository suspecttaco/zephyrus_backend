import { describeFailure } from "../../describe-failure.js";
import { createMailer } from "../create-mailer.js";
import { loadMailConfig } from "../mail-config.js";

async function main(): Promise<void> {
    const mailer = createMailer(loadMailConfig(process.env));
    const flag = process.argv.indexOf("--to");
    const to = flag >= 0 ? process.argv[flag + 1] : undefined;
    if (!mailer.verify) throw new Error("mail:check needs MAIL_DRIVER=gmail");
    await mailer.verify();
    console.log("Credencial aceptada por Google.");
    if (!to) return;
    await mailer.send({
        to,
        subject: "Prueba de correo de Zephyrus",
        text: "El envío funciona.",
        html: "<p>El envío funciona.</p>",
    });
    console.log("Correo de prueba enviado.");
}

main().catch((error: unknown) => {
    console.error(describeFailure(error));
    process.exitCode = 1;
});
