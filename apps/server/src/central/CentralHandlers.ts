import {
  CENTRAL_WS_METHODS,
  CentralError,
  type CentralConfigureInput,
  type CentralWriteInput,
  EMPTY_CENTRAL_STATE,
} from "@t3tools/contracts/central";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import { CentralStore } from "./CentralStore.ts";
import { CentralSync } from "./CentralSync.ts";

const unavailable = new CentralError({
  reason: "unavailable",
  message: "This server does not keep central data.",
});

/** Both services are optional, so a runtime without them still answers. */
export const make = Effect.gen(function* () {
  const store = yield* Effect.serviceOption(CentralStore);
  const sync = yield* Effect.serviceOption(CentralSync);
  const withStore = <A, E>(use: (store: CentralStore["Service"]) => Effect.Effect<A, E>) =>
    Option.match(store, { onNone: () => Effect.fail(unavailable), onSome: use });
  const withSync = <A, E>(use: (sync: CentralSync["Service"]) => Effect.Effect<A, E>) =>
    Option.match(sync, { onNone: () => Effect.fail(unavailable), onSome: use });
  const state = withStore((service) => service.state);

  return {
    [CENTRAL_WS_METHODS.subscribe]: (_input: object) =>
      Option.match(store, {
        onNone: () => Stream.concat(Stream.make(EMPTY_CENTRAL_STATE), Stream.never),
        onSome: (service) => service.changes,
      }),
    [CENTRAL_WS_METHODS.write]: (input: CentralWriteInput) =>
      withStore((service) => service.write(input.namespace, input.value)),
    [CENTRAL_WS_METHODS.syncNow]: (_input: object) =>
      withSync((service) => service.syncNow).pipe(Effect.andThen(state)),
    [CENTRAL_WS_METHODS.configure]: (input: CentralConfigureInput) =>
      (input.action === "become-central"
        ? withStore((service) => service.becomeCentral)
        : input.action === "stop"
          ? withStore((service) => service.stop)
          : withSync((service) => service.follow(input.environmentId))
      ).pipe(Effect.andThen(state)),
  };
});
