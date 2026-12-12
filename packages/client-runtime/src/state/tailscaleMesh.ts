import {
  type EnvironmentId,
  PeerLinkError,
  type PeerLinkSummary,
  type TailnetEnvironment,
  WS_METHODS,
} from "@t3tools/contracts";
import { tailnetDnsSuffix, tailscaleHttpsOrigin } from "@t3tools/shared/hostClassification";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { Atom } from "effect/reactivity";

import { ConnectionOnboarding } from "../connection/onboarding.ts";
import type { ConnectionAttemptError } from "../connection/model.ts";
import type { EnvironmentPresentation } from "../connection/presentation.ts";
import { EnvironmentRegistry } from "../connection/registry.ts";
import { ConnectionTargetStore, type ConnectionPersistenceError } from "../platform/persistence.ts";
import { requestGuarded } from "../rpc/client.ts";

export function hasFullTailscaleLink(link: PeerLinkSummary) {
  return (
    link.status !== "expired" &&
    link.access === "full-access" &&
    link.urls.some((url) => tailscaleHttpsOrigin(url) !== null)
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
    const existing = new Map(
      (linksBySource.get(source.member.environmentId) ?? [])
        .filter((link) => link.status === "reachable" && hasFullTailscaleLink(link))
        .map((link) => [link.environmentId, link.urls.map(tailscaleHttpsOrigin)] as const),
    );
    return nodes.flatMap((destination) =>
      source.tailnet !== destination.tailnet ||
      source.member.environmentId === destination.member.environmentId ||
      existing
        .get(destination.member.environmentId)
        ?.includes(tailscaleHttpsOrigin(destination.member.httpBaseUrl))
        ? []
        : [{ source: source.member, destination: destination.member }],
    );
  });
}

export const importTailscaleMeshPeer = Effect.fn("clientRuntime.importTailscaleMeshPeer")(
  function* (source: EnvironmentId, peer: EnvironmentId, allowPreviouslyRemoved = false) {
    const registry = yield* EnvironmentRegistry;
    const storage = yield* ConnectionTargetStore;
    const onboarding = yield* ConnectionOnboarding;
    if (source === peer || (yield* SubscriptionRef.get(registry.entries)).has(peer))
      return "already_registered";
    if (!allowPreviouslyRemoved && (yield* storage.listRemoved).includes(peer))
      return "previously_removed";
    const result = yield* registry.run(
      source,
      requestGuarded(WS_METHODS.peerLinksPairClient, {
        environmentId: peer,
        tailscaleHttpsOnly: true,
        tailscaleMeshOnly: true,
      }),
    );
    if (result.type === "unsupported") {
      const message =
        result.reason === "link_access"
          ? `${result.label} is not linked with full access. Create a full-access link before importing it as an environment.`
          : result.reason === "version"
            ? `Update T30 on ${result.label} and this machine to import environments over Tailscale.`
            : result.reason === "refused"
              ? `${result.label} does not allow automatic environment pairing. Check its linked-environment settings and policy.`
              : `${result.label} cannot be reached over Tailscale HTTPS right now.`;
      return yield* new PeerLinkError({
        reason:
          result.reason === "version"
            ? "incompatible"
            : result.reason === "refused"
              ? "disabled"
              : result.reason === "unreachable"
                ? "unreachable"
                : "pairing_rejected",
        message,
      });
    }
    if (result.environmentId !== peer) {
      return yield* new PeerLinkError({
        reason: "incompatible",
        message: `${result.label} answered as a different environment.`,
        answeredAs: result.environmentId,
      });
    }
    const { urls, credential } = result;
    let lastFailure: ConnectionAttemptError | ConnectionPersistenceError | undefined;
    for (const url of urls) {
      const host = tailscaleHttpsOrigin(url);
      if (host === null) continue;
      const paired = yield* onboarding
        .registerPairing({
          host,
          pairingCode: credential,
          expectedEnvironmentId: peer,
          tailscaleMesh: true,
          ...(!allowPreviouslyRemoved ? { automaticImport: true as const } : {}),
        })
        .pipe(Effect.result);
      if (Result.isSuccess(paired)) {
        if ((yield* SubscriptionRef.get(registry.entries)).has(peer)) return "imported";
        if (!allowPreviouslyRemoved && (yield* storage.listRemoved).includes(peer))
          return "previously_removed";
        return yield* new PeerLinkError({
          reason: "storage",
          message: `T30 paired with ${result.label}, but could not save it as an environment on this machine.`,
        });
      }
      // Once a code has been redeemed, retrying it can hide the real error behind "already used".
      if (
        paired.failure._tag === "ConnectionPersistenceError" ||
        (paired.failure._tag === "ConnectionBlockedError" &&
          paired.failure.reason !== "configuration")
      )
        return yield* paired.failure;
      lastFailure = paired.failure;
    }
    if (lastFailure !== undefined) return yield* lastFailure;
    return yield* new PeerLinkError({
      reason: "unreachable",
      message: `${result.label} has no Tailscale HTTPS address that this machine can use.`,
    });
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
      return Effect.forEach(
        pairs,
        ([source, peer]) =>
          importTailscaleMeshPeer(source, peer).pipe(Effect.orElseSucceed(() => null)),
        { discard: true },
      ).pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.asVoid);
    })
    .pipe(Atom.withLabel("client-runtime:tailscale-mesh:import"));
}
