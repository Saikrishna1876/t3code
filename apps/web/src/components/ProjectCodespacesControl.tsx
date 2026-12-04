import { useAtomValue } from "@effect/atom-react";
import { useState } from "react";
import { T, useGT, useMessages } from "gt-react";
import { PlusIcon } from "lucide-react";
import type {
  EnvironmentId,
  CodespacesManagedEnvironment,
  ProjectId,
  CodespacesRunInput,
  CodespacesProject,
  CodespacesOptions,
} from "@t3tools/contracts";
import {
  codespacesSetupPrompt,
  codespaceStateLabel,
  codespacesOperationPresentation,
  projectCodespaceNames,
  projectCodespaceHosts,
  projectCodespaceLabel,
} from "@t3tools/client-runtime/codespaces-presentation";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { codespacesEnvironment } from "~/state/codespaces";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { useEnvironment, useEnvironments } from "~/state/environments";
import { connectPairing } from "~/connection/onboarding";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useComposerDraftStore } from "~/composerDraftStore";
import { randomUUID } from "~/lib/utils";
import { Button } from "./ui/button";
import { MenuGroup, MenuGroupLabel, MenuItem } from "./ui/menu";

function useProjectCodespaces(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  name: string | null,
  onSelect?: (name: string) => void,
) {
  const gt = useGT();
  const messages = useMessages();
  const environment = useEnvironment(environmentId);
  const { environments } = useEnvironments();
  const supported = environment?.serverConfig?.environment.capabilities.codespaces === true;
  const canManage = useAtomValue(codespacesEnvironment.run.permissionAtom(environmentId));
  const project = useEnvironmentQuery(
    supported ? codespacesEnvironment.project({ environmentId, input: { projectId, name } }) : null,
  );
  const inventory = useEnvironmentQuery(
    supported ? codespacesEnvironment.list({ environmentId, input: {} }) : null,
  );
  const state = useEnvironmentQuery(
    supported ? codespacesEnvironment.state({ environmentId, input: undefined }) : null,
  );
  const run = useAtomCommand(codespacesEnvironment.run, { reportFailure: false });
  const bind = useAtomCommand(codespacesEnvironment.bind, { reportFailure: false });
  const loadOptions = useAtomCommand(codespacesEnvironment.options, { reportFailure: false });
  const pair = useAtomCommand(codespacesEnvironment.pair, { reportFailure: false });
  const register = useAtomCommand(connectPairing, { reportFailure: false });
  const canPair = useAtomValue(codespacesEnvironment.pair.permissionAtom(environmentId));
  const [authorization, setAuthorization] = useState<{ name: string; url: string } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const operation = state.data?.operations.findLast(
    (entry) =>
      entry.projectId === projectId || (project.data?.name && entry.name === project.data.name),
  );
  const feedback = operation ? codespacesOperationPresentation(operation, messages) : null;
  const busy = pending || operation?.status === "running";
  const available = projectCodespaceNames(state.data, projectId, project.data?.reclaimableNames);
  const spaces =
    inventory.data?.codespaces.filter(
      (entry) => available.has(entry.name) || entry.name === name,
    ) ?? [];
  const hosts = projectCodespaceHosts(state.data, projectId, inventory.data?.account);
  const connectedHosts = new Set(
    environments
      .filter(({ connection }) => connection.phase === "connected")
      .map((entry) => entry.environmentId),
  );
  const hostState = (host: CodespacesManagedEnvironment) =>
    inventory.data?.codespaces.find((entry) => entry.name === host.name)?.state;
  const isHostConnected = (host: CodespacesManagedEnvironment) =>
    host.environmentId !== null && connectedHosts.has(host.environmentId);
  const pairHost = async (name: string) => {
    setPending(true);
    setError(null);
    setAuthorization(null);
    try {
      const result = await pair({ environmentId, input: { name, remote: true } });
      if (result._tag === "Failure") {
        const cause = squashAtomCommandFailure(result);
        setError(cause instanceof Error ? cause.message : gt("Could not pair this Codespace."));
      } else if (result.value.status === "tailscale-authorization") {
        setAuthorization({ name, url: result.value.authorizationUrl });
      } else {
        const registered = await register({
          host: result.value.httpBaseUrl,
          pairingCode: result.value.pairingCode,
          expectedEnvironmentId: result.value.environmentId,
        });
        if (registered._tag === "Failure")
          setError(
            gt(
              "Could not reach this Codespace. Connect this device to Tailscale, then try pairing again.",
            ),
          );
      }
    } finally {
      setPending(false);
    }
  };
  const execute = async (
    input: CodespacesRunInput | { name: string | null; dismissSetupWarning?: boolean },
  ) => {
    setPending(true);
    setError(null);
    const result =
      "action" in input
        ? await run({ environmentId, input })
        : await bind({
            environmentId,
            input: { projectId, ...input },
          });
    if (result._tag === "Failure") {
      const cause = squashAtomCommandFailure(result);
      setError(cause instanceof Error ? cause.message : gt("Codespace request failed."));
    }
    setPending(false);
    project.refresh();
    if ("action" in input) inventory.refresh();
    return result._tag === "Success";
  };
  const loadMachines = async (dedicated: boolean) => {
    setPending(true);
    setError(null);
    const result = await loadOptions({
      environmentId,
      input: dedicated && project.data ? { repository: project.data.repository } : {},
    });
    setPending(false);
    if (result._tag === "Success") return result.value.machines;
    const cause = squashAtomCommandFailure(result);
    setError(cause instanceof Error ? cause.message : gt("Could not load Codespace machines."));
    return null;
  };
  const select = (name: string, stopped: boolean, reconnect = false) => {
    onSelect?.(name);
    void execute(
      !stopped &&
        !reconnect &&
        state.data?.environments.some((entry) => entry.name === name && entry.connected)
        ? { name }
        : { action: stopped ? "start" : "connect", name, projectId, clientRequestId: randomUUID() },
    );
  };
  const dismissWarning = async (dismissSetupWarning: boolean) => {
    setPending(true);
    const result = await bind({
      environmentId,
      input: { projectId, name: project.data?.name ?? null, dismissSetupWarning },
    });
    if (result._tag === "Failure") setError(gt("Could not save setup notification preference."));
    setPending(false);
    project.refresh();
  };
  return {
    project,
    hosts,
    hostState,
    isHostConnected,
    pairHost,
    canPair,
    authorization,
    spaces,
    supported,
    canManage,
    busy,
    select,
    execute,
    loadMachines,
    dismissWarning,
    feedback,
    error: error ?? project.error ?? inventory.error ?? state.error,
  };
}

