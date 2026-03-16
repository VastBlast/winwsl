import systemOs from "node:os";

import type { EnvName } from "./types.js";

export function isWslRuntime(): boolean {
    const release = systemOs.release().toLowerCase();

    return Boolean(
        process.env.WSL_DISTRO_NAME ||
            process.env.WSL_INTEROP ||
            release.includes("microsoft"),
    );
}

export function detectCurrentEnv(): EnvName {
    if (process.platform === "win32") {
        return "win";
    }

    if (process.platform === "linux" && isWslRuntime()) {
        return "wsl";
    }

    throw new Error(
        `winwsl only supports Windows and WSL runtimes, got ${process.platform}.`,
    );
}

export function getOppositeEnv(envName: EnvName): EnvName {
    return envName === "win" ? "wsl" : "win";
}

export function normalizeEnvName(value: string): EnvName | null {
    const normalizedValue = value.trim().toLowerCase();

    if (normalizedValue === "win" || normalizedValue === "windows") {
        return "win";
    }

    if (normalizedValue === "linux" || normalizedValue === "wsl") {
        return "wsl";
    }

    return null;
}
