export function hasErrorCode(
    error: unknown,
    code: string,
): error is NodeJS.ErrnoException {
    return error instanceof Error && "code" in error && error.code === code;
}

export function isMissingPathError(
    error: unknown,
): error is NodeJS.ErrnoException {
    return hasErrorCode(error, "ENOENT");
}

export function getErrorCode(error: unknown): string {
    return error instanceof Error && "code" in error
        ? String(error.code)
        : "unknown";
}

export function isPlainObject(
    value: unknown,
): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function readNonEmptyString(
    object: Record<string, unknown>,
    key: string,
): string | null {
    const value = object[key];

    if (typeof value !== "string") {
        return null;
    }

    const trimmedValue = value.trim();
    return trimmedValue.length > 0 ? trimmedValue : null;
}

export function first<T>(values: readonly T[]): T | null {
    return values[0] ?? null;
}
