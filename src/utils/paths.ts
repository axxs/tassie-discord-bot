/**
 * File path validation for the bot's JSON data files
 */

import path from "path";

/**
 * Base directory for the bot's data files: DATA_DIR if set, otherwise the
 * working directory.
 */
export function getDataBaseDir(): string {
  return process.env.DATA_DIR || process.cwd();
}

/**
 * Resolve a data file path and make sure it stays inside an allowed base
 * directory. Relative paths resolve from the base. Rejects paths that
 * escape the base (for example via "..") and paths that are not .json files.
 *
 * @param filePath - Absolute or relative path to the data file
 * @param baseDir - Directory the file must live under (defaults to getDataBaseDir())
 * @returns The resolved absolute path
 * @throws Error if the path is outside baseDir or is not a .json file
 */
export function resolveDataFilePath(
  filePath: string,
  baseDir: string = getDataBaseDir(),
): string {
  if (filePath.includes("\0")) {
    throw new Error("Data file path contains a null byte");
  }

  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, filePath);
  const relative = path.relative(base, resolved);

  if (
    relative === "" ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error(
      `Data file path ${resolved} is outside the allowed directory ${base}`,
    );
  }

  if (path.extname(resolved).toLowerCase() !== ".json") {
    throw new Error(`Data file path ${resolved} must be a .json file`);
  }

  return resolved;
}
