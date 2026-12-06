import { runInstallmentChargesCli } from "./installment-charges-cli.js";

process.exitCode = await runInstallmentChargesCli(process.env, {
    out: (line) => {
        console.log(line);
    },
    err: (line) => {
        console.error(line);
    },
});
