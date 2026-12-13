import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, type Project } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import { sourceControlDefinitions } from "../sourceControl/sourceControlDefinitions.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorktreeOpenBranch from "./WorktreeOpenBranch.ts";

// The same cases against real repositories: a remote, the checkout the project is, and a clone
// that pushes. Only the layer above git is faked, so the refs, tracking, worktrees and
// fast-forwards are git's own.

const driverLayer = GitVcsDriver.layer.pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-open-branch-git-" })),
  Layer.provideMerge(VcsProcess.layer),
);
const layerGit = driverLayer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

/** Git for the worktree, which the driver spawns once it has settled on the folder. */
const addsWorktree = (args: ReadonlyArray<string>) =>
  args.includes("worktree") &&
  args.includes("add") &&
  args.some((arg) => arg.startsWith("checkout.workers="));

/**
 * A moment for another operation to act in: just before the driver spawns git worktree add. What was set runs there, once.
 */
const makeGap = () => {
  let pending: Effect.Effect<void> | undefined;
  const spawner = Layer.effect(
    ChildProcessSpawner.ChildProcessSpawner,
    Effect.gen(function* () {
      const base = yield* ChildProcessSpawner.ChildProcessSpawner;
      return ChildProcessSpawner.make((command) =>
        Effect.suspend(() => {
          const matches =
            command._tag === "StandardCommand" && addsWorktree(command.args.map(String));
          const act = matches ? pending : undefined;
          if (act !== undefined) pending = undefined;
          return (act ?? Effect.void).pipe(Effect.andThen(base.spawn(command)));
        }),
      );
    }),
  );
  return {
    set: (act: Effect.Effect<void>) => {
      pending = act;
    },
    layer: driverLayer.pipe(
      Layer.provide(spawner),
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  };
};

const projectId = ProjectId.make("project:app");

/** A remote with `main` and `feature`, a clone to push from, and the project's own clone. */
const makeRepositories = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const base = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-open-branch-" });
  const run = (cwd: string, ...args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "WorktreeOpenBranch.git.test", cwd, args, timeoutMs: 30_000 })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const origin = path.join(base, "origin.git");
  const pusher = path.join(base, "pusher");
  const box = path.join(base, "box");
  const identify = (cwd: string) =>
    run(cwd, "config", "user.email", "test@test.com").pipe(
      Effect.andThen(run(cwd, "config", "user.name", "Test")),
    );
  const commit = (cwd: string, file: string) =>
    fileSystem
      .writeFileString(path.join(cwd, file), `${file}\n`)
      .pipe(
        Effect.andThen(run(cwd, "add", file)),
        Effect.andThen(run(cwd, "commit", "-m", file)),
        Effect.andThen(run(cwd, "rev-parse", "HEAD")),
      );
  yield* run(base, "init", "--bare", "--initial-branch=main", origin);
  yield* run(base, "clone", origin, pusher);
  yield* identify(pusher);
  yield* commit(pusher, "main.txt");
  yield* run(pusher, "push", "origin", "HEAD:refs/heads/main");
  yield* run(pusher, "checkout", "-b", "feature");
  const first = yield* commit(pusher, "feature-1.txt");
  yield* run(pusher, "push", "origin", "feature");
  yield* run(base, "clone", origin, box);
  yield* identify(box);
  return { run, commit, fileSystem, path, origin, pusher, box, first };
});

/** A post-checkout hook, which runs in the new worktree once git has put the checkout there. */
const postCheckout = (box: string, script: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const hook = path.join(box, ".git", "hooks", "post-checkout");
    yield* fileSystem.writeFileString(hook, `#!/bin/sh\n${script}\n`);
    yield* fileSystem.chmod(hook, 0o755);
  });
/** One that fails, as a project's own can. */
const failOnCheckout = (box: string) => postCheckout(box, "exit 1");

