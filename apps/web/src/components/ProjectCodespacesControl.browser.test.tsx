import "~/index.css";
import {
  EnvironmentId,
  ProjectId,
  type CodespacesConfiguration,
  type CodespacesProject,
  type CodespacesSnapshot,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { act, render } from "../../test/render";
import { expect, it, vi } from "vite-plus/test";
import { userEvent, page } from "vite-plus/test/browser";

const state = vi.hoisted(() => ({
  snapshot: null as CodespacesSnapshot | null,
  project: null as CodespacesProject | null,
  inventoryMissing: false,
  canManage: true,
  inventoryState: "Shutdown",
  run: vi.fn(),
  bind: vi.fn(),
  pair: vi.fn(),
  register: vi.fn(),
  authorize: vi.fn(),
  options: vi.fn(),
  openThread: vi.fn(),
  setPrompt: vi.fn(),
  configure:
    vi.fn<
      (input: {
        environmentId: EnvironmentId;
        input: CodespacesConfiguration;
      }) => Promise<AsyncResult.AsyncResult<CodespacesSnapshot, Error>>
    >(),
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [] })) as never,
  useEnvironment: (() => ({
    serverConfig: { environment: { capabilities: { codespaces: true } } },
  })) as never,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [{ id: "project", environmentId: "local", title: "Project" }]) as never,
}));
vi.mock(import("~/hooks/useHandleNewThread"), () => ({
  useNewThreadHandler: () => state.openThread,
}));
vi.mock(import("~/composerDraftStore"), async () => {
  const Schema = await import("effect/Schema");
  return {
    DraftId: Schema.String.pipe(Schema.brand("DraftId")),
    clearComposerDraftsEnvironment: vi.fn(),
    useComposerDraftStore: {
      getState: () => ({
        getComposerDraft: () => ({ prompt: "Existing request" }),
        setPrompt: state.setPrompt,
      }),
    } as never,
  };
});
vi.mock(import("~/state/codespaces"), async () => {
  const { Atom } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const denied = Atom.make(false);
  const command = (key: string) => ({
    key,
    permissionAtom: () => (state.canManage ? allowed : denied),
  });
  return {
    codespacesEnvironment: {
      run: command("run"),
      pair: command("pair"),
      bind: command("bind"),
      authorize: command("authorize"),
      configure: command("configure"),
      options: command("options"),
      project: () => "project",
      state: () => "state",
      list: () => "list",
    } as never,
  };
});
vi.mock(import("~/connection/onboarding"), async (original) => ({
  ...(await original()),
  connectPairing: { key: "register" } as never,
}));
vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: ((command: { key: keyof typeof state }) => state[command.key]) as never,
}));
vi.mock(import("~/state/query"), () => ({
  useEnvironmentQuery: ((kind: string) => ({
    data:
      kind === "project"
        ? state.project
        : kind === "state"
          ? state.snapshot
          : {
              account: "example",
              codespaces: state.inventoryMissing
                ? []
                : [
                    {
                      name: "computer",
                      displayName: "Cloud computer",
                      state: state.inventoryState,
                      machine: "basicLinux32gb",
                    },
                  ],
            },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));

import { ProjectCodespacesControl, CodespacesMenuItems } from "./ProjectCodespacesControl";
import { CodespacesSettings } from "./settings/CodespacesSettings";
import { Menu, MenuTrigger, MenuPopup } from "./ui/menu";
import { Button } from "./ui/button";

const local = EnvironmentId.make("local");
const projectId = ProjectId.make("project");
const view = () => (
  <CodespacesSettings
    environments={
      [
        {
          environmentId: local,
          label: "Host",
          serverConfig: { environment: { capabilities: { codespaces: true } } },
        },
      ] as never
    }
  />
);
const switchControl = (container: HTMLElement) =>
  container.querySelector<HTMLElement>('[role="switch"]')!;
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
};
function setup() {
  state.inventoryMissing = false;
  state.canManage = true;
  state.inventoryState = "Shutdown";
  for (const command of [
    state.run,
    state.bind,
    state.pair,
    state.register,
    state.authorize,
    state.options,
    state.configure,
    state.openThread,
    state.setPrompt,
  ])
    command.mockReset();
  state.snapshot = {
    configuration: {
      releaseBaseUrl: "",
      archiveVersion: "",
      remoteScriptPath: "",
      publicUrlTemplate: "",
      networkAccess: false,
      agentAccessEnabled: false,
    },
    operations: [],
    environments: [
      {
        name: "computer",
        account: "example",
        codespaceId: 1,
        environmentId: null,
        localPort: 1234,
        remotePort: 3773,
        workspacePath: "/workspaces",
        connected: false,
      },
    ],
  };
  state.project = {
    projectId,
    eligible: true,
    reason: "",
    repository: "",
    ref: "main",
    devcontainerPaths: [],
    name: null,
    connected: false,
  };
  state.run.mockResolvedValue(
    AsyncResult.success({
      action: "start",
      name: "computer",
      clientRequestId: "request-123",
      status: "running",
      stage: "accepted",
      message: "",
      createdAt: "2026-10-29T00:00:00Z",
    }),
  );
  state.bind.mockResolvedValue(AsyncResult.success(state.project));
  state.options.mockResolvedValue(
    AsyncResult.success({
      machines: [
        { name: "basicLinux32gb", displayName: "2 cores", cpus: 2, memoryBytes: 8000000000 },
        { name: "standardLinux32gb", displayName: "4 cores", cpus: 4, memoryBytes: 16000000000 },
      ],
      devcontainers: [],
    }),
  );
  state.openThread.mockResolvedValue({ draftId: "draft-123", threadId: "thread-123" });
}

it("creates a blank computer from settings before any project is attached", async () => {
  setup();
  await using screen = await render(view());
  await userEvent.click(screen.getByRole("button", { name: "New Codespace", exact: true }));
  await userEvent.click(screen.getByRole("button", { name: "Create blank computer" }));
  await userEvent.click(page.getByRole("button", { name: "Create computer", exact: true }));
  expect(state.options).toHaveBeenCalledWith({ environmentId: local, input: {} });
  expect(state.run).toHaveBeenCalledWith({
    environmentId: local,
    input: expect.objectContaining({ action: "create", machine: "basicLinux32gb" }),
  });
  expect(state.run.mock.calls[0]![0].input).not.toHaveProperty("projectId");
  expect(state.run.mock.calls[0]![0].input).not.toHaveProperty("repository");
  expect(state.run.mock.calls[0]![0].input).not.toHaveProperty("devcontainerPath");
});

it("creates a dedicated Codespace from Run on when a computer already exists", async () => {
  setup();
  await using screen = await render(
    <Menu>
      <MenuTrigger render={<Button />}>Run on</MenuTrigger>
      <MenuPopup>
        <CodespacesMenuItems environmentId={local} projectId={projectId} allowCreate />
      </MenuPopup>
    </Menu>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Run on" }));
  await expect.element(page.getByRole("menuitem", { name: /Cloud computer/ })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: "New Codespace" }));
  await userEvent.click(page.getByRole("menuitem", { name: "2 cores" }));
  expect(state.run).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("menuitem", { name: "Create Codespace · 2 cores" }));
  expect(state.run).toHaveBeenCalledWith({
    environmentId: local,
    input: expect.objectContaining({ action: "create", projectId, machine: "basicLinux32gb" }),
  });
});

it("hides computers attached to other projects from Run on", async () => {
  setup();
  state.snapshot = {
    ...state.snapshot!,
    projectBindings: [{ name: "computer", projectId: ProjectId.make("other-project") }],
  };
  await using screen = await render(
    <Menu>
      <MenuTrigger render={<Button />}>Run on</MenuTrigger>
      <MenuPopup>
        <CodespacesMenuItems environmentId={local} projectId={projectId} allowCreate />
      </MenuPopup>
    </Menu>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Run on" }));
  await expect
    .element(page.getByRole("menuitem", { name: /Cloud computer/ }))
    .not.toBeInTheDocument();
  await expect.element(page.getByRole("menuitem", { name: "New Codespace" })).toBeEnabled();
});

it("adds a repo-backed host from the composer", async () => {
  setup();
  state.project = { ...state.project!, repository: "example/project" };
  await using screen = await render(
    <Menu>
      <MenuTrigger render={<Button />}>Run on</MenuTrigger>
      <MenuPopup>
        <CodespacesMenuItems environmentId={local} projectId={projectId} allowCreate />
      </MenuPopup>
    </Menu>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Run on" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Add GitHub Codespace" }));
  await userEvent.click(page.getByRole("menuitem", { name: "2 cores" }));
  await userEvent.click(page.getByRole("menuitem", { name: /Create Codespace/ }));
  expect(state.options).toHaveBeenCalledWith({
    environmentId: local,
    input: { repository: "example/project" },
  });
  expect(state.run).toHaveBeenCalledWith({
    environmentId: local,
    input: expect.objectContaining({
      action: "create",
      projectId,
      projectHost: true,
      machine: "basicLinux32gb",
    }),
  });
  expect(state.bind).not.toHaveBeenCalled();
});

