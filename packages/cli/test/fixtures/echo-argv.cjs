// Prints its arguments as JSON. Used to check that run passes args unchanged.
process.stdout.write(JSON.stringify(process.argv.slice(2)) + "\n");
