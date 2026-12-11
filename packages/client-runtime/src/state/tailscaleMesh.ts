import {
  type EnvironmentId,
  type PeerLinkSummary,
  type TailnetEnvironment,
  WS_METHODS,
} from "@t3tools/contracts";
import { tailnetDnsSuffix, tailscaleHttpsOrigin } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";

import { ConnectionOnboarding } from "../connection/onboarding.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { ConnectionTargetStore } from "../platform/persistence.ts";
import { requestGuarded } from "../rpc/client.ts";

export function hasFullTailscaleLink(link: PeerLinkSummary) {
  return (
    link.status !== "expired" &&
    link.access === "full-access" &&
    link.urls.length > 0 &&
    link.urls.every((url) => tailscaleHttpsOrigin(url) !== null)
  );
}

export function missingTailscaleMeshLinks(
  members: ReadonlyArray<TailnetEnvironment>,
  linksBySource: ReadonlyMap<EnvironmentId, ReadonlyArray<PeerLinkSummary>>,
) {
  const nodes = [
    ...new Map(
      members.flatMap((member) => {
        const tailnet = tailnetDnsSuffix(member.httpBaseUrl);
        return tailnet === null ? [] : [[member.environmentId, { member, tailnet }] as const];
      }),
    ).values(),
  ];
  return nodes.flatMap((source) => {
    const existing = new Set(
      (linksBySource.get(source.member.environmentId) ?? [])
        .filter(hasFullTailscaleLink)
        .map((link) => link.environmentId),
    );
    return nodes.flatMap((destination) =>
      source.tailnet !== destination.tailnet ||
      source.member.environmentId === destination.member.environmentId ||
      existing.has(destination.member.environmentId)
        ? []
        : [{ source: source.member, destination: destination.member }],
    );
  });
}

export const importTailscaleMeshPeer = Effect.fn("clientRuntime.importTailscaleMeshPeer")(
  function* (source: EnvironmentId, peer: EnvironmentId) {
    const registry = yield* EnvironmentRegistry;
    const storage = yield* ConnectionTargetStore;
    const onboarding = yield* ConnectionOnboarding;
    if (
      source === peer ||
      (yield* SubscriptionRef.get(registry.entries)).has(peer) ||
      (yield* storage.listRemoved.pipe(Effect.orElseSucceed(() => [peer]))).includes(peer)
    )
      return false;
    const result = yield* registry
      .run(
        source,
        requestGuarded(WS_METHODS.peerLinksPairClient, {
          environmentId: peer,
          tailscaleHttpsOnly: true,
          tailscaleMeshOnly: true,
        }),
      )
      .pipe(Effect.option);
    if (
      Option.isNone(result) ||
      result.value.type !== "credential" ||
      result.value.environmentId !== peer
    )
      return false;
    const { urls, credential } = result.value;
    for (const url of urls) {
      const host = tailscaleHttpsOrigin(url);
      if (host === null) continue;
      const paired = yield* onboarding
        .registerPairing({
          host,
          pairingCode: credential,
          expectedEnvironmentId: peer,
          tailscaleMesh: true,
        })
        .pipe(Effect.option);
      if (Option.isSome(paired)) return (yield* SubscriptionRef.get(registry.entries)).has(peer);
    }
    return false;
  },
);

export function createTailscaleMeshImportAtom<R, E>(
  runtime: Atom.AtomRuntime<
    EnvironmentRegistry | ConnectionOnboarding | ConnectionTargetStore | R,
    E
  >,
  presentations: Atom.Atom<ReadonlyMap<EnvironmentId, EnvironmentPresentation>>,
) {
  const planned = Atom.make((get) => {
    const available = get(presentations);
    return JSON.stringify(
      [...available].flatMap(([source, env]) =>
        env.connection.phase === "connected" &&
        env.entry.enabled &&
        env.serverConfig?.environment.capabilities.tailscaleMesh === true &&
        env.serverConfig.settings.linkedEnvironmentsEnabled
          ? env.serverConfig.settings.tailscaleMeshPeers.flatMap((peer) =>
              peer === source || available.has(peer) ? [] : [[source, peer]],
            )
          : [],
      ),
    );
  }).pipe(Atom.withLabel("client-runtime:tailscale-mesh:missing"));

  return runtime
    .atom((get) => {
      const pairs = JSON.parse(get(planned)) as ReadonlyArray<
        readonly [EnvironmentId, EnvironmentId]
      >;
      if (pairs.length === 0) return Effect.void;
      return Effect.forEach(pairs, ([source, peer]) => importTailscaleMeshPeer(source, peer), {
        discard: true,
      }).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid);
    })
    .pipe(Atom.withLabel("client-runtime:tailscale-mesh:import"));
}