it("shows numbered hosts for this project and pairs the saved environment directly", async () => {
  setup();
  state.inventoryState = "Available";
  const remote = EnvironmentId.make("codespace-environment");
  const host = {
    ...state.snapshot!.environments[0]!,
    hostProjectId: projectId,
    hostRepository: "example/project",
    hostNumber: 1,
    environmentId: remote,
  };
  state.snapshot = {
    ...state.snapshot!,
    environments: [
      host,
      { ...host, name: "second", hostNumber: 2 },
      { ...host, name: "other", hostNumber: 3, hostProjectId: ProjectId.make("other-project") },
    ],
  };
  state.pair
    .mockResolvedValueOnce(
      AsyncResult.success({
        status: "tailscale-authorization",
        authorizationUrl: "https://login.tailscale.com/a/dummy",
      }),
    )
    .mockResolvedValueOnce(
      AsyncResult.success({
        status: "ready",
        environmentId: remote,
        httpBaseUrl: "https://project.tailnet.ts.net",
        pairingCode: "dummy-credential",
      }),
    );
  state.register.mockResolvedValue(AsyncResult.success(remote));
  await using screen = await render(
    <Menu>
      <MenuTrigger render={<Button />}>Run on</MenuTrigger>
      <MenuPopup>
        <CodespacesMenuItems environmentId={local} projectId={projectId} allowCreate />
      </MenuPopup>
    </Menu>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Run on" }));
  const first = page.getByRole("menuitem", { name: /GitHub Codespace 1/ });
  await expect.element(page.getByRole("menuitem", { name: /GitHub Codespace 2/ })).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: /GitHub Codespace 3/ }))
    .not.toBeInTheDocument();
  await userEvent.click(first);
  await expect
    .element(page.getByRole("menuitem", { name: "Authorize in Tailscale, then pair again" }))
    .toHaveAttribute("href", "https://login.tailscale.com/a/dummy");
  await userEvent.click(first);
  expect(state.register).toHaveBeenCalledWith({
    host: "https://project.tailnet.ts.net",
    expectedEnvironmentId: remote,
    pairingCode: "dummy-credential",
  });
  expect(state.bind).not.toHaveBeenCalled();
  expect(document.body.textContent).not.toContain("dummy-credential");
});

