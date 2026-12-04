import * as Schema from "effect/Schema";
import { EnvironmentId, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const CodespaceName = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/),
);

export function codespaceWorkspaceRoot(hostRoot: string, name: string): string {
  const separator = /^[a-zA-Z]:[\\/]|^\\\\/.test(hostRoot) ? "\\" : "/";
  return [hostRoot.replace(/[\\/]+$/, ""), ".git", "t3-codespaces", name].join(separator);
}

export function threadWorkspaceRoot(
  thread: { readonly codespaceName?: string | null | undefined },
  hostRoot: string,
): string {
  return thread.codespaceName ? codespaceWorkspaceRoot(hostRoot, thread.codespaceName) : hostRoot;
}
export const CodespaceRepository = Schema.String.check(Schema.isPattern(/^[\w.-]+\/[\w.-]+$/));
export const CODESPACES_BLANK_REPOSITORY = "github/codespaces-blank";
export const CodespacesRequestId = Schema.String.check(
  Schema.isPattern(/^[a-zA-Z0-9][a-zA-Z0-9_-]{7,79}$/),
);

export class CodespacesError extends Schema.TaggedError<CodespacesError>()("CodespacesError", {
  code: Schema.Literals([
    "authentication",
    "permission",
    "quota",
    "busy",
    "configuration",
    "github",
    "bootstrap",
    "storage",
    "conflict",
  ]),
  message: Schema.String,
}) {}

/** The controller must use a fork-owned archive or an explicitly installed remote script. */
export const CodespacesConfiguration = Schema.Struct({
  releaseBaseUrl: Schema.String,
  archiveVersion: Schema.String,
  remoteScriptPath: Schema.String,
  /** Optional reverse-proxy URL with {name} and/or {port}; never a client's loopback URL. */
  publicUrlTemplate: Schema.String,
  /** Explicit opt-in to listen on the controller's private network instead of loopback. */
  networkAccess: Schema.Boolean,
  /** Explicit authorization for agents to manage billable Codespaces through MCP. */
  agentAccessEnabled: Schema.Boolean,
});
export type CodespacesConfiguration = typeof CodespacesConfiguration.Type;

export const Codespace = Schema.Struct({
  id: Schema.Int,
  name: CodespaceName,
  displayName: Schema.String,
  repository: Schema.String,
  branch: Schema.String,
  state: Schema.String,
  machine: Schema.String,
  webUrl: Schema.String,
  idleTimeoutMinutes: Schema.NullOr(Schema.Int),
  retentionMinutes: Schema.NullOr(Schema.Int),
});
export type Codespace = typeof Codespace.Type;
export const CodespacesOptionsInput = Schema.Struct({
  repository: Schema.optionalKey(CodespaceRepository),
  ref: Schema.optionalKey(TrimmedNonEmptyString),
});
export const CodespacesOptions = Schema.Struct({
  machines: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      displayName: Schema.String,
      cpus: Schema.Int,
      memoryBytes: Schema.Number,
    }),
  ),
  devcontainers: Schema.Array(Schema.Struct({ path: Schema.String, name: Schema.String })),
});
export type CodespacesOptions = typeof CodespacesOptions.Type;

