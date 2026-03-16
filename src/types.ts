export type EnvName = "win" | "wsl";

export type PathKind = "directory" | "missing" | "other";

export type StoredEnvSource = "bin" | "marker" | "unknown";

export interface DetectedStoredEnv {
    env: EnvName | null;
    source: StoredEnvSource;
}

export interface TransferCounts {
    copiedCount: number;
    movedCount: number;
}

export interface SwitchResult {
    currentEnv: EnvName;
    needsInstall: boolean;
}
