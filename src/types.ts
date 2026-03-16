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

export interface ProjectFingerprint {
    installInputsHash: string;
    lockfileHash: string;
}

export interface ProjectContext {
    expectsEmptyInstall: boolean;
    fingerprint: ProjectFingerprint;
    installInputsMatchLockfile: boolean;
    rootDir: string;
}

export type ManagedTreeSyncStatus = "current" | "stale" | "unknown";

export interface SwitchResult {
    currentEnv: EnvName;
    needsInstall: boolean;
}