const targetFields = { name: CodespaceName };
const requestFields = {
  clientRequestId: CodespacesRequestId,
  projectId: Schema.optionalKey(ProjectId),
};
export const CodespacesRunInput = Schema.Union([
  Schema.Struct({
    ...requestFields,
    action: Schema.Literal("create"),
    repository: Schema.optionalKey(CodespaceRepository),
    projectHost: Schema.optionalKey(Schema.Boolean),
    ref: Schema.optionalKey(TrimmedNonEmptyString),
    machine: TrimmedNonEmptyString,
    displayName: Schema.optionalKey(TrimmedNonEmptyString),
    devcontainerPath: Schema.optionalKey(TrimmedNonEmptyString),
    idleTimeoutMinutes: Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 240 })),
    retentionDays: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })),
  }),
  Schema.Struct({
    ...requestFields,
    ...targetFields,
    action: Schema.Literals(["start", "connect", "stop", "rebuild", "delete"]),
    force: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({
    ...requestFields,
    ...targetFields,
    action: Schema.Literal("update"),
    displayName: Schema.optionalKey(TrimmedNonEmptyString),
    machine: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
export type CodespacesRunInput = typeof CodespacesRunInput.Type;
export const CodespacesOperation = Schema.Struct({
  projectId: Schema.optionalKey(ProjectId),
  projectHost: Schema.optionalKey(Schema.Boolean),
  clientRequestId: CodespacesRequestId,
  action: Schema.Literals(["create", "start", "connect", "stop", "rebuild", "delete", "update"]),
  name: Schema.NullOr(CodespaceName),
  status: Schema.Literals(["running", "succeeded", "failed"]),
  stage: Schema.String,
  message: Schema.String,
  createdAt: Schema.String,
});
export type CodespacesOperation = typeof CodespacesOperation.Type;
export const CodespacesManagedEnvironment = Schema.Struct({
  name: CodespaceName,
  account: Schema.String,
  codespaceId: Schema.Int,
  environmentId: Schema.NullOr(EnvironmentId),
  localPort: Schema.Int,
  remotePort: Schema.Int,
  workspacePath: Schema.String,
  connected: Schema.Boolean,
  hostProjectId: Schema.optionalKey(ProjectId),
  hostRepository: Schema.optionalKey(CodespaceRepository),
  hostNumber: Schema.optionalKey(Schema.Int),
  tailnetReady: Schema.optionalKey(Schema.Boolean),
});
export type CodespacesManagedEnvironment = typeof CodespacesManagedEnvironment.Type;
export const CodespacesAuthorization = Schema.Struct({
  phase: Schema.Literals(["idle", "starting", "waiting", "succeeded", "failed"]),
  code: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export type CodespacesAuthorization = typeof CodespacesAuthorization.Type;
export const CodespacesAuthorizeInput = Schema.Struct({ cancel: Schema.Boolean });

export const CodespacesSnapshot = Schema.Struct({
  authorization: Schema.optionalKey(CodespacesAuthorization),
  bindingRevision: Schema.optionalKey(Schema.Number),
  projectBindings: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: CodespaceName, projectId: ProjectId })),
  ),
  configuration: CodespacesConfiguration,
  operations: Schema.Array(CodespacesOperation),
  environments: Schema.Array(CodespacesManagedEnvironment),
});
export type CodespacesSnapshot = typeof CodespacesSnapshot.Type;
export const CodespacesListResult = Schema.Struct({
  account: Schema.String,
  codespaces: Schema.Array(Codespace),
});
export const CodespacesPairInput = Schema.Struct({ name: CodespaceName, remote: Schema.Boolean });
export const CodespacesPairResult = Schema.Union([
  Schema.Struct({
    status: Schema.optionalKey(Schema.Literal("ready")),
    environmentId: EnvironmentId,
    label: Schema.String,
    httpBaseUrl: Schema.String,
    pairingCode: Schema.String,
    workspacePath: Schema.String,
  }),
  Schema.Struct({
    status: Schema.Literal("tailscale-authorization"),
    authorizationUrl: Schema.String,
  }),
]);

export type CodespacesPairResult = typeof CodespacesPairResult.Type;

export const CodespacesProjectInput = Schema.Struct({
  projectId: ProjectId,
  name: Schema.optionalKey(Schema.NullOr(CodespaceName)),
});
export const CodespacesBindInput = Schema.Struct({
  projectId: ProjectId,
  name: Schema.NullOr(CodespaceName),
  dismissSetupWarning: Schema.optionalKey(Schema.Boolean),
});
export const CodespacesProject = Schema.Struct({
  projectId: ProjectId,
  eligible: Schema.Boolean,
  reason: Schema.String,
  repository: Schema.String,
  ref: Schema.String,
  devcontainerPaths: Schema.Array(Schema.String),
  name: Schema.NullOr(CodespaceName),
  connected: Schema.Boolean,
  workspacePath: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reclaimableNames: Schema.optionalKey(Schema.Array(CodespaceName)),
  workspaceRoot: Schema.optionalKey(Schema.String),
  setupWarning: Schema.optionalKey(Schema.NullOr(Schema.String)),
  setupWarningDismissed: Schema.optionalKey(Schema.Boolean),
});
export type CodespacesProject = typeof CodespacesProject.Type;

export const CodespacesProjectTransfer = Schema.Struct({
  projectId: Schema.String,
  folder: Schema.String,
  ref: Schema.optionalKey(Schema.String),
  origin: Schema.optionalKey(Schema.String),
  devcontainerPath: Schema.optionalKey(Schema.String),
});
