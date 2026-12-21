import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

export class OutputFile {
  constructor(readonly path: string) {
    mkdirSync(dirname(path), { recursive: true });
  }

  static forTarget(serversDir: string, target: string): OutputFile {
    return new OutputFile(join(serversDir, `${target}.log`));
  }

  section(title: string): void {
    appendFileSync(this.path, `\n===== ${title} at ${new Date().toISOString()} =====\n`);
  }

  readonly line = (text: string): void => {
    appendFileSync(this.path, `${text}\n`);
  };
}
