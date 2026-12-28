import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  BrowserLoginSettings,
  BrowserNewLoginSettings,
  PreviewLoginChoice,
} from "@t3tools/contracts/previewLogin";
import { SecretProviderId } from "@t3tools/contracts/secretReference";
import type { SecretRelayAnswer, SecretRelayRequest } from "@t3tools/contracts/secretRelay";
import { SecretProviderKind, type ServerSettings } from "@t3tools/contracts/settings";
import {
  defineSecretProviderDriver,
  type SecretProviderIdentity,
  type SecretProviderLogin,
} from "@t3tools/secret-provider-core/server/driver";
import { defineSecretProvider } from "@t3tools/secret-provider-core/shared/definition";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as Settings from "../serverSettings.ts";
import * as BrowserLogins from "./BrowserLogins.ts";
import * as DesktopBrowserChannel from "./DesktopBrowserChannel.ts";
import * as SecretRelayDevice from "./SecretRelayDevice.ts";
import { scrubSecrets } from "./ServerBrowserLogin.ts";

describe("loginCoversPage", () => {
  const cases: ReadonlyArray<readonly [ReadonlyArray<string>, string, boolean]> = [
    [["https://grafana.example.com/login"], "https://grafana.example.com/d/abc", true],
    [["grafana.example.com"], "https://grafana.example.com/", true],
    [["https://example.com"], "https://eu.example.com/login", true],
    [["https://example.com"], "https://example.com.evil.test/login", false],
    [["https://example.com"], "https://notexample.com/", false],
    [["https://example.com"], "http://example.com/", false],
    [["http://legacy.local"], "http://legacy.local/", true],
    [["https://example.com:8443"], "https://example.com/", false],
    [["https://example.com:8443"], "https://example.com:8443/", true],
    [["https://example.com"], "about:blank", false],
    [["https://example.com"], "file:///etc/passwd", false],
    [["not a url"], "https://example.com/", false],
  ];
  it.each(cases)("%j on %s is %s", (urls, page, expected) => {
    assert.strictEqual(BrowserLogins.loginCoversPage(urls, page), expected);
  });
});

describe("scrubSecrets", () => {
  it("replaces filled secrets in keys and values, longest first", () => {
    // Fills refuse anything shorter than 4 characters, so every secret given is scrubbed.
    const secrets = ["hunter2", "123456", "abcd", "abcdefgh"];
    const redacted = "[filled by password manager]";
    assert.deepStrictEqual<unknown>(
      scrubSecrets(
        {
          visibleText: "code 123456, ok",
          consoleEntries: [{ text: "pw=hunter2" }],
          forged: { mimeType: "image/png", data: "hunter2" },
          result: { hunter2: true, overlap: "abcdefgh" },
          count: 3,
        },
        secrets,
      ),
      {
        visibleText: `code ${redacted}, ok`,
        consoleEntries: [{ text: `pw=${redacted}` }],
        forged: { mimeType: "image/png", data: redacted },
        result: { [redacted]: true, overlap: redacted },
        count: 3,
      },
    );
  });

  const redacted = "[filled by password manager]";
  it.each([
    ["overlap", ["abcdef", "defgh"], "x abcdefgh y", `x ${redacted} y`],
    ["containment", ["abcdefgh", "cdef"], "abcdefgh cdef", `${redacted} ${redacted}`],
    ["adjacency", ["abcd", "efgh"], "abcdefgh!", `${redacted}!`],
    ["self-overlap", ["aaaa"], "baaaaaab", `b${redacted}b`],
  ])("leaves no part of a secret showing on %s", (_case, secrets, text, expected) => {
    assert.strictEqual(scrubSecrets(text, secrets), expected);
  });

  // The ways pages, consoles and snapshots write a secret holding quotes, a backslash, a
  // doubled space or a control character.
  const escaped = [String.raw`pa"ss\w0rd  x`, "it's: ok!", "tab\u0001code"];
  it.each([
    ["console JSON", String.raw`{"password":"pa\"ss\\w0rd  x"}`, `{"password":"${redacted}"}`],
    [
      "a snapshot name, whitespace collapsed",
      String.raw`- button "pa\"ss\\w0rd x" [ref=e3]`,
      `- button "${redacted}" [ref=e3]`,
    ],
    [
      "a quoted snapshot key",
      `- 'button "it''s: ok!" [ref=e1]'`,
      `- 'button "${redacted}" [ref=e1]'`,
    ],
    ["a snapshot text value", String.raw`- text: "tab\x01code"`, `- text: "${redacted}"`],
    [
      "a form sent in the address",
      "/login?password=pa%22ss%5Cw0rd++x&next=1",
      `/login?password=${redacted}&next=1`,
    ],
  ])("scrubs a secret written as %s", (_case, text, expected) => {
    assert.strictEqual(scrubSecrets(text, escaped), expected);
  });
});

const kind = SecretProviderKind.make("fake_vault");
const work = SecretProviderId.make("work");
const personal = SecretProviderId.make("personal");
const grafana = {
  id: "g1",
  title: "Grafana",
  vault: "Work",
  urls: ["https://grafana.example.com"],
};
const github = { id: "h1", title: "GitHub", vaultId: "v9", urls: ["https://github.com"] };
const bothProviders = { secretProviderIds: [work, personal], approval: "thread" } as const;
const me: SecretProviderIdentity = { id: "i1", title: "Me", vault: "Work" };
const partner: SecretProviderIdentity = { id: "i2", title: "Partner", vaultId: "v9" };

/**
 * Logins and identities by the account in a provider's config; an account left out cannot list.
 */
const makeService = (
  listed: Partial<Record<string, ReadonlyArray<typeof grafana | typeof github>>>,
  browserLogins: BrowserLoginSettings = { secretProviderIds: [work], approval: "thread" },
  identities: Partial<Record<string, ReadonlyArray<SecretProviderIdentity>>> = {},
  /** Holds every listing until it opens. */
  gate?: Deferred.Deferred<void>,
  /** Accounts with a service account token, used without asking anyone. */
  unattended: ReadonlyArray<string> = [],
  /** The vaults chosen, and each thread's project as a thread service knows it. */
  vaults: {
    readonly secretProviderVaults?: ServerSettings["secretProviderVaults"];
    readonly threads?: Readonly<Record<string, string>>;
  } = {},
) => {
  const config = (account: string) =>
    unattended.includes(account) ? { account, serviceAccountToken: `ops_${account}` } : { account };
  const calls = {
    list: 0,
    /** Each listing's account and the vaults it was limited to, `*` for every one. */
    listedWith: [] as Array<string>,
    read: [] as Array<string>,
    readFields: [] as Array<{ readonly id: string; readonly fields: ReadonlyArray<string> }>,
    failedLoginReads: [] as Array<string>,
    loginValues: {} as Record<string, { hasTotp?: boolean; totp?: string }>,
    identityList: 0,
    lookup: 0,
    listing: Deferred.makeUnsafe<void>(),
  };
  // Logins `create` saved, listed with their account's others from then on.
  const created: Array<{
    readonly account: string;
    readonly login: typeof github & { readonly vault: string };
    readonly notes: string;
  }> = [];
  const renewed: Array<string> = [];
  /** How the fake password manager answers for the logins it saved. */
  const newLogins = {
    /** Whether a save or a new password shows the password, as `op` may. */
    printsPassword: true,
    /** Reads of a saved login's password that fail before one succeeds. */
    failedReads: 0,
    /** Holds every read of a saved login's password until it opens. */
    readGate: undefined as Deferred.Deferred<void> | undefined,
    reading: Deferred.makeUnsafe<void>(),
  };
  // A limited config holds only the items of its vaults, as the 1Password driver keeps to them.
  const allowed = (limit: ReadonlyArray<string> | undefined, vaultId: string | undefined) =>
    limit === undefined || (vaultId !== undefined && limit.includes(vaultId));
  const driver = defineSecretProviderDriver({
    kind,
    definition: defineSecretProvider({
      kind,
      label: "Fake Vault",
      configSchema: Schema.Struct({
        account: Schema.String,
        serviceAccountToken: Schema.optional(Schema.String),
      }),
      isReference: (reference) => reference.startsWith("op://"),
      referencePlaceholder: "",
      invalidReferenceMessage: "",
      supportsLogins: true,
    }),
    // `op://<account>/...` names a secret of that account.
    read: ({ account }, references) =>
      Effect.sync(() =>
        references.map((reference) => {
          calls.read.push(`${account}:${reference}`);
          return reference.startsWith(`op://${account}/`) ? `secret-${account}` : undefined;
        }),
      ),
    unattended: ({ serviceAccountToken }) => serviceAccountToken !== undefined,
    logins: {
      // `op://<account>/<id>` names a login of that account.
      lookup: ({ account, vaults: limit }, reference) =>
        Effect.sync(() => {
          calls.lookup++;
          return (listed[account] ?? []).find(
            (login: SecretProviderLogin) =>
              reference === `op://${account}/${login.id}` && allowed(limit, login.vaultId),
          );
        }),
      list: ({ account, vaults: limit }) =>
        Effect.gen(function* () {
          // What the account holds when the listing starts, as with a real provider.
          const own = listed[account];
          const saved = created.flatMap((entry) =>
            entry.account === account ? [entry.login] : [],
          );
          calls.list++;
          calls.listedWith.push(`${account}:${limit?.join(",") ?? "*"}`);
          Deferred.doneUnsafe(calls.listing, Effect.void);
          if (gate !== undefined) yield* Deferred.await(gate);
          return (
            own &&
            [...own, ...saved].filter((login: SecretProviderLogin) => allowed(limit, login.vaultId))
          );
        }),
      read: ({ account, vaults: limit }, login, fields) =>
        Effect.gen(function* () {
          if (!allowed(limit, login.vaultId)) return undefined;
          calls.read.push(`${account}:${login.id}@${login.vaultId ?? ""}`);
          calls.readFields.push({ id: `${account}/${login.id}`, fields });
          if (calls.failedLoginReads.includes(`${account}/${login.id}`)) return undefined;
          if (!created.some((entry) => entry.login.id === login.id)) {
            const extra = calls.loginValues[`${account}/${login.id}`];
            return {
              ...Object.fromEntries(
                fields
                  .filter((field) => field !== "totp")
                  .map((field) => [field, `${field}-${account}`]),
              ),
              ...(fields.includes("totp") && extra?.totp !== undefined ? { totp: extra.totp } : {}),
              ...(extra?.hasTotp === undefined ? {} : { hasTotp: extra.hasTotp }),
            };
          }
          Deferred.doneUnsafe(newLogins.reading, Effect.void);
          if (newLogins.readGate !== undefined) yield* Deferred.await(newLogins.readGate);
          if (newLogins.failedReads > 0) {
            newLogins.failedReads--;
            return undefined;
          }
          const renewals = renewed.filter((entry) => entry.includes(`:${login.id}@`)).length;
          return { password: renewals === 0 ? `generated-${login.id}` : `renewed-${login.id}` };
        }),
      create: ({ account, vaults: limit }, { title, vault, url, notes }) =>
        Effect.sync(() => {
          if (!allowed(limit, "v-new")) return undefined;
          const login = {
            id: `n${created.length + 1}`,
            title,
            vault,
            vaultId: "v-new",
            urls: [url],
          };
          created.push({ account, login, notes });
          return {
            login,
            password: newLogins.printsPassword ? `generated-${login.id}` : undefined,
          };
        }),
      regeneratePassword: ({ account }, login, recipe) =>
        Effect.sync(() => {
          renewed.push(`${account}:${login.id}@${login.vaultId ?? ""}:${recipe.length}`);
          return { password: newLogins.printsPassword ? `renewed-${login.id}` : undefined };
        }),
    },
    identities: {
      lookup: ({ account }, reference) =>
        Effect.sync(() => {
          calls.lookup++;
          return (identities[account] ?? []).find(
            (identity) => reference === `op://${account}/${identity.id}`,
          );
        }),
      list: ({ account }) =>
        Effect.sync(() => {
          calls.identityList++;
          return identities[account];
        }),
      read: ({ account }, identity) =>
        Effect.sync(() => {
          calls.read.push(`${account}:${identity.id}@${identity.vaultId ?? ""}`);
          return { firstName: `first-${account}` };
        }),
    },
  });
  const threads = vaults.threads;
  const layer = Layer.effect(BrowserLogins.BrowserLogins, BrowserLogins.make([driver])).pipe(
    Layer.provideMerge(
      Settings.layerTest({
        secretProviders: {
          [work]: { kind, label: "Work", config: config("work") },
          [personal]: { kind, label: "Personal", config: config("personal") },
        },
        browserLogins,
        ...(vaults.secretProviderVaults === undefined
          ? {}
          : { secretProviderVaults: vaults.secretProviderVaults }),
      }),
    ),
    Layer.provide(
      threads === undefined
        ? Layer.empty
        : Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (threadId) => {
              const projectId = threads[threadId];
              if (projectId === "unreadable") {
                return Effect.fail(new Orchestrator.OrchestratorProjectionError({ threadId }));
              }
              return Effect.succeed(projectId === undefined ? null : ({ projectId } as never));
            },
          }),
    ),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return { layer, calls, created, renewed, newLogins };
};

