import { runReconcileCli } from "./reconcile-cli.js";

process.exitCode = await runReconcileCli(process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
