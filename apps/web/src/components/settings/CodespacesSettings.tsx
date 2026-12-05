import { useAtomValue } from "@effect/atom-react";
import { useId, useState } from "react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  InfoIcon,
  LogInIcon,
  PlusIcon,
  RefreshCwIcon,
  Repeat2Icon,
  SquareIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import type {
  Codespace,
  CodespacesConfiguration,
  CodespacesOptions,
  CodespacesRunInput,
  EnvironmentId,
  ProjectId,
} from "@t3tools/contracts";
import {
  codespaceStateLabel,
  codespacesOperationPresentation,
} from "@t3tools/client-runtime/codespaces-presentation";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentPresentation } from "~/state/environments";
import { useProjects } from "~/state/entities";
import { codespacesEnvironment } from "~/state/codespaces";
import { useEnvironmentQuery } from "~/state/query";
import { useAtomCommand } from "~/state/use-atom-command";
import { ensureLocalApi } from "~/localApi";
import { randomUUID } from "~/lib/utils";
import { SettingsSection } from "./settingsLayout";
import { CodespacesLogHelp, ProjectCodespacesControl } from "../ProjectCodespacesControl";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from "../ui/select";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogPanel,
  DialogFooter,
} from "../ui/dialog";

export function CodespacesSettings({
  environments,
}: {
  environments: readonly EnvironmentPresentation[];
}) {
  const supported = environments.filter(
    (environment) => environment.serverConfig?.environment.capabilities.codespaces,
  );
  if (!supported.length) return null;
  return (
    <div className="space-y-4">
      {supported.map((environment, index) => (
        <CodespacesComputerSettings
          key={environment.environmentId}
          environmentId={environment.environmentId}
          // oxlint-disable-next-line t3code/no-untranslated-copy -- product name plus the environment's own label
          title={supported.length === 1 ? "Codespaces" : `Codespaces · ${environment.label}`}
          id={index === 0 ? "connections-codespaces" : undefined}
        />
      ))}
    </div>
  );
}