/** The folder the driver gives a worktree of `feature`, found by making one and taking it back. */
const featureFolder = (box: string) =>
  Effect.gen(function* () {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const made = yield* git.createWorktree({
      cwd: box,
      refName: "origin/feature",
      newRefName: "feature",
      path: null,
    });
    yield* git.removeWorktree({ cwd: box, path: made.worktree.path });
    yield* git.deleteLocalBranch({ cwd: box, refName: "feature", force: true });
    return made.worktree.path;
  });

/** `between` runs once the opener has looked at the branches, and before it asks git for a worktree. */
const open = (
  box: string,
  input: { readonly branch?: string } & Record<string, unknown> = {},
  between: Effect.Effect<void> = Effect.void,
) =>
  Effect.gen(function* () {
    const git = yield* GitVcsDriver.GitVcsDriver;
    const project = {
      id: projectId,
      title: "app",
      workspaceRoot: box,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      deletedAt: null,
    } as Project;
    const services = Layer.mergeAll(
      Layer.succeed(GitVcsDriver.GitVcsDriver, git),
      // The driver is what GitWorkflowService hands these calls to.
      Layer.mock(GitWorkflowService.GitWorkflowService)({
        repositoryRoot: () => Effect.succeed(box),
        remoteExists: (request) => git.remoteExists(request),
        fetchWorktreeBaseCommit: (request) => git.fetchWorktreeBaseCommit(request),
        listRefs: (request) => git.listRefs(request),
        createWorktree: (request, options) =>
          between.pipe(Effect.andThen(git.createWorktree(request, options))),
        removeWorktree: (request) => git.removeWorktree(request),
        deleteLocalBranch: (request) => git.deleteLocalBranch(request),
      }),
      Layer.mock(ProjectService.ProjectService)({
        getById: () => Effect.succeedSome(project),
      }),
    );
    const service = yield* WorktreeOpenBranch.WorktreeOpenBranch.pipe(
      Effect.provide(WorktreeOpenBranch.layer.pipe(Layer.provide(services))),
    );
    return yield* service.open(
      {
        environmentId: EnvironmentId.make("environment-box"),
        requestNamespace: "provider-session-box",
        thread: undefined,
        client: undefined,
        capabilities: new Set(["orchestration", "worktree"]),
        issuedAt: 1,
      },
      { projectId, branch: "feature", ...input },
    );
  });

