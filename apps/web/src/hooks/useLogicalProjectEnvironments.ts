import { useMessages } from "gt-react";
import { projectCodespaceLabel } from "@t3tools/client-runtime/codespaces-presentation";
import { codespacesEnvironment } from "../state/codespaces";
import { useEnvironmentQuery } from "../state/query";
import { availableScratchWorkspaceRoot } from "@t3tools/client-runtime/operations/projects";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  type EnvironmentId,
  type ProjectId,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";

import type { EnvironmentOption } from "../components/BranchToolbar.logic";
import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { useProjects } from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { useClientSettings } from "./useSettings";

export function useLogicalProjectEnvironments(
  activeProject: EnvironmentProject | null,
  scratchDraft: boolean,
): readonly EnvironmentOption[] {
  const { environments } = useEnvironments();
  const allProjects = useProjects();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);

  const messages = useMessages();
  const activeEnvironment = environments.find(
    (entry) => entry.environmentId === activeProject?.environmentId,
  );
  const primary = environments.find((entry) => entry.environmentId === primaryEnvironmentId);
  const controller = activeEnvironment?.serverConfig?.environment.capabilities.codespaces
    ? activeEnvironment
    : primary?.serverConfig?.environment.capabilities.codespaces
      ? primary
      : null;
  const codespaces = useEnvironmentQuery(
    controller
      ? codespacesEnvironment.state({ environmentId: controller.environmentId, input: undefined })
      : null,
  );
  if (!activeProject) return [];
  const hosts = codespaces.data?.environments.filter((entry) => entry.hostProjectId) ?? [];
  const currentHost = hosts.find((entry) => entry.environmentId === activeProject.environmentId);
  const ownerProjectId =
    currentHost?.hostProjectId ??
    (activeProject.environmentId === controller?.environmentId ? activeProject.id : null);
  const assigned = hosts.filter(
    (entry) =>
      entry.hostProjectId === ownerProjectId &&
      (!currentHost || entry.account === currentHost.account),
  );
  const environmentById = new Map(
    environments.map((environment) => [environment.environmentId, environment]),
  );
  const envs: EnvironmentOption[] = [];
  const pushEnvironment = (environmentId: EnvironmentId, projectId: ProjectId | null) => {
    const environment = environmentById.get(environmentId) ?? null;
    const dedicated = assigned.find((entry) => entry.environmentId === environmentId);
    envs.push({
      environmentId,
      projectId,
      label: dedicated
        ? projectCodespaceLabel(dedicated, assigned, messages)
        : (environment?.label ?? environmentId),
      isPrimary: environmentId === primaryEnvironmentId,
      pinned: environment?.pinned === true,
      machine: resolveEnvironmentMachineKind(environment?.serverConfig ?? null),
    });
  };
  if (scratchDraft) {
    for (const environment of environments) {
      if (environment.serverConfig?.environment.capabilities.dedicatedCodespaceHost) continue;
      const scratchRoot = availableScratchWorkspaceRoot(
        environment.connection.phase,
        environment.serverConfig,
      );
      if (scratchRoot === null && environment.environmentId !== activeProject.environmentId)
        continue;
      const scratchProject =
        environment.environmentId === activeProject.environmentId
          ? activeProject
          : allProjects.find(
              (p) =>
                p.environmentId === environment.environmentId && isScratchProject(p, scratchRoot),
            );
      pushEnvironment(environment.environmentId, scratchProject?.id ?? null);
    }
  } else {
    const logicalKey = deriveLogicalProjectKeyFromSettings(activeProject, projectGroupingSettings);
    const seen = new Set<string>();
    for (const p of allProjects) {
      if (seen.has(p.environmentId)) continue;
      const host = hosts.find((entry) => entry.environmentId === p.environmentId);
      const isActive = p.id === activeProject.id && p.environmentId === activeProject.environmentId;
      const destination = environmentById.get(p.environmentId);
      if (
        !isActive &&
        !host &&
        destination?.serverConfig?.environment.capabilities.dedicatedCodespaceHost
      )
        continue;
      if (
        host &&
        !isActive &&
        (!assigned.includes(host) ||
          environmentById.get(p.environmentId)?.connection.phase !== "connected")
      )
        continue;
      const isDedicatedOwner =
        currentHost &&
        p.environmentId === controller?.environmentId &&
        p.id === currentHost.hostProjectId;
      if (
        !isActive &&
        !host &&
        !isDedicatedOwner &&
        deriveLogicalProjectKeyFromSettings(p, projectGroupingSettings) !== logicalKey
      )
        continue;
      seen.add(p.environmentId);
      pushEnvironment(p.environmentId, p.id);
    }
  }
  envs.sort((a, b) => {
    const aPinned = a.pinned === true;
    const bPinned = b.pinned === true;
    if (aPinned !== bPinned) return aPinned ? -1 : 1;
    if (a.isPrimary !== b.isPrimary) return a.isPrimary ? -1 : 1;
    return a.label.localeCompare(b.label) || a.environmentId.localeCompare(b.environmentId);
  });
  return envs;
}
