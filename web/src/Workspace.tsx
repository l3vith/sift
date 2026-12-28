import { createContext, useContext, type ReactNode } from "react";
import {
  DockviewReact,
  themeDark,
  type DockviewApi,
  type IDockviewPanelHeaderProps,
  type IDockviewPanelProps,
} from "dockview-react";
import {
  Workflow,
  MessageSquareText,
  Network,
  FlaskConical,
} from "lucide-react";
import "dockview-react/dist/styles/dockview.css";

const tabs = {
  chat: ["Chat", MessageSquareText],
  workflow: ["Workflow", Workflow],
  knowledge: ["Knowledge graph", Network],
  challenge: ["Stress test", FlaskConical],
} as const;
export type Tab = keyof typeof tabs;
type Content = Record<Tab, ReactNode>;
const Panels = createContext<Content | null>(null);
function Panel({ api }: IDockviewPanelProps) {
  const content = useContext(Panels)!;
  return <div className={"pane " + api.id}>{content[api.id as Tab]}</div>;
}
const components = { panel: Panel };
function TabLabel({ api }: IDockviewPanelHeaderProps) {
  const [label, Icon] = tabs[api.id as Tab] ?? tabs.chat;
  return (
    <div className="dockLabel" title={"Drag to move " + label}>
      <Icon />
      {label}
    </div>
  );
}
const layoutKey = "sift.workspace.v2";
export function reset(api: DockviewApi) {
  api.clear();
  for (const id of Object.keys(tabs) as Tab[]) {
    api.addPanel({
      id,
      component: "panel",
      title: tabs[id][0],
      renderer: "onlyWhenVisible",
      minimumWidth: 240,
      minimumHeight: 150,
    });
  }
  api.getPanel("chat")?.api.setActive();
}
export function show(api: DockviewApi | undefined, id: Tab) {
  if (!api) return;
  const panel =
    api.getPanel(id) ??
    api.addPanel({
      id,
      component: "panel",
      title: tabs[id][0],
      renderer: "onlyWhenVisible",
    });
  panel.api.setActive();
}
export function split(api: DockviewApi) {
  const moving =
    api.activePanel?.id === "chat"
      ? "workflow"
      : (api.activePanel?.id ?? "workflow");
  const panel = api.getPanel(moving),
    chat = api.getPanel("chat");
  if (!panel || !chat) return;
  panel.api.moveTo({
    group: chat.group,
    position: window.innerWidth < 760 ? "bottom" : "right",
  });
  chat.api.setActive();
  panel.api.setActive();
}
export default function Workspace({
  panels,
  ready,
}: {
  panels: Content;
  ready: (api: DockviewApi) => void;
}) {
  return (
    <Panels.Provider value={panels}>
      <div className="workspace">
        <DockviewReact
          components={components}
          defaultTabComponent={TabLabel}
          theme={themeDark}
          dndStrategy="pointer"
          onReady={({ api }) => {
            try {
              const stored = localStorage.getItem(layoutKey);
              if (stored) api.fromJSON(JSON.parse(stored));
              if (
                api.panels.length !== Object.keys(tabs).length ||
                !Object.keys(tabs).every((id) => api.getPanel(id))
              )
                reset(api);
            } catch {
              reset(api);
            }
            ready(api);
            api.onDidLayoutChange(() => {
              try {
                localStorage.setItem(layoutKey, JSON.stringify(api.toJSON()));
              } catch {
                /* Storage may be disabled. */
              }
            });
          }}
        />
      </div>
    </Panels.Provider>
  );
}
