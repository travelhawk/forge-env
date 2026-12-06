import { main } from "./cli.js";
import { EXIT_ERROR } from "./core/exitcodes.js";

// Node reads NODE_DEBUG at startup; its debug output (spawn env, stream chunks)
// would show secret values on stderr, past the masking.
if (process.env.NODE_DEBUG) {
  process.stderr.write("Error: NODE_DEBUG is set; Node's debug output can contain secret values. Unset it and run again.\n");
  process.exitCode = EXIT_ERROR;
} else {
  process.exitCode = await main(process.argv);
}
