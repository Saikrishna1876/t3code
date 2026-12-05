import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render as renderUi } from "../../test/render";

const state = vi.hoisted(() => ({
  worktreePath: "/tmp/worktree" as string | null,
  codespacesSupported: false,
  canManageCodespaces: true,
  codespaceName: null as string | null,
  codespaceEligible: true,
  inventoryPending: false,
  prompt: "Existing request",
  setPrompt: vi.fn(),
  showContextMenu: vi.fn(),
  writeTextToClipboard: vi.fn(),
}));

vi.mock(import("../hooks/useHandleNewThread"), () => ({ useNewThreadHandler: () => vi.fn() }));
vi.mock(import("../localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({ contextMenu: { show: state.showContextMenu } })) as never,
}));
vi.mock(import("../hooks/useCopyToClipboard"), async (original) => ({
  ...(await original()),
  writeTextToClipboard: state.writeTextToClipboard,
}));
vi.mock(import("./BranchToolbarBranchSelector"), () => ({
  BranchToolbarBranchSelector: (() => null) as never,
}));
vi.mock(import("./AddProjectToMachineDialog"), () => ({
  openAddProjectToMachine: vi.fn(),
}));
vi.mock(import("../hooks/useAddProjectTargets"), () => ({
  useAddProjectTargets: () => [],
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useProject: (() => ({ id: "project", workspaceRoot: "/tmp/project" })) as never,
  useThreadShellsForProjectRefs: () => [],
  useThreadShell: (() => ({ codespaceName: state.codespaceName })) as never,
}));

vi.mock(import("../composerDraftStore"), async () => {
  const Schema = await import("effect/Schema");
  return {
    clearComposerDraftsEnvironment: vi.fn(),
    DraftId: Schema.String.pipe(Schema.brand("DraftId")),
    useComposerDraftStore: Object.assign(
      (select: (store: unknown) => unknown) =>
        select({
          getDraftThreadByRef: () => null,
          getDraftThread: () => ({ codespaceName: state.codespaceName }),
          setDraftThreadContext: vi.fn(),
        }),
      {
        getState: () => ({
          getComposerDraft: () => ({ prompt: state.prompt }),
          setPrompt: state.setPrompt,
        }),
      },
    ) as never,
  };
});
vi.mock(import("../state/environments"), () => ({
  useEnvironments: (() => ({ environments: [] })) as never,
  useEnvironment: (() => ({
    serverConfig: { environment: { capabilities: { codespaces: state.codespacesSupported } } },
  })) as never,
}));
vi.mock(import("../state/codespaces"), async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const denied = Atom.make(false);
  return {
    codespacesEnvironment: {
      authorize: { permissionAtom: () => (state.canManageCodespaces ? allowed : denied) },
      bind: { permissionAtom: () => (state.canManageCodespaces ? allowed : denied) },
      run: { permissionAtom: () => (state.canManageCodespaces ? allowed : denied) },
      pair: { permissionAtom: () => (state.canManageCodespaces ? allowed : denied) },
      project: () => "project",
      state: () => "state",
      list: () => "list",
    } as never,
  };
});
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((kind: string | null) => ({
    data:
      kind === "project"
        ? {
            eligible: state.codespaceEligible,
            repository: "owner/repo",
            ref: "main",
            name: state.codespaceName,
            connected: Boolean(state.codespaceName),
            devcontainerPaths: [".devcontainer/devcontainer.json"],
          }
        : kind === "list" && !state.inventoryPending
          ? {
              codespaces: state.codespaceName
                ? [
                    {
                      name: state.codespaceName,
                      displayName: "Cloud computer",
                      repository: "owner/repo",
                      branch: "main",
                      state: "Available",
                    },
                  ]
                : [],
            }
          : kind === "state"
            ? {
                operations: [],
                environments: [],
                configuration: { agentAccessEnabled: false },
              }
            : null,
    error: null,
    isPending: kind === "list" && state.inventoryPending,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: () => vi.fn(),
}));

import { BranchToolbar } from "./BranchToolbar";

function setup() {
  state.codespacesSupported = false;
  state.canManageCodespaces = true;
  state.codespaceName = null;
  state.codespaceEligible = true;
  state.inventoryPending = false;
}

function render(
  props: Partial<ComponentProps<typeof BranchToolbar>>,
  { worktreePath = "/tmp/worktree" }: { worktreePath?: string | null } = {},
) {
  state.worktreePath = worktreePath;
  state.showContextMenu.mockReset().mockResolvedValue("copy-path");
  state.writeTextToClipboard.mockReset().mockResolvedValue(true);
  return renderUi(
    <BranchToolbar
      layout="panel"
      panelSection="workspace"
      environmentId={EnvironmentId.make("local")}
      threadId={ThreadId.make("thread")}
      projectId={ProjectId.make("project")}
      worktreePath={state.worktreePath}
      isServerThread
      showGitControls
      envMode="local"
      envLocked={false}
      startFromOrigin={false}
      onStartFromOriginChange={vi.fn()}
      onEnvModeChange={vi.fn()}
      {...props}
    />,
  );
}