export function CodespacesMenuItems({
  environmentId,
  projectId,
  codespaceName = null,
  onCodespaceChange,
  locked = false,
  allowCreate = false,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  codespaceName?: string | null | undefined;
  onCodespaceChange?: ((name: string | null) => void) | undefined;
  locked?: boolean;
  allowCreate?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const model = useProjectCodespaces(environmentId, projectId, codespaceName, onCodespaceChange);
  const [machines, setMachines] = useState<CodespacesOptions["machines"] | null>(null);
  const [machine, setMachine] = useState<CodespacesOptions["machines"][number] | null>(null);
  if (!model.supported) return null;
  const repo = model.project.data;
  const dedicated = Boolean(repo?.repository);
  const canCreate = !locked && !model.busy && model.canManage && repo?.eligible;
  const setupHosts = allowCreate ? model.hosts.filter((host) => !model.isHostConnected(host)) : [];
  return (
    <MenuGroup>
      {setupHosts.map((host) => {
        const stopped = model.hostState(host) === "Shutdown";
        return (
          <MenuItem
            key={host.name}
            closeOnClick={false}
            disabled={
              locked ||
              model.busy ||
              !model.canManage ||
              (!stopped && host.environmentId !== null && !model.canPair)
            }
            onClick={() =>
              void (stopped || !host.environmentId
                ? model.execute({
                    action: stopped ? "start" : "connect",
                    clientRequestId: randomUUID(),
                    projectId,
                    name: host.name,
                  })
                : model.pairHost(host.name))
            }
          >
            <span className="flex-1">{projectCodespaceLabel(host, model.hosts, messages)}</span>
            <span className="text-xs text-muted-foreground">
              {stopped
                ? gt("Start Codespace")
                : !host.environmentId
                  ? gt("Retry setup")
                  : gt("Pair with Tailscale")}
            </span>
          </MenuItem>
        );
      })}
      {model.authorization ? (
        <MenuItem
          closeOnClick={false}
          render={<a href={model.authorization.url} target="_blank" rel="noreferrer noopener" />}
        >
          <T>Authorize in Tailscale, then pair again</T>
        </MenuItem>
      ) : null}
      <MenuGroupLabel>
        <T>Cloud computers</T>
      </MenuGroupLabel>
      {model.spaces.map((space) => (
        <MenuItem
          key={space.name}
          closeOnClick={false}
          disabled={locked || model.busy || !model.canManage}
          onClick={() => model.select(space.name, space.state === "Shutdown")}
        >
          <span className="min-w-0 truncate">
            {model.project.data?.name === space.name
              ? gt("{name} (selected)", { name: space.displayName || space.name })
              : space.displayName || space.name}
          </span>
          <span className="text-xs text-muted-foreground">
            {space.state === "Shutdown"
              ? gt("Start", { $context: "verb, starts a stopped cloud computer" })
              : codespaceStateLabel(space.state, messages)}
          </span>
        </MenuItem>
      ))}
      {!allowCreate ? null : machines === null ? (
        <MenuItem
          closeOnClick={false}
          disabled={!canCreate}
          onClick={() => void model.loadMachines(dedicated).then(setMachines)}
        >
          <PlusIcon className="size-3" />
          {dedicated ? gt("Add GitHub Codespace") : gt("New Codespace")}
        </MenuItem>
      ) : (
        <>
          {machine ? (
            <>
              <p className="max-w-64 px-2 py-1 text-xs text-muted-foreground">
                {dedicated
                  ? gt(
                      "Starts from GitHub’s default branch. GitHub compute and storage charges may apply.",
                    )
                  : gt("GitHub compute and storage charges may apply.")}
              </p>
              <MenuItem
                closeOnClick={false}
                disabled={!canCreate}
                onClick={async () => {
                  const accepted = await model.execute({
                    action: "create",
                    clientRequestId: randomUUID(),
                    projectId,
                    ...(dedicated ? { projectHost: true } : {}),
                    machine: machine.name,
                    idleTimeoutMinutes: 30,
                    retentionDays: dedicated ? 7 : 1,
                  });
                  if (accepted) {
                    setMachine(null);
                    setMachines(null);
                  }
                }}
              >
                <T>Create Codespace</T> · {machine.displayName}
              </MenuItem>
            </>
          ) : (
            <>
              <MenuGroupLabel>
                <T>Choose a machine</T>
              </MenuGroupLabel>
              {machines.map((entry) => (
                <MenuItem
                  key={entry.name}
                  closeOnClick={false}
                  disabled={!canCreate}
                  onClick={() => setMachine(entry)}
                >
                  {entry.displayName}
                </MenuItem>
              ))}
              {machines.length === 0 ? (
                <p className="px-2 py-1 text-xs text-muted-foreground">
                  <T>No machines available</T>
                </p>
              ) : null}
            </>
          )}
          <MenuItem
            closeOnClick={false}
            onClick={() => {
              if (machine) setMachine(null);
              else setMachines(null);
            }}
          >
            <T>Cancel</T>
          </MenuItem>
        </>
      )}
      {model.error || model.feedback?.tone === "error" ? (
        <p role="alert" className="px-2 py-1 text-xs text-destructive">
          {model.error ?? model.feedback?.description}
        </p>
      ) : model.busy ? (
        <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
          {model.feedback?.label ?? gt("Connecting project…")}
        </p>
      ) : null}
      {model.feedback?.logHelpUrl ? (
        <MenuItem
          render={<a href={model.feedback.logHelpUrl} target="_blank" rel="noreferrer noopener" />}
        >
          <T>How to view creation logs</T>
        </MenuItem>
      ) : null}
    </MenuGroup>
  );
}

export function ProjectCodespacesControl({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const [name, setName] = useState<string | null>(null);
  const model = useProjectCodespaces(environmentId, projectId, name, setName);
  const info = model.project.data;
  const [machines, setMachines] = useState<CodespacesOptions["machines"] | null>(null);
  const [machine, setMachine] = useState<string>("");
  const [confirming, setConfirming] = useState(false);
  if (!model.supported) return null;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        <T>
          A GitHub Codespace runs this project and keeps its threads online while your Mac is off.
          Pair it over Tailscale, then sign in to providers on that environment.
        </T>
      </p>
      {model.error ? (
        <p role="alert" className="text-sm text-destructive">
          {model.error}
        </p>
      ) : null}
      {!info?.eligible && info?.reason ? (
        <p className="text-sm text-muted-foreground">{info.reason}</p>
      ) : null}
      {info?.workspacePath ? (
        <p className="break-all text-xs text-muted-foreground">{info.workspacePath}</p>
      ) : null}
      {info?.setupWarning && !info.setupWarningDismissed ? (
        <div className="space-y-2" role="status">
          <p className="text-sm text-muted-foreground">{info.setupWarning}</p>
          <Button
            size="sm"
            variant="outline"
            disabled={model.busy || !model.canManage}
            onClick={() => void model.dismissWarning(true)}
          >
            <T>Don't warn again for this project</T>
          </Button>
        </div>
      ) : info?.setupWarningDismissed ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={model.busy || !model.canManage}
          onClick={() => void model.dismissWarning(false)}
        >
          <T>Show setup warnings</T>
        </Button>
      ) : null}
      {model.hosts.map((host) => {
        const stopped = model.hostState(host) === "Shutdown";
        const connected = model.isHostConnected(host);
        return (
          <div key={host.name} className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">
                {projectCodespaceLabel(host, model.hosts, messages)}
              </p>
              <p className="text-xs text-muted-foreground">
                {host.hostRepository} · {codespaceStateLabel(model.hostState(host), messages)}
              </p>
            </div>
            <Button
              size="sm"
              variant="outline"
              disabled={
                model.busy ||
                !model.canManage ||
                connected ||
                (!stopped && host.environmentId !== null && !model.canPair)
              }
              onClick={() =>
                void (stopped || !host.environmentId
                  ? model.execute({
                      action: stopped ? "start" : "connect",
                      clientRequestId: randomUUID(),
                      projectId,
                      name: host.name,
                    })
                  : model.pairHost(host.name))
              }
            >
              {connected
                ? gt("Paired to this device")
                : stopped
                  ? gt("Start Codespace")
                  : !host.environmentId
                    ? gt("Retry setup")
                    : gt("Pair with Tailscale")}
            </Button>
          </div>
        );
      })}
      {model.authorization ? (
        <Button
          size="sm"
          variant="outline"
          render={<a href={model.authorization.url} target="_blank" rel="noreferrer noopener" />}
        >
          <T>Authorize in Tailscale, then pair again</T>
        </Button>
      ) : null}
      {info?.repository ? (
        machines === null ? (
          <Button
            size="sm"
            variant="outline"
            disabled={model.busy || !model.canManage}
            onClick={() =>
              void model.loadMachines(true).then((options) => {
                setMachines(options);
                setMachine(options?.[0]?.name ?? "");
              })
            }
          >
            <T>Add GitHub Codespace</T>
          </Button>
        ) : (
          <div className="space-y-2">
            <select
              aria-label={gt("Codespace machine")}
              value={machine}
              onChange={(event) => {
                setMachine(event.target.value);
                setConfirming(false);
              }}
            >
              {machines.map((row) => (
                <option key={row.name} value={row.name}>
                  {row.displayName}
                </option>
              ))}
            </select>
            {machines.length === 0 ? (
              <p>
                <T>No machines available</T>
              </p>
            ) : null}
            {confirming ? (
              <p className="text-sm text-muted-foreground">
                <T>GitHub compute and storage charges may apply.</T>
              </p>
            ) : null}
            <Button
              size="sm"
              disabled={!machine || model.busy}
              onClick={async () => {
                if (!confirming) {
                  setConfirming(true);
                  return;
                }
                if (
                  await model.execute({
                    action: "create",
                    projectHost: true,
                    projectId,
                    clientRequestId: randomUUID(),
                    machine,
                    idleTimeoutMinutes: 30,
                    retentionDays: 7,
                  })
                ) {
                  setMachines(null);
                  setConfirming(false);
                }
              }}
            >
              <T>Create Codespace</T>
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setMachines(null);
                setConfirming(false);
              }}
            >
              <T>Cancel</T>
            </Button>
          </div>
        )
      ) : null}
      {model.spaces.map((space) => (
        <div key={space.name} className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            <p className="break-words text-sm font-medium">
              {info?.name === space.name
                ? gt("{name} (selected)", { name: space.displayName || space.name })
                : space.displayName || space.name}
            </p>
            <p className="text-xs text-muted-foreground">
              {codespaceStateLabel(space.state, messages)}
            </p>
          </div>
          <Button
            size="sm"
            variant="outline"
            disabled={model.busy || !model.canManage || (!info?.eligible && !info?.name)}
            onClick={() => model.select(space.name, space.state === "Shutdown", true)}
          >
            {space.state === "Shutdown"
              ? gt("Start", { $context: "verb, starts a stopped cloud computer" })
              : info?.name === space.name && info.connected
                ? gt("Reconnect")
                : gt("Prepare project")}
          </Button>
        </div>
      ))}
      {!model.spaces.length && !model.hosts.length ? (
        <p className="text-sm text-muted-foreground">
          <T>No computers added yet.</T>
        </p>
      ) : null}
      {model.feedback ? (
        <div
          role={model.feedback.tone === "error" ? "alert" : "status"}
          className="space-y-1 text-sm"
        >
          <p>{model.feedback.label}</p>
          <p className="text-muted-foreground">{model.feedback.description}</p>
          <CodespacesLogHelp url={model.feedback.logHelpUrl} />
        </div>
      ) : null}
      <ProjectCloudSetupButton environmentId={environmentId} projectId={projectId} />
      <p className="text-xs text-muted-foreground">
        <T>
          The first connection copies your current committed branch. Commit local changes before
          adding a project. Codex and Claude Code can run here; other providers require local work.
        </T>
      </p>
    </div>
  );
}

