// A readline prompt: asks for a name, then prints a greeting and a secret.
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.question("Your name? ", (answer) => {
  console.log(`Hello ${answer}, token ${process.env.TOKEN}`);
  rl.close();
});