it.effect("opens a pushed branch on a real worktree, then moves it forward and only forward", () =>
  Effect.gen(function* () {
    const { run, commit, fileSystem, path, pusher, box, first } = yield* makeRepositories;

    // A branch the project has never heard of: fetched, tracked, and compared with main.
    const opened = yield* open(box, { baseBranch: "main", expectCommit: first });
    expect(opened).toMatchObject({
      branch: "feature",
      remote: "origin",
      head: first,
      created: true,
    });
    expect(yield* run(opened.worktreePath, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe(
      "origin/feature",
    );
    expect(yield* run(box, "config", "branch.feature.t3-merge-base")).toBe("main");

    // Asked again, it is the same worktree, with nothing to move.
    const again = yield* open(box, { baseBranch: "main", expectCommit: first });
    expect(again).toMatchObject({ worktreePath: opened.worktreePath, head: first, created: false });

    // The remote moves on: the clean worktree follows it.
    const second = yield* commit(pusher, "feature-2.txt");
    yield* run(pusher, "push", "origin", "feature");
    const followed = yield* open(box, { expectCommit: second });
    expect(followed).toMatchObject({ worktreePath: opened.worktreePath, head: second });
    expect(yield* run(opened.worktreePath, "rev-parse", "HEAD")).toBe(second);

    // Changes in it, and the remote moves again: it is left as it is.
    yield* fileSystem.writeFileString(path.join(opened.worktreePath, "notes.txt"), "mine\n");
    const third = yield* commit(pusher, "feature-3.txt");
    yield* run(pusher, "push", "origin", "feature");
    const refused = yield* open(box, { expectCommit: third }).pipe(Effect.flip);
    expect(refused.message).toContain("uncommitted changes");
    expect(yield* run(opened.worktreePath, "rev-parse", "HEAD")).toBe(second);

    // Commits of its own, with the changes gone: left as it is too.
    yield* fileSystem.remove(path.join(opened.worktreePath, "notes.txt"));
    yield* commit(opened.worktreePath, "mine.txt");
    const diverged = yield* open(box, { expectCommit: third }).pipe(Effect.flip);
    expect(diverged.message).toContain("has commits that origin/feature does not");
  }).pipe(Effect.scoped, Effect.provide(layerGit)),
);

it.effect("removes the worktree and branch it made when the branch lacks the commit", () =>
  Effect.gen(function* () {
    const { run, box, pusher } = yield* makeRepositories;
    // A commit that only the pusher has.
    const unpushed = yield* run(pusher, "commit", "--allow-empty", "-m", "unpushed").pipe(
      Effect.andThen(run(pusher, "rev-parse", "HEAD")),
    );
    const failed = yield* open(box, { expectCommit: unpushed }).pipe(Effect.flip);
    expect(failed.message).toContain("does not hold commit");
    expect(yield* run(box, "worktree", "list", "--porcelain")).not.toContain("refs/heads/feature");
    expect(yield* run(box, "branch", "--list", "feature")).toBe("");
  }).pipe(Effect.scoped, Effect.provide(layerGit)),
);

it.effect("does not fetch a branch the remote lacks, nor leave a stale one to be used", () =>
  Effect.gen(function* () {
    const { run, box, pusher } = yield* makeRepositories;
    // The project knows `feature` from a fetch; then it is deleted on the remote.
    yield* run(box, "fetch", "origin");
    yield* run(pusher, "push", "origin", "--delete", "feature");
    const failed = yield* open(box).pipe(Effect.flip);
    expect(failed.message).toContain("origin has no branch feature");
    expect(yield* run(box, "worktree", "list", "--porcelain")).not.toContain("feature");
  }).pipe(Effect.scoped, Effect.provide(layerGit)),
);

it.effect("takes back what a failed checkout made, and leaves what was there before", () =>
  Effect.gen(function* () {
    const { run, fileSystem, path, box } = yield* makeRepositories;

    // Someone's folder is where the worktree would go, so the driver names another. Git makes the
    // worktree there, then a hook fails: that worktree and the branch go, and their folder stays.
    const occupied = yield* featureFolder(box);
    yield* fileSystem.makeDirectory(occupied, { recursive: true });
    yield* fileSystem.writeFileString(path.join(occupied, "keep.txt"), "mine\n");
    yield* failOnCheckout(box);
    const hooked = yield* open(box).pipe(Effect.flip);
    expect(hooked.message).toContain("Could not make a worktree on origin/feature");
    expect(yield* fileSystem.readFileString(path.join(occupied, "keep.txt"))).toBe("mine\n");
    expect(yield* fileSystem.readDirectory(path.dirname(occupied))).toEqual([
      path.basename(occupied),
    ]);
    expect(yield* run(box, "worktree", "list", "--porcelain")).not.toContain("feature");
    expect(yield* run(box, "branch", "--list", "feature")).toBe("");
  }).pipe(Effect.scoped, Effect.provide(layerGit)),
);

it.effect("keeps a branch that was already there when its worktree fails", () =>
  Effect.gen(function* () {
    const { run, box } = yield* makeRepositories;
    yield* run(box, "fetch", "origin");
    yield* run(box, "branch", "--track", "feature", "origin/feature");
    yield* failOnCheckout(box);
    const hooked = yield* open(box).pipe(Effect.flip);
    expect(hooked.message).toContain("Could not make a worktree for feature");
    expect(yield* run(box, "worktree", "list", "--porcelain")).not.toContain("feature");
    expect(yield* run(box, "branch", "--list", "feature")).toContain("feature");
  }).pipe(Effect.scoped, Effect.provide(layerGit)),
);

it.effect(
  "compares with the base on the remote that is its repository, whatever it is called",
  () =>
    Effect.gen(function* () {
      const { run, origin, pusher, box, first } = yield* makeRepositories;
      // Here the repository is `team`, and `origin` is another one, which also has a main.
      yield* run(box, "remote", "rename", "origin", "team");
      yield* run(box, "remote", "add", "origin", pusher);
      yield* run(box, "fetch", "origin");
      const opened = yield* open(box, {
        repositoryKey: sourceControlDefinitions.repositoryKeyFromRemote(origin)!,
        baseBranch: "main",
        expectCommit: first,
      });
      expect(opened.remote).toBe("team");
      expect(yield* run(box, "config", "branch.feature.t3-merge-base-ref")).toBe(
        "refs/remotes/team/main",
      );
    }).pipe(Effect.scoped, Effect.provide(layerGit)),
);

it.effect("leaves the worktree another operation made for the branch in the meantime", () =>
  Effect.gen(function* () {
    const { run, fileSystem, path, box } = yield* makeRepositories;
    const git = yield* GitVcsDriver.GitVcsDriver;
    const theirs = yield* featureFolder(box);
    yield* run(box, "fetch", "origin");
    yield* run(box, "branch", "--track", "feature", "origin/feature");

    // The opener found `feature` without a worktree; then another checkout takes it, at the very
    // path the opener would use, and has work in it that is not committed.
    const takeBranch = git
      .createWorktree({ cwd: box, refName: "feature", path: null })
      .pipe(
        Effect.andThen(fileSystem.writeFileString(path.join(theirs, "notes.txt"), "uncommitted\n")),
        Effect.orDie,
      );
    const failed = yield* open(box, {}, takeBranch).pipe(Effect.flip);
    expect(failed.message).toContain("Could not make a worktree for feature");
    expect(failed.message).toContain("left as it was");
    expect(yield* fileSystem.readFileString(path.join(theirs, "notes.txt"))).toBe("uncommitted\n");
    expect(yield* run(box, "worktree", "list", "--porcelain")).toContain(theirs);
    expect(yield* run(box, "branch", "--list", "feature")).toContain("feature");
  }).pipe(Effect.scoped, Effect.provide(layerGit)),
);

it.effect("leaves the branch and worktree another operation made first", () =>
  Effect.gen(function* () {
    const { run, fileSystem, path, box } = yield* makeRepositories;
    const git = yield* GitVcsDriver.GitVcsDriver;

    // The project had no `feature`; another operation makes it, with its worktree, before the opener.
    const theirs = yield* featureFolder(box);
    const takeBranch = git
      .createWorktree({ cwd: box, refName: "origin/feature", newRefName: "feature", path: null })
      .pipe(
        Effect.andThen(fileSystem.writeFileString(path.join(theirs, "notes.txt"), "uncommitted\n")),
        Effect.orDie,
      );
    const failed = yield* open(box, {}, takeBranch).pipe(Effect.flip);
    expect(failed.message).toContain("Could not make a worktree on origin/feature");
    expect(failed.message).toContain("left as it was");
    expect(yield* fileSystem.readFileString(path.join(theirs, "notes.txt"))).toBe("uncommitted\n");
    expect(yield* run(box, "worktree", "list", "--porcelain")).toContain(theirs);
    expect(yield* run(box, "branch", "--list", "feature")).toContain("feature");
  }).pipe(Effect.scoped, Effect.provide(layerGit)),
);

it.effect(
  "leaves a worktree another operation puts in the folder this call is about to use",
  () => {
    const gap = makeGap();
    return Effect.gen(function* () {
      const { run, fileSystem, path, box } = yield* makeRepositories;
      const theirs = yield* featureFolder(box);
      yield* run(box, "fetch", "origin");
      yield* run(box, "branch", "--track", "feature", "origin/feature");

      // The folder is settled and git is about to be asked for the worktree. Another operation
      // deletes the branch, puts a detached worktree with notes in the folder, and holds the
      // config lock, so that git, which must now make the branch again, fails (255) before it
      // adds anything.
      const lock = path.join(box, ".git", "config.lock");
      gap.set(
        Effect.gen(function* () {
          yield* run(box, "branch", "-D", "feature");
          yield* run(box, "worktree", "add", "--detach", "--", theirs, "origin/feature");
          yield* fileSystem.writeFileString(path.join(theirs, "notes.txt"), "mine\n");
          yield* fileSystem.writeFileString(lock, "");
        }).pipe(Effect.orDie),
      );
      const failed = yield* open(box).pipe(Effect.flip);
      yield* fileSystem.remove(lock);
      expect(failed.message).toContain("Could not make a worktree for feature");
      expect(yield* fileSystem.readFileString(path.join(theirs, "notes.txt"))).toBe("mine\n");
      expect(yield* run(box, "worktree", "list", "--porcelain")).toContain(theirs);
    }).pipe(Effect.scoped, Effect.provide(gap.layer));
  },
);

it.effect("leaves a folder another operation puts where this call's was", () => {
  const gap = makeGap();
  return Effect.gen(function* () {
    const { run, fileSystem, path, box } = yield* makeRepositories;

    // Another operation's folder takes the place of the one settled on, and git, which accepts
    // an empty folder, checks the branch out into it. Its hook fails after leaving a note, as
    // that operation's own work in the folder could be there by then.
    const theirs = yield* featureFolder(box);
    yield* postCheckout(box, "echo mine > notes.txt\nexit 1");
    gap.set(
      Effect.gen(function* () {
        // The old folder is moved aside, so the new one cannot reuse its inode number.
        if (yield* fileSystem.exists(theirs)) yield* fileSystem.rename(theirs, `${theirs}-moved`);
        yield* fileSystem.makeDirectory(theirs, { recursive: true });
      }).pipe(Effect.orDie),
    );
    const failed = yield* open(box).pipe(Effect.flip);
    expect(failed.message).toContain("Could not make a worktree on origin/feature");
    expect(yield* fileSystem.readFileString(path.join(theirs, "notes.txt"))).toBe("mine\n");
    // The branch this call made is checked out in that folder, so it stays with it.
    expect(yield* run(box, "branch", "--list", "feature")).toContain("feature");
  }).pipe(Effect.scoped, Effect.provide(gap.layer));
});

it.effect("does not use a folder another operation made first, not even an empty one", () => {
  let competingPath: string | undefined;
  const layer = driverLayer.pipe(
    Layer.updateService(FileSystem.FileSystem, (fs) => ({
      ...fs,
      exists: (path) =>
        fs.exists(path).pipe(
          Effect.tap((exists) => {
            if (exists || path !== competingPath) return Effect.void;
            competingPath = undefined;
            return fs.makeDirectory(path, { recursive: true });
          }),
        ),
    })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return Effect.gen(function* () {
    const { run, fileSystem, box } = yield* makeRepositories;

    // Git would take an empty folder, and the folder would then look like this call's own. It
    // appears after the driver named the folder, so the driver cannot step around it.
    const theirs = yield* featureFolder(box);
    competingPath = theirs;
    const failed = yield* open(box).pipe(Effect.flip);
    expect(failed.message).toContain("left as it was");
    expect(yield* fileSystem.readDirectory(theirs)).toEqual([]);
    expect(yield* run(box, "worktree", "list", "--porcelain")).not.toContain(theirs);
    expect(yield* run(box, "branch", "--list", "feature")).toBe("");
  }).pipe(Effect.scoped, Effect.provide(layer));
});

it.effect("keeps a worktree its hook left changes in, with its branch, and says so", () =>
  Effect.gen(function* () {
    const { run, fileSystem, path, box } = yield* makeRepositories;

    // Git would not remove it without deleting the note, so neither does this call.
    const theirs = yield* featureFolder(box);
    yield* postCheckout(box, "echo mine > notes.txt\nexit 1");
    const failed = yield* open(box).pipe(Effect.flip);
    expect(failed.message).toContain("Could not make a worktree on origin/feature");
    expect(failed.message).toContain(`${theirs} was left as it is`);
    expect(yield* fileSystem.readFileString(path.join(theirs, "notes.txt"))).toBe("mine\n");
    expect(yield* run(box, "branch", "--list", "feature")).toContain("feature");
  }).pipe(Effect.scoped, Effect.provide(layerGit)),
);
