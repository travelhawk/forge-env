import { CliError } from "./errors.js";
import { GLOBAL_SCOPE } from "./store.js";

const KEY_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ENV_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function isKeyName(name: string): boolean {
  return KEY_NAME.test(name);
}

export function isProjectName(project: string): boolean {
  return PROJECT_NAME.test(project) && project !== GLOBAL_SCOPE;
}

export function assertKeyName(name: string): string {
  if (!isKeyName(name)) {
    throw new CliError(`Invalid name "${name}". Use letters, digits and _, not starting with a digit.`);
  }
  return name;
}

export function assertEnvName(env: string): string {
  if (!ENV_NAME.test(env)) {
    throw new CliError(`Invalid environment "${env}". Use letters, digits, - and _, e.g. production.`);
  }
  return env;
}

export function assertProjectName(project: string): string {
  if (!isProjectName(project)) {
    throw new CliError(
      `Invalid project name "${project}". Use letters, digits, ., - and _; "${GLOBAL_SCOPE}" is reserved.`,
    );
  }
  return project;
}

/** A NUL byte cannot be passed to a program in an environment variable. */
export function hasNul(value: string): boolean {
  return value.includes("\0");
}

export function assertStorableValue(name: string, value: string): void {
  if (hasNul(value)) {
    throw new CliError(`The value of ${name} contains a NUL byte, which programs cannot receive as an environment variable. Nothing was changed.`);
  }
}
