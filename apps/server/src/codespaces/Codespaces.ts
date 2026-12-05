import { codespaceWorkspaceRoot } from "@t3tools/contracts";
import * as Scope from "effect/Scope";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as CodespacesWorkspace from "./CodespacesWorkspace.ts";
import { ProjectId, type CodespacesProject } from "@t3tools/contracts";
import {
  Codespace,
  CODESPACES_BLANK_REPOSITORY,
  CodespacesConfiguration,
  CodespacesError,
  CodespacesManagedEnvironment,
  CodespacesOperation,
  CodespacesSnapshot,
  type CodespacesOptions,
  CodespacesRunInput,
  type CodespacesPairResult,
  type FilesystemEntryMetadata,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as Schedule from "effect/Schedule";
import * as DateTime from "effect/DateTime";
import * as GitHubRest from "@t3tools/source-control-github/server/GitHubRest";
import * as GitHubRequestPolicy from "@t3tools/source-control-github/server/GitHubRequestPolicy";
import * as GitHubCredentials from "@t3tools/source-control-github/server/GitHubCredentials";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { forkParked } from "../serverActivation.ts";
import * as CodespacesAuthorization from "./CodespacesAuthorization.ts";
import * as CodespacesHost from "./CodespacesHost.ts";

export class Codespaces extends Context.Service<
  Codespaces,
  {
    readonly authorize: (input: {
      cancel: boolean;
    }) => Effect.Effect<import("@t3tools/contracts").CodespacesAuthorization, CodespacesError>;
    readonly project: (input: {
      name?: string | null;
      projectId: ProjectId;
    }) => Effect.Effect<CodespacesProject, CodespacesError>;
    readonly bind: (input: {
      projectId: ProjectId;
      name: string | null;
      dismissSetupWarning?: boolean;
    }) => Effect.Effect<CodespacesProject, CodespacesError>;
    readonly list: Effect.Effect<
      { account: string; codespaces: ReadonlyArray<Codespace> },
      CodespacesError
    >;
    readonly options: (input: {
      repository?: string;
      ref?: string;
    }) => Effect.Effect<CodespacesOptions, CodespacesError>;
    readonly snapshot: Effect.Effect<CodespacesSnapshot>;
    readonly configure: (
      configuration: CodespacesConfiguration,
    ) => Effect.Effect<CodespacesSnapshot, CodespacesError>;
    readonly run: (
      input: CodespacesRunInput,
      callerProjectId?: ProjectId,
    ) => Effect.Effect<CodespacesOperation, CodespacesError>;
    readonly pair: (input: {
      name: string;
      remote: boolean;
    }) => Effect.Effect<CodespacesPairResult, CodespacesError>;
    readonly changes: Stream.Stream<CodespacesSnapshot, CodespacesError>;
  }
>()("t3/codespaces/Codespaces") {}

const emptyConfiguration: CodespacesConfiguration = {
  releaseBaseUrl: "",
  archiveVersion: "",
  remoteScriptPath: "",
  publicUrlTemplate: "",
  networkAccess: false,
  agentAccessEnabled: false,
};
const RawCodespace = Schema.Struct({
  id: Schema.Int,
  name: Schema.String,
  display_name: Schema.NullOr(Schema.String),
  repository: Schema.Struct({ full_name: Schema.String }),
  git_status: Schema.Struct({ ref: Schema.String }),
  state: Schema.String,
  machine: Schema.NullOr(Schema.Struct({ name: Schema.String })),
  web_url: Schema.String,
  idle_timeout_minutes: Schema.NullOr(Schema.Int),
  retention_period_minutes: Schema.optionalKey(Schema.NullOr(Schema.Int)),
});
const normalize = (space: typeof RawCodespace.Type): Codespace => ({
  id: space.id,
  name: space.name,
  displayName: space.display_name ?? space.name,
  repository: space.repository.full_name,
  branch: space.git_status.ref,
  state: space.state,
  machine: space.machine?.name ?? "",
  webUrl: space.web_url,
  idleTimeoutMinutes: space.idle_timeout_minutes,
  retentionMinutes: space.retention_period_minutes ?? null,
});
const Store = Schema.Struct({
  setupWarningDismissals: Schema.optionalKey(Schema.Record(Schema.String, Schema.Boolean)),
  bindingRevision: Schema.optionalKey(Schema.Number),
  configuration: CodespacesConfiguration,
  operations: Schema.Array(CodespacesOperation),
  environments: Schema.Array(CodespacesManagedEnvironment),
  requests: Schema.Record(Schema.String, Schema.String),
});
const error = (code: CodespacesError["code"], message: string) =>
  new CodespacesError({ code, message });
const decodeStore = Schema.decodeEffect(Schema.fromJsonString(Store));
const encodeStore = Schema.encodeEffect(Schema.fromJsonString(Store));
const encodeRequestKey = Schema.encodeEffect(
  Schema.fromJsonString(Schema.Struct({ account: Schema.String, input: CodespacesRunInput })),
);
const isCodespacesError = Schema.is(CodespacesError);
const decodeAccount = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ login: Schema.String })),
);
const decodeCodespace = Schema.decodeEffect(Schema.fromJsonString(RawCodespace));
const decodeInventory = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ codespaces: Schema.Array(RawCodespace) })),
);
const decodeMachines = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      machines: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          display_name: Schema.String,
          cpus: Schema.Int,
          memory_in_bytes: Schema.Number,
        }),
      ),
    }),
  ),
);
const decodeDevcontainers = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      devcontainers: Schema.Array(
        Schema.Struct({ path: Schema.String, name: Schema.optionalKey(Schema.String) }),
      ),
    }),
  ),
);
const decodeRepository = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ id: Schema.Int })),
);
const invalidGitHubResponse = () =>
  error("github", "GitHub returned an invalid Codespaces response.");
