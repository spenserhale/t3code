import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CENTRAL_WS_METHODS,
  type CentralState,
  EMPTY_CENTRAL_STATE,
} from "@t3tools/contracts/central";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { EnvironmentSupervisor } from "../connection/supervisor.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createCentralEnvironmentAtoms, selectCentral, syncTargets } from "./central.ts";
import { environmentConnectionAtom } from "./runtime.ts";

const id = (name: string) => EnvironmentId.make(name);
const held = (patch: Partial<CentralState>): CentralState => ({ ...EMPTY_CENTRAL_STATE, ...patch });
const studio = { environmentId: id("studio"), label: "Studio" };

describe("selectCentral", () => {
  it("reads central itself when it is connected", () => {
    const central = { environmentId: id("studio"), state: held({ role: "central" }) };
    const view = selectCentral([
      {
        environmentId: id("pro"),
        state: held({ role: "follower", central: studio, lastPulledAt: "2026-12-01T10:00:00Z" }),
      },
      central,
    ]);
    assert.deepStrictEqual(view, { source: "central", ...central });
  });

  it("reads the freshest copy when central is away", () => {
    const never = held({ role: "follower", central: studio });
    const early = { ...never, lastPulledAt: "2026-12-01T10:00:00Z" };
    const late = { ...never, lastPulledAt: "2026-12-01T12:00:00Z" };
    const copy = (environmentId: EnvironmentId, state: CentralState) => ({
      source: "copy" as const,
      environmentId,
      state,
      central: studio,
      asOf: state.lastPulledAt,
    });
    assert.deepStrictEqual(
      selectCentral([
        { environmentId: id("air"), state: never },
        { environmentId: id("pro"), state: early },
        { environmentId: id("server"), state: late },
      ]),
      copy(id("server"), late),
    );
    // Followed, and not pulled from yet.
    const only = selectCentral([{ environmentId: id("air"), state: never }]);
    assert.deepStrictEqual(only, copy(id("air"), never));
    assert.isNull(only.source === "copy" && only.asOf);
  });

  it("has no central when no machine that answered is set up", () => {
    assert.deepStrictEqual(
      selectCentral([
        { environmentId: id("pro"), state: EMPTY_CENTRAL_STATE },
        { environmentId: id("studio"), state: null },
      ]),
      { source: "none" },
    );
  });

  it("skips a copy whose central answered without the role", () => {
    assert.deepStrictEqual(
      selectCentral([
        { environmentId: id("studio"), state: held({ role: "none" }) },
        {
          environmentId: id("desktop"),
          state: held({ role: "follower", central: studio, lastPulledAt: "2026-12-01T10:00:00Z" }),
        },
      ]),
      { source: "none" },
    );
  });

  it("reads past a copy whose central follows another machine", () => {
    const server = { environmentId: id("server"), label: "Server" };
    const state = held({ role: "follower", central: server, lastPulledAt: "2026-12-01T09:00:00Z" });
    assert.deepStrictEqual(
      selectCentral([
        { environmentId: id("studio"), state },
        {
          environmentId: id("desktop"),
          state: held({ role: "follower", central: studio, lastPulledAt: "2026-12-01T10:00:00Z" }),
        },
      ]),
      {
        source: "copy",
        environmentId: id("studio"),
        state,
        central: server,
        asOf: state.lastPulledAt,
      },
    );
  });
});

it("syncs every connected machine except central after a write", () => {
  assert.deepStrictEqual(
    syncTargets(
      [
        { environmentId: id("studio"), state: held({ role: "central" }) },
        { environmentId: id("pro"), state: held({ role: "follower", central: studio }) },
        // It may follow central, and its state is still loading.
        { environmentId: id("server"), state: null },
      ],
      id("studio"),
    ),
    [id("pro"), id("server")],
  );
});

