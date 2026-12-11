import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_TERMINAL_ID,
  EnvironmentId,
  type ProjectScript,
  ThreadId,
} from "@t3tools/contracts";

import {
  EMPTY_TERMINAL_SESSION_STATE,
  type KnownTerminalSession,
} from "@t3tools/client-runtime/state/terminal";

import { getTerminalLabel } from "@t3tools/shared/terminalLabels";

import { menuActionsFromAppBarItems } from "../../components/ui/menuActionItems";
import {
  buildThreadTerminalMenu,
  nextOpenTerminalId,
  pickTerminalIdForBootstrap,
  previousLiveTerminalId,
  type TerminalMenuSession,
} from "./terminalMenu";

function makeMenuSession(input: {
  readonly terminalId: string;
  readonly status: TerminalMenuSession["status"];
}): TerminalMenuSession {
  return {
    terminalId: input.terminalId,
    cwd: null,
    status: input.status,
    hasRunningSubprocess: false,
    displayLabel: getTerminalLabel(input.terminalId),
    updatedAt: null,
  };
}

describe("nextOpenTerminalId", () => {
  it("avoids the mounted primary tab when the session list is still empty", () => {
    expect(
      nextOpenTerminalId({
        listedTerminalIds: [],
        activeRouteTerminalId: DEFAULT_TERMINAL_ID,
      }),
    ).toBe("term-2");
  });
});

describe("previousLiveTerminalId", () => {
  it("prefers the nearest live session below the exited id", () => {
    expect(
      previousLiveTerminalId({
        sessions: [
          makeMenuSession({ terminalId: DEFAULT_TERMINAL_ID, status: "running" }),
          makeMenuSession({ terminalId: "term-2", status: "running" }),
          makeMenuSession({ terminalId: "term-3", status: "exited" }),
          makeMenuSession({ terminalId: "term-4", status: "running" }),
        ],
        exitedTerminalId: "term-3",
      }),
    ).toBe("term-2");
  });
});

it("bootstraps on the selected computer while retaining terminals on other computers", () => {
  const remoteRoot = "/repo/.git/t3-codespaces/cloud";
  const session = (terminalId: string, cwd: string): KnownTerminalSession => ({
    target: {
      environmentId: EnvironmentId.make("host"),
      threadId: ThreadId.make("thread"),
      terminalId,
    },
    state: {
      ...EMPTY_TERMINAL_SESSION_STATE,
      status: "running",
      summary: {
        threadId: ThreadId.make("thread"),
        terminalId,
        cwd,
        worktreePath: null,
        status: "running",
        pid: 123,
        exitCode: null,
        exitSignal: null,
        hasRunningSubprocess: false,
        label: terminalId,
        updatedAt: "2026-11-06T00:00:00.000Z",
      },
    },
  });
  const host = session("term-1", "/repo");
  const remote = session("term-3", remoteRoot);
  expect(
    pickTerminalIdForBootstrap({ sessions: [host], workspaceRoot: remoteRoot, canOperate: false }),
  ).toBeNull();
  expect(
    pickTerminalIdForBootstrap({ sessions: [host], workspaceRoot: remoteRoot, canOperate: true }),
  ).toBe("term-2");
  expect(
    pickTerminalIdForBootstrap({
      sessions: [host, remote],
      workspaceRoot: remoteRoot,
      canOperate: true,
    }),
  ).toBe("term-3");
  expect(
    pickTerminalIdForBootstrap({
      sessions: [host, remote],
      workspaceRoot: "/repo",
      canOperate: true,
    }),
  ).toBe("term-1");
  expect(
    pickTerminalIdForBootstrap({
      sessions: [host, remote],
      workspaceRoot: remoteRoot,
      canOperate: false,
    }),
  ).toBe("term-3");
});

describe("buildThreadTerminalMenu", () => {
  const scripts: ReadonlyArray<ProjectScript> = [
    {
      id: "setup",
      name: "Setup Worktree",
      command: "bash scripts/t3-setup.sh",
      icon: "configure",
      runOnWorktreeCreate: true,
    },
    {
      id: "archive",
      name: "Archive Worktree",
      command: "bash scripts/t3-archive.sh",
      icon: "configure",
      runOnWorktreeCreate: false,
      runOnSettle: true,
    },
  ];

  it("places terminal sessions and Open new terminal before project scripts", () => {
    const menu = buildThreadTerminalMenu({
      canOpenTerminal: true,
      canOperateTerminal: true,
      projectScripts: scripts,
      terminalSessions: [makeMenuSession({ terminalId: DEFAULT_TERMINAL_ID, status: "running" })],
      onOpenTerminal: () => {},
      onOpenNewTerminal: () => {},
      onRunProjectScript: async () => {},
    });

    expect(menu).not.toBeNull();
    expect(menu!.items.map((section) => section.id)).toEqual(["terminals", "scripts"]);
    expect(menuActionsFromAppBarItems(menu!.items).map((action) => action.id)).toEqual([
      `terminal-${DEFAULT_TERMINAL_ID}`,
      "terminal-new",
      "script-setup",
      "script-archive",
    ]);
  });

  it("places Open new terminal before the empty project scripts placeholder", () => {
    const menu = buildThreadTerminalMenu({
      canOpenTerminal: true,
      canOperateTerminal: true,
      projectScripts: [],
      terminalSessions: [],
      onOpenTerminal: () => {},
      onOpenNewTerminal: () => {},
      onRunProjectScript: async () => {},
    });

    expect(menu).not.toBeNull();
    expect(menuActionsFromAppBarItems(menu!.items).map((action) => action.id)).toEqual([
      "terminal-new",
      "script-none",
    ]);
  });
});