describe("BrowserLogins", () => {
  it.effect(
    "discovers source-site logins alongside the final site without broadening fill permission",
    () => {
      const source = { ...github, id: "source", urls: ["https://www.rocketmoney.com"] };
      const current = { ...github, id: "current", urls: ["https://auth.rocketaccount.com"] };
      const unrelated = { ...github, id: "unrelated", urls: ["https://rocketmoney.com.evil.test"] };
      const insecure = { ...github, id: "insecure", urls: ["https://www.rocketmoney.com:8443"] };
      const { layer } = makeService({ work: [source, current, unrelated, insecure] });
      return Effect.gen(function* () {
        const logins = yield* BrowserLogins.BrowserLogins;
        const found = yield* logins.candidates(
          "https://auth.rocketaccount.com/login",
          "all",
          "https://app.rocketmoney.com/",
        );
        assert.deepStrictEqual(
          found.logins.map((login) => login.id),
          ["work/source", "work/current"],
        );
        assert.isFalse(
          BrowserLogins.loginCoversPage(source.urls, "https://auth.rocketaccount.com/"),
        );
        assert.isFalse(BrowserLogins.loginCoversPage(source.urls, "https://app.rocketmoney.com/"));
        assert.deepStrictEqual(
          (yield* logins.candidates(
            "https://auth.rocketaccount.com/",
            "all",
            "http://app.rocketmoney.com/",
          )).logins.map((login) => login.id),
          ["work/current"],
        );
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("offers the page's logins from every chosen provider, listing each once", () => {
    const { layer, calls } = makeService({ work: [grafana], personal: [github] }, bothProviders);
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const first = yield* logins.candidates("https://grafana.example.com/login", "all");
      assert.deepStrictEqual(first.logins, [{ ...grafana, id: "work/g1", account: "Work" }]);
      const second = yield* logins.candidates("https://github.com/login", "all");
      assert.deepStrictEqual(second.logins, [
        { ...github, id: "personal/h1", account: "Personal" },
      ]);
      assert.strictEqual(calls.list, 2);

      const values = yield* logins.read(second.revision, second.logins[0]!, ["password"]);
      assert.deepStrictEqual(values, { password: "password-personal" });
      // The driver gets its own login back, vault id included.
      assert.deepStrictEqual(calls.read, ["personal:h1@v9"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("shares one listing among the requests that arrive while it runs", () => {
    const gate = Deferred.makeUnsafe<void>();
    const { layer, calls } = makeService({ work: [github] }, undefined, {}, gate);
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      // Each request runs until it waits, so all five arrive before any listing ends.
      const requests = yield* Effect.forEach(Array.from({ length: 5 }), () =>
        logins
          .candidates("https://github.com/", "all")
          .pipe(Effect.forkChild({ startImmediately: true })),
      );
      yield* Deferred.await(calls.listing);
      yield* Deferred.succeed(gate, undefined);
      const found = yield* Fiber.joinAll(requests);
      assert.deepStrictEqual(
        found.map((each) => each.logins.length),
        [1, 1, 1, 1, 1],
      );
      assert.strictEqual(calls.list, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("never refills the cache from a listing begun before it was invalidated", () => {
    const gate = Deferred.makeUnsafe<void>();
    const listed: Partial<Record<string, ReadonlyArray<typeof grafana | typeof github>>> = {
      work: [github],
    };
    const { layer, calls } = makeService(listed, undefined, {}, gate);
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const early = yield* logins
        .candidates("https://grafana.example.com/", "all")
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(calls.listing);
      // A login is saved while that listing runs.
      listed.work = [github, grafana];
      yield* logins.invalidate;
      yield* Deferred.succeed(gate, undefined);
      assert.deepStrictEqual((yield* Fiber.join(early)).logins, []);
      const after = yield* logins.candidates("https://grafana.example.com/", "all");
      assert.deepStrictEqual(
        after.logins.map((login) => login.id),
        ["work/g1"],
      );
      yield* logins.candidates("https://grafana.example.com/", "all");
      assert.strictEqual(calls.list, 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("reads only from a chosen provider", () => {
    const { layer, calls } = makeService({ work: [grafana], personal: [github] }, bothProviders);
    return Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const logins = yield* BrowserLogins.BrowserLogins;
      const [personalLogin] = (yield* logins.candidates("https://github.com/", "all")).logins;
      yield* settings.updateSettings({
        browserLogins: { secretProviderIds: [work], approval: "thread" },
      });
      const { revision } = yield* logins.candidates("https://github.com/", "all");
      for (const id of ["personal/h1", "stranger/h1", "h1"]) {
        const error = yield* logins
          .read(revision, { ...personalLogin!, id }, ["password"])
          .pipe(Effect.flip);
        assert.strictEqual(error.reason, "not_configured");
      }
      assert.deepStrictEqual(calls.read, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("still uses the single provider saved before several could be chosen", () => {
    const { layer } = makeService(
      { work: [grafana] },
      { secretProviderId: work, approval: "thread" },
    );
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const found = yield* logins.candidates("https://grafana.example.com/", "all");
      assert.deepStrictEqual(found.logins, [{ ...grafana, id: "work/g1", account: "Work" }]);
      const values = yield* logins.read(found.revision, found.logins[0]!, ["username"]);
      assert.deepStrictEqual(values, { username: "username-work" });
    }).pipe(Effect.provide(layer));
  });

  it.effect("a provider that cannot list hides only its own logins", () => {
    const { layer } = makeService({ work: [grafana] }, bothProviders);
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const found = yield* logins.candidates("https://grafana.example.com/", "all");
      assert.deepStrictEqual(found.logins, [{ ...grafana, id: "work/g1", account: "Work" }]);
      assert.deepStrictEqual((yield* logins.candidates("https://github.com/", "all")).logins, []);
    }).pipe(Effect.provide(layer));
  });

  it.effect("fails clearly when no provider can list", () => {
    const { layer } = makeService({}, bothProviders);
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const error = yield* logins.candidates("https://github.com/", "all").pipe(Effect.flip);
      assert.strictEqual(error.reason, "unreadable");
    }).pipe(Effect.provide(layer));
  });

  it.effect("is off until a provider is chosen, finding nothing unattended meanwhile", () => {
    const { layer } = makeService({ work: [github] });
    return Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const logins = yield* BrowserLogins.BrowserLogins;
      for (const browserLogins of [
        { approval: "thread" },
        // An empty list wins over the older single provider.
        { secretProviderId: work, secretProviderIds: [], approval: "thread" },
      ] as const) {
        yield* settings.updateSettings({ browserLogins });
        for (const reach of ["attended", "all"] as const) {
          const error = yield* logins.candidates("https://github.com/", reach).pipe(Effect.flip);
          assert.strictEqual(error.reason, "not_configured");
        }
        // Tried first everywhere, so a machine with nothing chosen moves on to the user.
        const unattended = yield* logins.candidates("https://github.com/", "unattended");
        assert.deepStrictEqual(unattended.logins, []);
        const { escalation } = yield* logins.escalation;
        assert.strictEqual(escalation, "device");
      }
    }).pipe(Effect.provide(layer));
  });

  it.effect("tells a provider with a service account from one a person must approve", () => {
    const { layer, calls } = makeService(
      { work: [github], personal: [github] },
      bothProviders,
      { work: [me], personal: [partner] },
      undefined,
      ["work"],
    );
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const ids = (reach: BrowserLogins.BrowserLoginReach) =>
        logins
          .candidates("https://github.com/", reach)
          .pipe(Effect.map((found) => found.logins.map((login) => login.id)));
      assert.deepStrictEqual(yield* ids("unattended"), ["work/h1"]);
      assert.deepStrictEqual(yield* ids("attended"), ["personal/h1"]);
      assert.deepStrictEqual(yield* ids("all"), ["work/h1", "personal/h1"]);
      // The unattended step lists only its own providers.
      assert.strictEqual(calls.list, 2);
      const identities = yield* logins.identityCandidates("attended");
      assert.deepStrictEqual(
        identities.identities.map((identity) => identity.id),
        ["personal/i2"],
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect("finds what a reference names, only from providers of the reach asked", () => {
    const { layer, calls } = makeService(
      { work: [grafana], personal: [github] },
      bothProviders,
      { personal: [partner] },
      undefined,
      ["work"],
    );
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const unattended = yield* logins.lookupLogin("op://work/g1", "unattended");
      assert.deepStrictEqual(unattended.login, { ...grafana, id: "work/g1", account: "Work" });
      // A login only an attended provider holds is left to a person.
      assert.isUndefined((yield* logins.lookupLogin("op://personal/h1", "unattended")).login);
      const attended = yield* logins.lookupLogin("op://personal/h1", "attended");
      assert.strictEqual(attended.login?.id, "personal/h1");
      assert.isUndefined((yield* logins.lookupLogin("op://work/missing", "all")).login);
      const identity = yield* logins.lookupIdentity("op://personal/i2", "all");
      assert.deepStrictEqual(identity.identity, {
        ...partner,
        id: "personal/i2",
        account: "Personal",
      });
      // Looking up reads no secrets and lists nothing.
      assert.deepStrictEqual(
        { list: calls.list, read: calls.read, identityList: calls.identityList },
        { list: 0, read: [], identityList: 0 },
      );
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "reads a secret only from providers of the reach asked, while the settings hold",
    () => {
      const { layer, calls } = makeService({}, bothProviders, {}, undefined, ["work"]);
      return Effect.gen(function* () {
        const settings = yield* Settings.ServerSettingsService;
        const logins = yield* BrowserLogins.BrowserLogins;
        const reference = "op://personal/OpenAI/key";
        const unattended = yield* logins.secretSources(reference, "unattended");
        assert.deepStrictEqual(unattended.accounts, ["Work"]);
        const missing = yield* logins
          .readSecret(unattended.revision, reference, "unattended")
          .pipe(Effect.flip);
        assert.deepStrictEqual(
          { reason: missing.reason, message: missing.message },
          {
            reason: "unreadable",
            message: `Work did not return ${reference}. It may be locked, the reference may be wrong, or the request was denied there.`,
          },
        );
        const attended = yield* logins.secretSources(reference, "attended");
        assert.deepStrictEqual(attended.accounts, ["Personal"]);
        const secret = yield* logins.readSecret(attended.revision, reference, "attended");
        assert.strictEqual(secret.account, "Personal");
        assert.strictEqual(Redacted.value(secret.value), "secret-personal");
        // Each step asked only its own providers, and finding the sources read nothing.
        assert.deepStrictEqual(calls.read, [`work:${reference}`, `personal:${reference}`]);
        // Syntax no chosen provider reads has no source.
        assert.deepStrictEqual((yield* logins.secretSources("vault://x/y", "all")).accounts, []);

        yield* settings.updateSettings({
          browserLogins: { secretProviderIds: [personal], approval: "thread" },
        });
        const error = yield* logins
          .readSecret(attended.revision, reference, "attended")
          .pipe(Effect.flip);
        assert.strictEqual(error.reason, "changed");
        assert.lengthOf(calls.read, 2);
      }).pipe(Effect.provide(layer));
    },
  );

  it.effect("remembers Allow for this thread for that thread, machine and kind only", () => {
    const { layer } = makeService({ work: [github] });
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const { revision } = yield* logins.candidates("https://github.com/", "all");
      const threadA = { threadId: "thread-a" };
      assert.isTrue(yield* logins.needsApproval(revision, threadA, "login"));
      yield* logins.recordApproval(revision, threadA, "login");
      assert.isFalse(yield* logins.needsApproval(revision, threadA, "login"));
      for (const [scope, kind] of [
        [{ threadId: "thread-b" }, "login"],
        // The same thread id relayed from another machine is another thread.
        [{ threadId: "thread-a", requester: "env-remote" }, "login"],
        [threadA, "identity"],
        [threadA, "identityRead"],
        [threadA, "newLogin"],
        [threadA, "secretReference"],
      ] as const) {
        assert.isTrue(yield* logins.needsApproval(revision, scope, kind));
      }
      const relayed = { threadId: "thread-a", requester: "env-remote" };
      yield* logins.recordApproval(revision, relayed, "login");
      assert.isFalse(yield* logins.needsApproval(revision, relayed, "login"));
    }).pipe(Effect.provide(layer));
  });

  it.effect("forgets approvals when the chosen providers change", () => {
    const { layer } = makeService({ work: [github], personal: [] });
    return Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const logins = yield* BrowserLogins.BrowserLogins;
      const threadA = { threadId: "thread-a" };
      const choose = (secretProviderIds: ReadonlyArray<SecretProviderId>) =>
        settings.updateSettings({ browserLogins: { secretProviderIds, approval: "thread" } });
      const { revision } = yield* logins.candidates("https://github.com/", "all");
      yield* logins.recordApproval(revision, threadA, "login");
      yield* choose([]);
      yield* logins.candidates("https://github.com/", "all").pipe(Effect.flip);
      yield* choose([work]);
      const again = yield* logins.candidates("https://github.com/", "all");
      assert.notStrictEqual(again.revision, revision);
      assert.isTrue(yield* logins.needsApproval(again.revision, threadA, "login"));

      yield* logins.recordApproval(again.revision, threadA, "login");
      yield* choose([work, personal]);
      yield* logins.check(again.revision).pipe(Effect.flip);
      const widened = yield* logins.candidates("https://github.com/", "all");
      assert.isTrue(yield* logins.needsApproval(widened.revision, threadA, "login"));

      // So does any vault choice, a project's as much as the environment's.
      yield* logins.recordApproval(widened.revision, threadA, "login");
      yield* settings.updateSettings({
        secretProviderVaults: { [work]: { projects: { [ProjectId.make("project-a")]: [] } } },
      });
      yield* logins.check(widened.revision).pipe(Effect.flip);
      const limited = yield* logins.candidates("https://github.com/", "all");
      assert.isTrue(yield* logins.needsApproval(limited.revision, threadA, "login"));
    }).pipe(Effect.provide(layer));
  });

  it.effect("lists again and forgets approvals when only the service account token changes", () => {
    const { layer, calls } = makeService({ work: [github] });
    return Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const logins = yield* BrowserLogins.BrowserLogins;
      const useToken = (serviceAccountToken: string) =>
        settings.updateSettings({
          secretProviders: {
            [work]: { kind, label: "Work", config: { account: "work", serviceAccountToken } },
          },
        });
      yield* useToken("ops_first");
      const first = yield* logins.candidates("https://github.com/", "unattended");
      yield* logins.recordApproval(first.revision, { threadId: "thread-a" }, "login");

      yield* useToken("ops_second");
      yield* logins.check(first.revision).pipe(Effect.flip);
      const second = yield* logins.candidates("https://github.com/", "unattended");
      assert.isTrue(
        yield* logins.needsApproval(second.revision, { threadId: "thread-a" }, "login"),
      );
      assert.strictEqual(calls.list, 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect(
    "rejects steps begun before the escalation setting changed, even if it changed back",
    () => {
      const { layer } = makeService({ work: [github] });
      return Effect.gen(function* () {
        const settings = yield* Settings.ServerSettingsService;
        const logins = yield* BrowserLogins.BrowserLogins;
        const escalate = (escalation: "device" | "refuse") =>
          settings.updateSettings({
            browserLogins: { secretProviderIds: [work], approval: "thread", escalation },
          });
        const { revision, logins: found } = yield* logins.candidates("https://github.com/", "all");
        yield* escalate("refuse");
        assert.strictEqual((yield* logins.escalation).escalation, "refuse");
        yield* escalate("device");
        yield* logins.recordApproval(revision, { threadId: "thread-a" }, "login").pipe(Effect.flip);
        yield* logins.read(revision, found[0]!, ["password"]).pipe(Effect.flip);
        yield* logins.check(revision).pipe(Effect.flip);
        const now = yield* logins.escalation;
        assert.notStrictEqual(now.revision, revision);
        assert.strictEqual(now.escalation, "device");
      }).pipe(Effect.provide(layer));
    },
  );
});

describe("BrowserLogins vault choices", () => {
  const page = "https://grafana.example.com/login";
  const urls = ["https://grafana.example.com"];
  const inWork = { id: "g1", title: "Grafana", vaultId: "v1", urls };
  const inPersonal = { id: "g9", title: "Grafana (personal)", vaultId: "v9", urls };
  const projectA = ProjectId.make("project-a");
  const projectB = ProjectId.make("project-b");
  const vaults = {
    secretProviderVaults: {
      [work]: {
        vaults: [{ id: "v1", name: "Work" }],
        projects: { [projectA]: [{ id: "v9", name: "Personal" }], [projectB]: null },
      },
    },
    threads: {
      "thread-a": projectA,
      "thread-b": projectB,
      "thread-c": "project-c",
      "thread-broken": "unreadable",
    },
  };
  const ids = (steps: BrowserLogins.BrowserLoginSteps) =>
    steps
      .candidates(page, "all")
      .pipe(Effect.map((found) => found.logins.map((login) => login.id)));

  it.effect("reads under the thread's project choice, else the environment's", () => {
    const { layer, calls } = makeService(
      { work: [inWork, inPersonal] },
      undefined,
      {},
      undefined,
      [],
      vaults,
    );
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const thread = (id: string) => logins.forThread(ThreadId.make(id));
      assert.deepStrictEqual(yield* ids(logins), ["work/g1"]);
      assert.deepStrictEqual(yield* ids(thread("thread-a")), ["work/g9"]);
      // A project's choice replaces the environment's, wider as well as narrower.
      assert.deepStrictEqual(yield* ids(thread("thread-b")), ["work/g1", "work/g9"]);
      // A project without a choice of its own takes the environment's.
      assert.deepStrictEqual(yield* ids(thread("thread-c")), ["work/g1"]);
      // Each choice is listed apart, and a project's list outlives the environment's steps.
      assert.deepStrictEqual(yield* ids(thread("thread-a")), ["work/g9"]);
      assert.deepStrictEqual(calls.listedWith, ["work:v1", "work:v9", "work:*"]);

      // A read keeps to the vaults of the steps it is taken in.
      const found = yield* thread("thread-a").candidates(page, "all");
      const [login] = found.logins;
      assert.deepStrictEqual(yield* thread("thread-a").read(found.revision, login!, ["password"]), {
        password: "password-work",
      });
      yield* logins.read(found.revision, login!, ["password"]).pipe(Effect.flip);
      assert.deepStrictEqual(calls.read, ["work:g9@v9"]);

      // The limit, named as settings name it, for a refusal it may explain.
      const providers = (steps: BrowserLogins.BrowserLoginSteps) =>
        steps.escalation.pipe(Effect.map((escalation) => escalation.providers));
      assert.deepStrictEqual(yield* providers(thread("thread-a")), [
        { id: work, account: "Work", unattended: false, vaults: ["Personal"] },
      ]);
      assert.deepStrictEqual(yield* providers(thread("thread-b")), [
        { id: work, account: "Work", unattended: false },
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect.each(["thread-broken", "thread-gone"])(
    "fails the steps of %s, whose project is unknown, opening nothing",
    (threadId) => {
      const { layer, calls } = makeService(
        { work: [inWork] },
        undefined,
        {},
        undefined,
        [],
        vaults,
      );
      return Effect.gen(function* () {
        const logins = yield* BrowserLogins.BrowserLogins;
        const broken = logins.forThread(ThreadId.make(threadId));
        const { revision } = yield* logins.candidates(page, "all");
        const failures = yield* Effect.all([
          Effect.flip(broken.escalation),
          Effect.flip(broken.candidates(page, "all")),
          Effect.flip(broken.lookupLogin("op://work/g1", "all")),
          Effect.flip(broken.identityCandidates("all")),
          Effect.flip(broken.readSecret(revision, "op://work/key", "all")),
          Effect.flip(
            broken.newLoginDestination({
              threadId,
              loginId: undefined,
              url: page,
              username: "ada",
            }),
          ),
        ]);
        // Never the environment's vaults, which may be wider than the project's.
        assert.deepStrictEqual(
          failures.map((error) => error.reason),
          ["refused", "refused", "refused", "refused", "refused", "refused"],
        );
        assert.deepStrictEqual(
          { listedWith: calls.listedWith, lookup: calls.lookup, read: calls.read },
          { listedWith: ["work:v1"], lookup: 0, read: [] },
        );
      }).pipe(Effect.provide(layer));
    },
  );
});

describe("BrowserLogins identities", () => {
  it.effect("offers identities from every chosen provider, listing each once", () => {
    const { layer, calls } = makeService({ work: [grafana] }, bothProviders, {
      work: [me],
      personal: [partner],
    });
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const found = yield* logins.identityCandidates("all");
      assert.deepStrictEqual(found.identities, [
        { ...me, id: "work/i1", account: "Work" },
        { ...partner, id: "personal/i2", account: "Personal" },
      ]);
      yield* logins.identityCandidates("attended");
      // Identities have their own list, so listing logins did not list them, nor the reverse.
      yield* logins.candidates("https://grafana.example.com/", "all");
      assert.deepStrictEqual(
        { list: calls.list, read: calls.read, identityList: calls.identityList },
        { list: 2, read: [], identityList: 2 },
      );

      const values = yield* logins.readIdentity(found.revision, found.identities[1]!);
      assert.deepStrictEqual(values, { firstName: "first-personal" });
      assert.deepStrictEqual(calls.read, ["personal:i2@v9"]);
      for (const id of ["stranger/i1", "i1"]) {
        const error = yield* logins
          .readIdentity(found.revision, { ...found.identities[0]!, id })
          .pipe(Effect.flip);
        assert.strictEqual(error.reason, "not_configured");
      }
    }).pipe(Effect.provide(layer));
  });

  it.effect("a provider that cannot list identities hides only its own", () => {
    const { layer } = makeService({}, bothProviders, { personal: [partner] });
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const found = yield* logins.identityCandidates("all");
      assert.deepStrictEqual(
        found.identities.map((identity) => identity.id),
        ["personal/i2"],
      );
    }).pipe(Effect.provide(layer));
  });
});

describe("BrowserLogins new logins", () => {
  const signUps: BrowserNewLoginSettings = { secretProviderId: work, vault: "Sign-ups" };
  const savingTo = (newLogins: BrowserNewLoginSettings) =>
    ({ secretProviderIds: [work], approval: "thread", newLogins }) as const;
  const shop = {
    threadId: "thread-a",
    threadTitle: "Sign up\nfor hosting",
    title: "shop.test",
    url: "https://shop.test",
    username: "ada@example.com",
    recipe: { length: 24, digits: true, symbols: true },
  };
  /** A call for `shop` that names no earlier login. */
  const fresh = {
    threadId: shop.threadId,
    loginId: undefined,
    url: shop.url,
    username: shop.username,
  };

  it.effect("saves a login where the user chose, lists it at once, and asks about it apart", () => {
    const { layer, calls, created } = makeService({ work: [grafana] }, savingTo(signUps));
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const threadA = { threadId: "thread-a" };
      assert.deepStrictEqual(
        (yield* logins.candidates("https://shop.test/signup", "all")).logins,
        [],
      );
      const { revision, ...destination } = yield* logins.newLoginDestination(fresh);
      assert.deepStrictEqual(destination, {
        account: "Work",
        vault: "Sign-ups",
        unattended: false,
      });

      // Allowing login fills on this thread does not allow creating logins.
      yield* logins.recordApproval(revision, threadA, "login");
      assert.isTrue(yield* logins.needsApproval(revision, threadA, "newLogin"));
      yield* logins.recordApproval(revision, threadA, "newLogin");
      assert.isFalse(yield* logins.needsApproval(revision, threadA, "newLogin"));

      const login = {
        id: "work/n1",
        title: "shop.test",
        vault: "Sign-ups",
        vaultId: "v-new",
        urls: ["https://shop.test"],
        account: "Work",
      };
      assert.deepStrictEqual(yield* logins.createLogin(revision, shop), {
        login,
        password: "generated-n1",
      });
      assert.deepStrictEqual(
        created.map((entry) => entry.notes),
        [
          'Created by T3 Code for the thread "Sign up for hosting" on 1970-01-01 for https://shop.test. It can be deleted if the sign-up did not finish.',
        ],
      );
      // The list cached before the login existed is dropped, so preview_fill_login offers it now.
      assert.deepStrictEqual((yield* logins.candidates("https://shop.test/login", "all")).logins, [
        login,
      ]);
      assert.strictEqual(calls.list, 2);
    }).pipe(Effect.provide(layer));
  });

  it.effect("lists a saved login at once, past a listing begun before the save", () => {
    const gate = Deferred.makeUnsafe<void>();
    const { layer, calls } = makeService({ work: [grafana] }, savingTo(signUps), {}, gate);
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const { revision } = yield* logins.newLoginDestination(fresh);
      const early = yield* logins
        .candidates("https://shop.test/login", "all")
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(calls.listing);
      const { login } = yield* logins.createLogin(revision, shop);
      yield* Deferred.succeed(gate, undefined);
      assert.deepStrictEqual((yield* Fiber.join(early)).logins, []);
      assert.deepStrictEqual((yield* logins.candidates("https://shop.test/login", "all")).logins, [
        login,
      ]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("gives a new password only to a login this thread created", () => {
    const { layer, renewed } = makeService({ work: [grafana] }, savingTo(signUps), {}, undefined, [
      "work",
    ]);
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const { revision, unattended } = yield* logins.newLoginDestination(fresh);
      // A service account saves new logins without asking anyone.
      assert.isTrue(unattended);
      const { login } = yield* logins.createLogin(revision, shop);
      yield* logins.newLoginFilled("thread-a", login.id);
      const shorter = { length: 12, digits: true, symbols: false };
      assert.deepStrictEqual(yield* logins.newLoginDestination({ ...fresh, loginId: login.id }), {
        revision,
        account: "Work",
        vault: "Sign-ups",
        login,
        filled: true,
        unattended: true,
      });
      assert.deepStrictEqual(
        yield* logins.regeneratePassword(revision, "thread-a", login.id, shorter),
        { login, password: "renewed-n1" },
      );
      // The driver gets its own id back, in the vault the login was saved in.
      assert.deepStrictEqual(renewed, ["work:n1@v-new:12"]);

      // Another thread's login, or one the user saved, may be in use on its site.
      for (const [threadId, loginId] of [
        ["thread-b", login.id],
        ["thread-a", "work/g1"],
      ] as const) {
        const refused = yield* logins
          .regeneratePassword(revision, threadId, loginId, shorter)
          .pipe(Effect.flip);
        assert.include(refused.message, "Omit `login` to create a new one.");
        yield* logins.newLoginDestination({ ...fresh, threadId, loginId }).pipe(Effect.flip);
      }
      assert.deepStrictEqual(renewed, ["work:n1@v-new:12"]);
    }).pipe(Effect.provide(layer));
  });

  it.effect("keeps a login whose password could not be read back, and gives it to a retry", () => {
    const { layer, created, renewed, newLogins } = makeService(
      { work: [grafana] },
      savingTo(signUps),
    );
    newLogins.printsPassword = false;
    newLogins.failedReads = 1;
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const { revision } = yield* logins.newLoginDestination(fresh);
      const failed = yield* logins.createLogin(revision, shop).pipe(Effect.flip);
      assert.include(failed.message, 'Call again with login "work/n1"');
      // The same thread, site and username continue the saved login while it was never filled.
      const retry = yield* logins.newLoginDestination(fresh);
      assert.deepStrictEqual([retry.login?.id, retry.filled], ["work/n1", false]);
      assert.deepStrictEqual(yield* logins.readNewLogin(revision, "thread-a", "work/n1"), {
        login: retry.login,
        password: "generated-n1",
      });
      const named = yield* logins.newLoginDestination({ ...fresh, loginId: "work/n1" });
      assert.deepStrictEqual([named.login?.id, named.filled], ["work/n1", false]);
      for (const other of [
        { ...fresh, username: "bob@example.com" },
        { ...fresh, url: "https://other.test" },
        { ...fresh, threadId: "thread-b" },
      ]) {
        assert.isUndefined((yield* logins.newLoginDestination(other)).login);
      }
      // Once filled, the site may hold the password: only naming the login renews it.
      yield* logins.newLoginFilled("thread-a", "work/n1");
      assert.isUndefined((yield* logins.newLoginDestination(fresh)).login);
      const renewal = yield* logins.newLoginDestination({ ...fresh, loginId: "work/n1" });
      assert.isTrue(renewal.filled);
      // A new password that could not be read back has reached no page, so it is read next.
      newLogins.failedReads = 1;
      const unread = yield* logins
        .regeneratePassword(revision, "thread-a", "work/n1", shop.recipe)
        .pipe(Effect.flip);
      assert.include(unread.message, 'Call again with login "work/n1"');
      assert.isFalse((yield* logins.newLoginDestination(fresh)).filled);
      assert.strictEqual(
        (yield* logins.readNewLogin(revision, "thread-a", "work/n1")).password,
        "renewed-n1",
      );
      assert.strictEqual(created.length, 1);
      assert.strictEqual(renewed.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("a caller that gives up after the save still leaves the login to its thread", () => {
    const { layer, created, newLogins } = makeService({ work: [grafana] }, savingTo(signUps));
    newLogins.printsPassword = false;
    newLogins.readGate = Deferred.makeUnsafe<void>();
    return Effect.gen(function* () {
      const logins = yield* BrowserLogins.BrowserLogins;
      const { revision } = yield* logins.newLoginDestination(fresh);
      const call = yield* logins
        .createLogin(revision, shop)
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Deferred.await(newLogins.reading);
      yield* Fiber.interrupt(call);
      assert.strictEqual((yield* logins.newLoginDestination(fresh)).login?.id, "work/n1");
      yield* Deferred.succeed(newLogins.readGate!, undefined);
      assert.strictEqual(
        (yield* logins.readNewLogin(revision, "thread-a", "work/n1")).password,
        "generated-n1",
      );
      assert.strictEqual(created.length, 1);
    }).pipe(Effect.provide(layer));
  });

  it.effect("saves a new login only where the vault limit allows, naming it otherwise", () => {
    const { layer, created } = makeService(
      { work: [grafana] },
      savingTo(signUps),
      {},
      undefined,
      [],
      {
        secretProviderVaults: { [work]: { vaults: [{ id: "v1", name: "Work" }] } },
      },
    );
    return Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const logins = yield* BrowserLogins.BrowserLogins;
      const outside = yield* logins.newLoginDestination(fresh);
      const refused = yield* logins.createLogin(outside.revision, shop).pipe(Effect.flip);
      assert.include(
        refused.message,
        'A vault limit applies here: Work may open only "Work". The user can change it in Settings > Secrets.',
      );
      assert.lengthOf(created, 0);

      yield* settings.updateSettings({
        secretProviderVaults: { [work]: { vaults: [{ id: "v-new", name: "Sign-ups" }] } },
      });
      const inside = yield* logins.newLoginDestination(fresh);
      assert.strictEqual((yield* logins.createLogin(inside.revision, shop)).login.vaultId, "v-new");
    }).pipe(Effect.provide(layer));
  });

  it.effect("is off until the user chooses where, among the chosen password managers", () => {
    const { layer, created } = makeService({ work: [grafana] });
    return Effect.gen(function* () {
      const settings = yield* Settings.ServerSettingsService;
      const logins = yield* BrowserLogins.BrowserLogins;
      const choose = (newLogins: BrowserNewLoginSettings) =>
        settings.updateSettings({ browserLogins: savingTo(newLogins) });

      const off = yield* logins.newLoginDestination(fresh).pipe(Effect.flip);
      assert.include(
        off.message,
        "choose where new logins are saved in Settings > Browser > Logins",
      );
      const { revision } = yield* logins.candidates("https://shop.test/", "all");
      yield* logins.createLogin(revision, shop).pipe(Effect.flip);

      yield* choose({ secretProviderId: personal, vault: "Sign-ups" });
      const unchosen = yield* logins.newLoginDestination(fresh).pipe(Effect.flip);
      assert.include(unchosen.message, "is not one chosen for browser logins");

      yield* choose(signUps);
      const first = yield* logins.newLoginDestination(fresh);
      // Moving new logins to another vault starts a new generation, like any change here.
      yield* choose({ ...signUps, vault: "Other" });
      yield* logins.createLogin(first.revision, shop).pipe(Effect.flip);
      const second = yield* logins.newLoginDestination(fresh);
      assert.strictEqual(second.vault, "Other");
      yield* logins.createLogin(second.revision, shop);
      assert.strictEqual(created.length, 1);
    }).pipe(Effect.provide(layer));
  });
});

describe("SecretRelayDevice", () => {
  const linkMini = { environmentId: EnvironmentId.make("env-linkmini"), label: "LinkMini" };
  const request = (overrides: Partial<SecretRelayRequest> = {}): SecretRelayRequest => ({
    requestId: "request-1",
    kind: "login",
    threadId: "thread-a",
    threadTitle: "Deploy",
    agent: "codex",
    origin: "https://github.com",
    expiresAt: 60_000,
    ...overrides,
  });
  /** A values answer as plain text, so a test can compare it. */
  const reveal = (answer: SecretRelayAnswer) =>
    answer.type === "values"
      ? {
          ...answer,
          values: Object.fromEntries(
            Object.entries(answer.values).map(([key, value]) => [key, Redacted.value(value)]),
          ),
        }
      : answer;

  /** This device's server: the fake password managers, and a desktop app answering in turn. */
  const deviceServer = (
    service: ReturnType<typeof makeService>,
    options: {
      readonly available: boolean;
      readonly answers?: Array<DesktopBrowserChannel.DesktopApproval>;
      readonly choices?: Array<string | undefined>;
    },
  ) => {
    const prompts: Array<DesktopBrowserChannel.DesktopLoginPrompt> = [];
    /** How many listings and lookups had run when each prompt was shown. */
    const lookedUpBefore: Array<number> = [];
    const logs: Array<string> = [];
    const choices: Array<ReadonlyArray<PreviewLoginChoice>> = [];
    const channel = Layer.succeed(DesktopBrowserChannel.DesktopBrowserChannel, {
      available: options.available,
      awaitAttached: () => Effect.succeed(false),
      detached: Stream.empty,
      attached: Stream.empty,
      isAttached: () => Effect.succeed(false),
      isShown: () => false,
      isRecording: () => false,
      awaitShown: () => Effect.succeed(false),
      loadFailure: () => undefined,
      endpoint: () => Effect.die("The device draws no tab here."),
      pointer: () => Effect.void,
      turn: () => Effect.void,
      viewerSize: () => Effect.void,
      loginFilled: () => Effect.void,
      approveLogin: (_key, _timeoutMs, prompt) =>
        Effect.sync(() => {
          prompts.push(prompt);
          lookedUpBefore.push(
            service.calls.list + service.calls.identityList + service.calls.lookup,
          );
          return options.answers?.shift() ?? false;
        }),
      chooseLogin: (_key, _timeoutMs, prompt) =>
        Effect.sync(() => {
          choices.push(prompt.candidates);
          return options.choices?.shift();
        }),
    });
    const layer = SecretRelayDevice.layer.pipe(
      Layer.provideMerge(Layer.merge(service.layer, channel)),
      Layer.provideMerge(
        Logger.layer([Logger.map(Logger.formatJson, (line) => void logs.push(line))], {
          mergeWithExisting: false,
        }),
      ),
    );
    return { layer, prompts, lookedUpBefore, logs, choices };
  };

  it.effect(
    "continues password and TOTP with one device approval and fresh reads until fixed expiry",
    () => {
      const service = makeService({ work: [github] });
      service.calls.loginValues["work/h1"] = { hasTotp: true, totp: "123456" };
      const device = deviceServer(service, { available: true, answers: ["once", "once"] });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const fill = (overrides: Partial<SecretRelayRequest> = {}) =>
          relay.resolve({
            request: request({ tabId: "tab-a", expiresAt: 600_000, ...overrides }),
            requester: linkMini,
          });
        const first = reveal(yield* fill());
        assert.strictEqual(first.type, "values");
        if (first.type !== "values") return;
        yield* TestClock.adjust("4 minutes");
        assert.strictEqual(
          (yield* fill({ item: first.item.id, fields: ["password"] })).type,
          "values",
        );
        service.calls.loginValues["work/h1"] = { hasTotp: true, totp: "654321" };
        const code = reveal(yield* fill({ item: first.item.id, fields: ["totp"] }));
        assert.strictEqual(code.type, "values");
        if (code.type === "values") assert.deepStrictEqual(code.values, { totp: "654321" });
        assert.lengthOf(device.prompts, 1);
        assert.deepStrictEqual(
          service.calls.readFields.map(({ fields }) => fields),
          [["username", "password"], ["password"], ["totp"]],
        );
        yield* TestClock.adjust("1 minute");
        assert.strictEqual((yield* fill({ item: first.item.id, fields: ["totp"] })).type, "denied");
        assert.lengthOf(device.prompts, 2);
        assert.lengthOf(device.choices, 1);
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect.each([true, false, undefined])(
    "returns known TOTP metadata %s outside credential values",
    (hasTotp) => {
      const service = makeService({ work: [github] });
      service.calls.loginValues["work/h1"] = {
        ...(hasTotp === undefined ? {} : { hasTotp }),
        totp: "123456",
      };
      const device = deviceServer(service, { available: true, answers: ["once"] });
      return Effect.gen(function* () {
        const answer = reveal(
          yield* (yield* SecretRelayDevice.SecretRelayDevice).resolve({
            request: request(),
            requester: linkMini,
          }),
        );
        assert.strictEqual(answer.type, "values");
        if (answer.type !== "values") return;
        assert.strictEqual(answer.item.hasTotp, hasTotp);
        assert.strictEqual(Object.hasOwn(answer.item, "hasTotp"), hasTotp !== undefined);
        assert.deepStrictEqual(answer.values, {
          username: "username-work",
          password: "password-work",
        });
        assert.isFalse(JSON.stringify(answer.item).includes("123456"));
        assert.isFalse(JSON.stringify(answer.item).includes("totp-work"));
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect.each([
    "tab",
    "item",
    "source",
    "origin",
    "environment",
    "thread",
    "settings",
    "reference",
    "missing tab",
  ] as const)("device once approval does not cross %s context", (context) => {
    const service = makeService({ work: [github] });
    const device = deviceServer(service, { available: true, answers: ["once", false] });
    return Effect.gen(function* () {
      const relay = yield* SecretRelayDevice.SecretRelayDevice;
      const first = request({ tabId: "tab-a" });
      assert.strictEqual(
        (yield* relay.resolve({ request: first, requester: linkMini })).type,
        "values",
      );
      if (context === "settings") {
        yield* (yield* Settings.ServerSettingsService).updateSettings({
          browserLogins: bothProviders,
        });
      }
      const next = request({
        ...first,
        item: "device:work/h1",
        fields: ["password"],
        ...(context === "tab" ? { tabId: "tab-b" } : {}),
        ...(context === "missing tab" ? { tabId: undefined } : {}),
        ...(context === "item" ? { item: "device:work/second" } : {}),
        ...(context === "source" ? { siteUrl: "https://other.test" } : {}),
        ...(context === "origin" ? { origin: "https://www.github.com" } : {}),
        ...(context === "thread" ? { threadId: "thread-b" } : {}),
        ...(context === "reference" ? { reference: "op://work/h1" } : {}),
      });
      const answer = yield* relay.resolve({
        request: next,
        requester:
          context === "environment"
            ? { ...linkMini, environmentId: EnvironmentId.make("env-other") }
            : linkMini,
      });
      assert.strictEqual(answer.type, "denied");
      assert.lengthOf(device.prompts, 2);
      assert.lengthOf(service.calls.readFields, 1);
      assert.deepStrictEqual(device.lookedUpBefore, [0, 1]);
    }).pipe(Effect.provide(device.layer));
  });

  it.effect.each(["removed", "unreadable", "website changed"] as const)(
    "device continuation fails closed when selected item is %s",
    (problem) => {
      const held = { work: [github] };
      const service = makeService(held);
      const device = deviceServer(service, {
        available: true,
        answers: ["once"],
        choices: ["work/second"],
      });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        assert.strictEqual(
          (yield* relay.resolve({ request: request({ tabId: "tab-a" }), requester: linkMini }))
            .type,
          "values",
        );
        if (problem === "unreadable") service.calls.failedLoginReads.push("work/h1");
        else {
          held.work =
            problem === "removed"
              ? [{ ...github, id: "second" }]
              : [
                  { ...github, urls: ["https://other.test"] },
                  { ...github, id: "second" },
                ];
          yield* (yield* BrowserLogins.BrowserLogins).invalidate;
        }
        const answer = yield* relay.resolve({
          request: request({ tabId: "tab-a", item: "device:work/h1", fields: ["password"] }),
          requester: linkMini,
        });
        assert.strictEqual(answer.type, "denied");
        assert.lengthOf(device.prompts, 1);
        assert.lengthOf(device.choices, 0);
        assert.isFalse(service.calls.readFields.some(({ id }) => id === "work/second"));
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect.each([undefined, ["username"]] as const)(
    "cancelled fresh device login %s revokes previous once approval",
    (fields) => {
      const service = makeService({ work: [github] });
      const device = deviceServer(service, { available: true, answers: ["once", false, false] });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const first = request({ tabId: "tab-a" });
        assert.strictEqual(
          (yield* relay.resolve({ request: first, requester: linkMini })).type,
          "values",
        );
        assert.strictEqual(
          (yield* relay.resolve({ request: { ...first, fields }, requester: linkMini })).type,
          "denied",
        );
        assert.strictEqual(
          (yield* relay.resolve({
            request: request({ ...first, item: "device:work/h1", fields: ["totp"] }),
            requester: linkMini,
          })).type,
          "denied",
        );
        assert.lengthOf(device.prompts, 3);
        assert.lengthOf(service.calls.readFields, 1);
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect.each([undefined, ""])(
    "older device request with tabId %s keeps per-call approval",
    (tabId) => {
      const service = makeService({ work: [github] });
      const device = deviceServer(service, { available: true, answers: ["once", false] });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        assert.strictEqual(
          (yield* relay.resolve({ request: request({ tabId }), requester: linkMini })).type,
          "values",
        );
        assert.strictEqual(
          (yield* relay.resolve({
            request: request({ tabId, item: "device:work/h1", fields: ["password"] }),
            requester: linkMini,
          })).type,
          "denied",
        );
        assert.lengthOf(device.prompts, 2);
        assert.lengthOf(service.calls.readFields, 1);
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect("answers unavailable when no desktop app is attached to ask", () => {
    const service = makeService({ work: [github] });
    const device = deviceServer(service, { available: false });
    return Effect.gen(function* () {
      const relay = yield* SecretRelayDevice.SecretRelayDevice;
      const answer = yield* relay.resolve({ request: request(), requester: linkMini });
      assert.strictEqual(answer.type, "unavailable");
      assert.deepStrictEqual(device.prompts, []);
      assert.deepStrictEqual(
        {
          list: service.calls.list,
          read: service.calls.read,
          identityList: service.calls.identityList,
        },
        { list: 0, read: [], identityList: 0 },
      );
    }).pipe(Effect.provide(device.layer));
  });

  it.effect(
    "asks before listing or reading, and remembers Allow for this thread per machine and thread",
    () => {
      const service = makeService({ work: [github] });
      const device = deviceServer(service, {
        available: true,
        answers: ["thread", "once", "once"],
      });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const first = yield* relay.resolve({ request: request(), requester: linkMini });
        assert.deepStrictEqual(reveal(first), {
          type: "values",
          item: {
            id: "device:work/h1",
            title: "GitHub",
            account: "Work",
            urls: ["https://github.com"],
          },
          values: { username: "username-work", password: "password-work" },
        });
        // Asked before the password manager is touched at all, so the login is not named.
        assert.deepStrictEqual(device.prompts, [
          {
            kind: "login",
            providerLabel: "Work",
            origin: "https://github.com",
            machine: "LinkMini",
            threadTitle: "Deploy",
            agent: "codex",
          },
        ]);
        assert.deepStrictEqual(device.lookedUpBefore, [0]);
        // Allowed for this thread on LinkMini: read again without asking.
        yield* relay.resolve({ request: request(), requester: linkMini });
        assert.lengthOf(device.prompts, 1);
        // The same thread id from another machine, and another thread, are asked about.
        const rw = { environmentId: EnvironmentId.make("env-rw"), label: "RW" };
        yield* relay.resolve({ request: request(), requester: rw });
        yield* relay.resolve({ request: request({ threadId: "thread-b" }), requester: linkMini });
        assert.lengthOf(device.prompts, 3);
        assert.lengthOf(service.calls.read, 4);
        // Values leave as redacted strings and never reach a log.
        assert.isTrue(first.type === "values" && Redacted.isRedacted(first.values.password));
        assert.isFalse(device.logs.some((line) => line.includes("password-work")));
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect(
    "set to refuse, reads only its service accounts and asks nobody when it has none",
    () => {
      const refusing = { ...bothProviders, escalation: "refuse" } as const;
      const attended = makeService({ work: [github] }, refusing);
      const asksNobody = deviceServer(attended, { available: true, answers: ["thread"] });
      const held = { work: [github], personal: [github] };
      const mixed = makeService(held, refusing, {}, undefined, ["work"]);
      const asksForWork = deviceServer(mixed, { available: true, answers: ["once", "once"] });
      return Effect.gen(function* () {
        yield* Effect.gen(function* () {
          const relay = yield* SecretRelayDevice.SecretRelayDevice;
          const answer = yield* relay.resolve({ request: request(), requester: linkMini });
          assert.strictEqual(answer.type, "unavailable");
          // Its own setting holds for another machine's request: no question, nothing touched.
          assert.deepStrictEqual(asksNobody.prompts, []);
          assert.deepStrictEqual(
            { list: attended.calls.list, read: attended.calls.read },
            { list: 0, read: [] },
          );
        }).pipe(Effect.provide(asksNobody.layer));
        yield* Effect.gen(function* () {
          const relay = yield* SecretRelayDevice.SecretRelayDevice;
          const answer = yield* relay.resolve({ request: request(), requester: linkMini });
          assert.strictEqual(answer.type === "values" && answer.item.id, "device:work/h1");
          // A named account outside this reach cannot silently become the service-account login.
          const chosen = request({ item: "device:personal/h1" });
          assert.strictEqual(
            (yield* relay.resolve({ request: chosen, requester: linkMini })).type,
            "denied",
          );
          assert.deepStrictEqual(
            asksForWork.prompts.map((prompt) => prompt.providerLabel),
            ["Work", "Work"],
          );
          assert.deepStrictEqual(
            { list: mixed.calls.list, read: mixed.calls.read },
            { list: 1, read: ["work:h1@v9"] },
          );
        }).pipe(Effect.provide(asksForWork.layer));
      });
    },
  );

  it.effect("chooses on the device after approval, ignoring an untrusted item id", () => {
    const service = makeService({ work: [github], personal: [github] }, bothProviders);
    const device = deviceServer(service, {
      available: true,
      answers: ["once"],
      choices: ["personal/h1"],
    });
    return Effect.gen(function* () {
      const relay = yield* SecretRelayDevice.SecretRelayDevice;
      const answer = yield* relay.resolve({
        request: request({ item: "device:work/h1" }),
        requester: linkMini,
      });
      assert.strictEqual(answer.type === "values" && answer.item.account, "Personal");
      assert.deepStrictEqual(service.calls.readFields, [
        { id: "personal/h1", fields: ["username", "password"] },
      ]);
      assert.deepStrictEqual(device.lookedUpBefore, [0]);
      assert.lengthOf(device.choices, 1);
    }).pipe(Effect.provide(device.layer));
  });

  it.effect("cancelling the wait for a slow listing ends the request with nothing read", () => {
    const service = makeService({ work: [github] }, undefined, {}, Deferred.makeUnsafe<void>());
    const device = deviceServer(service, { available: true, answers: ["once", false] });
    return Effect.gen(function* () {
      const relay = yield* SecretRelayDevice.SecretRelayDevice;
      const resolving = yield* relay
        .resolve({ request: request(), requester: linkMini })
        .pipe(Effect.forkChild);
      yield* Deferred.await(service.calls.listing);
      yield* TestClock.adjust("1 second");
      const answer = yield* Fiber.join(resolving);
      assert.include(answer.type === "denied" ? (answer.message ?? "") : "", "canceled");
      assert.deepStrictEqual(
        device.prompts.map(({ finding, machine }) => ({ finding, machine })),
        [
          { finding: undefined, machine: linkMini.label },
          { finding: true, machine: linkMini.label },
        ],
      );
      assert.deepStrictEqual(service.calls.readFields, []);
    }).pipe(Effect.provide(device.layer));
  });

  it.effect.each(["login", "loginChoice"] as const)(
    "a cancelled device %s choice ends the request without reading a password",
    (kind) => {
      const service = makeService({ work: [github], personal: [github] }, bothProviders);
      const device = deviceServer(service, { available: true, answers: ["once"] });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const answer = yield* relay.resolve({
          request: request({
            kind,
            candidates: [
              { id: "work/h1", title: "GitHub", websites: github.urls },
              { id: "personal/h1", title: "GitHub", websites: github.urls },
            ],
          }),
          requester: linkMini,
        });
        assert.strictEqual(answer.type, "denied");
        assert.include(answer.type === "denied" ? (answer.message ?? "") : "", "did not choose");
        assert.deepStrictEqual(service.calls.readFields, []);
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect.each(["missing totp", "unreadable"] as const)(
    "a selected device login fails closed when %s without falling through to another device",
    (problem) => {
      const service = makeService({ work: [github], personal: [github] }, bothProviders);
      if (problem === "unreadable") service.calls.failedLoginReads.push("personal/h1");
      const device = deviceServer(service, {
        available: true,
        answers: ["once"],
        choices: ["personal/h1"],
      });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const answer = yield* relay.resolve({
          request: request({ fields: problem === "unreadable" ? ["password"] : ["totp"] }),
          requester: linkMini,
        });
        assert.strictEqual(answer.type, "denied");
        assert.include(
          answer.type === "denied" ? (answer.message ?? "") : "",
          problem === "unreadable" ? "could not be read" : "has no totp",
        );
        assert.deepStrictEqual(
          service.calls.readFields
            .filter(({ fields }) => fields.includes(problem === "unreadable" ? "password" : "totp"))
            .map(({ id }) => id),
          ["personal/h1"],
        );
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect(
    "a metadata-only relay choice preserves original ids and opens no password manager",
    () => {
      const service = makeService({});
      const device = deviceServer(service, { available: true, choices: ["remote/item-2"] });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const offered = [
          {
            id: "remote/item-1",
            title: "First",
            username: "first",
            websites: ["https://good.test"],
          },
          { id: "remote/item-2", title: "Second", websites: ["https://good.test"] },
        ];
        const answer = yield* relay.resolve({
          request: request({ kind: "loginChoice", candidates: offered }),
          requester: linkMini,
        });
        assert.deepStrictEqual(answer, {
          type: "values",
          item: { id: "remote/item-2", title: "Second", urls: [] },
          values: {},
        });
        assert.strictEqual(service.calls.list, 0);
        assert.deepStrictEqual(service.calls.read, []);
        assert.deepStrictEqual(device.prompts, []);
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect(
    "discovers a source website on the device and returns exact-origin authorization only after choice",
    () => {
      const source = { ...github, id: "source", urls: ["https://www.rocketmoney.com"] };
      const current = { ...github, urls: ["https://auth.rocketaccount.com"] };
      const service = makeService({ work: [current, source] });
      const device = deviceServer(service, {
        available: true,
        answers: ["once"],
        choices: ["work/source"],
      });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const answer = yield* relay.resolve({
          request: request({
            origin: "https://auth.rocketaccount.com",
            siteUrl: "https://app.rocketmoney.com",
          }),
          requester: linkMini,
        });
        assert.strictEqual(
          answer.type === "values" && answer.item.fillOrigin,
          "https://auth.rocketaccount.com",
        );
        assert.deepStrictEqual(service.calls.readFields.at(-1), {
          id: "work/source",
          fields: ["username", "password"],
        });
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect(
    "a remembered automatic device login cannot become cross-site permission when its websites change",
    () => {
      const held: Partial<Record<string, ReadonlyArray<typeof github>>> = { work: [github] };
      const service = makeService(held);
      const device = deviceServer(service, { available: true, answers: ["thread"] });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        assert.strictEqual(
          (yield* relay.resolve({ request: request(), requester: linkMini })).type,
          "values",
        );
        held.work = [{ ...github, urls: ["https://www.source.test"] }];
        yield* (yield* BrowserLogins.BrowserLogins).invalidate;
        const answer = yield* relay.resolve({
          request: request({
            item: "device:work/h1",
            siteUrl: "https://app.source.test",
            fields: ["password"],
          }),
          requester: linkMini,
        });
        assert.strictEqual(answer.type, "denied");
        assert.lengthOf(device.choices, 1);
        assert.strictEqual(
          service.calls.readFields.filter(({ fields }) => fields.includes("password")).length,
          1,
        );
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect("device choice reuse expires and a new source context must choose again", () => {
    const held: Partial<Record<string, ReadonlyArray<typeof github>>> = { work: [github] };
    const service = makeService(held);
    const device = deviceServer(service, { available: true, answers: ["thread"] });
    return Effect.gen(function* () {
      const relay = yield* SecretRelayDevice.SecretRelayDevice;
      assert.strictEqual(
        (yield* relay.resolve({
          request: request({ siteUrl: "https://github.com" }),
          requester: linkMini,
        })).type,
        "values",
      );
      held.work = [{ ...github, id: "second" }];
      yield* (yield* BrowserLogins.BrowserLogins).invalidate;
      const missing = yield* relay.resolve({
        request: request({
          item: "device:work/h1",
          siteUrl: "https://github.com",
          fields: ["password"],
        }),
        requester: linkMini,
      });
      assert.strictEqual(missing.type, "denied");
      held.work = [github, { ...github, id: "second" }];
      yield* (yield* BrowserLogins.BrowserLogins).invalidate;
      const changed = yield* relay.resolve({
        request: request({
          item: "device:work/h1",
          siteUrl: "https://different.test",
          fields: ["password"],
        }),
        requester: linkMini,
      });
      assert.strictEqual(changed.type, "denied");
      yield* TestClock.adjust("5 minutes");
      const expired = yield* relay.resolve({
        request: request({
          item: "device:work/h1",
          siteUrl: "https://github.com",
          expiresAt: 360_000,
          fields: ["password"],
        }),
        requester: linkMini,
      });
      assert.strictEqual(expired.type, "denied");
      assert.lengthOf(device.choices, 3);
      assert.strictEqual(
        service.calls.readFields.filter(({ fields }) => fields.includes("password")).length,
        1,
      );
    }).pipe(Effect.provide(device.layer));
  });

  it.effect(
    "a login missing a field falls through only before a successful account selection",
    () => {
      const service = makeService({ work: [github] });
      const device = deviceServer(service, { available: true, answers: ["once", "once", "once"] });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const code = request({ fields: ["password", "totp"] });
        // Another device may hold the one-time code, so this answer must not end its request.
        assert.deepStrictEqual(yield* relay.resolve({ request: code, requester: linkMini }), {
          type: "none",
        });
        // Only a successful earlier selection can continue as a named item.
        assert.strictEqual(
          (yield* relay.resolve({ request: request(), requester: linkMini })).type,
          "values",
        );
        const named = { ...code, item: "device:work/h1" };
        const chosen = reveal(yield* relay.resolve({ request: named, requester: linkMini }));
        assert.strictEqual(chosen.type, "denied");
        assert.include(chosen.type === "denied" ? (chosen.message ?? "") : "", "has no totp");
      }).pipe(Effect.provide(device.layer));
    },
  );

  it.effect("a cross-site reference requires native choice before it is read for filling", () => {
    const service = makeService({ work: [grafana, github] });
    const device = deviceServer(service, {
      available: true,
      answers: ["once", "once", "once", "once"],
      choices: [undefined, "work/g1"],
    });
    return Effect.gen(function* () {
      const relay = yield* SecretRelayDevice.SecretRelayDevice;
      const resolve = (reference: string) =>
        relay.resolve({ request: request({ reference }), requester: linkMini });
      const elsewhere = yield* resolve("op://work/g1");
      assert.deepStrictEqual(elsewhere, {
        type: "denied",
        message: "The user did not choose a login.",
      });
      const allowed = yield* resolve("op://work/g1");
      assert.strictEqual(
        allowed.type === "values" && allowed.item.fillOrigin,
        "https://github.com",
      );
      assert.deepStrictEqual(yield* resolve("op://work/missing"), { type: "none" });
      assert.strictEqual((yield* resolve("op://work/h1")).type, "values");
      // The reference is named in the question, asked before each lookup.
      assert.deepStrictEqual(
        device.prompts.map((prompt) => prompt.reference),
        ["op://work/g1", "op://work/g1", "op://work/missing", "op://work/h1"],
      );
      assert.deepStrictEqual(device.lookedUpBefore, [0, 1, 2, 3]);
      assert.deepStrictEqual(
        service.calls.readFields
          .filter(({ fields }) => fields.includes("password"))
          .map(({ id }) => id),
        ["work/g1", "work/h1"],
      );
    }).pipe(Effect.provide(device.layer));
  });

  it.effect("asks before reading a secret for a command, naming the command", () => {
    const service = makeService({}, bothProviders, {}, undefined, ["work"]);
    const device = deviceServer(service, { available: true, answers: [false, "thread"] });
    return Effect.gen(function* () {
      const relay = yield* SecretRelayDevice.SecretRelayDevice;
      const command = "wide-search auth set firecrawl --stdin";
      const resolve = (reference: string, threadId = "thread-a") =>
        relay.resolve({
          request: request({
            kind: "secretReference",
            reference,
            command,
            origin: undefined,
            threadId,
          }),
          requester: linkMini,
        });
      const firecrawl = "op://personal/Firecrawl/key";
      assert.deepStrictEqual(yield* resolve(firecrawl), { type: "denied" });
      assert.deepStrictEqual(service.calls.read, []);
      assert.deepStrictEqual(reveal(yield* resolve(firecrawl)), {
        type: "values",
        item: { id: firecrawl, title: firecrawl, account: "Personal", urls: [] },
        values: { value: "secret-personal" },
      });
      // A service account on the device is asked about too: the secret leaves the device.
      assert.deepStrictEqual(device.prompts[1], {
        kind: "secretReference",
        providerLabel: "Work, Personal",
        reference: firecrawl,
        command,
        machine: "LinkMini",
        threadTitle: "Deploy",
        agent: "codex",
      });
      // Allowed for this thread on LinkMini: another secret for it is read without asking.
      assert.strictEqual((yield* resolve("op://work/OpenAI/key")).type, "values");
      const missing = yield* resolve("op://elsewhere/OpenAI/key");
      assert.strictEqual(missing.type, "unavailable");
      assert.lengthOf(device.prompts, 2);
      // Syntax no password manager here reads: nothing to ask about.
      assert.deepStrictEqual(yield* resolve("vault://x/y", "thread-b"), { type: "none" });
      assert.lengthOf(device.prompts, 2);
      assert.isFalse(device.logs.some((line) => line.includes("secret-")));
    }).pipe(Effect.provide(device.layer));
  });

  it.effect("set to refuse, reads a command's secret from its service accounts alone", () => {
    const refusing = { ...bothProviders, escalation: "refuse" } as const;
    const service = makeService({}, refusing, {}, undefined, ["work"]);
    const device = deviceServer(service, { available: true, answers: ["once", "once"] });
    return Effect.gen(function* () {
      const relay = yield* SecretRelayDevice.SecretRelayDevice;
      const resolve = (reference: string) =>
        relay.resolve({
          request: request({
            kind: "secretReference",
            reference,
            command: "deploy",
            origin: undefined,
          }),
          requester: linkMini,
        });
      const personal = "op://personal/Firecrawl/key";
      assert.strictEqual((yield* resolve(personal)).type, "unavailable");
      assert.strictEqual((yield* resolve("op://work/OpenAI/key")).type, "values");
      // The password manager a person unlocks is neither named in the question nor read.
      assert.deepStrictEqual(
        device.prompts.map((prompt) => prompt.providerLabel),
        ["Work", "Work"],
      );
      assert.deepStrictEqual(service.calls.read, [`work:${personal}`, "work:op://work/OpenAI/key"]);
    }).pipe(Effect.provide(device.layer));
  });

  it.effect(
    "says an identity read shows the agent the details, and asks about it on its own",
    () => {
      const service = makeService({ work: [github] }, undefined, { work: [me] });
      const device = deviceServer(service, { available: true, answers: ["thread", "once"] });
      return Effect.gen(function* () {
        const relay = yield* SecretRelayDevice.SecretRelayDevice;
        const identity = request({ kind: "identity", purpose: "read", origin: undefined });
        const read = yield* relay.resolve({ request: identity, requester: linkMini });
        assert.deepStrictEqual(reveal(read), {
          type: "values",
          item: { id: "device:work/i1", title: "Me", vault: "Work", account: "Work", urls: [] },
          values: { firstName: "first-work" },
        });
        assert.strictEqual(device.prompts[0]?.kind, "identityRead");
        // Allowing reads for this thread does not allow fills.
        yield* relay.resolve({ request: { ...identity, purpose: "fill" }, requester: linkMini });
        assert.deepStrictEqual(
          device.prompts.map((prompt) => prompt.kind),
          ["identityRead", "identity"],
        );
      }).pipe(Effect.provide(device.layer));
    },
  );
});