describe("createCentralEnvironmentAtoms", () => {
  const environmentId = studio.environmentId;
  const serving = (central?: boolean) =>
    new Map([
      [environmentId, { environment: { capabilities: central === undefined ? {} : { central } } }],
    ]);

  /** A client of one environment, Studio, which it is connected to. */
  const makeClient = Effect.fn("TestCentral.makeClient")(function* (
    configs: ReturnType<typeof serving>,
  ) {
    const subscriptions = yield* Queue.unbounded<{
      readonly answer: (state: CentralState) => Effect.Effect<unknown>;
      readonly ended: Deferred.Deferred<void>;
    }>();
    const client = {
      [CENTRAL_WS_METHODS.subscribe]: () =>
        Stream.unwrap(
          Effect.gen(function* () {
            const states = yield* Queue.unbounded<CentralState>();
            const ended = yield* Deferred.make<void>();
            yield* Effect.addFinalizer(() => Deferred.succeed(ended, undefined));
            yield* Queue.offer(subscriptions, {
              answer: (state) => Queue.offer(states, state),
              ended,
            });
            return Stream.fromQueue(states);
          }),
        ),
    } as unknown as RpcSession["client"];
    const connection = yield* SubscriptionRef.make<SupervisorConnectionState>({
      ...AVAILABLE_CONNECTION_STATE,
      phase: "connected",
    });
    const session = yield* SubscriptionRef.make(Option.some({ client } as unknown as RpcSession));
    const supervisor = EnvironmentSupervisor.of({
      target: { environmentId, label: "Studio" },
      state: connection,
      session,
    } as unknown as EnvironmentSupervisor["Service"]);
    const runtime = Atom.runtime(
      Layer.succeed(
        EnvironmentRegistry,
        EnvironmentRegistry.of({
          followStream: (_id, stream) =>
            Stream.provideService(stream, EnvironmentSupervisor, supervisor),
        } as Pick<
          EnvironmentRegistry["Service"],
          "followStream"
        > as EnvironmentRegistry["Service"]),
      ),
    );
    const configsAtom = Atom.make(configs);
    const central = createCentralEnvironmentAtoms(runtime, configsAtom);
    const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (atoms) =>
      Effect.sync(() => atoms.dispose()),
    );
    registry.mount(central.state(environmentId));
    registry.mount(central.environmentsAtom);
    /** Waits until Studio's state, as the client sees it, is this one. */
    const sees = (state: CentralState | null) =>
      AtomRegistry.toStream(registry, central.state(environmentId)).pipe(
        Stream.filter((seen) => seen === state),
        Stream.runHead,
      );
    return {
      subscriptions,
      sees,
      environments: () => registry.get(central.environmentsAtom),
      /** Waits until the client knows that it is connected. */
      connected: AtomRegistry.toStream(
        registry,
        environmentConnectionAtom(runtime, environmentId),
      ).pipe(
        Stream.filter((result) => result._tag === "Success" && result.value !== null),
        Stream.runHead,
      ),
      serve: (next: ReturnType<typeof serving>) =>
        Effect.sync(() => registry.set(configsAtom, next)),
      disconnect: SubscriptionRef.set(session, Option.none()).pipe(
        Effect.andThen(
          SubscriptionRef.update(connection, (state) => ({ ...state, phase: "backoff" as const })),
        ),
      ),
      reconnect: SubscriptionRef.set(
        session,
        Option.some({ client } as unknown as RpcSession),
      ).pipe(
        Effect.andThen(
          SubscriptionRef.update(connection, (state) => ({
            ...state,
            phase: "connected" as const,
          })),
        ),
      ),
    };
  });

  it.effect("never subscribes to a server that does not say it serves central data", () =>
    Effect.gen(function* () {
      const client = yield* makeClient(serving());
      yield* client.connected;
      yield* client.sees(null);
      assert.deepStrictEqual(client.environments(), []);

      // The first subscription is the one this starts, so none came before it.
      yield* client.serve(serving(true));
      yield* Queue.take(client.subscriptions);
      assert.strictEqual(yield* Queue.size(client.subscriptions), 0);
    }).pipe(Effect.scoped),
  );

  it.effect("ends its subscription when the server stops serving central data", () =>
    Effect.gen(function* () {
      const client = yield* makeClient(serving(true));
      const subscription = yield* Queue.take(client.subscriptions);
      const state = held({ role: "central" });
      yield* subscription.answer(state);
      yield* client.sees(state);

      // Another version now answers at the same address.
      yield* client.serve(serving());
      yield* Deferred.await(subscription.ended);
      yield* client.sees(null);
      assert.deepStrictEqual(client.environments(), []);
    }).pipe(Effect.scoped),
  );

  it.effect("counts a machine in while its state is loading", () =>
    Effect.gen(function* () {
      const client = yield* makeClient(serving(true));
      const subscription = yield* Queue.take(client.subscriptions);
      assert.deepStrictEqual(client.environments(), [{ environmentId, state: null }]);
      assert.deepStrictEqual(selectCentral(client.environments()), { source: "none" });
      assert.deepStrictEqual(syncTargets(client.environments(), id("pro")), [environmentId]);

      const state = held({ role: "follower", central: studio });
      yield* subscription.answer(state);
      yield* client.sees(state);
      assert.deepStrictEqual(client.environments(), [{ environmentId, state }]);
    }).pipe(Effect.scoped),
  );

  it.effect("has no central while it is disconnected, and asks again when it is back", () =>
    Effect.gen(function* () {
      const client = yield* makeClient(serving(true));
      const first = yield* Queue.take(client.subscriptions);
      const central = held({ role: "central" });
      yield* first.answer(central);
      yield* client.sees(central);
      assert.strictEqual(selectCentral(client.environments()).source, "central");

      yield* client.disconnect;
      yield* client.sees(null);
      yield* Deferred.await(first.ended);
      assert.deepStrictEqual(client.environments(), []);

      yield* client.reconnect;
      const second = yield* Queue.take(client.subscriptions);
      // What it said before is not known to hold still.
      yield* client.sees(null);
      const stopped = held({ role: "none" });
      yield* second.answer(stopped);
      yield* client.sees(stopped);
      assert.strictEqual(selectCentral(client.environments()).source, "none");
    }).pipe(Effect.scoped),
  );
});
