import type { RemoteT3RunnerOptions } from "@t3tools/ssh/tunnel";

/**
 * The nightly tagged on the commit `secode` was rebuilt from, for SSH hosts SECode publishes no server
 * for. The last stable release, which the app version names, lags its protocol and database.
 */
export const SECODE_REMOTE_RUNTIME_VERSION = "0.1.18-nightly.20261226.6805";

declare const __SECODE_LINUX_RUNTIME_VERSION__: string | undefined;

/**
 * SECode's own server for Linux x64, published with the release this app was built for. Empty in
 * every other build, which has no such archive to point at and falls back to the nightly.
 */
const LINUX_RUNTIME_VERSION =
  typeof __SECODE_LINUX_RUNTIME_VERSION__ === "undefined"
    ? ""
    : (__SECODE_LINUX_RUNTIME_VERSION__ ?? "");

// The runner adds `/v<version>/<file>`, so these releases are tagged `secode-server/v<version>`.
const LINUX_RUNTIME_BASE_URL =
  "https://github.com/spenserhale/t3code/releases/download/secode-server";

/** A release runner asks for those archives instead of the app version; a dev node script is kept. */
export const withSecodeRemoteRuntime = (
  runner: RemoteT3RunnerOptions,
  linuxVersion: string = LINUX_RUNTIME_VERSION,
): RemoteT3RunnerOptions =>
  runner.nodeScriptPath
    ? runner
    : {
        ...runner,
        archiveVersion: SECODE_REMOTE_RUNTIME_VERSION,
        ...(linuxVersion === ""
          ? {}
          : {
              linuxX64Archive: {
                archiveVersion: linuxVersion,
                releaseBaseUrl: LINUX_RUNTIME_BASE_URL,
              },
            }),
      };
