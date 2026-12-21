import type { FileResult, FileRunner } from "../src/util/runFile.js";

interface FakePr {
  url: string;
  number: number;
  state: string;
  head: string;
}

const ok = (stdout = ""): FileResult => ({ code: 0, stdout, stderr: "", timedOut: false });
const fail = (stderr: string): FileResult => ({ code: 1, stdout: "", stderr, timedOut: false });

/** An in-memory stand-in for `git` and `gh` in one target repo. Every call is recorded. */
export class FakeRepo {
  readonly calls: string[][] = [];
  readonly heads = new Map<string, string>([["main", "sha0"]]);
  readonly subjects = new Map<string, string>();
  readonly remote = new Map<string, string>();
  readonly prs: FakePr[] = [];
  current = "main";
  dirty = "";
  stashes = 0;
  /** When set, every `gh` call fails with this message, as without network or auth. */
  ghError = "";
  /** When set, `git fetch` fails with this message. */
  fetchError = "";
  originUrl = "https://github.com/me/site.git";
  /** What `git diff --numstat main...HEAD` prints. */
  numstat = "3\t1\tsrc/App.js\n";
  /** Tracked files that differ from HEAD, as `git diff --name-only HEAD` prints them. */
  changed: string[] = [];
  /** Paths passed to `git restore`, in order. */
  readonly restored: string[] = [];
  private shaCounter = 0;

  readonly run: FileRunner = (command, args) => {
    this.calls.push([command, ...args]);
    return Promise.resolve(command === "git" ? this.git([...args]) : this.gh([...args]));
  };

  /** What Tirion would do: change a file in the working tree. */
  edit(): void {
    this.dirty = " M src/App.js";
  }

  commands(name: string): string[][] {
    return this.calls.filter((call) => call[0] === name).map((call) => call.slice(1));
  }

  private newSha(): string {
    this.shaCounter += 1;
    return `sha${this.shaCounter}`;
  }

  private sha(ref: string): string {
    const tracking = "refs/remotes/origin/";
    if (ref.startsWith(tracking)) return this.remote.get(ref.slice(tracking.length)) ?? "";
    return this.heads.get(ref === "HEAD" ? this.current : ref) ?? "";
  }

  private git(args: string[]): FileResult {
    const [cmd, ...rest] = args;
    const handlers: Record<string, () => FileResult> = {
      "rev-parse": () => this.revParse(rest),
      status: () => ok(this.dirty),
      diff: () => ok(rest.includes("--name-only") ? this.changed.join("\n") : this.numstat),
      restore: () => this.restore(rest.slice(rest.indexOf("--") + 1)),
      checkout: () => this.checkout(rest),
      add: () => ok(),
      commit: () => this.commit(rest[1] ?? ""),
      "merge-base": () => ok(this.sha("main")),
      reset: () => this.reset(rest[1] ?? ""),
      log: () => this.log(rest.at(-1) ?? ""),
      fetch: () => (this.fetchError ? fail(this.fetchError) : ok()),
      branch: () => this.createBranch(rest.slice(-2)),
      stash: () => this.stash(),
      "ls-remote": () => this.lsRemote(rest.at(-1) ?? ""),
      remote: () => ok(this.originUrl),
      push: () => this.push(rest.at(-1) ?? ""),
    };
    return handlers[cmd ?? ""]?.() ?? fail(`fake git: unknown command ${args.join(" ")}`);
  }

  /** For a `main..<ref>` range, one commit when the ref is not at main's sha. */
  private log(range: string): FileResult {
    const [base = "", ref] = range.split("..");
    if (ref === undefined) return ok(this.subjects.get(this.current) ?? "");
    return ok(this.sha(ref) === this.sha(base) ? "" : `${this.sha(ref)} ${this.subjects.get(ref) ?? "earlier fix"}`);
  }

  private createBranch([name = "", ref = ""]: string[]): FileResult {
    this.heads.set(name, this.sha(ref));
    return ok();
  }

  private revParse(rest: string[]): FileResult {
    if (rest[0] === "--abbrev-ref") return ok(this.current);
    if (rest[0] === "--git-path") return ok(`.git/${rest[1] ?? ""}`);
    if (rest[0] === "--verify") return this.heads.has((rest[2] ?? "").replace("refs/heads/", "")) ? ok() : fail("");
    return ok(this.sha(rest[0] ?? "HEAD"));
  }

  private checkout(rest: string[]): FileResult {
    if (rest[0] === "-b") {
      const [, branch = "", base = "main"] = rest;
      this.heads.set(branch, this.sha(base));
      this.current = branch;
      return ok();
    }
    if (!this.heads.has(rest[0] ?? "")) return fail(`no branch ${rest[0]}`);
    this.current = rest[0] ?? "main";
    return ok();
  }

  private commit(message: string): FileResult {
    if (this.dirty === "") return fail("nothing to commit");
    this.heads.set(this.current, this.newSha());
    this.subjects.set(this.current, message);
    this.dirty = "";
    return ok();
  }

  private reset(base: string): FileResult {
    if (this.sha("HEAD") !== base) this.dirty = " M src/App.js";
    this.heads.set(this.current, base);
    return ok();
  }

  private restore(pathspecs: string[]): FileResult {
    const paths = pathspecs.map((spec) => spec.replace(/^:\(literal\)/, ""));
    this.restored.push(...paths);
    this.changed = this.changed.filter((path) => !paths.includes(path));
    return ok();
  }

  private stash(): FileResult {
    this.stashes += 1;
    this.dirty = "";
    return ok();
  }

  private lsRemote(ref: string): FileResult {
    const branch = ref.replace("refs/heads/", "");
    const sha = this.remote.get(branch);
    return ok(sha ? `${sha}\t${ref}` : "");
  }

  private push(refspec: string): FileResult {
    const branch = refspec.split(":")[0] ?? "";
    this.remote.set(branch, this.sha(branch));
    return ok();
  }

  private gh(args: string[]): FileResult {
    if (this.ghError) return fail(this.ghError);
    const head = args[args.indexOf("--head") + 1] ?? "";
    if (args[1] === "list") return ok(JSON.stringify(this.prs.filter((pr) => pr.head === head)));
    const number = this.prs.length + 1;
    const url = `https://github.com/me/site/pull/${number}`;
    this.prs.push({ url, number, state: "OPEN", head });
    return ok(`Creating pull request\n${url}\n`);
  }
}
