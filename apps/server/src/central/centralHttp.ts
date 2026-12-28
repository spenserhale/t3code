import {
  CENTRAL_LINK_ROUTE,
  CentralPullResult,
  CentralRevisions,
} from "@t3tools/contracts/central";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CentralStore from "./CentralStore.ts";

const NO_STORE = { "cache-control": "no-store" };

const decodeRevisions = Schema.decodeUnknownOption(Schema.fromJsonString(CentralRevisions));
const encodeResult = Schema.encodeEffect(CentralPullResult);

const refusal = (status: number, error: string) =>
  HttpServerResponse.jsonUnsafe({ error }, { status, headers: NO_STORE });

/**
 * What a linked machine pulls from its central server. A route and not an MCP tool, so that no
 * agent's tool list can hold it. Admits what `linkThreadHttp` does: a link's own session, from no
 * browser origin, and no managed policy turning links off here. Every access level may read.
 */
export const layer = HttpRouter.add(
  "GET",
  CENTRAL_LINK_ROUTE,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return refusal(403, "origin_not_allowed");
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const settings = yield* ServerSettings.ServerSettingsService;
    // Verifying renews the link's session, as each `/mcp` call does.
    const client = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
    if (Option.isNone(client)) return refusal(401, "unauthorized");
    if (!client.value.peerLink) return refusal(403, "not_a_link_session");
    if (settings.managedPolicy?.limits?.linkedEnvironments === false) {
      return refusal(403, "linked_environments_off");
    }
    const params = new URLSearchParams(request.url.split("?", 2)[1] ?? "");
    const since = decodeRevisions(params.get("since") ?? "{}");
    if (Option.isNone(since)) return refusal(400, "invalid_request");
    const store = yield* CentralStore.CentralStore;
    const state = yield* store.state;
    if (state.role !== "central") return refusal(409, "not_central");
    const body = yield* encodeResult({
      documents: CentralStore.changedSince(state.documents, since.value),
    }).pipe(Effect.option);
    if (Option.isNone(body)) return refusal(500, "central_read_failed");
    const response = HttpServerResponse.jsonUnsafe(body.value, { headers: NO_STORE });
    return client.value.linkExpiresAt === undefined
      ? response
      : HttpServerResponse.setHeader(
          response,
          McpInvocationContext.LINK_EXPIRES_AT_HEADER,
          DateTime.formatIso(client.value.linkExpiresAt),
        );
  }),
);
