declare module "openapi-to-postmanv2" {
    interface ConversionResult {
        result: boolean;
        reason?: string;
        output?: { type: string; data: unknown }[];
    }
    const converter: {
        convert: (
            input: { type: "json"; data: unknown },
            options: Record<string, unknown>,
            callback: (error: Error | null, result: ConversionResult) => void,
        ) => void;
    };
    export default converter;
}