function CodespacesComputerSettings({
  environmentId,
  title,
  id,
}: {
  environmentId: EnvironmentId;
  title: string;
  id: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const inventory = useEnvironmentQuery(codespacesEnvironment.list({ environmentId, input: {} }));
  const state = useEnvironmentQuery(
    codespacesEnvironment.state({ environmentId, input: undefined }),
  );
  const canManage = useAtomValue(codespacesEnvironment.run.permissionAtom(environmentId));
  const run = useAtomCommand(codespacesEnvironment.run, { reportFailure: false });
  const authorize = useAtomCommand(codespacesEnvironment.authorize, { reportFailure: false });
  const loadOptions = useAtomCommand(codespacesEnvironment.options, { reportFailure: false });
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [options, setOptions] = useState<CodespacesOptions | null>(null);
  const [machine, setMachine] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [projectId, setProjectId] = useState<ProjectId | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<CodespacesRunInput | null>(null);
  const [editing, setEditing] = useState<{
    space: Codespace;
    kind: "rename" | "resize";
    value: string;
    options: CodespacesOptions | null;
  } | null>(null);
  const formId = useId();
  const operation = state.data?.operations.at(-1);
  const feedback = operation ? codespacesOperationPresentation(operation, messages) : null;
  const busy = pending || state.data?.operations.some((entry) => entry.status === "running");
  const authorization = state.data?.authorization;
  const authorizing = authorization?.phase === "starting" || authorization?.phase === "waiting";
  const refresh = () => {
    inventory.refresh();
    state.refresh();
  };
  const failure = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
    const cause = squashAtomCommandFailure(result);
    setError(cause instanceof Error ? cause.message : gt("Codespace request failed."));
  };
  const execute = async (input: CodespacesRunInput) => {
    setPending(true);
    setError(null);
    setConfirmation(null);
    setEditing(null);
    const result = await run({ environmentId, input });
    if (result._tag === "Failure") failure(result);
    else if (input.action === "create") setOptions(null);
    setPending(false);
    refresh();
  };
  const setup = async () => {
    setPending(true);
    setError(null);
    const result = await loadOptions({ environmentId, input: {} });
    if (result._tag === "Failure") failure(result);
    else {
      setOptions(result.value);
      setMachine(result.value.machines[0]?.name ?? "");
    }
    setPending(false);
  };
  const editComputer = async (space: Codespace, kind: "rename" | "resize") => {
    if (!canManage || busy) return;
    if (kind === "rename") {
      setEditing({ space, kind, value: space.displayName || space.name, options: null });
      return;
    }
    if (space.state !== "Shutdown") return;
    setPending(true);
    setError(null);
    const result = await loadOptions({ environmentId, input: {} });
    if (result._tag === "Failure") failure(result);
    else setEditing({ space, kind, value: space.machine, options: result.value });
    setPending(false);
  };
  const canSaveEdit =
    editing !== null &&
    Boolean(editing.value.trim()) &&
    editing.value.trim() !==
      (editing.kind === "rename"
        ? editing.space.displayName || editing.space.name
        : editing.space.machine);
  return (
    <SettingsSection
      id={id}
      title={title}
      titleAction={
        <Tooltip>
          <TooltipTrigger
            render={
              <Button size="icon-micro" variant="ghost-muted" aria-label={gt("About Codespaces")} />
            }
          >
            <InfoIcon />
          </TooltipTrigger>
          <TooltipPopup>
            <T>Create a blank Codespace here, then attach a project.</T>
          </TooltipPopup>
        </Tooltip>
      }
      headerAction={
        <div className="flex items-center gap-2">
          <Button
            size="icon-sm"
            variant="ghost-muted"
            aria-label={gt("Refresh status")}
            title={gt("Refresh status")}
            disabled={pending}
            onClick={refresh}
          >
            <RefreshCwIcon />
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-label={
              authorizing ? gt("Cancel GitHub sign-in") : gt("Sign in for Codespaces access")
            }
            title={authorizing ? gt("Cancel GitHub sign-in") : gt("Sign in for Codespaces access")}
            disabled={pending || !canManage}
            onClick={async () => {
              setPending(true);
              setError(null);
              const result = await authorize({
                environmentId,
                input: { cancel: Boolean(authorizing) },
              });
              if (result._tag === "Failure") failure(result);
              setPending(false);
              refresh();
            }}
          >
            {authorizing ? <XIcon /> : <LogInIcon />}
            <span className="hidden sm:inline">
              {authorizing ? gt("Cancel sign-in") : gt("Sign in")}
            </span>
          </Button>
          <Button
            size="sm"
            aria-label={gt("New Codespace")}
            disabled={busy || !canManage}
            onClick={() => void setup()}
          >
            <PlusIcon />
            <T context="button, creates a new cloud computer">New</T>
          </Button>
        </div>
      }
    >
      {error || inventory.error || state.error ? (
        <p role="alert" className="px-4 py-3 text-sm text-destructive">
          {error ?? inventory.error ?? state.error}
        </p>
      ) : null}
      {authorization?.code ? (
        <div className="space-y-2 px-4 py-4">
          <p className="text-sm">
            <T>
              GitHub code:{" "}
              <code className="select-all">
                <Var>{authorization.code}</Var>
              </code>
            </T>
          </p>
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              void ensureLocalApi()
                .shell.openExternal("https://github.com/login/device")
                .catch(() =>
                  setError(
                    gt("Open {url} and enter the code above.", {
                      url: "https://github.com/login/device",
                    }),
                  ),
                )
            }
          >
            <T>Open GitHub</T>
          </Button>
        </div>
      ) : null}
      {authorization?.message ? (
        <p role="status" className="px-4 py-3 text-xs text-muted-foreground">
          {authorization.message}
        </p>
      ) : null}
      {options ? (
        <div className="space-y-3 px-4 py-4">
          <label className="grid gap-1.5 text-sm">
            <T>Computer name</T>
            <Input
              value={displayName}
              onValueChange={setDisplayName}
              placeholder={gt("Optional name")}
            />
          </label>
          <div className="grid gap-1.5 text-sm">
            <label htmlFor={formId + "-machine"}>
              <T context="cloud computer hardware size">Machine</T>
            </label>
            <Select
              value={machine}
              onValueChange={(value) => setMachine(value ?? "")}
              items={options.machines.map((entry) => ({
                value: entry.name,
                label: entry.displayName,
              }))}
            >
              <SelectTrigger id={formId + "-machine"}>
                <SelectValue placeholder={gt("No machines available")} />
              </SelectTrigger>
              <SelectPopup>
                {options.machines.map((entry) => (
                  <SelectItem key={entry.name} value={entry.name}>
                    {entry.displayName}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Stops after 30 idle minutes. Files are retained for one day after stopping. GitHub
              compute and storage charges may apply.
            </T>
          </p>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={busy || !machine || !canManage}
              onClick={() =>
                setConfirmation({
                  action: "create",
                  clientRequestId: randomUUID(),
                  machine,
                  ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
                  idleTimeoutMinutes: 30,
                  retentionDays: 1,
                })
              }
            >
              <T>Create blank computer</T>
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setOptions(null)}>
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : null}
      {inventory.data?.codespaces.map((space) => {
        const managed = state.data?.environments.find((entry) => entry.name === space.name);
        return (
          <div key={space.name} className="px-4 py-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-40 flex-1 space-y-1">
                <p className="break-words text-sm font-medium">{space.displayName || space.name}</p>
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    aria-hidden="true"
                    className={
                      "size-1.5 shrink-0 rounded-full " +
                      (space.state === "Available" ? "bg-success" : "bg-muted-foreground")
                    }
                  />
                  <span className="break-words">
                    {managed?.connected
                      ? gt("{state} · Connected · {machine}", {
                          state: codespaceStateLabel(space.state, messages),
                          machine: space.machine,
                        })
                      : gt("{state} · {machine}", {
                          state: codespaceStateLabel(space.state, messages),
                          machine: space.machine,
                        })}
                  </span>
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !canManage}
                  onClick={() =>
                    void execute({
                      action: space.state === "Shutdown" ? "start" : "connect",
                      name: space.name,
                      clientRequestId: randomUUID(),
                    })
                  }
                >
                  <Repeat2Icon />
                  {space.state === "Shutdown"
                    ? gt("Start", { $context: "verb, starts a stopped cloud computer" })
                    : managed
                      ? gt("Reconnect")
                      : gt("Add computer")}
                </Button>
                {space.state === "Available" && managed ? (
                  <Button
                    size="icon-sm"
                    variant="outline"
                    aria-label={gt("Stop {name}", { name: space.displayName || space.name })}
                    title={gt("Stop computer")}
                    disabled={busy || !canManage}
                    onClick={() => {
                      const input = {
                        action: "stop" as const,
                        name: space.name,
                        clientRequestId: randomUUID(),
                      };
                      if (managed.hostProjectId) setConfirmation({ ...input, force: true });
                      else void execute(input);
                    }}
                  >
                    <SquareIcon />
                  </Button>
                ) : null}
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={gt("Rename {name}", { name: space.displayName || space.name })}
                  disabled={busy || !canManage}
                  onClick={() => void editComputer(space, "rename")}
                >
                  <T context="button, renames a cloud computer">Rename</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={gt("Change machine for {name}", {
                    name: space.displayName || space.name,
                  })}
                  title={
                    space.state === "Shutdown"
                      ? gt("Change machine")
                      : gt("Stop computer before changing its machine")
                  }
                  disabled={busy || !canManage || space.state !== "Shutdown"}
                  onClick={() => void editComputer(space, "resize")}
                >
                  <T context="button, changes the cloud computer hardware size">Machine</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={gt("Rebuild {name}", { name: space.displayName || space.name })}
                  disabled={busy || !canManage || (!managed && space.state !== "Shutdown")}
                  onClick={() =>
                    setConfirmation({
                      action: "rebuild",
                      ...(managed?.hostProjectId ? { force: true } : {}),
                      name: space.name,
                      clientRequestId: randomUUID(),
                    })
                  }
                >
                  <T context="button, rebuilds a cloud computer">Rebuild</T>
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost-destructive"
                  aria-label={gt("Delete {name}", { name: space.displayName || space.name })}
                  title={gt("Delete computer")}
                  disabled={busy || !canManage}
                  onClick={() =>
                    setConfirmation({
                      action: "delete",
                      ...(managed?.hostProjectId ? { force: true } : {}),
                      name: space.name,
                      clientRequestId: randomUUID(),
                    })
                  }
                >
                  <Trash2Icon />
                </Button>
              </div>
            </div>
          </div>
        );
      })}
      {!inventory.isPending && !inventory.error && !inventory.data?.codespaces.length ? (
        <p className="px-4 py-4 text-sm text-muted-foreground">
          <T>No Codespaces yet. Create a blank computer to get started.</T>
        </p>
      ) : null}
      {feedback ? (
        <div
          role={feedback.tone === "error" ? "alert" : "status"}
          className="space-y-1 px-4 py-4 text-sm"
        >
          <p>{feedback.label}</p>
          <p className="text-muted-foreground">{feedback.description}</p>
          <CodespacesLogHelp url={feedback.logHelpUrl} />
        </div>
      ) : null}
      {projects.length ? (
        <div className="space-y-3 px-4 py-4">
          <div className="grid gap-1.5 text-sm">
            <label htmlFor={formId + "-project"} className="font-medium">
              <T>Project</T>
            </label>
            <Select
              value={projectId}
              onValueChange={(value) => setProjectId(value as ProjectId | null)}
              items={projects.map((project) => ({ value: project.id, label: project.title }))}
            >
              <SelectTrigger id={formId + "-project"}>
                <SelectValue placeholder={gt("Choose a project")} />
              </SelectTrigger>
              <SelectPopup>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.title}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
          {projectId ? (
            <ProjectCodespacesControl
              key={projectId}
              environmentId={environmentId}
              projectId={projectId}
            />
          ) : null}
        </div>
      ) : (
        <p className="px-4 py-4 text-xs text-muted-foreground">
          <T>Add a project to this T3 host, then assign it to a computer here.</T>
        </p>
      )}
      {state.data ? (
        <CodespacesAgentAccess
          environmentId={environmentId}
          configuration={state.data.configuration}
          disabled={Boolean(busy) || !canManage}
        />
      ) : null}
      <Dialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {confirmation?.action === "delete"
                ? gt("Delete computer?")
                : confirmation?.action === "rebuild"
                  ? gt("Rebuild computer?")
                  : confirmation?.action === "stop"
                    ? gt("Stop Codespace?")
                    : gt("Create blank computer?")}
            </DialogTitle>
            <DialogDescription>
              {confirmation?.action === "stop"
                ? gt(
                    "Finish active turns before stopping. GitHub keeps saved files and threads until the Codespace expires.",
                  )
                : confirmation?.action === "delete" && confirmation.force
                  ? gt(
                      "GitHub permanently deletes this Codespace, including its threads and unpushed changes.",
                    )
                  : confirmation?.action === "delete"
                    ? gt(
                        "GitHub permanently deletes every project and unpushed change on this computer. Local thread history remains.",
                      )
                    : confirmation?.action === "rebuild"
                      ? gt(
                          "Finish or stop active turns first. Rebuilding affects every project on this computer and may reset installed tools. GitHub compute and storage charges may apply.",
                        )
                      : gt(
                          "GitHub compute and storage charges may apply. You can attach a project after creation.",
                        )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <p className="text-sm">
              {confirmation?.action === "create"
                ? gt("Template: {template}", { template: "github/codespaces-blank" })
                : confirmation?.name}
            </p>
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmation(null)}>
              <T>Cancel</T>
            </Button>
            <Button
              variant={confirmation?.action === "delete" ? "destructive" : "default"}
              disabled={busy || !canManage}
              onClick={() => {
                if (confirmation) void execute(confirmation);
              }}
            >
              {confirmation?.action === "delete"
                ? gt("Delete computer")
                : confirmation?.action === "rebuild"
                  ? gt("Rebuild computer")
                  : confirmation?.action === "stop"
                    ? gt("Stop computer")
                    : gt("Create computer")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
      >
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>
              {editing?.kind === "rename" ? gt("Rename computer") : gt("Change machine")}
            </DialogTitle>
            <DialogDescription>
              {editing?.kind === "rename"
                ? gt("Update the name shown for this computer across all projects.")
                : gt(
                    "The computer must stay stopped while changing its machine. This affects every project on it. GitHub compute and storage charges may change.",
                  )}
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            {editing?.kind === "rename" ? (
              <label className="grid gap-1.5 text-sm">
                <T>Computer name</T>
                <Input
                  value={editing.value}
                  onValueChange={(value) => setEditing({ ...editing, value })}
                />
              </label>
            ) : editing ? (
              <div className="grid gap-1.5 text-sm">
                <label htmlFor={formId + "-edit-machine"}>
                  <T context="cloud computer hardware size">Machine</T>
                </label>
                <Select
                  value={editing.value}
                  onValueChange={(value) => setEditing({ ...editing, value: value ?? "" })}
                  items={
                    editing.options?.machines.map((entry) => ({
                      value: entry.name,
                      label: entry.displayName,
                    })) ?? []
                  }
                >
                  <SelectTrigger id={formId + "-edit-machine"}>
                    <SelectValue placeholder={gt("Choose a machine")} />
                  </SelectTrigger>
                  <SelectPopup>
                    {editing.options?.machines.map((entry) => (
                      <SelectItem key={entry.name} value={entry.name}>
                        {entry.displayName}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : null}
          </DialogPanel>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              <T>Cancel</T>
            </Button>
            <Button
              disabled={busy || !canManage || !canSaveEdit}
              onClick={() => {
                if (!editing || !canSaveEdit) return;
                void execute({
                  action: "update",
                  name: editing.space.name,
                  clientRequestId: randomUUID(),
                  ...(editing.kind === "rename"
                    ? { displayName: editing.value.trim() }
                    : { machine: editing.value }),
                });
              }}
            >
              {editing?.kind === "rename" ? gt("Save name") : gt("Change machine")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SettingsSection>
  );
}

function CodespacesAgentAccess({
  environmentId,
  configuration,
  disabled,
}: {
  environmentId: EnvironmentId;
  configuration: CodespacesConfiguration;
  disabled: boolean;
}) {
  const gt = useGT();
  const configure = useAtomCommand(codespacesEnvironment.configure, { reportFailure: false });
  const id = useId();
  const [optimisticValue, setOptimisticValue] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The live subscription supersedes an optimistic choice as soon as it is observed.
  if (optimisticValue !== null && optimisticValue === configuration.agentAccessEnabled) {
    setOptimisticValue(null);
  }
  const update = async (enabled: boolean) => {
    setOptimisticValue(enabled);
    setSaving(true);
    setError(null);
    try {
      const result = await configure({
        environmentId,
        input: { ...configuration, agentAccessEnabled: enabled },
      });
      if (result._tag === "Failure") {
        setOptimisticValue(null);
        const cause = squashAtomCommandFailure(result);
        setError(cause instanceof Error ? cause.message : gt("Could not update agent access."));
      }
    } catch (cause) {
      setOptimisticValue(null);
      setError(cause instanceof Error ? cause.message : gt("Could not update agent access."));
    }
    setSaving(false);
  };
  return (
    <div aria-busy={saving} className="px-4 py-4">
      <label className="flex items-center justify-between gap-4">
        <span>
          <span id={id + "-label"} className="text-sm font-medium">
            <T>Agent access</T>
          </span>
          <span id={id + "-description"} className="mt-1 block text-xs text-muted-foreground">
            <T>
              Lets full-access agents create billable workspaces and delete remote files, across all
              projects on this host.
            </T>
          </span>
        </span>
        <Switch
          checked={optimisticValue ?? configuration.agentAccessEnabled}
          disabled={disabled || saving}
          aria-labelledby={id + "-label"}
          aria-describedby={id + "-description " + id + "-status"}
          onCheckedChange={(enabled) => void update(enabled)}
        />
      </label>
      <p
        id={id + "-status"}
        role="status"
        className={
          saving || error
            ? "pt-1 text-xs " + (error ? "text-destructive" : "text-muted-foreground")
            : "sr-only"
        }
      >
        {saving ? gt("Saving…") : error}
      </p>
    </div>
  );
}
