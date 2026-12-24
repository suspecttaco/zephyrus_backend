import type { AccountEmailKind } from "../../application/account-email.js";
import type { ComposeAccountEmail } from "../../application/use-cases/account-recovery/send-account-email.js";

interface Template {
    subject: string;
    intro: string;
    action?: string;
    closing: string;
}

// Ningún texto escrito por el usuario entra en un correo: así no sirve para mandar contenido ajeno.
const TEMPLATES: Readonly<Record<AccountEmailKind, Template>> = {
    verify_email: {
        subject: "Confirma tu correo en Zephyrus",
        intro: "Confirma que este correo es tuyo para terminar de proteger tu cuenta.",
        action: "Confirmar correo",
        closing: "El enlace vale 24 horas. Si no creaste esta cuenta, ignora este mensaje.",
    },
    reset_password: {
        subject: "Restablece tu contraseña de Zephyrus",
        intro: "Recibimos una solicitud para restablecer la contraseña de tu cuenta.",
        action: "Elegir contraseña nueva",
        closing: "El enlace vale 30 minutos y solo sirve una vez. Si no lo pediste, ignora este mensaje.",
    },
    password_changed: {
        subject: "Tu contraseña de Zephyrus cambió",
        intro: "La contraseña de tu cuenta se acaba de cambiar y se cerraron las demás sesiones.",
        closing: "Si no fuiste tú, restablece tu contraseña desde la pantalla de acceso.",
    },
    email_changed: {
        subject: "El correo de tu cuenta de Zephyrus cambió",
        intro: "La cuenta que usaba este correo ahora usa otra dirección.",
        closing: "Si no fuiste tú, contacta a quien administra tu hogar.",
    },
};

export const composeAccountEmail: ComposeAccountEmail = (kind, link) => {
    const { subject, intro, action, closing } = TEMPLATES[kind];
    const target = action && link ? { action, link: escapeHtml(link), raw: link } : null;
    const text = [intro, ...(target ? [`${target.action}: ${target.raw}`] : []), closing].join("\n\n");
    const button = target ? `<p><a href="${target.link}">${target.action}</a></p>` : "";
    const html = `<!doctype html><html lang="es"><body><p>${intro}</p>${button}<p>${closing}</p></body></html>`;
    return { subject, text, html };
};

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => `&#${String(char.charCodeAt(0))};`);
}