it("offers a reclaimable computer in the picker used by scheduled tasks", async () => {
  setup();
  state.snapshot = {
    ...state.snapshot!,
    projectBindings: [{ name: "computer", projectId: ProjectId.make("removed-project") }],
  };
  state.project = { ...state.project!, reclaimableNames: ["computer"] };
  await using screen = await render(
    <Menu>
      <MenuTrigger render={<Button />}>Run on</MenuTrigger>
      <MenuPopup>
        <CodespacesMenuItems environmentId={local} projectId={projectId} />
      </MenuPopup>
    </Menu>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Run on" }));
  await expect.element(page.getByRole("menuitem", { name: /Cloud computer/ })).toBeVisible();
  await expect
    .element(page.getByRole("menuitem", { name: "New Codespace" }))
    .not.toBeInTheDocument();
});

it.each([
  ["Shutdown", false],
  ["Available", false],
  ["Available", true],
] as const)("selects a computer in state %s with connected=%s", async (status, connected) => {
  setup();
  state.inventoryState = status;
  state.snapshot = {
    ...state.snapshot!,
    environments: state.snapshot!.environments.map((entry) => ({ ...entry, connected })),
  };
  await using screen = await render(
    <Menu>
      <MenuTrigger render={<Button />}>Run on</MenuTrigger>
      <MenuPopup>
        <CodespacesMenuItems environmentId={local} projectId={projectId} />
      </MenuPopup>
    </Menu>,
  );
  await userEvent.click(screen.getByRole("button", { name: "Run on" }));
  await expect.element(page.getByRole("menuitem", { name: /Cloud computer/ })).toBeVisible();
  await userEvent.click(page.getByRole("menuitem", { name: /Cloud computer/ }));
  if (connected) {
    expect(state.bind).toHaveBeenCalledWith({
      environmentId: local,
      input: { name: "computer", projectId },
    });
    expect(state.run).not.toHaveBeenCalled();
  } else {
    expect(state.run).toHaveBeenCalledWith({
      environmentId: local,
      input: expect.objectContaining({
        action: status === "Shutdown" ? "start" : "connect",
        name: "computer",
        projectId,
      }),
    });
  }
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("dismisses a setup warning without losing the binding and offers restoration", async () => {
  setup();
  state.project = {
    ...state.project!,
    name: "computer",
    setupWarning: "Project added. Setup exceeded its memory limit.",
    setupWarningDismissed: false,
  };
  const projectView = () => (
    <ProjectCodespacesControl environmentId={local} projectId={projectId} />
  );
  await using screen = await render(projectView());
  await userEvent.click(screen.getByRole("button", { name: "Don't warn again for this project" }));
  expect(state.bind).toHaveBeenCalledWith({
    environmentId: local,
    input: { projectId, name: "computer", dismissSetupWarning: true },
  });
  state.project = { ...state.project, setupWarningDismissed: true };
  await screen.rerender(projectView());
  await expect.element(screen.getByRole("button", { name: "Show setup warnings" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Show setup warnings" }));
  expect(state.bind).toHaveBeenLastCalledWith({
    environmentId: local,
    input: { projectId, name: "computer", dismissSetupWarning: false },
  });
});

it("opens an unsent cloud setup draft while preserving existing text", async () => {
  setup();
  await using screen = await render(
    <ProjectCodespacesControl environmentId={local} projectId={projectId} />,
  );
  await userEvent.click(screen.getByRole("button", { name: "Prepare cloud setup" }));
  expect(state.setPrompt).toHaveBeenCalledWith(
    "draft-123",
    expect.stringContaining("Existing request\n\nMake this project compatible"),
  );
  expect(state.run).not.toHaveBeenCalled();
});

it.each(["ack-first", "subscription-first"] as const)(
  "reconciles the optimistic agent toggle with %s delivery",
  async (order) => {
    setup();
    const save = deferred<AsyncResult.AsyncResult<CodespacesSnapshot, Error>>();
    state.configure.mockReturnValue(save.promise);
    await using screen = await render(view());
    await act(async () => switchControl(screen.container).click());
    expect(switchControl(screen.container).getAttribute("aria-checked")).toBe("true");
    expect(switchControl(screen.container).matches('[aria-disabled="true"]')).toBe(true);
    const saved = {
      ...state.snapshot!,
      configuration: { ...state.snapshot!.configuration, agentAccessEnabled: true },
    };
    if (order === "ack-first") {
      await act(async () => save.resolve(AsyncResult.success(saved)));
      expect(switchControl(screen.container).getAttribute("aria-checked")).toBe("true");
    }
    state.snapshot = saved;
    await screen.rerender(view());
    state.snapshot = {
      ...saved,
      configuration: { ...saved.configuration, agentAccessEnabled: false },
    };
    await screen.rerender(view());
    if (order === "subscription-first") {
      await act(async () => save.resolve(AsyncResult.success(saved)));
    }
    expect(switchControl(screen.container).getAttribute("aria-checked")).toBe("false");
  },
);

it("rolls back failed agent access saves and allows retry", async () => {
  setup();
  const save = deferred<AsyncResult.AsyncResult<CodespacesSnapshot, Error>>();
  state.configure.mockReturnValue(save.promise);
  await using screen = await render(view());
  await act(async () => switchControl(screen.container).click());
  await act(async () =>
    save.resolve(AsyncResult.failure(Cause.fail(new Error("Permission denied")))),
  );
  expect(switchControl(screen.container).getAttribute("aria-checked")).toBe("false");
  expect(switchControl(screen.container).matches('[aria-disabled="true"]')).toBe(false);
  expect(screen.container.querySelector('[role="status"]')?.textContent).toBe("Permission denied");
});

it("management rebuild waits for confirmation and preserves cancellation", async () => {
  setup();
  await using screen = await render(view());
  await userEvent.click(
    screen.getByRole("button", { name: "Rebuild Cloud computer", exact: true }),
  );
  expect(state.run).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
  expect(state.run).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "Rebuild Cloud computer", exact: true }),
  );
  await userEvent.click(page.getByRole("button", { name: "Rebuild computer", exact: true }));
  expect(state.run).toHaveBeenCalledWith({
    environmentId: local,
    input: expect.objectContaining({ action: "rebuild", name: "computer" }),
  });
  expect(state.run.mock.calls[0]![0].input).not.toHaveProperty("force");
});

it("management updates name and stopped machine without starting compute", async () => {
  setup();
  await using screen = await render(view());
  await userEvent.click(screen.getByRole("button", { name: "Rename Cloud computer", exact: true }));
  await userEvent.fill(
    page.getByRole("textbox", { name: "Computer name", exact: true }),
    "Build computer",
  );
  await userEvent.click(page.getByRole("button", { name: "Save name", exact: true }));
  expect(state.run).toHaveBeenLastCalledWith({
    environmentId: local,
    input: expect.objectContaining({
      action: "update",
      name: "computer",
      displayName: "Build computer",
    }),
  });
  await userEvent.click(
    screen.getByRole("button", { name: "Change machine for Cloud computer", exact: true }),
  );
  await userEvent.click(page.getByRole("combobox", { name: "Machine", exact: true }));
  await userEvent.click(page.getByRole("option", { name: "4 cores", exact: true }));
  expect(state.run).toHaveBeenCalledTimes(1);
  await userEvent.click(page.getByRole("button", { name: "Change machine", exact: true }));
  expect(state.run).toHaveBeenLastCalledWith({
    environmentId: local,
    input: expect.objectContaining({
      action: "update",
      name: "computer",
      machine: "standardLinux32gb",
    }),
  });
  expect(state.run.mock.calls.every(([call]) => call.input.action === "update")).toBe(true);
});

it.each([true, false])(
  "management guards running machines with lifecycle access %s",
  async (canManage) => {
    setup();
    state.canManage = canManage;
    state.inventoryState = "Available";
    await using screen = await render(view());
    await expect
      .element(
        screen.getByRole("button", { name: "Change machine for Cloud computer", exact: true }),
      )
      .toBeDisabled();
    if (!canManage) {
      for (const name of ["Rename Cloud computer", "Rebuild Cloud computer"]) {
        await expect.element(screen.getByRole("button", { name, exact: true })).toBeDisabled();
      }
    }
    expect(state.run).not.toHaveBeenCalled();
  },
);