function validateCodespacesConfiguration(configuration: CodespacesConfiguration) {
  if (
    configuration.remoteScriptPath &&
    (!configuration.remoteScriptPath.startsWith("/") ||
      /[\r\n\0]/.test(configuration.remoteScriptPath))
  )
    throw new Error("Remote server script must be an absolute path.");
  if (
    configuration.archiveVersion &&
    !/^\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(configuration.archiveVersion)
  )
    throw new Error("Use an exact server release version.");
  if (configuration.releaseBaseUrl) {
    const url = new URL(configuration.releaseBaseUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
      throw new Error(
        "Use a fork-owned HTTPS release-download URL without credentials or query parameters.",
      );
  }
  if (configuration.publicUrlTemplate) {
    const url = new URL(
      configuration.publicUrlTemplate
        .replaceAll("{name}", "codespace")
        .replaceAll("{port}", "12345"),
    );
    if (
      url.protocol !== "https:" ||
      url.pathname !== "/" ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    )
      throw new Error("Remote access requires an HTTPS origin without a path or credentials.");
  }
  return configuration;
}
const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const forController = <A, E, R>(
    operation: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E | CodespacesError, R> =>
    config.singleProject
      ? Effect.fail(error("configuration", "This project host runs its own checkout."))
      : operation;
  const projectStore = yield* ProjectStore.ProjectStoreV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const workspaces = yield* CodespacesWorkspace.CodespacesWorkspace;
  const fs = yield* FileSystem.FileSystem;
  const preparedProjects = new Map<
    string,
    { credentialFingerprint: string; binding: CodespacesWorkspace.WorkspaceBinding }
  >();
  const exists = (path: string) =>
    fs
      .exists(path)
      .pipe(
        Effect.mapError(() =>
          error("configuration", "Could not inspect this project’s dev-container configuration."),
        ),
      );
  const process = yield* VcsProcess.VcsProcess;
  const projectRoot = (projectId: ProjectId) =>
    projectStore.get(projectId).pipe(
      Effect.mapError(() => error("storage", "Could not read this project.")),
      Effect.flatMap(
        Option.match({
          onNone: () => Effect.fail(error("configuration", "Project no longer exists.")),
          onSome: (project) => Effect.succeed(project.workspaceRoot),
        }),
      ),
    );
  const assertIdle = (projectId: ProjectId, name?: string) =>
    projections.getShellSnapshot().pipe(
      Effect.mapError(() => error("storage", "Could not inspect project work.")),
      Effect.flatMap((snapshot) =>
        snapshot.threads.some(
          (thread) =>
            thread.projectId === projectId &&
            (name === undefined || thread.codespaceName === name) &&
            (["running", "waiting"].includes(thread.status) ||
              ["running", "preparing", "starting", "waiting"].includes(
                thread.activityRunStatus ?? "",
              ) ||
              thread.pendingRuntimeRequest != null),
        )
          ? Effect.fail(
              error(
                "conflict",
                "Stop active turns on this Codespace before changing its lifecycle.",
              ),
            )
          : Effect.void,
      ),
    );
  const projectBindings = Effect.fn("Codespaces.projectBindings")(function* (
    operations: readonly CodespacesOperation[],
  ) {
    const prepared = (yield* workspaces.bindings).map(({ name, projectId }) => ({
      name,
      projectId: ProjectId.make(projectId),
    }));
    const attached = new Set(prepared.map(({ name }) => name));
    return [
      ...prepared,
      ...operations.flatMap(({ action, name, projectId, projectHost }) =>
        action === "create" && !projectHost && name && projectId && !attached.has(name)
          ? [{ name, projectId }]
          : [],
      ),
    ];
  });
  const reclaimableClaims = Effect.fn("Codespaces.reclaimableClaims")(function* (
    projectId: ProjectId,
    hostRoot: string,
    claims: ReadonlyArray<{ projectId: ProjectId; name: string }>,
  ) {
    const otherClaims = claims.filter((claim) => claim.projectId !== projectId);
    if (otherClaims.length === 0) return [];
    const projects = yield* projectStore
      .list({
        projectIds: [...new Set(otherClaims.map((claim) => claim.projectId))],
        includeDeleted: true,
      })
      .pipe(Effect.mapError(() => error("storage", "Could not read Codespace attachments.")));
    const previous = new Set(
      projects
        .filter((row) => row.deletedAt !== null && row.workspaceRoot === hostRoot)
        .map((row) => row.projectId),
    );
    return otherClaims.filter((claim) => previous.has(claim.projectId));
  });
  const resolveAttachmentOwner = Effect.fn("Codespaces.resolveAttachmentOwner")(function* (
    projectId: ProjectId,
    name: string,
  ) {
    const claims = (yield* projectBindings((yield* SubscriptionRef.get(state)).operations)).filter(
      (claim) => claim.name === name,
    );
    if (claims.length === 0 || claims.some((claim) => claim.projectId === projectId)) return null;
    const hostRoot = yield* projectRoot(projectId);
    const [previous] = yield* reclaimableClaims(projectId, hostRoot, claims);
    if (previous) return previous.projectId;
    return yield* error("conflict", "This Codespace is attached to another project.");
  });
  const project = Effect.fn("Codespaces.project")(function* (input: {
    projectId: ProjectId;
    name?: string | null;
  }) {
    const root = yield* projectRoot(input.projectId);
    const folder = root + "/.devcontainer";
    const paths: string[] = [];
    if (yield* exists(folder + "/devcontainer.json")) paths.push(".devcontainer/devcontainer.json");
    if (yield* exists(folder)) {
      for (const name of yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => []))) {
        const directory = yield* fs.stat(folder + "/" + name).pipe(
          Effect.map((info) => info.type === "Directory"),
          Effect.orElseSucceed(() => false),
        );
        if (directory && (yield* exists(folder + "/" + name + "/devcontainer.json")))
          paths.push(".devcontainer/" + name + "/devcontainer.json");
      }
    }
    const git = (args: readonly string[]) =>
      process
        .run({
          operation: "Codespaces.project",
          command: "git",
          args,
          cwd: root,
          maxOutputBytes: 4096,
        })
        .pipe(
          Effect.map((value) => value.stdout.trim()),
          Effect.orElseSucceed(() => ""),
        );
    if (yield* exists(root + "/.devcontainer.json")) paths.unshift(".devcontainer.json");
    const [origin, ref, lookup, head] = yield* Effect.all(
      [
        git(["remote", "get-url", "origin"]),
        git(["symbolic-ref", "--short", "HEAD"]),
        input.name
          ? workspaces.lookup(codespaceWorkspaceRoot(root, input.name))
          : Effect.succeed(null),
        git(["rev-parse", "--verify", "HEAD"]),
      ],
      { concurrency: 3 },
    );
    const target = lookup?.projectId === input.projectId ? lookup : null;
    const claims = yield* projectBindings((yield* SubscriptionRef.get(state)).operations);
    const reclaimable = yield* reclaimableClaims(input.projectId, root, claims);
    const match =
      /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+\/[A-Za-z0-9_-][\w.-]*?)(?:\.git)?$/i.exec(
        origin,
      );
    const repository = match?.[1] ?? "";
    const eligible = head !== "";
    return {
      projectId: input.projectId,
      eligible,
      reason: eligible ? "" : "Commit this project's files before adding it to a Codespace.",
      repository,
      ref,
      devcontainerPaths: paths,
      name: input.name ?? target?.name ?? null,
      connected: target?.executor !== null && target?.executor !== undefined,
      ...(reclaimable.length > 0
        ? { reclaimableNames: [...new Set(reclaimable.map(({ name }) => name))] }
        : {}),
      workspacePath: target?.remoteRoot ?? null,
      workspaceRoot:
        target?.localRoot ?? (input.name ? codespaceWorkspaceRoot(root, input.name) : root),
      setupWarning: target?.setupWarning ?? null,
      setupWarningDismissed: target
        ? ((yield* SubscriptionRef.get(state)).setupWarningDismissals?.[input.projectId] ??
          target.setupWarningDismissed ??
          false)
        : false,
    };
  });
  const bind = Effect.fn("Codespaces.bind")(function* (input: {
    projectId: ProjectId;
    name: string | null;
    dismissSetupWarning?: boolean;
  }) {
    if (input.dismissSetupWarning !== undefined) {
      const binding = (yield* workspaces.bindings).find(
        (entry) => entry.projectId === input.projectId && entry.name === input.name,
      );
      if (!binding)
        return yield* error(
          "configuration",
          "Add this project to the Codespace before changing setup notifications.",
        );
      yield* update((current) => ({
        ...current,
        bindingRevision: (current.bindingRevision ?? 0) + 1,
        setupWarningDismissals: {
          ...current.setupWarningDismissals,
          [input.projectId]: input.dismissSetupWarning!,
        },
      }));
      return yield* project(input);
    }
    if (input.name === null) return yield* project(input);
    if (
      (yield* SubscriptionRef.get(state)).environments.some(
        (entry) => entry.name === input.name && entry.hostProjectId,
      )
    )
      return yield* error("conflict", "This Codespace is a dedicated project host.");
    const localRoot = yield* projectRoot(input.projectId);
    const prepared = preparedProjects.get(`${input.projectId}\0${input.name}`);
    const credential = yield* pinned(GitHubRequestPolicy.PinnedGitHubCredential);
    const connected = (yield* SubscriptionRef.get(state)).environments.some(
      (entry) => entry.name === input.name && entry.connected,
    );
    if (
      connected &&
      prepared &&
      (yield* workspaces.bindings).some(
        (binding) =>
          binding.projectId === input.projectId &&
          binding.name === input.name &&
          binding.localRoot === prepared.binding.localRoot &&
          binding.hostRoot === localRoot,
      ) &&
      prepared.credentialFingerprint === credential?.credentialFingerprint &&
      prepared.binding.hostRoot === localRoot
    ) {
      return yield* project(input);
    }
    const reservationId = `bind:${input.projectId}:${input.name}`;
    yield* workspaces.reserve({ id: reservationId, projectId: input.projectId, name: input.name });
    const previousProjectId = yield* resolveAttachmentOwner(input.projectId, input.name);
    const saveBinding = (binding: Parameters<typeof workspaces.bind>[0]) =>
      mutex.withPermits(1)(
        workspaces.bind(binding, reservationId, previousProjectId ?? undefined).pipe(
          Effect.tap(() =>
            SubscriptionRef.update(state, (current) => ({
              ...current,
              bindingRevision: (current.bindingRevision ?? 0) + 1,
            })),
          ),
          Effect.uninterruptible,
        ),
      );
    const inventory = yield* pinned(list);
    if (!inventory.codespaces.some((space) => space.name === input.name))
      return yield* error("configuration", "Codespace no longer exists in this GitHub account.");
    const environment = (yield* SubscriptionRef.get(state)).environments.find(
      (entry) =>
        entry.name === input.name && entry.account === inventory.account && entry.connected,
    );
    if (!environment)
      return yield* error("conflict", "Start and connect this Codespace before adding a project.");
    const binding = yield* pinned(prepareProject(input.projectId, input.name, previousProjectId));
    yield* saveBinding(binding);
    return yield* project({ projectId: input.projectId, name: input.name });
  }, Effect.scoped);
  const api = yield* GitHubRest.GitHubRest;
  const credentials = yield* GitHubCredentials.GitHubCredentials;
  const pinned = Effect.fn("Codespaces.pinned")(function* <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) {
    const credential = yield* credentials
      .get("github.com")
      .pipe(
        Effect.mapError(() =>
          error("authentication", "Sign in to GitHub on this controller with the codespace scope."),
        ),
      );
    return yield* Effect.provideService(effect, GitHubRequestPolicy.PinnedGitHubCredential, {
      host: "github.com",
      token: credential.token,
      credentialFingerprint: credential.fingerprint,
    });
  });
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const host = yield* CodespacesHost.CodespacesHost;
  const scope = yield* Effect.scope;
  const authorization = yield* CodespacesAuthorization.make;
  const mutex = yield* Semaphore.make(1);
  const initial = yield* secrets.get("codespaces-controller-v1").pipe(
    Effect.mapError(() => error("storage", "Could not read Codespaces controller state.")),
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.succeed({
            configuration: emptyConfiguration,
            setupWarningDismissals: {} as Record<string, boolean>,
            operations: [] as CodespacesOperation[],
            environments: [] as CodespacesManagedEnvironment[],
            requests: {} as Record<string, string>,
          }),
        onSome: (bytes) =>
          decodeStore(new TextDecoder().decode(bytes)).pipe(
            Effect.mapError(() =>
              error(
                "storage",
                "Codespaces controller state is invalid; it was preserved for recovery.",
              ),
            ),
          ),
      }),
    ),
  );
  const state = yield* SubscriptionRef.make<typeof initial>({
    ...initial,
    environments: initial.environments.map((environment) => ({ ...environment, connected: false })),
    operations: initial.operations.map((operation): CodespacesOperation =>
      operation.status === "running"
        ? {
            ...operation,
            status: "failed",
            stage: "interrupted",
            message:
              "Controller restarted during this operation. Refresh GitHub and reconnect any workspace already created; this request will not be replayed.",
          }
        : operation,
    ),
  });
  const persist = (next: typeof initial) =>
    encodeStore(next).pipe(
      Effect.flatMap((json) =>
        secrets.set("codespaces-controller-v1", new TextEncoder().encode(json)),
      ),
      Effect.mapError(() => error("storage", "Could not persist Codespaces controller state.")),
      Effect.andThen(SubscriptionRef.set(state, next)),
    );
  const update = (f: (current: typeof initial) => typeof initial) =>
    mutex.withPermits(1)(
      SubscriptionRef.get(state).pipe(Effect.flatMap((current) => persist(f(current)))),
    );
  // Persist the recovery markers before admitting new requests.
  yield* persist(yield* SubscriptionRef.get(state));
  const account = api
    .rest({ host: "github.com", operation: "Codespaces.account", path: "user" })
    .pipe(
      Effect.mapError(mapGitHubError),
      Effect.flatMap((response) =>
        decodeAccount(response.body).pipe(Effect.mapError(invalidGitHubResponse)),
      ),
      Effect.map((user) => user.login),
      Effect.tap((login) =>
        Effect.gen(function* () {
          const current = yield* SubscriptionRef.get(state);
          const stale = current.environments.filter(
            (environment) => environment.connected && environment.account !== login,
          );
          if (!stale.length) return;
          for (const environment of stale) yield* host.disconnect(environment.name);
          yield* update((value) => ({
            ...value,
            environments: value.environments.map((environment) =>
              environment.account !== login ? { ...environment, connected: false } : environment,
            ),
          }));
        }),
      ),
    );
  const rest = (
    path: string,
    method: GitHubRest.GitHubRestInput["method"] = "GET",
    body?: unknown,
  ) =>
    api
      .rest({
        host: "github.com",
        operation: `Codespaces.${method}`,
        path,
        method,
        ...(body === undefined ? {} : { body }),
        maxResponseBytes: 2_000_000,
      })
      .pipe(Effect.mapError(mapGitHubError));
  const get = (name: string) =>
    rest(`user/codespaces/${encodeURIComponent(name)}`).pipe(
      Effect.flatMap((response) =>
        decodeCodespace(response.body).pipe(Effect.mapError(invalidGitHubResponse)),
      ),
      Effect.map(normalize),
    );
  const inventory = Effect.gen(function* () {
    const spaces: Codespace[] = [];
    for (let page = 1; page <= 100; page++) {
      const response = yield* rest(`user/codespaces?per_page=100&page=${page}`);
      const decoded = yield* decodeInventory(response.body).pipe(
        Effect.mapError(invalidGitHubResponse),
      );
      spaces.push(...decoded.codespaces.map(normalize));
      if (decoded.codespaces.length < 100) return spaces;
    }
    return yield* error(
      "github",
      "Codespaces listing exceeded 100 pages. Narrow the GitHub account's workspace list.",
    );
  });
  const list = Effect.all([account, inventory], { concurrency: 2 }).pipe(
    Effect.map(([login, codespaces]) => ({ account: login, codespaces })),
  );
  const options = Effect.fn("Codespaces.options")(function* (input: {
    repository?: string;
    ref?: string;
  }) {
    const path = (input.repository ?? CODESPACES_BLANK_REPOSITORY)
      .split("/")
      .map(encodeURIComponent)
      .join("/");
    const query = input.ref ? `?ref=${encodeURIComponent(input.ref)}` : "";
    const [machinesResponse, containersResponse] = yield* Effect.all(
      [
        rest(`repos/${path}/codespaces/machines${query}`),
        rest(`repos/${path}/codespaces/devcontainers${query}`),
      ],
      { concurrency: 2 },
    );
    const machines = yield* decodeMachines(machinesResponse.body).pipe(
      Effect.mapError(invalidGitHubResponse),
    );
    const containers = yield* decodeDevcontainers(containersResponse.body).pipe(
      Effect.mapError(invalidGitHubResponse),
    );
    return {
      machines: machines.machines.map((machine) => ({
        name: machine.name,
        displayName: machine.display_name,
        cpus: machine.cpus,
        memoryBytes: machine.memory_in_bytes,
      })),
      devcontainers: containers.devcontainers.map((container) => ({
        path: container.path,
        name: container.name ?? container.path,
      })),
    };
  });
  const configure = Effect.fn("Codespaces.configure")(function* (
    configuration: CodespacesConfiguration,
  ) {
    yield* Effect.try({
      try: () => validateCodespacesConfiguration(configuration),
      catch: (cause) =>
        error(
          "configuration",
          cause instanceof Error ? cause.message : "Invalid Codespaces configuration.",
        ),
    });
    yield* update((current) => ({ ...current, configuration }));
    return yield* SubscriptionRef.get(state);
  });
  const stage = (id: string, nextStage: string, message: string, name?: string) =>
    update((current) => ({
      ...current,
      operations: current.operations.map((operation) =>
        operation.clientRequestId === id
          ? { ...operation, stage: nextStage, message, ...(name ? { name } : {}) }
          : operation,
      ),
    }));
  const awaitAvailable = (name: string) =>
    get(name).pipe(
      Effect.flatMap((space) =>
        space.state === "Available"
          ? Effect.succeed(space)
          : ["Failed", "Deleted", "Archived"].includes(space.state)
            ? Effect.fail(
                error(
                  "github",
                  `Codespace is ${space.state}. Open its GitHub logs before retrying.`,
                ),
              )
            : Effect.fail(error("busy", `Codespace is ${space.state}.`)),
      ),
      Effect.retry({
        times: 180,
        schedule: Schedule.spaced("2 seconds"),
        while: (cause) => cause.code === "busy",
      }),
      Effect.timeout("7 minutes"),
      Effect.mapError((cause) =>
        isCodespacesError(cause)
          ? cause
          : error(
              "github",
              "Codespace did not become available. Refresh its GitHub status before retrying.",
            ),
      ),
    );
  const prepareProject = Effect.fn("Codespaces.prepareProject")(function* (
    projectId: ProjectId,
    name: string,
    previousProjectId: ProjectId | null,
  ) {
    const hostRoot = yield* projectRoot(projectId);
    const localRoot = codespaceWorkspaceRoot(hostRoot, name);
    const credential = yield* GitHubRequestPolicy.PinnedGitHubCredential;
    const remember = (binding: CodespacesWorkspace.WorkspaceBinding) => {
      if (credential)
        preparedProjects.set(`${projectId}\0${name}`, {
          credentialFingerprint: credential.credentialFingerprint,
          binding,
        });
      return binding;
    };
    const existing = (yield* workspaces.bindings).find(
      (binding) => binding.projectId === (previousProjectId ?? projectId) && binding.name === name,
    );
    const remoteProjectId = existing?.remoteProjectId ?? previousProjectId ?? projectId;
    const identity = {
      projectId,
      localRoot,
      hostRoot,
      name,
      ...(remoteProjectId !== projectId ? { remoteProjectId } : {}),
    };
    if (existing?.remoteRoot) {
      const metadata = yield* workspaces
        .call<FilesystemEntryMetadata | null>(existing.localRoot, "files", "getMetadata", [
          { cwd: existing.localRoot, relativePath: "" },
        ])
        .pipe(
          Effect.mapError(() =>
            error("bootstrap", "Could not check the remote project folder. Reconnect and retry."),
          ),
        );
      if (metadata?.kind === "directory") return remember({ ...existing, ...identity });
    }
    const info = yield* project({ projectId });
    if (!info.eligible) return yield* error("configuration", info.reason);
    const folder =
      (hostRoot.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) ?? "project")
        .replace(/[^a-zA-Z0-9._-]/g, "-")
        .replace(/^[^a-zA-Z0-9]+/, "")
        .slice(0, 100) || "project";
    const prepared = yield* host.prepareProject({
      name,
      projectId: ProjectId.make(remoteProjectId),
      localRoot: hostRoot,
      folder,
      ref: info.ref,
      ...(info.devcontainerPaths[0] ? { devcontainerPath: info.devcontainerPaths[0] } : {}),
    });
    return remember({ ...identity, ...prepared });
  });
  const hostProject = Effect.fn("Codespaces.hostProject")(function* (
    input: Extract<CodespacesRunInput, { action: "create" }>,
  ) {
    if (!input.projectId)
      return yield* error("configuration", "Choose a project for this Codespace.");
    const info = yield* project({ projectId: input.projectId });
    if (!info.eligible || !info.repository)
      return yield* error(
        "configuration",
        "This project needs a GitHub origin with a published default branch.",
      );
    if (input.repository && input.repository.toLowerCase() !== info.repository.toLowerCase())
      return yield* error(
        "conflict",
        "The chosen repository does not match this project’s GitHub origin.",
      );
    if (input.ref) {
      const repo = info.repository.split("/").map(encodeURIComponent).join("/");
      yield* rest(`repos/${repo}/branches/${encodeURIComponent(input.ref)}`).pipe(
        Effect.mapError((cause) =>
          cause.code === "github"
            ? error(
                "configuration",
                "GitHub could not find this branch. Choose a published branch.",
              )
            : cause,
        ),
      );
    }
    return { projectId: input.projectId, repository: info.repository, ref: input.ref };
  });
  const dedicatedTarget = Effect.fn("Codespaces.dedicatedTarget")(function* (
    name: string,
    login: string,
    projectId?: ProjectId,
  ) {
    const entry = (yield* SubscriptionRef.get(state)).environments.find(
      (candidate) => candidate.name === name && candidate.hostProjectId,
    );
    if (entry && (entry.account !== login || (projectId && entry.hostProjectId !== projectId)))
      return yield* error(
        "conflict",
        "This Codespace belongs to a different project or GitHub account.",
      );
    return entry;
  });
  const verifyDedicated = (space: Codespace, environment: CodespacesManagedEnvironment) =>
    space.id === environment.codespaceId &&
    space.repository.toLowerCase() === environment.hostRepository?.toLowerCase()
      ? Effect.void
      : Effect.fail(error("conflict", "GitHub returned a different Codespace or repository."));

  const perform = Effect.fn("Codespaces.perform")(function* (
    input: CodespacesRunInput,
    login: string,
    configuration: CodespacesConfiguration,
  ) {
    let name = input.action === "create" ? "" : input.name;
    for (const [key, prepared] of preparedProjects)
      if (prepared.binding.name === name) preparedProjects.delete(key);
    if (input.projectId) yield* assertIdle(input.projectId, name);
    let dedicated = name ? yield* dedicatedTarget(name, login, input.projectId) : undefined;
    if (input.action === "create") {
      const hosting = input.projectHost ? yield* hostProject(input) : undefined;
      yield* stage(input.clientRequestId, "creating", "Creating a Codespace in GitHub.");
      const repository = yield* rest(
        `repos/${hosting?.repository ?? CODESPACES_BLANK_REPOSITORY}`,
      ).pipe(
        Effect.flatMap((response) =>
          decodeRepository(response.body).pipe(Effect.mapError(invalidGitHubResponse)),
        ),
      );
      const result = yield* rest("user/codespaces", "POST", {
        repository_id: repository.id,
        ...(hosting?.ref ? { ref: hosting.ref } : {}),
        ...(hosting && input.devcontainerPath ? { devcontainer_path: input.devcontainerPath } : {}),
        machine: input.machine,
        idle_timeout_minutes: input.idleTimeoutMinutes,
        retention_period_minutes: input.retentionDays * 1440,
        display_name: input.displayName ?? `T3 ${input.clientRequestId.slice(0, 36)}`,
        multi_repo_permissions_opt_out: true,
      }).pipe(
        Effect.flatMap((response) =>
          decodeCodespace(response.body).pipe(Effect.mapError(invalidGitHubResponse)),
        ),
      );
      name = result.name;
      if (hosting) {
        if (result.repository.full_name.toLowerCase() !== hosting.repository.toLowerCase())
          return yield* error("conflict", "GitHub created a Codespace for a different repository.");
        yield* update((current) => {
          const numbered = current.operations.filter(
            (entry) =>
              entry.action === "create" &&
              entry.projectHost &&
              entry.projectId === hosting.projectId &&
              entry.name,
          );
          return {
            ...current,
            operations: current.operations.map((operation) =>
              operation.clientRequestId === input.clientRequestId
                ? {
                    ...operation,
                    name,
                    stage: "starting",
                    message: "Waiting for the Codespace to start.",
                  }
                : operation,
            ),
            environments: [
              ...current.environments,
              {
                name,
                account: login,
                codespaceId: result.id,
                environmentId: null,
                localPort: 0,
                remotePort: 13774,
                workspacePath: "",
                connected: false,
                hostProjectId: hosting.projectId,
                hostRepository: hosting.repository,
                hostNumber: numbered.length + 1,
              },
            ],
          };
        });
        dedicated = yield* dedicatedTarget(name, login, hosting.projectId);
      } else {
        yield* stage(
          input.clientRequestId,
          "starting",
          "Waiting for the Codespace to start.",
          name,
        );
        const affected = yield* workspaces.reserve({
          id: input.clientRequestId,
          name,
          extend: true,
        });
        for (const projectId of affected) yield* assertIdle(ProjectId.make(projectId), name);
      }
    }
    let space = yield* get(name);
    const previous = (yield* SubscriptionRef.get(state)).environments.find(
      (entry) => entry.name === name && entry.account === login,
    );
    if (dedicated) yield* verifyDedicated(space, dedicated);
    if (["stop", "delete", "rebuild"].includes(input.action)) {
      if (space.state !== "Shutdown") {
        if (!previous && !("force" in input && input.force))
          return yield* error(
            "conflict",
            "Connect this Codespace before inspecting work, or explicitly force the operation.",
          );
        if (previous)
          yield* host.prepareStop(
            previous,
            configuration,
            "force" in input && Boolean(input.force),
          );
      }
      yield* stage(
        input.clientRequestId,
        input.action === "stop"
          ? "stopping"
          : input.action === "delete"
            ? "deleting"
            : "rebuilding",
        `Requesting ${input.action} from GitHub.`,
      );
      if (input.action === "rebuild") yield* host.rebuild(name);
      else
        yield* rest(
          `user/codespaces/${encodeURIComponent(name)}${input.action === "delete" ? "" : "/stop"}`,
          input.action === "delete" ? "DELETE" : "POST",
        );
      yield* host.disconnect(name);
      yield* update((value) => ({
        ...value,
        environments:
          input.action === "delete"
            ? value.environments.filter((entry) => entry.name !== name)
            : value.environments.map((entry) =>
                entry.name === name ? { ...entry, connected: false } : entry,
              ),
      }));
      if (input.action === "stop")
        yield* get(name).pipe(
          Effect.flatMap((value) =>
            value.state === "Shutdown"
              ? Effect.void
              : Effect.fail(error("busy", "Waiting for GitHub shutdown.")),
          ),
          Effect.retry({
            times: 180,
            schedule: Schedule.spaced("2 seconds"),
            while: (cause) => cause.code === "busy",
          }),
          Effect.timeout("7 minutes"),
          Effect.mapError(() =>
            error(
              "github",
              "GitHub has not confirmed shutdown yet. Refresh its status before retrying.",
            ),
          ),
        );
      if (input.action !== "rebuild") return;
    }
    if (input.action === "update") {
      if (input.machine && space.state !== "Shutdown")
        return yield* error("conflict", "Stop this Codespace before changing its machine.");
      if (!input.displayName && !input.machine)
        return yield* error("configuration", "Choose a display name or machine to update.");
      yield* rest(`user/codespaces/${encodeURIComponent(name)}`, "PATCH", {
        ...(input.displayName ? { display_name: input.displayName } : {}),
        ...(input.machine ? { machine: input.machine } : {}),
      });
      return;
    }
    space = yield* get(name);
    if (space.state === "Shutdown" && input.action === "connect")
      return yield* error(
        "conflict",
        "This Codespace is stopped. Use Start and connect to resume compute.",
      );
    if (space.state === "Shutdown") {
      yield* stage(input.clientRequestId, "starting", "Starting this Codespace.");
      yield* rest(`user/codespaces/${encodeURIComponent(name)}/start`, "POST");
    }
    space = yield* awaitAvailable(name);
    if (dedicated) {
      yield* verifyDedicated(space, dedicated);
      yield* stage(
        input.clientRequestId,
        "bootstrapping",
        "Starting T3 inside the project’s Codespace.",
      );
      const environment = yield* host.startProjectHost(dedicated, configuration);
      yield* update((current) => ({
        ...current,
        environments: current.environments.map((entry) =>
          entry.name === dedicated.name && entry.account === login ? environment : entry,
        ),
      }));
      return;
    }
    yield* stage(
      input.clientRequestId,
      "bootstrapping",
      "Preparing workspace tools and opening the SSH connection. Your agent and login stay here.",
    );
    yield* update((current) => ({
      ...current,
      environments: current.environments.map((entry) =>
        entry.name === name ? { ...entry, connected: false } : entry,
      ),
    }));
    const environment = yield* host.connect(space, login, configuration, previous);
    yield* update((value) => ({
      ...value,
      environments: [
        ...value.environments.filter((entry) => entry.name !== name || entry.account !== login),
        environment,
      ],
    }));
    if (input.projectId) {
      yield* assertIdle(input.projectId, name);
      const previousProjectId = yield* resolveAttachmentOwner(input.projectId, name);
      const binding = yield* prepareProject(input.projectId, name, previousProjectId);
      yield* workspaces.bind(binding, input.clientRequestId, previousProjectId ?? undefined);
    }
  });
  const run = Effect.fn("Codespaces.run")(function* (
    input: CodespacesRunInput,
    callerProjectId?: ProjectId,
  ) {
    if (callerProjectId && "name" in input) {
      const bindings = yield* workspaces.bindings;
      if (
        !bindings.some(
          (binding) => binding.name === input.name && binding.projectId === callerProjectId,
        )
      )
        return yield* error(
          "permission",
          "Thread callers can manage only their project’s bound Codespace.",
        );
      if (
        ["delete", "stop", "rebuild"].includes(input.action) &&
        bindings.some(
          (binding) => binding.name === input.name && binding.projectId !== callerProjectId,
        )
      )
        return yield* error(
          "permission",
          "This Codespace also hosts other projects. Manage it from Settings.",
        );
    }
    if (callerProjectId && input.action === "create" && input.projectHost)
      return yield* error("permission", "Add a dedicated Codespace from the T3 app.");
    const login = yield* account;
    const dedicated =
      "name" in input ? yield* dedicatedTarget(input.name, login, input.projectId) : undefined;
    const projectHost = input.action === "create" ? input.projectHost === true : Boolean(dedicated);
    if (input.action === "create" && projectHost && !input.projectId)
      return yield* error("configuration", "Choose a project for this Codespace.");
    const requestKey = yield* encodeRequestKey({ account: login, input }).pipe(Effect.orDie);
    const saved = yield* SubscriptionRef.get(state);
    const previous = saved.operations.find(
      (operation) => operation.clientRequestId === input.clientRequestId,
    );
    if (previous) {
      if (saved.requests[input.clientRequestId] !== requestKey)
        return yield* error(
          "conflict",
          "This request ID belongs to a different Codespaces operation or GitHub account.",
        );
      return previous;
    }
    if (input.projectId && ["create", "start", "connect", "rebuild"].includes(input.action)) {
      const info = yield* project({
        projectId: input.projectId,
        ...("name" in input ? { name: input.name } : {}),
      });
      if (!info.eligible && !info.name) return yield* error("configuration", info.reason);
      if ("name" in input) yield* assertIdle(input.projectId, input.name);
    }
    if ("name" in input) {
      for (const binding of yield* workspaces.bindings)
        if (binding.name === input.name)
          yield* assertIdle(ProjectId.make(binding.projectId), input.name);
    }
    return yield* Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const accepted = yield* mutex.withPermits(1)(
          Effect.gen(function* () {
            const current = yield* SubscriptionRef.get(state);
            const existing = current.operations.find(
              (operation) => operation.clientRequestId === input.clientRequestId,
            );
            if (existing) {
              if (current.requests[input.clientRequestId] !== requestKey)
                return yield* error(
                  "conflict",
                  "This request ID belongs to a different Codespaces operation or GitHub account.",
                );
              return {
                operation: existing,
                start: false as const,
                configuration: current.configuration,
              };
            }
            if (
              current.operations.some(
                (operation) =>
                  operation.status === "running" &&
                  (input.action === "create"
                    ? operation.action === "create"
                    : operation.name === input.name),
              )
            )
              return yield* error(
                "busy",
                "A Codespaces operation is already running for this target.",
              );
            const operation: CodespacesOperation = {
              ...((input.projectId ?? dedicated?.hostProjectId)
                ? {
                    projectId: (input.projectId ?? dedicated?.hostProjectId)!,
                  }
                : {}),
              ...(projectHost ? { projectHost: true } : {}),
              clientRequestId: input.clientRequestId,
              action: input.action,
              name: input.action === "create" ? null : input.name,
              status: "running",
              stage: "accepted",
              message: "Operation accepted by this controller.",
              createdAt: DateTime.formatIso(yield* DateTime.now),
            };
            const operationScope = yield* Scope.fork(scope);
            yield* Effect.gen(function* () {
              if (projectHost) {
                yield* persist({
                  ...current,
                  requests: { ...current.requests, [input.clientRequestId]: requestKey },
                  operations: [...current.operations, operation],
                });
                return;
              }
              const affected = yield* workspaces.reserve({
                id: input.clientRequestId,
                ...(input.projectId ? { projectId: input.projectId } : {}),
                ...("name" in input ? { name: input.name } : {}),
              });
              if (
                input.projectId &&
                "name" in input &&
                ["start", "connect", "rebuild"].includes(input.action)
              ) {
                yield* resolveAttachmentOwner(input.projectId, input.name);
              }
              // Reserve first so provider starts cannot pass the idle check during GitHub waits.
              for (const projectId of affected)
                if ("name" in input) yield* assertIdle(ProjectId.make(projectId), input.name);
              yield* persist({
                ...current,
                requests: { ...current.requests, [input.clientRequestId]: requestKey },
                operations: [...current.operations, operation],
              });
            }).pipe(
              Effect.provideService(Scope.Scope, operationScope),
              Effect.onError(() => Scope.close(operationScope, Exit.void)),
            );
            return {
              operation,
              start: true as const,
              configuration: current.configuration,
              operationScope,
            };
          }),
        );
        if (!accepted.start) return accepted.operation;
        yield* restore(
          perform(input, login, accepted.configuration).pipe(
            Effect.provideService(Scope.Scope, accepted.operationScope),
          ),
        ).pipe(
          Effect.onExit(() => Scope.close(accepted.operationScope, Exit.void)),
          Effect.matchEffect({
            onFailure: (cause) =>
              update((current) => ({
                ...current,
                operations: current.operations.map((operation) =>
                  operation.clientRequestId === input.clientRequestId
                    ? { ...operation, status: "failed", message: cause.message }
                    : operation,
                ),
              })),
            onSuccess: () =>
              update((current) => ({
                ...current,
                operations: current.operations.map((operation) =>
                  operation.clientRequestId === input.clientRequestId
                    ? {
                        ...operation,
                        status: "succeeded",
                        stage: "complete",
                        message:
                          input.action === "stop"
                            ? "Codespace stopped. Storage remains billable until deletion."
                            : "Operation completed.",
                      }
                    : operation,
                ),
              })),
          }),
          Effect.ignore,
          Effect.ensuring(Scope.close(accepted.operationScope, Exit.void)),
          Effect.forkIn(scope),
        );
        return accepted.operation;
      }),
    );
  });
  const pair = Effect.fn("Codespaces.pair")(function* (input: { name: string; remote: boolean }) {
    const login = yield* account;
    const current = yield* SubscriptionRef.get(state);
    const environment = current.environments.find(
      (entry) => entry.name === input.name && entry.account === login,
    );
    if (!environment)
      return yield* error("configuration", "Connect this Codespace before pairing it.");
    if (environment.hostProjectId) {
      if (
        current.operations.some(
          (operation) => operation.name === input.name && operation.status === "running",
        )
      )
        return yield* error("busy", "Wait for the Codespace operation to finish before pairing.");
      const space = yield* get(input.name);
      yield* verifyDedicated(space, environment);
      if (space.state !== "Available")
        return yield* error("conflict", "Start this Codespace before pairing it.");
      if (!input.remote)
        return yield* error("configuration", "Pair this Codespace over Tailscale.");
    }
    const result = yield* host.pair(environment, current.configuration, input.remote);
    if (environment.hostProjectId && result.status !== "tailscale-authorization") {
      yield* update((value) => ({
        ...value,
        environments: value.environments.map((entry) =>
          entry.name === environment.name && entry.account === login
            ? { ...entry, environmentId: result.environmentId, tailnetReady: true }
            : entry,
        ),
      }));
    }
    return result;
  });
  yield* host.disconnected.pipe(
    Stream.runForEach((name) =>
      update((current) => ({
        ...current,
        environments: current.environments.map((entry) =>
          entry.name === name ? { ...entry, connected: false } : entry,
        ),
      })).pipe(Effect.ignore),
    ),
    forkParked,
  );
  // Restore forwards only for this account's already-running Codespaces.
  const restoreForwards = pinned(
    Effect.gen(function* () {
      const login = yield* account;
      const timestamp = DateTime.toEpochMillis(yield* DateTime.now);
      for (const environment of initial.environments) {
        if (environment.account !== login || environment.hostProjectId) continue;
        const projectIds = (yield* workspaces.bindings)
          .filter((entry) => entry.name === environment.name)
          .map((entry) => ProjectId.make(entry.projectId));
        const [project] =
          projectIds.length > 0
            ? yield* projectStore.list({ projectIds }).pipe(Effect.orElseSucceed(() => []))
            : [];
        const space = yield* get(environment.name).pipe(Effect.option);
        if (Option.isSome(space) && space.value.state === "Available")
          yield* run({
            action: "connect",
            ...(project ? { projectId: project.projectId } : {}),
            name: environment.name,
            clientRequestId: `restore-${timestamp}-${environment.codespaceId}`,
          }).pipe(Effect.ignore);
      }
    }),
  );
  yield* forController(restoreForwards).pipe(Effect.ignore, forkParked);
  const withProjectBindings = (snapshot: CodespacesSnapshot) =>
    projectBindings(snapshot.operations).pipe(
      Effect.map((projectBindings) => ({ ...snapshot, projectBindings })),
    );
  return Codespaces.of({
    authorize: Effect.fn("Codespaces.authorize")((input: { cancel: boolean }) =>
      forController(authorization.authorize(input)),
    ),
    project: Effect.fn("Codespaces.getProject")((input) => forController(project(input))),
    bind: Effect.fn("Codespaces.bindProject")((input) => forController(bind(input))),
    snapshot: Effect.all([SubscriptionRef.get(state), authorization.snapshot]).pipe(
      Effect.flatMap(([{ requests: _requests, ...snapshot }, authorization]) =>
        withProjectBindings({ ...snapshot, authorization }),
      ),
    ),
    list: forController(pinned(list)),
    options: Effect.fn("Codespaces.options")((input) => forController(pinned(options(input)))),
    configure: Effect.fn("Codespaces.configureController")((input) =>
      forController(configure(input)),
    ),
    run: Effect.fn("Codespaces.run")((input, callerProjectId) =>
      forController(pinned(run(input, callerProjectId))),
    ),
    pair: Effect.fn("Codespaces.pair")((input) => forController(pinned(pair(input)))),
    changes: Stream.zipLatest(SubscriptionRef.changes(state), authorization.changes).pipe(
      Stream.mapEffect(([{ requests: _requests, ...snapshot }, authorization]) =>
        withProjectBindings({ ...snapshot, authorization }),
      ),
    ),
  });
});
function mapGitHubError(cause: GitHubRequestPolicy.GitHubApiError): CodespacesError {
  switch (cause._tag) {
    case "GitHubCliMissingError":
    case "GitHubNotSignedInError":
    case "GitHubHostDisabledError":
    case "GitHubApiAuthenticationError":
      return error(
        "authentication",
        "Sign in to GitHub on this controller with the codespace scope.",
      );
    case "GitHubApiResponseError":
      return cause.status === 403
        ? error(
            "permission",
            "GitHub denied Codespaces access. Check codespace scope, repository access and organization policy.",
          )
        : cause.status === 402
          ? error("quota", "GitHub requires billing or additional Codespaces quota.")
          : error("github", `GitHub rejected this Codespaces operation with HTTP ${cause.status}.`);
    default:
      return error(
        "github",
        "GitHub Codespaces request failed. Check network access, account permissions and GitHub status.",
      );
  }
}
export const layer = Layer.effect(Codespaces, make);
