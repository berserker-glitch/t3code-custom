import { WORKSPACE_SYNC_WAKE_ROUTE, WorkspaceSyncWake } from "@t3tools/contracts";
import { tailscaleHttpsOrigin } from "@t3tools/shared/hostClassification";
import * as ByteSize from "effect/ByteSize";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import {
  FetchHttpClient,
  HttpClient,
  HttpClientRequest,
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { LINK_EXPIRES_AT_HEADER } from "../mcp/McpInvocationContext.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SyncedWorkspace from "./SyncedWorkspace.ts";

const route = HttpRouter.add(
  "POST",
  WORKSPACE_SYNC_WAKE_ROUTE,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (request.headers.origin !== undefined) return HttpServerResponse.empty({ status: 403 });

    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const caller = yield* auth.authenticateMcpClient(request).pipe(Effect.option);
    if (Option.isNone(caller)) return HttpServerResponse.empty({ status: 401 });

    const settings = yield* ServerSettings.ServerSettingsService;
    const ceiling = settings.managedPolicy?.limits?.maxRuntimeMode;
    const current = yield* settings.getSettings.pipe(Effect.option);
    if (
      !caller.value.peerLink ||
      caller.value.access !== "full-access" ||
      (ceiling !== undefined && ceiling !== "full-access") ||
      Option.isNone(current) ||
      !current.value.linkedEnvironmentsEnabled
    ) {
      return HttpServerResponse.empty({ status: 403 });
    }

    const hint = yield* HttpServerRequest.schemaBodyJson(WorkspaceSyncWake).pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(1024)),
      Effect.option,
    );
    if (Option.isNone(hint)) return HttpServerResponse.empty({ status: 400 });

    const workspace = yield* SyncedWorkspace.SyncedWorkspace;
    yield* workspace.requestAfterPush(hint.value);
    // A wakeup only queues a check of the locally configured GitHub repository.
    const expiry = caller.value.linkExpiresAt;
    return HttpServerResponse.empty({
      status: 204,
      ...(expiry === undefined
        ? {}
        : { headers: { [LINK_EXPIRES_AT_HEADER]: DateTime.formatIso(expiry) } }),
    });
  }).pipe(Effect.withSpan("workspaceSync.receivePeerWake")),
);

const notify = Layer.effectDiscard(
  Effect.gen(function* () {
    const workspace = yield* SyncedWorkspace.SyncedWorkspace;
    const links = yield* PeerLinks.PeerLinks;
    const client = yield* HttpClient.HttpClient;
    yield* workspace.published.pipe(
      Stream.runForEach((hint) =>
        Effect.gen(function* () {
          if (!(yield* links.enabled)) return;
          const peers = yield* links.names;
          yield* Effect.forEach(
            peers,
            ({ environmentId }) =>
              Effect.gen(function* () {
                const stored = yield* links.get(environmentId);
                if (
                  Option.isNone(stored) ||
                  stored.value.access !== "full-access" ||
                  !stored.value.urls.some(tailscaleHttpsOrigin)
                ) {
                  return;
                }
                const peer = yield* links.resolve(environmentId, true);
                if (
                  peer.link.access !== "full-access" ||
                  peer.capabilities.workspaceSyncWake !== true
                )
                  return;
                const request = yield* HttpClientRequest.post(
                  `${peer.url}${WORKSPACE_SYNC_WAKE_ROUTE}`,
                ).pipe(
                  HttpClientRequest.bearerToken(peer.token),
                  HttpClientRequest.schemaBodyJson(WorkspaceSyncWake)(hint),
                );
                const response = yield* HttpClient.withScope(client)
                  .execute(request)
                  .pipe(
                    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
                    Effect.timeout(PeerLinks.probeTimeout(peer.url)),
                  );
                if (response.status !== 204) return;
                const expiry = Option.flatMap(
                  Option.fromNullishOr(response.headers[LINK_EXPIRES_AT_HEADER]),
                  DateTime.make,
                );
                if (Option.isSome(expiry)) yield* links.recordExpiry(environmentId, expiry.value);
              }).pipe(Effect.scoped, Effect.ignore),
            { concurrency: 8, discard: true },
          );
        }).pipe(Effect.ignore),
      ),
      forkParked,
    );
  }),
);

export const layer = Layer.merge(route, notify);
