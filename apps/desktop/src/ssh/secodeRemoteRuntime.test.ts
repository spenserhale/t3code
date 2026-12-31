// oxlint-disable effecttsgo/node-builtin-import -- Runs the generated POSIX shell script.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { buildRemoteT3RunnerScript } from "@t3tools/ssh/tunnel";

import { SECODE_REMOTE_RUNTIME_VERSION, withSecodeRemoteRuntime } from "./secodeRemoteRuntime.ts";

describe("SECODE_REMOTE_RUNTIME_VERSION", () => {
  // A stable release lags `main`, which is the mismatch the pin exists to avoid.
  it("names a nightly release", () => {
    assert.equal(cliReleaseChannelOf(SECODE_REMOTE_RUNTIME_VERSION), "nightly");
  });

  // A malformed pin throws when a remote connects, which breaks every SSH host.
  it("is a version the remote runner installs", () => {
    assert.include(
      buildRemoteT3RunnerScript({ archiveVersion: SECODE_REMOTE_RUNTIME_VERSION }),
      `T3_ARCHIVE_VERSION='${SECODE_REMOTE_RUNTIME_VERSION}'`,
    );
  });

  // Upstream's resolver also names the release mirror, and a dev checkout runs its own server.
  it("replaces only a release runner's version", () => {
    const mirror = "https://mirror.example.com/t3code";
    assert.deepStrictEqual(
      withSecodeRemoteRuntime({ archiveVersion: "0.1.11", releaseBaseUrl: mirror }),
      { archiveVersion: SECODE_REMOTE_RUNTIME_VERSION, releaseBaseUrl: mirror },
    );
    const devRunner = { nodeScriptPath: "/repo/apps/server/src/bin.ts", nodeEngineRange: "^24" };
    assert.strictEqual(withSecodeRemoteRuntime(devRunner, "0.1.18-secode.4"), devRunner);
  });
});

/** The first file the runner script asks for on a host with this `uname`. */
const firstDownload = (
  uname: { readonly s: string; readonly m: string },
  linuxVersion: string,
  installedT3 = "0.0.1",
) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "secode-ssh-runner-"));
  try {
    const bin = NodePath.join(root, "bin");
    const requested = NodePath.join(root, "requested");
    NodeFS.mkdirSync(bin);
    NodeFS.mkdirSync(NodePath.join(root, "home"));
    const stub = (name: string, body: string) =>
      NodeFS.writeFileSync(NodePath.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
    stub("uname", `case "$1" in -s) echo '${uname.s}' ;; -m) echo '${uname.m}' ;; esac`);
    stub("curl", `for a; do case "$a" in http*) echo "$a" >>'${requested}' ;; esac; done; exit 22`);
    stub("t3", `echo "t3 v${installedT3}"`);
    const runner = NodePath.join(root, "run-t3.sh");
    NodeFS.writeFileSync(
      runner,
      buildRemoteT3RunnerScript(
        withSecodeRemoteRuntime({ archiveVersion: "0.1.18" }, linuxVersion),
      ),
    );
    NodeChildProcess.spawnSync("sh", [runner, "--version"], {
      env: { HOME: NodePath.join(root, "home"), PATH: `${bin}:${process.env.PATH ?? ""}` },
    });
    return NodeFS.readFileSync(requested, "utf8").trim();
  } finally {
    NodeFS.rmSync(root, { recursive: true, force: true });
  }
};

describe.skipIf(HostProcess.Platform.defaultValue() === "win32")("SECode's Linux server", () => {
  const nightly = `https://github.com/pingdotgg/t3code/releases/download/v${SECODE_REMOTE_RUNTIME_VERSION}/SHA256SUMS`;

  // The release holds only a Linux x64 archive: any other host sent there could not connect at all.
  it.each([
    [{ s: "Linux", m: "x86_64" }, true],
    [{ s: "Linux", m: "aarch64" }, false],
    [{ s: "Darwin", m: "arm64" }, false],
  ] as const)("is asked for only on Linux x64: %o", (uname, own) => {
    assert.equal(
      firstDownload(uname, "0.1.18-secode.4"),
      own
        ? "https://github.com/spenserhale/t3code/releases/download/secode-server/v0.1.18-secode.4/SHA256SUMS"
        : nightly,
    );
  });

  it("is not replaced by the nightly a host already has as its t3 command", () => {
    assert.include(
      firstDownload({ s: "Linux", m: "x86_64" }, "0.1.18-secode.4", SECODE_REMOTE_RUNTIME_VERSION),
      "/secode-server/v0.1.18-secode.4/",
    );
  });

  it("is not asked for by a build that has no such release", () => {
    assert.equal(firstDownload({ s: "Linux", m: "x86_64" }, ""), nightly);
  });
});