it("keeps an existing thread on its creation environment", async () => {
  setup();
  const onEnvironmentChange = vi.fn();
  await using screen = await render({
    onEnvironmentChange,
    availableEnvironments: ["local", "remote"].map((id) => ({
      environmentId: EnvironmentId.make(id),
      projectId: ProjectId.make("project"),
      label: id,
      isPrimary: id === "local",
      machine: "server",
    })),
  });
  const trigger = screen.container.querySelector("button")!;
  expect(trigger.textContent).toBe("local");
  expect(screen.container.querySelectorAll("button")).toHaveLength(1);

  // A ctrl-click is a macOS secondary click; it must not open the menu.
  await act(async () => {
    trigger.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, ctrlKey: true }));
  });
  expect(document.querySelector('[role="menu"]')).toBeNull();

  await userEvent.click(trigger);
  await expect
    .element(page.getByRole("menuitemradio", { name: "New worktree" }))
    .toHaveAttribute("aria-disabled", "true");
  await expect
    .element(page.getByRole("menuitemradio", { name: "remote" }))
    .toHaveAttribute("aria-disabled", "true");
  expect(onEnvironmentChange).not.toHaveBeenCalled();
});

it("shows a started thread's primary machine as a static label in the composer", async () => {
  setup();
  await using screen = await render({
    layout: "composer",
    showGitControls: false,
    availableEnvironments: ["local", "remote"].map((id) => ({
      environmentId: EnvironmentId.make(id),
      projectId: ProjectId.make("project"),
      label: id,
      isPrimary: id === "local",
      machine: "server",
    })),
  });
  expect(screen.container.textContent).toBe("local");
  expect(screen.container.querySelector("button")).toBeNull();
});

it.each([
  ["local", null, "/tmp/project"],
  ["worktree", null, null],
  ["worktree", "/tmp/worktree", "/tmp/worktree"],
  ["worktree", "C:/repo/worktree", String.raw`C:\repo\worktree`],
] as const)(
  "copies only an existing workspace path with mode %s and worktree %s",
  async (envMode, worktreePath, copiedPath) => {
    setup();
    await using screen = await render({ envMode }, { worktreePath });
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true });
    await act(async () => {
      screen.container.querySelector('[aria-label^="Run context:"]')!.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(copiedPath !== null);
    if (copiedPath === null) {
      expect(state.showContextMenu).not.toHaveBeenCalled();
      expect(state.writeTextToClipboard).not.toHaveBeenCalled();
    } else {
      await vi.waitFor(() =>
        expect(state.writeTextToClipboard).toHaveBeenCalledWith(
          copiedPath,
          expect.objectContaining({ target: "workspace path" }),
        ),
      );
    }
  },
);

it("does not offer generic Codespace creation in a single-host picker", async () => {
  setup();
  state.codespacesSupported = true;
  await using screen = await render({
    availableEnvironments: [
      {
        environmentId: EnvironmentId.make("local"),
        projectId: ProjectId.make("project"),
        label: "Local host",
        isPrimary: true,
        machine: "server",
      },
    ],
  });
  await userEvent.click(screen.getByRole("button", { name: /^Run context:/ }));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].some((entry) =>
      entry.textContent?.includes("Codespace…"),
    ),
  ).toBe(false);
  expect(state.setPrompt).not.toHaveBeenCalled();
});

it("lets a paired client choose worktrees without exposing lifecycle actions", async () => {
  setup();
  state.codespacesSupported = true;
  state.codespaceName = "project-space";
  state.canManageCodespaces = false;
  await using screen = await render(
    {
      availableEnvironments: [
        {
          environmentId: EnvironmentId.make("local"),
          projectId: ProjectId.make("project"),
          label: "Local host",
          isPrimary: true,
          machine: "server",
        },
      ],
    },
    { worktreePath: null },
  );
  expect(screen.container.textContent).toContain("Cloud computer");
  await userEvent.click(screen.getByRole("button", { name: /^Run context:/ }));
  await expect
    .element(page.getByRole("menuitemradio", { name: "New worktree" }))
    .not.toHaveAttribute("aria-disabled", "true");
  expect(
    [...document.querySelectorAll('[role="menuitem"]')].some((item) =>
      item.textContent?.includes("Work locally"),
    ),
  ).toBe(false);
});

it.each([false, true])(
  "shows a paired client's bound Codespace in the composer with picker %s",
  async (interactive) => {
    setup();
    state.codespacesSupported = true;
    state.codespaceName = "project-space";
    state.canManageCodespaces = false;
    await using screen = await render(
      {
        layout: "composer",
        showGitControls: false,
        ...(interactive ? { onEnvironmentChange: vi.fn() } : {}),
        availableEnvironments: ["local", "remote"].map((id) => ({
          environmentId: EnvironmentId.make(id),
          projectId: ProjectId.make("project"),
          label: id,
          isPrimary: id === "local",
          machine: "server",
        })),
      },
      { worktreePath: null },
    );
    expect(screen.container.textContent).toContain("Cloud computer");
    expect(screen.container.querySelector('button[aria-label="Run on"]')).toBeNull();
  },
);

it("allows worktree selection for an unstarted server thread bound to a Codespace", async () => {
  setup();
  state.codespacesSupported = true;
  state.codespaceName = "project-space";
  await using screen = await render(
    { envMode: "worktree", envLocked: false },
    { worktreePath: null },
  );
  await expect.element(screen.getByRole("button", { name: /^Run context:/ })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: /^Run context:/ }));
  await expect
    .element(page.getByRole("menuitemradio", { name: "New worktree" }))
    .toHaveAttribute("aria-checked", "true");
  await expect
    .element(page.getByRole("menuitemradio", { name: "New worktree" }))
    .not.toHaveAttribute("aria-disabled", "true");
});
