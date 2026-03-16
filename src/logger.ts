const LOG_PREFIX = "[winwsl]";

export interface Logger {
    info(message: string): void;
    readonly isVerbose: boolean;
    error(message: string): void;
    verbose(message: string): void;
}

export function createLogger(isVerbose: boolean): Logger {
    return {
        info(message) {
            console.error(`${LOG_PREFIX} ${message}`);
        },
        isVerbose,
        error(message) {
            console.error(`${LOG_PREFIX} ${message}`);
        },
        verbose(message) {
            if (!isVerbose) {
                return;
            }

            console.error(`${LOG_PREFIX} ${message}`);
        },
    };
}

export function formatError(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}
