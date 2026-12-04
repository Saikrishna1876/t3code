import { EnvironmentId } from "@t3tools/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(),
  run: vi.fn(),
  query: vi.fn(),
  refresh: vi.fn(),
}));
const environmentId = EnvironmentId.make("fixture-controller");

vi.mock("react-native", () => ({
  Alert: { alert: mocks.confirm },
  Linking: {},
  Pressable: ({ children }: { children?: ReactNode }) => children,
  Switch: () => null,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@effect/atom-react", () => ({ useAtomValue: () => true }));
vi.mock("../../components/ui/AppText", () => ({
  AppText: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  AppTextInput: () => null,
}));
vi.mock("../../components/ui/AppSymbol", () => ({ SymbolView: () => null }));
vi.mock("../../components/ui/Menu", () => ({ Menu: () => null }));
vi.mock("../../components/ui/Button", () => ({
  Button: (props: { label: string; onPress: () => void; disabled?: boolean }) => (
    <button disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../settings/components/SettingsSection", () => ({
  SettingsSection: ({ children }: { children?: ReactNode }) => children,
}));
vi.mock("../../state/environments", () => ({
  useEnvironments: () => ({
    environments: [
      {
        environmentId,
        label: "Fixture controller",
        serverConfig: { environment: { capabilities: { codespaces: true } } },
      },
    ],
  }),
}));
vi.mock("../../state/entities", () => ({ useProjects: () => [] }));
vi.mock("../../state/codespaces", () => ({
  codespacesEnvironment: {
    state: () => "state",
    list: () => "list",
    run: { permissionAtom: () => null },
  },
}));
vi.mock("../../state/query", () => ({ useEnvironmentQuery: mocks.query }));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => mocks.run }));
vi.mock("../layout/workspace/useSelectWorkspaceDetail", () => ({
  useSelectWorkspaceDetail: () => null,
}));
vi.mock("../../state/use-composer-drafts", () => ({}));
vi.mock("../../connection/onboarding", () => ({ connectProjectHost: {} }));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "fixture-request" }));

import { CodespacesSettings } from "./CodespacesSettings";

it.each([true, false])(
  "sends deletion only after confirmation (dedicated: %s)",
  async (dedicated) => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    mocks.confirm.mockClear();
    mocks.run.mockReset().mockResolvedValue({ _tag: "Success" });
    const name = "fixture-computer";
    mocks.query.mockImplementation((key: string) => ({
      refresh: mocks.refresh,
      data:
        key === "state"
          ? {
              operations: [],
              environments: [
                { name, connected: true, ...(dedicated ? { hostProjectId: "project" } : {}) },
              ],
              configuration: { agentAccessEnabled: false },
            }
          : { codespaces: [{ name, state: "Available", machine: "fixture-machine" }] },
    }));
    const container = document.createElement("div");
    const root = createRoot(container);
    using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
    act(() => root.render(<CodespacesSettings />));
    const trigger = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Delete",
    );
    expect(trigger).toBeDefined();
    act(() => trigger!.click());
    const [, , actions] = mocks.confirm.mock.lastCall!;
    expect(mocks.run).not.toHaveBeenCalled();
    const remove = actions.find((action: { style?: string }) => action.style === "destructive");
    await act(async () => remove.onPress());
    expect(mocks.run).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: {
        action: "delete",
        name,
        clientRequestId: "fixture-request",
        ...(dedicated ? { force: true } : {}),
      },
    });
  },
);
