import { connectionRoutes, routeHttpBaseUrl } from "@t3tools/client-runtime/connection";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { linkBatchFailureLabel, linkWithMintedCode } from "@t3tools/client-runtime/link-batch";
import {
  createRuntimeCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  hasFullTailscaleLink,
  importTailscaleMeshPeer,
  missingTailscaleMeshLinks,
} from "@t3tools/client-runtime/state/tailscale-mesh";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type TailnetEnvironment,
} from "@t3tools/contracts";
import { tailnetDnsSuffix, tailscaleHttpsOrigin } from "@t3tools/shared/hostClassification";
import { useAtomValue } from "@effect/atom-react";
import * as Result from "effect/Result";
import { useGT, useMessages, T } from "gt-react";
import { useRef, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { type EnvironmentPresentation, usePrimaryEnvironmentId } from "~/state/environments";
import type { AddEnvironmentPrefill } from "~/state/linkedThreadView";
import { mintPairingCodeOn } from "~/state/peerPairingCode";
import { peerLinkEnvironment, peerLinkListsAtom } from "~/state/peerLinks";
import { serverEnvironment } from "~/state/server";
import { useEnvironmentsWithScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

const importPeer = createRuntimeCommand(connectionAtomRuntime, {
  label: "web:tailscale-mesh:import-trusted-peer",
  execute: (input: { readonly source: EnvironmentId; readonly peer: EnvironmentId }) =>
    importTailscaleMeshPeer(input.source, input.peer),
});

export function TailscaleMeshSettings({
  environments,
  onPair,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
  readonly onPair: (input: AddEnvironmentPrefill) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { id, title } = useSearchableSetting()("tailscale-mesh");
  const primary = usePrimaryEnvironmentId();
  const supported = environments.filter(
    (env) => env.serverConfig?.environment.capabilities.tailscaleMesh === true,
  );
  const connected = supported.filter(
    (env) => env.entry.enabled && env.connection.phase === "connected",
  );
  const readable = useEnvironmentsWithScope(connected, AuthAccessReadScope);
  const writable = useEnvironmentsWithScope(connected, AuthAccessWriteScope);
  const canConfigure = useEnvironmentsWithScope(connected, AuthSettingsWriteScope);
  const hosts = connected.filter(
    (env) => readable.has(env.environmentId) && writable.has(env.environmentId),
  );
  const scanHost = hosts.find((env) => env.environmentId === primary) ?? hosts[0];
  const linkResults = useAtomValue(
    peerLinkListsAtom(environmentIdsKey(hosts.map((env) => env.environmentId))),
  );
  const linksBySource = new Map(
    hosts.flatMap((env, index) => {
      const links = linkResults[index];
      return links?._tag === "Success" ? [[env.environmentId, links.value.links] as const] : [];
    }),
  );
  const [discovered, setDiscovered] = useState<ReadonlyArray<TailnetEnvironment>>([]);
  const [excluded, setExcluded] = useState<ReadonlySet<EnvironmentId>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [report, setReport] = useState<ReadonlyArray<string>>([]);
  const quiet = { reportFailure: false, reportDefect: false } as const;
  const discover = useAtomCommand(peerLinkEnvironment.discoverTailnet, quiet);
  const importTrusted = useAtomCommand(importPeer, quiet);
  const link = useAtomCommand(peerLinkEnvironment.linkInBatch, quiet);
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, quiet);
  const catalog = new Map(environments.map((env) => [env.environmentId, env]));
  const machines = new Map(discovered.map((env) => [env.environmentId, env]));
  const via = new Map<EnvironmentId, EnvironmentId>();
  for (const [source, links] of linksBySource) {
    for (const peer of links) {
      if (!hasFullTailscaleLink(peer)) continue;
      const httpBaseUrl = peer.urls[0];
      if (httpBaseUrl === undefined) continue;
      via.set(peer.environmentId, source);
      if (!machines.has(peer.environmentId))
        machines.set(peer.environmentId, { ...peer, httpBaseUrl });
    }
  }
  for (const env of supported) {
    const addresses = [
      ...connectionRoutes(env.entry).map((route) => routeHttpBaseUrl(route)),
      ...(env.serverConfig?.directEndpoints?.map((endpoint) => endpoint.httpBaseUrl) ?? []),
    ];
    const httpBaseUrl = addresses.find(
      (address) => address !== null && tailscaleHttpsOrigin(address),
    );
    if (httpBaseUrl)
      machines.set(env.environmentId, {
        environmentId: env.environmentId,
        label: env.label,
        httpBaseUrl,
      });
  }
  const anchor =
    (scanHost ? machines.get(scanHost.environmentId) : undefined) ??
    discovered[0] ??
    machines.values().next().value;
  const tailnet = anchor === undefined ? null : tailnetDnsSuffix(anchor.httpBaseUrl);
  const rows =
    tailnet === null
      ? []
      : [...machines.values()].filter(
          (machine) => tailnetDnsSuffix(machine.httpBaseUrl) === tailnet,
        );
  const ready = (environmentId: EnvironmentId) =>
    linksBySource.has(environmentId) && canConfigure.has(environmentId);
  const selected = rows.filter(
    (machine) => ready(machine.environmentId) && !excluded.has(machine.environmentId),
  );
  const missing = missingTailscaleMeshLinks(selected, linksBySource);
  const expected = selected.length * (selected.length - 1);
  const canStopImporting = selected.some(
    ({ environmentId }) =>
      (catalog.get(environmentId)?.serverConfig?.settings.tailscaleMeshPeers.length ?? 0) > 0,
  );

  const run = async (action: () => Promise<ReadonlyArray<string>>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setReport([]);
    try {
      setReport([...new Set(await action())]);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const scan = async () => {
    if (!scanHost) return [];
    const found = await discover({ environmentId: scanHost.environmentId, input: {} });
    if (found._tag === "Success") setDiscovered(found.value.environments);
    const foundTailnet =
      found._tag === "Success" && found.value.environments[0]
        ? tailnetDnsSuffix(found.value.environments[0].httpBaseUrl)
        : tailnet;
    const errors: string[] = [];
    if (foundTailnet !== null) {
      for (const source of hosts) {
        const sourceMachine = machines.get(source.environmentId);
        if (
          !canConfigure.has(source.environmentId) ||
          (sourceMachine === undefined && source.environmentId !== scanHost.environmentId) ||
          (sourceMachine !== undefined &&
            tailnetDnsSuffix(sourceMachine.httpBaseUrl) !== foundTailnet)
        )
          continue;
        const linkedPeers = (linksBySource.get(source.environmentId) ?? [])
          .filter(hasFullTailscaleLink)
          .filter((peer) => peer.urls.some((url) => tailnetDnsSuffix(url) === foundTailnet))
          .map((peer) => peer.environmentId);
        const current =
          catalog.get(source.environmentId)?.serverConfig?.settings.tailscaleMeshPeers ?? [];
        const next = [...new Set([...current, ...linkedPeers])];
        if (next.length === current.length) continue;
        const saved = await saveSettings({
          environmentId: source.environmentId,
          input: { patch: { tailscaleMeshPeers: next } },
        });
        if (saved._tag === "Failure")
          errors.push(gt`Could not enable automatic imports on ${{ machine: source.label }}.`);
      }
    }
    for (const machine of rows) {
      const peer = machine.environmentId;
      const source = via.get(peer);
      if (source && !catalog.has(peer) && tailnetDnsSuffix(machine.httpBaseUrl) === foundTailnet)
        await importTrusted({ source, peer });
    }
    if (found._tag === "Failure") {
      return [
        thrownErrorMessage(squashAtomCommandFailure(found), m) ??
          gt`Could not find Tailscale machines.`,
        ...errors,
      ];
    }
    return [
      ...(found.value.environments.length === 0
        ? [gt`No t30 servers answered over Tailscale HTTPS.`]
        : []),
      ...(!found.value.environments.some(
        (machine) => machine.environmentId === scanHost.environmentId,
      )
        ? [
            gt`Enable Tailscale HTTPS in Sharing & access on ${{ machine: scanHost.label }} so other machines can find it.`,
          ]
        : []),
      ...errors,
    ];
  };

  const build = async () => {
    const errors: string[] = [];
    const configured = new Set<EnvironmentId>();
    for (const machine of selected) {
      const environmentId = machine.environmentId;
      const alreadyEnabled =
        catalog.get(environmentId)?.serverConfig?.settings.linkedEnvironmentsEnabled === true;
      if (
        alreadyEnabled ||
        (
          await saveSettings({
            environmentId,
            input: { patch: { linkedEnvironmentsEnabled: true } },
          })
        )._tag === "Success"
      ) {
        configured.add(environmentId);
      } else {
        errors.push(gt`Could not enable links on ${{ machine: machine.label }}.`);
      }
    }
    const imported = new Map(
      selected.map(({ environmentId }) => [
        environmentId,
        new Set(catalog.get(environmentId)?.serverConfig?.settings.tailscaleMeshPeers ?? []),
      ]),
    );
    const requested = new Set(
      missing.map(
        ({ source, destination }) => `${source.environmentId}\n${destination.environmentId}`,
      ),
    );
    let linked = 0;
    for (const source of selected) {
      for (const destination of selected) {
        if (
          !configured.has(source.environmentId) ||
          !configured.has(destination.environmentId) ||
          source.environmentId === destination.environmentId
        )
          continue;
        if (requested.has(`${source.environmentId}\n${destination.environmentId}`)) {
          const outcome = await linkWithMintedCode({
            machine: { ...destination, urls: [destination.httpBaseUrl] },
            access: "full-access",
            mint: mintPairingCodeOn,
            link: async (input) => {
              const result = await link({ environmentId: source.environmentId, input });
              return result._tag === "Success"
                ? Result.succeed(result.value)
                : Result.fail(squashAtomCommandFailure(result));
            },
          });
          if (outcome.kind === "failed") {
            errors.push(
              `${source.label} → ${destination.label} · ${linkBatchFailureLabel(outcome.failure, m)}`,
            );
            continue;
          }
        }
        linked++;
        imported.get(source.environmentId)?.add(destination.environmentId);
      }
    }
    for (const machine of selected) {
      const environmentId = machine.environmentId;
      if (!configured.has(environmentId)) continue;
      const saved = await saveSettings({
        environmentId,
        input: { patch: { tailscaleMeshPeers: [...(imported.get(environmentId) ?? [])] } },
      });
      if (saved._tag === "Failure")
        errors.push(gt`Could not enable automatic imports on ${{ machine: machine.label }}.`);
      appAtomRegistry.refresh(peerLinkEnvironment.list({ environmentId, input: {} }));
      appAtomRegistry.refresh(peerLinkEnvironment.names({ environmentId, input: {} }));
    }
    return [gt`${{ linked }} of ${{ expected }} full-access links configured.`, ...errors];
  };

  const stopImporting = async () => {
    const failures: string[] = [];
    for (const machine of selected) {
      const saved = await saveSettings({
        environmentId: machine.environmentId,
        input: { patch: { tailscaleMeshPeers: [] } },
      });
      if (saved._tag === "Failure")
        failures.push(gt`Could not stop automatic imports on ${{ machine: machine.label }}.`);
    }
    return failures.length > 0
      ? failures
      : [gt`Automatic imports stopped for the selected machines.`];
  };

  if (supported.length === 0) return null;
  return (
    <SettingsSection
      id={id}
      title={title}
      description={
        <T>
          Find t30 machines on Tailscale HTTPS. Full-access links let agents on each selected
          machine work on every other selected machine.
        </T>
      }
    >
      <div className="space-y-3 px-3 py-3 sm:px-4">
        <Button
          size="sm"
          variant="outline"
          disabled={busy || !scanHost}
          onClick={() => void run(scan)}
        >
          <T>Find and import machines</T>
        </Button>
        {rows.length > 0 ? (
          <ul className="divide-y divide-border/60">
            {rows.map((row) => {
              const environment = catalog.get(row.environmentId);
              const paired = environment !== undefined;
              const selectable = ready(row.environmentId);
              return (
                <li
                  key={row.environmentId}
                  className="flex items-center justify-between gap-3 py-2 text-sm"
                >
                  <label className="flex min-w-0 items-center gap-2">
                    <Checkbox
                      disabled={busy || !selectable}
                      checked={selectable && !excluded.has(row.environmentId)}
                      onCheckedChange={(checked) =>
                        setExcluded((previous) => {
                          const next = new Set(previous);
                          if (checked) next.delete(row.environmentId);
                          else next.add(row.environmentId);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0">
                      <span className="block truncate">{row.label}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {row.httpBaseUrl}
                      </span>
                    </span>
                  </label>
                  {paired ? (
                    <Badge size="sm" variant={selectable ? "success" : "outline"}>
                      {selectable
                        ? gt`Ready to link`
                        : environment.connection.phase === "connected"
                          ? gt`Checking access`
                          : gt`Offline`}
                    </Badge>
                  ) : (
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        onPair({
                          environmentId: row.environmentId,
                          label: row.label,
                          host: row.httpBaseUrl,
                          tailscaleMesh: true,
                        })
                      }
                    >
                      <T>Pair machine</T>
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy || selected.length < 2} onClick={() => void run(build)}>
            <T>Create full-access mesh</T>
          </Button>
          {canStopImporting ? (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void run(stopImporting)}
            >
              <T>Stop automatic imports</T>
            </Button>
          ) : null}
          {selected.length > 1 ? (
            <span className="text-xs text-muted-foreground">{gt`${{ linked: expected - missing.length }} of ${{ expected }} full-access links configured.`}</span>
          ) : null}
        </div>
        <div role="status" className="space-y-1 text-xs text-muted-foreground">
          {busy ? (
            <T>Working on the selected machines…</T>
          ) : (
            report.map((line) => <p key={line}>{line}</p>)
          )}
        </div>
      </div>
    </SettingsSection>
  );
}
