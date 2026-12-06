export function out(line = ""): void {
  process.stdout.write(line + "\n");
}

export function warn(line: string): void {
  process.stderr.write(line + "\n");
}

export function outJson(value: unknown): void {
  process.stdout.write(JSON.stringify(value, null, 2) + "\n");
}