export function CodespacesLogHelp({ url }: { url: string | null }) {
  return url ? (
    <Button
      size="sm"
      variant="outline"
      render={<a href={url} target="_blank" rel="noreferrer noopener" />}
    >
      <T>How to view creation logs</T>
    </Button>
  ) : null;
}

function ProjectCloudSetupButton({
  environmentId,
  projectId,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
}) {
  const gt = useGT();
  const openThread = useNewThreadHandler();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          setError(null);
          const draft = await openThread(scopeProjectRef(environmentId, projectId)).catch(
            () => null,
          );
          if (draft) {
            const store = useComposerDraftStore.getState();
            store.setPrompt(
              draft.draftId,
              codespacesSetupPrompt(store.getComposerDraft(draft.draftId)?.prompt ?? ""),
            );
          } else
            setError(
              gt("Could not open a setup draft. Open a new thread for this project and retry."),
            );
          setPending(false);
        }}
      >
        <T>Prepare cloud setup</T>
      </Button>
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function CodespacesSetupWarning({
  environmentId,
  project,
}: {
  environmentId: EnvironmentId;
  project: CodespacesProject;
}) {
  const bind = useAtomCommand(codespacesEnvironment.bind);
  const canManage = useAtomValue(codespacesEnvironment.bind.permissionAtom(environmentId));
  const [pending, setPending] = useState(false);
  if (!project.setupWarning || project.setupWarningDismissed) return null;
  return (
    <div className="space-y-2">
      <p className="text-sm text-muted-foreground">{project.setupWarning}</p>
      <Button
        size="xs"
        variant="outline"
        disabled={pending || !canManage}
        onClick={async () => {
          setPending(true);
          await bind({
            environmentId,
            input: { projectId: project.projectId, name: project.name, dismissSetupWarning: true },
          });
          setPending(false);
        }}
      >
        <T>Don't warn again for this project</T>
      </Button>
    </div>
  );
}
