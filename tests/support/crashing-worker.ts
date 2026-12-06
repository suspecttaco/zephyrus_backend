import workerpool from "workerpool";

workerpool.worker({
    "diagnostic.echo": () => {
        process.exit(1);
    },
    "diagnostic.cpu-burn": ({ iterations }: { iterations: number }) => {
        const until = Date.now() + iterations;
        while (Date.now() < until);
        return { checksum: 0 };
    },
});
