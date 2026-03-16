export const ACTIVE_DIR_NAME = "node_modules";
export const ENV_MARKER_NAME = ".winwslenv";
export const STATE_MARKER_NAME = ".winwslstate.json";
export const STAGING_SUFFIX = ".__winwsl_tmp__";

export const IGNORED_EMPTY_ENTRY_NAMES = new Set([
    ENV_MARKER_NAME,
    STATE_MARKER_NAME,
    ".package-lock.json",
]);

export const INSTALL_COMMAND_NAMES = new Set(["ci", "i", "install"]);
export const STATEFUL_NPM_COMMAND_NAMES = new Set([
    "ci",
    "dedupe",
    "i",
    "install",
    "prune",
    "rebuild",
    "remove",
    "rm",
    "uninstall",
    "update",
]);

export const MOVE_FALLBACK_ERROR_CODES = new Set([
    "EACCES",
    "EBUSY",
    "EEXIST",
    "EINVAL",
    "ENOTEMPTY",
    "EPERM",
    "EXDEV",
]);

export const CP_OPTIONS = {
    errorOnExist: false,
    force: true,
    preserveTimestamps: true,
    recursive: true,
    verbatimSymlinks: true,
};
