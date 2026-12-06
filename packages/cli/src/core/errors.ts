import { EXIT_ERROR } from "./exitcodes.js";

/**
 * An expected failure with a user-facing message. The message must never
 * contain a secret value.
 */
export class CliError extends Error {
  constructor(
    message: string,
    readonly exitCode: number = EXIT_ERROR,
  ) {
    super(message);
    this.name = "CliError";
  }
}
