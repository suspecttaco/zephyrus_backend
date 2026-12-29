import { runRemindersCli } from "./reminders-cli.js";

process.exitCode = await runRemindersCli(process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
