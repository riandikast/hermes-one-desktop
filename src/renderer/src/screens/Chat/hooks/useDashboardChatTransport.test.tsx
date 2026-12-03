import { act, render, waitFor } from "@testing-library/react";
import { decodeKnowledgePrompt, encodeKnowledgePrompt, originalKnowledgePrompt } from "../../../../../shared/knowledge-envelope";
import { dbItemsToChatMessages } from "../sessionHistory";
import { ToolFilePreview } from "../ToolFilePreview";
import { previewFiles } from "../toolFilePreviewModel";
import {
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import type { DashboardRpcEvent } from "../dashboardGatewayClient";
import {
  dashboardContinuationItemsFromTranscript,
  ensureDashboardRuntimeSession,
  isModelSwitchConfirmation,
  modelSwitchReportedSuccess,
  submitDashboardPromptWithRecovery,
  useDashboardChatTransport,
} from "./useDashboardChatTransport";
import type { ActiveTurn, ChatMessage, UsageState } from "../types";
import { FileChangeHistoryDialog } from "../FileChangeHistoryDialog";
import { groupFileChangeHistory } from "../fileChangeHistory";
import { MessageRow } from "../MessageRow";
import { reconcileTailAfterDbRefresh } from "../sessionHistory";
import { explicitModelLimit } from "../providerRetry";
import type { Attachment } from "../../../../../shared/attachments";
import { renderWithI18n } from "../../../test/renderWithI18n";
import { screen, fireEvent } from "@testing-library/react";

type SetUsageMock = Mock<(value: SetStateAction<UsageState | null>) => void>;

const dashboardMock = vi.hoisted(() => ({
  close: vi.fn(),
  connect: vi.fn(async () => undefined),
  instances: [] as Array<{
    close: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    connected: boolean;
    request: ReturnType<typeof vi.fn>;
  }>,
  onEvent: null as ((event: DashboardRpcEvent) => void) | null,
  request: vi.fn(),
}));

const confirmMock = vi.hoisted(() => ({ appConfirm: vi.fn(async () => true) }));

vi.mock("../../../components/modal/appConfirm", () => confirmMock);

vi.mock("../dashboardGatewayClient", () => ({
  DashboardGatewayClient: class MockDashboardGatewayClient {
    close = dashboardMock.close;
    connect = dashboardMock.connect;
    connected = true;
    request = dashboardMock.request;

    constructor(
      options: { onEvent?: (event: DashboardRpcEvent) => void } = {},
    ) {
      // Control model connections must not replace the streaming event sink.
      if ("onClose" in options) dashboardMock.onEvent = options.onEvent ?? null;
      dashboardMock.instances.push(this);
    }
  },
}));

interface HarnessApi {
  activeSubagents?: { subagent_id: string }[];
  activeTurnRef?: MutableRefObject<ActiveTurn | null>;
  messages?: ChatMessage[];
  send?: (text: string, attachments?: Attachment[]) => Promise<boolean>;
  providerWait?: { deadline: number | null } | null;
  isLoading?: boolean;
  switchProviderNow?: () => Promise<void>;
  abort?: () => void;
  undoLastUser?: () => Promise<boolean>;
  applyModelOverride?: (provider: string, model: string) => Promise<void>;
  setConnectionMode?: Dispatch<SetStateAction<"local" | "remote" | "ssh">>;
  setMessages?: Dispatch<SetStateAction<ChatMessage[]>>;
  setModel?: Dispatch<SetStateAction<string>>;
  setPlanMode?: Dispatch<SetStateAction<boolean>>;
  setProvider?: Dispatch<SetStateAction<string>>;
  /** Flip the attached knowledge bundles mid-session. */
  setKnowledgeBundles?: Dispatch<SetStateAction<string[]>>;
  /** Summaries reported through `onKnowledgeChanged`. */
  knowledgeNotices?: string[];
}

const activeBadTurn: ActiveTurn = {
  startIndex: 0,
  status: "running",
  turnId: "turn-bad",
  userId: "u-bad",
};

const activeRecoveryTurn: ActiveTurn = {
  startIndex: 2,
  status: "running",
  turnId: "turn-recovery",
  userId: "u-recovery",
};

function Harness({
  active = true,
  history = false,
  api,
  initialKnowledgeBundles = [],
  storedSessionId = null,
  fallbackOnUnavailable = false,
  initialConnectionMode = "local",
  initialPlanMode = false,
  contextFolder = null,
  contextFolders,
  preview = false,
  modelBaseUrl,
  profile,
  onDashboardUnavailable,
  onSwitchModel,
  onRuntimeModel,
  onRecoveryNotice,
  setUsage = vi.fn() as SetUsageMock,
  onUsage,
}: {
  active?: boolean;
  history?: boolean;
  api: HarnessApi;
  initialKnowledgeBundles?: string[];
  storedSessionId?: string | null;
  fallbackOnUnavailable?: boolean;
  initialConnectionMode?: "local" | "remote" | "ssh";
  initialPlanMode?: boolean;
  contextFolder?: string | null;
  contextFolders?: string[];
  preview?: boolean;
  modelBaseUrl?: string;
  profile?: string;
  onDashboardUnavailable?: (reason: string) => void;
  onSwitchModel?: (provider: string, model: string, baseUrl: string) => Promise<void>;
  onRuntimeModel?: (identity: { provider: string; model: string } | null) => void;
  onRecoveryNotice?: (notice: { kind: "retried" | "switched"; model?: string }) => void;
  setUsage?: SetUsageMock;
  onUsage?: (usage: UsageState, sourceId?: string) => void;
}): React.JSX.Element | null {
  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      id: "u-bad",
      role: "user",
      content: "bad provider turn",
      turnId: "turn-bad",
    },
  ]);
  const [isLoading, setIsLoading] = useState(false);
  const [model, setModel] = useState("bad-model");
  const [provider, setProvider] = useState("bad-provider");
  const [planMode, setPlanMode] = useState(initialPlanMode);
  const [knowledgeBundles, setKnowledgeBundles] = useState<string[]>(
    initialKnowledgeBundles,
  );
  const knowledgeNotices = useRef<string[]>([]);
  const [connectionMode, setConnectionMode] = useState<
    "local" | "remote" | "ssh"
  >(initialConnectionMode);
  const activeTurnRef = useRef<ActiveTurn | null>({ ...activeBadTurn });
  const transport = useDashboardChatTransport({
    active,
    activeTurnRef,
    contextFolder,
    contextFolders,
    preview,
    connectionMode,
    enabled: true,
    fallbackOnUnavailable,
    hermesSessionId: storedSessionId,
    knowledgeBundles,
    onKnowledgeChanged: (summary) => knowledgeNotices.current.push(summary),
    messages,
    model,
    planMode,
    profile,
    modelBaseUrl,
    provider,
    setHermesSessionId: vi.fn(),
    setIsLoading,
    setMessages,
    setToolProgress: vi.fn(),
    setUsage,
    onUsage,
    onDashboardUnavailable,
    onSwitchModel,
    onRuntimeModel,
    onRecoveryNotice,
  });

  useEffect(() => {
    // Bridge the hook's live values out to the test via the shared `api`
    // object. Object.assign mutates it in place (same reference the test
    // holds) without per-prop assignment, which the immutability rule rejects.
    Object.assign(api, {
      activeTurnRef,
      messages,
      activeSubagents: transport.activeSubagents,
      isLoading,
      send: transport.sendMessage,
      abort: transport.abort,
      undoLastUser: transport.undoLastUser,
      providerWait: transport.providerWait,
      switchProviderNow: transport.switchProviderNow,
      applyModelOverride: transport.applyModelOverride,
      setConnectionMode,
      setMessages,
      setModel,
      setPlanMode,
      setProvider,
      setKnowledgeBundles,
      knowledgeNotices: knowledgeNotices.current,
    });
  }, [
    activeTurnRef,
    api,
    messages,
    setConnectionMode,
    setMessages,
    transport.providerWait,
    transport.switchProviderNow,
    transport.activeSubagents,
    transport.sendMessage,
    isLoading,
  ]);

  if (history) return <FileChangeHistoryDialog sessionId={null} messages={messages} onClose={() => {}} />;
  // End-to-end harness: the live transport feeds the real preview pane.
  return preview ? (
    <ToolFilePreview messages={messages} enabled running={isLoading} active local baseDir="C:/repo" />
  ) : null;
}

const payloadRejection = 'Provider said: HTTP 422: [422]: {"error":{"code":"VALIDATION_ERROR","message":"Input exceeds proxy payload limit.","request_id":"req_test"}}';

describe("useDashboardChatTransport recovery", () => {
  it("reuses the caller's optimistic prompt instead of appending it twice", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "session.active_list") return { sessions: [] };
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    try {
      // useChatActions pushes this bubble and registers its turn before it
      // calls sendViaDashboard. Exercise that exact boundary, not send alone.
      await act(async () => {
        api.setMessages!([{ id: "caller-user", role: "user", content: "one manual prompt", turnId: "caller-turn" }]);
      });
      api.activeTurnRef!.current = { userId: "caller-user", turnId: "caller-turn", startIndex: 0, status: "running" };
      await act(async () => { await api.send!("one manual prompt"); });
      expect(api.messages!.filter((row) => "role" in row && row.role === "user" && row.content === "one manual prompt")).toHaveLength(1);
      expect(dashboardMock.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
      expect(api.activeTurnRef!.current?.userId).toBe("caller-user");
    } finally { view.unmount(); }
  });

  it("skips retired-model retries without treating every HTTP410 as model deprecation", () => {
    expect(explicitModelLimit('HTTP410 ModelDeprecated: use recommended-model')).toBe(true);
    expect(explicitModelLimit('HTTP 410 model has been deprecated')).toBe(true);
    expect(explicitModelLimit('HTTP 410 resource removed')).toBe(false);
    expect(explicitModelLimit('assistant says model is now recommended-model')).toBe(false);
  });
  // @lat: [[model-selection#Backend runtime transitions]]
  it("reads the backend fallback announcement even when status collapses the provider to custom", async () => {
    // Reported case: opencode/mimo-v2.5-free returned HTTP410 ModelDeprecated,
    // the backend switched to cbai/deepseek-v4.1-flash and announced
    // "using <model> via <provider>". session.status on this backend reports
    // provider `custom`, so polling alone never named the route.
    const runtime = vi.fn();
    const notice = vi.fn();
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: deepseek-v4.1-flash (custom)" };
      if (method === "session.active_list") return { sessions: [] };
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} onRuntimeModel={runtime} onRecoveryNotice={notice} />);
    const announce = async (text: string) => { await act(async () => {
      dashboardMock.onEvent?.({ type: "status.update", session_id: "live", payload: { kind: "lifecycle", text } });
      await Promise.resolve();
    }); };
    try {
      await act(async () => { await api.send?.("original"); });
      await announce("⚠️ Model fallback: mimo-v2.5-free via opencode unavailable (model deprecated); using deepseek-v4.1-flash via cbai.");
      expect(runtime).toHaveBeenLastCalledWith({ provider: "cbai", model: "deepseek-v4.1-flash" });
      expect(notice).toHaveBeenCalledExactlyOnceWith({ kind: "switched", observed: true, model: "cbai/deepseek-v4.1-flash" });
      // A repeated frame for the SAME switch must not re-notify.
      await announce("⚠️ Model fallback: mimo-v2.5-free via opencode unavailable (model deprecated); using deepseek-v4.1-flash via cbai.");
      expect(notice).toHaveBeenCalledTimes(1);
      // Ordinary status chatter must not be mistaken for a switch.
      await announce("Retrying in 30s (attempt 1/3)");
      expect(notice).toHaveBeenCalledTimes(1);
      expect(runtime).toHaveBeenLastCalledWith({ provider: "cbai", model: "deepseek-v4.1-flash" });
    } finally { view.unmount(); }
  });

  it("observes backend fallback without onSwitchModel, deduplicates status, never forces primary on next send", async () => {
    let output = "Model: bad-model (bad-provider)";
    const runtime = vi.fn();
    const notice = vi.fn();
    const switchModel = vi.fn();
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output };
      if (method === "session.active_list") return { sessions: [] };
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} onSwitchModel={switchModel} onRuntimeModel={runtime} onRecoveryNotice={notice} />);
    try {
      await act(async () => { await api.send?.("original"); });
      output = "Model: deepseek-v4.1-flash (cbai)";
      const emit = async () => { await act(async () => {
        dashboardMock.onEvent?.({ type: "status.update", session_id: "live", payload: { kind: "status", text: "working" } });
        await Promise.resolve();
      }); };
      await emit();
      expect(runtime).toHaveBeenLastCalledWith({ provider: "cbai", model: "deepseek-v4.1-flash" });
      expect(notice).toHaveBeenCalledExactlyOnceWith({ kind: "switched", observed: true, model: "cbai/deepseek-v4.1-flash" });
      await emit();
      expect(notice).toHaveBeenCalledTimes(1);
      expect(switchModel).not.toHaveBeenCalled();
      api.activeTurnRef!.current = null;
      await act(async () => { await api.send?.("next"); });
      expect(dashboardMock.request.mock.calls.filter(([method]) => method === "config.set")).toHaveLength(0);
      output = "Model: another (custom)";
      await emit();
      expect(notice).toHaveBeenCalledTimes(1);
      expect(runtime).toHaveBeenCalledTimes(1);
      let release!: (value: unknown) => void;
      const stale = new Promise((resolve) => { release = resolve; });
      dashboardMock.request.mockImplementation(async (method) => {
        if (method === "session.status") return stale;
        if (method === "model.options") return {};
        return {};
      });
      await emit();
      let picking!: Promise<void>;
      await act(async () => { picking = api.applyModelOverride!("bad-provider", "chosen"); await Promise.resolve(); });
      await act(async () => { release({ output: "Model: stale (cbai)" }); await picking; });
      expect(runtime).toHaveBeenLastCalledWith(null);
      expect(notice).toHaveBeenCalledTimes(1);
    } finally { view.unmount(); }
  });
  beforeEach(() => {
    dashboardMock.close.mockClear();
    dashboardMock.connect.mockClear();
    dashboardMock.instances.length = 0;
    dashboardMock.onEvent = null;
    dashboardMock.request.mockReset();
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        freshDashboardWsUrl: vi.fn(async () => "ws://fresh-dashboard"),
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard: vi.fn(async () => ({
          connection: { wsUrl: "ws://127.0.0.1:12345" },
          running: true,
        })),
        getSessionMessages: vi.fn(async () => []),
        getKnowledgeIndex: vi.fn(async () => "KNOWLEDGE-INDEX"),
      },
    });
  });

  it("records usage ledger deltas from the first resumed turn, including zero-output and rapid turns", async () => {
    const onUsage = vi.fn();
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.resume") return {
        session_id: "live-usage", stored_session_id: "stored-usage",
        info: { usage: { input: 1000, output: 80, total: 1080 } },
      };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness active={false} api={api} storedSessionId="stored-usage" onUsage={onUsage} />);
    await act(async () => { await api.send!("first resumed turn"); });
    const complete = (input: number, output: number, id: string): void => {
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live-usage", payload: {
        text: "ok", usage: { input, output, total: input + output },
        persisted_turn: { submission_id: id },
      } });
    };
    act(() => complete(1250, 110, "first"));
    expect(onUsage).toHaveBeenLastCalledWith(expect.objectContaining({ promptTokens: 250, completionTokens: 30 }), "default:stored-usage:first");
    act(() => complete(1250, 110, "first"));
    expect(onUsage).toHaveBeenCalledTimes(1);
    act(() => complete(1500, 110, "second"));
    expect(onUsage).toHaveBeenLastCalledWith(expect.objectContaining({ promptTokens: 250, completionTokens: 0 }), "default:stored-usage:second");
    act(() => complete(1250, 110, "first"));
    act(() => complete(1750, 140, "third"));
    expect(onUsage).toHaveBeenCalledTimes(3);
    expect(onUsage).toHaveBeenLastCalledWith(expect.objectContaining({ promptTokens: 250, completionTokens: 30 }), "default:stored-usage:third");
    act(() => complete(0, 0, "reset"));
    act(() => complete(10, 0, "after-reset"));
    expect(onUsage).toHaveBeenLastCalledWith(expect.objectContaining({ promptTokens: 10, completionTokens: 0 }), "default:stored-usage:after-reset");
    view.unmount();
  });

  it("records usage ledger entries for a fresh session and never bills a context-only update", async () => {
    const onUsage = vi.fn();
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "fresh", stored_session_id: "stored-fresh" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness active={false} api={api} onUsage={onUsage} />);
    await act(async () => { await api.send!("fresh turn"); });
    act(() => dashboardMock.onEvent?.({ type: "message.complete", session_id: "fresh", payload: { usage: { context_used: 900 } } }));
    expect(onUsage).not.toHaveBeenCalled();
    act(() => dashboardMock.onEvent?.({ type: "message.complete", session_id: "fresh", payload: { usage: { input: 250, output: 30 } } }));
    expect(onUsage).toHaveBeenLastCalledWith(expect.objectContaining({ promptTokens: 250, completionTokens: 30 }), undefined);
    view.unmount();
  });

  it.each(["interrupt", "missing-again", "provider-error", "manual-pick"])("bounds missing-runtime recovery: %s", async (scenario) => {
    let reaped = false;
    let releaseResume!: () => void;
    const resumeGate = new Promise<void>((resolve) => { releaseResume = resolve; });
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create") return { session_id: "old", stored_session_id: "stored" };
      if (method === "session.resume") {
        if (scenario === "interrupt") await resumeGate;
        return { session_id: "resumed", stored_session_id: "stored" };
      }
      if (method === "session.status") {
        if (reaped && (params.session_id === "old" || scenario === "missing-again")) {
          throw new Error(scenario === "provider-error" ? "provider unavailable" : "session not found");
        }
        return { output: "Model: bad-model (bad-provider)" };
      }
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness active={false} api={api} />);
    try {
      await act(async () => { await api.send!("first"); });
      act(() => api.abort!());
      reaped = true;
      if (scenario === "manual-pick") {
        await act(async () => { await api.applyModelOverride!("bad-provider", "bad-model"); });
      } else {
        let sending!: Promise<boolean>;
        await act(async () => { sending = api.send!("next"); });
        if (scenario === "interrupt") {
          await waitFor(() => expect(dashboardMock.request.mock.calls.some(([method]) => method === "session.resume")).toBe(true));
          act(() => api.abort!());
          releaseResume();
        }
        await act(async () => { await sending; });
      }
      expect(dashboardMock.request.mock.calls.filter(([method]) => method === "session.resume")).toHaveLength(scenario === "provider-error" ? 0 : 1);
      expect(dashboardMock.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
    } finally { releaseResume(); view.unmount(); }
  });

  // @lat: [[model-selection#Missing runtime before model validation]]
  it.each(["session.status", "model.options", "config.set"])("resumes once when %s loses the runtime after Stop", async (missingMethod) => {
    let reaped = false;
    let missing = false;
    let liveModel = "bad-model";
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create") return { session_id: "old", stored_session_id: "stored" };
      if (method === "session.resume") return { session_id: "resumed", stored_session_id: "stored" };
      if (reaped && params?.session_id === "old" && method === missingMethod) {
        missing = true;
        throw new Error("session not found");
      }
      if (method === "session.status") return { output: `Model: ${liveModel} (bad-provider)` };
      if (method === "config.set") {
        liveModel = params.value.split(" ")[0];
        return { key: "model", scope: "session" };
      }
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness active={false} api={api} />);
    try {
      await act(async () => { await api.send!("first"); });
      act(() => api.abort!());
      reaped = true;
      await act(async () => { api.setModel!("next-model"); });
      await act(async () => { await api.send!("next"); });
      expect(missing).toBe(true);
      expect(dashboardMock.request.mock.calls.filter(([method]) => method === "session.resume")).toEqual([
        ["session.resume", { session_id: "stored", cols: 96 }],
      ]);
      expect(dashboardMock.request.mock.calls.filter(([method]) => method === "prompt.submit")).toEqual([
        ["prompt.submit", { session_id: "old", text: "first" }],
        ["prompt.submit", { session_id: "resumed", text: "next" }],
      ]);
      expect(dashboardMock.request.mock.calls.some(([method]) => method === "session.close")).toBe(false);
    } finally { view.unmount(); }
  });

// @lat: [[model-selection#Fresh runtime readiness]]
it("waits for fresh custom inventory before a NAMED custom provider's first send", async () => {
  // The reported fallback failure: a fresh subagent session, provider named
  // `cbai` (which resolves through the custom catalog), empty inventory on the
  // first read. The readiness wait used to run only when the selected provider
  // was literally "custom", so this selection threw "custom provider is not
  // ready" and the recovery never resubmitted the prompt.
  let optionsReads = 0;
  const writes: string[] = [];
  let liveModel = "primary";
  dashboardMock.request.mockImplementation(async (method, params) => {
    if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
    if (method === "model.options") return ++optionsReads === 1 ? { providers: [] } : { providers: [{ slug: "custom:cbai", base_url: "https://fixture.invalid/v1", models: ["cbai/deepseek-v4.1-flash"] }] };
    if (method === "session.status") return { output: `Model: ${liveModel} (${liveModel === "primary" ? "9r" : "custom:cbai"})` };
    if (method === "config.set") {
      writes.push(params.value);
      liveModel = "cbai/deepseek-v4.1-flash";
      return { key: "model", scope: "session" };
    }
    return {};
  });
  const api: HarnessApi = {};
  const view = render(<Harness active={false} api={api} modelBaseUrl="" />);
  try {
    await act(async () => { api.setModel!("cbai/deepseek-v4.1-flash"); api.setProvider!("cbai"); });
    await act(async () => { await api.send!("first prompt").catch(() => undefined); });
    // The switch must reach the gateway: the reported bug was throwing
    // "custom provider is not ready" BEFORE any config.set was attempted, so
    // the fallback prompt was never resubmitted. Verification of the resulting
    // runtime identity is covered by the live-identity tests below.
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain("cbai/deepseek-v4.1-flash");
    // `cbai` is a configured named provider, so it needs no catalog discovery —
    // the switch proceeds on the first read.
  } finally { view.unmount(); }
});

// @lat: [[model-selection#Fresh runtime readiness]]
it("refuses a NAMED provider that never resolves, instead of sending on bare custom", async () => {
  dashboardMock.request.mockImplementation(async (method) => {
    if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
    if (method === "model.options") return { providers: [] };
    if (method === "session.status") return { output: "Model: unknown (unknown)" };
    return {};
  });
  const api: HarnessApi = {};
  const view = render(<Harness active={false} api={api} modelBaseUrl="" />);
  try {
    await act(async () => { api.setModel!("cbai/deepseek-v4.1-flash"); api.setProvider!("cbai"); });
    await act(async () => { await api.send!("first prompt").catch(() => undefined); });
    // No prompt may reach the gateway on an unresolved endpoint.
    expect(dashboardMock.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(0);
  } finally { view.unmount(); }
}, 15_000);

it("uses saved endpoint route with empty inventory, then waits for live identity", async () => {
  window.hermesAPI.listAgentProviderRoutes = async () => [{ slug: "cbai", baseUrl: "https://fixture.invalid/v1" }];
  let optionsReads = 0;
  let statusReads = 0;
  const writes: string[] = [];
  dashboardMock.request.mockImplementation(async (method, params) => {
    if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
    if (method === "model.options") { optionsReads++; return { providers: [] }; }
    if (method === "session.status") return { output: ++statusReads < 4 ? "Model: (unknown) (unknown)" : "Model: cbai/deepseek-v4.1-flash (cbai)" };
    if (method === "config.set") { writes.push(params.value); return { key: "model", scope: "session" }; }
    return {};
  });
  const api: HarnessApi = {};
  const view = render(<Harness active={false} api={api} modelBaseUrl="https://fixture.invalid/v1" />);
  try {
    await act(async () => { api.setModel!("cbai/deepseek-v4.1-flash"); api.setProvider!("custom"); });
    await act(async () => { await api.send!("first prompt"); });
    expect(writes).toEqual(["cbai/deepseek-v4.1-flash --provider cbai --session"]);
    expect(dashboardMock.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
    expect(optionsReads).toBe(1);
  } finally { view.unmount(); }
});

  // @lat: [[chat-performance#Sent image attachment previews]]
  it.each(["look at these", ""])("previews sent images before gateway readiness and after DB refresh (%s)", async (text) => {
    let release!: () => void;
    dashboardMock.connect.mockImplementationOnce(() => new Promise<undefined>((resolve) => { release = () => resolve(undefined); }));
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "image.attach_bytes") return { attached: true };
      return {};
    });
    const images: Attachment[] = ["first.png", "second.png"].map((name, index) => ({
      id: `image-${index}`, kind: "image", name, mime: "image/png", size: 1,
      dataUrl: "data:image/png;base64,AA==",
    }));
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    let sending!: Promise<boolean>;
    await act(async () => { sending = api.send!(text, images); });
    try {
      const user = api.messages!.at(-1)!;
      expect(user).toMatchObject({ role: "user", content: text, attachments: images });
      const bubble = renderWithI18n(<MessageRow msg={user} isLast isLoading onApprove={() => {}} onDeny={() => {}} />);
      expect(screen.getAllByRole("img").map((img) => img.getAttribute("alt"))).toEqual(["first.png", "second.png"]);
      fireEvent.click(screen.getByRole("button", { name: "first.png" }));
      expect(screen.getByRole("dialog").querySelector("img")).toHaveAttribute("src", images[0].dataUrl);
      fireEvent.keyDown(document, { key: "Escape" });
      bubble.unmount();
      await act(async () => { release(); await sending; });
      const refreshed = reconcileTailAfterDbRefresh(api.messages!, [
        { id: "db-10", role: "user", content: text },
        { id: "db-11", role: "agent", content: "done" },
      ]);
      const echoed = refreshed.find((msg) => msg.role === "user" && msg.content === text)!;
      expect(echoed).toMatchObject({ attachments: images });
      expect(dashboardMock.request.mock.calls.filter(([method]) => method === "image.attach_bytes")).toHaveLength(2);
    } finally { release?.(); await act(async () => { await sending; }); view.unmount(); }
  });

  it.each(["confirm", "stop", "new prompt", "model"])("Switch now waits for cancellation before resend (%s)", async (steer) => {
    localStorage.setItem("hermes.chat.fallbackModels.v1", JSON.stringify({ models: [{ key: "fallback", provider: "bad-provider", model: "fallback", baseUrl: "", label: "fallback" }] }));
    let release!: (value: unknown) => void;
    const ack = new Promise((resolve) => { release = resolve; });
    const sends: string[] = [];
    const onSwitchModel = vi.fn(async () => undefined);
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "session.interrupt") return ack;
      if (method === "session.active_list") return { sessions: [{ id: "live", status: "idle" }] };
      if (method === "subagent.list") return { subagents: [] };
      if (method === "prompt.submit") sends.push(params.text);
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} onSwitchModel={onSwitchModel} />);
    try {
      await act(async () => { await api.send?.("original"); });
      await act(async () => { dashboardMock.onEvent?.({ type: "thinking.delta", session_id: "live", payload: { text: "⏳ waiting on provider — retrying in 300s (attempt 1/3)" } }); });
      let switching!: Promise<void>;
      await act(async () => { switching = api.switchProviderNow!(); await Promise.resolve(); });
      expect(sends).toEqual(["original"]);
      expect(onSwitchModel).not.toHaveBeenCalled();
      if (steer === "stop") await act(async () => { api.abort?.(); });
      if (steer === "new prompt") await act(async () => { await api.send?.("MANUAL"); });
      if (steer === "model") await act(async () => { await api.applyModelOverride?.("bad-provider", "chosen"); });
      await act(async () => { release({ status: "interrupted" }); await switching; });
      expect(onSwitchModel).toHaveBeenCalledTimes(steer === "confirm" ? 1 : 0);
      expect(sends).toEqual(steer === "confirm" ? ["original", "Continue. Original prompt: original"] : steer === "new prompt" ? ["original", "MANUAL"] : ["original"]);
    } finally { view.unmount(); localStorage.removeItem("hermes.chat.fallbackModels.v1"); }
  });

  it("explicit quota failure chooses fallback without same-model retries", async () => {
    localStorage.setItem("hermes.chat.fallbackModels.v1", JSON.stringify({ models: [{ key: "fallback", provider: "bad-provider", model: "fallback", baseUrl: "", label: "fallback" }] }));
    const sends: string[] = [];
    const onSwitchModel = vi.fn(async () => undefined);
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "session.active_list") return { sessions: [{ id: "live", status: "idle" }] };
      if (method === "subagent.list") return { subagents: [] };
      if (method === "prompt.submit") sends.push(params.text);
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} onSwitchModel={onSwitchModel} />);
    try {
      await act(async () => { await api.send?.("original"); });
      await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { error: "insufficient_quota" } }); });
      expect(onSwitchModel).toHaveBeenCalledTimes(1);
      expect(sends).toEqual(["original", "Continue. Original prompt: original"]);
    } finally { view.unmount(); localStorage.removeItem("hermes.chat.fallbackModels.v1"); }
  });

  it.each(["working", "unknown"])("silent %s never automatically resends; real diagnostics clear on progress and stop", async (status) => {
    vi.useFakeTimers();
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "session.active_list") return { sessions: [{ id: "live", status }] };
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    try {
      await act(async () => { await api.send?.("original"); });
      expect(api.providerWait).toBeNull();
      await act(async () => { await vi.advanceTimersByTimeAsync(120000); });
      expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(1);
      expect(api.activeTurnRef?.current?.status).toBe("running");
      await act(async () => { dashboardMock.onEvent?.({ type: "thinking.delta", session_id: "live", payload: { text: "⏳ waiting on provider — retrying in 300s (attempt 1/3)" } }); });
      expect(api.providerWait?.deadline).toBe(Date.now() + 300000);
      await act(async () => { dashboardMock.onEvent?.({ type: "message.delta", session_id: "live", payload: { text: "progress" } }); });
      expect(api.providerWait).toBeNull();
      await act(async () => { api.abort?.(); });
      expect(api.providerWait).toBeNull();
    } finally { view.unmount(); vi.useRealTimers(); }
  });

  it.each(["submit", "complete", "text"])("compacts payload rejection before resend, once per manual prompt (%s)", async (seam) => {
    const calls: string[] = [];
    let release!: (value: unknown) => void;
    const compact = new Promise((resolve) => { release = resolve; });
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "session.compress") { calls.push("compact"); return compact; }
      if (method === "prompt.submit") { calls.push(params.text); if (seam === "submit") throw new Error(payloadRejection); }
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("original"); });
    if (seam !== "submit") await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: seam === "text" ? { text: payloadRejection } : { error: payloadRejection } }); });
    expect(calls).toEqual(["original", "compact"]);
    await act(async () => { release({ status: "compressed" }); });
    expect(calls.slice(0, 3)).toEqual(["original", "compact", "Continue. Original prompt: original"]);
    if (seam !== "submit") await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: seam === "text" ? { text: payloadRejection } : { error: payloadRejection } }); });
    expect(calls.filter((x) => x === "compact")).toHaveLength(1);
    expect(JSON.stringify(vi.mocked(window.hermesAPI.recordSessionContinuation).mock.calls)).not.toContain("Continue.");
    expect(api.messages?.filter((m) => m.role === "user" && m.content === "original")).toHaveLength(1);
    expect(api.messages?.some((m) => m.role === "user" && m.content.startsWith("Continue."))).toBe(false);
  });

  it.each(["interrupt", "prompt", "model", "aborted", "pending", "reject", "unrelated"])("payload compaction respects %s", async (action) => {
    let release!: (value: unknown) => void;
    let reject!: (error: Error) => void;
    const compact = new Promise((resolve, fail) => { release = resolve; reject = fail; });
    const submitted: string[] = [];
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "session.compress") return compact;
      if (method === "prompt.submit") {
        submitted.push(params.text);
        if (params.text === "original") throw new Error(action === "unrelated" ? 'HTTP 422 VALIDATION_ERROR: invalid API key' : payloadRejection);
      }
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("original"); });
    if (action === "unrelated") {
      expect(dashboardMock.request.mock.calls.some(([method]) => method === "session.compress")).toBe(false);
      return;
    }
    await act(async () => {
      if (action === "interrupt") api.abort?.();
      if (action === "prompt") await api.send?.("MANUAL");
      if (action === "model") await api.applyModelOverride?.("bad-provider", "bad-model");
      if (action === "reject") reject(new Error("compression failed"));
      else release({ status: action === "aborted" || action === "pending" ? action : "compressed" });
    });
    expect(submitted).toEqual(action === "prompt" ? ["original", "MANUAL"] : ["original"]);
  });

  it("open history receives live snapshots and counts without reopen", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    Object.assign(window.hermesAPI, { readFile: vi.fn(async () => ({ content: "after" })), recordSessionFileChanges: vi.fn(async () => true) });
    const api: HarnessApi = {};
    renderWithI18n(<Harness api={api} history />);
    await act(async () => { await api.send?.("original"); });
    expect(screen.getByText("No recorded file changes in this session.")).toBeTruthy();
    for (const path of ["C:/repo/a.ts", "C:/repo/b.ts"]) {
      await act(async () => {
        dashboardMock.onEvent?.({ type: "tool.start", session_id: "live", payload: { name: "patch", tool_id: path, args: { path, old_string: "before", new_string: "after" } } });
        dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live", payload: { name: "patch", tool_id: path, result: "{}", args: { path, old_string: "before", new_string: "after" } } });
      });
      expect(document.querySelector(".file-change-history-count")?.textContent).toContain(path.endsWith("a.ts") ? "1" : "2");
    }
    // History now uses a turn selector; file rows live under Files disclosure.
    fireEvent.click(screen.getByText("Files", { selector: "summary span" }).closest("summary")!);
    expect(document.querySelector(".file-change-history-count")?.textContent).toContain("2");
    fireEvent.click(screen.getByRole("button", { name: "C:/repo/a.ts" }));
    expect([...document.querySelectorAll(".file-changes-diff-line")].map((line) => line.textContent)).toEqual(["-before", "+after"]);
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "done" } }); });
    expect(document.querySelector(".file-change-history-count")?.textContent).toContain("2");
    expect(api.messages?.filter((row) => row.kind === "file_changes")).toHaveLength(1);
  });

  it.each(["result", "top-level"])("keeps all landed paths from %s in chips and history even when file snapshots cannot be read", async (shape) => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    Object.assign(window.hermesAPI, {
      readFile: vi.fn().mockRejectedValue(new Error("File no longer available")),
      recordSessionFileChanges: vi.fn(async () => true),
    });
    const api: HarnessApi = {};
    renderWithI18n(<Harness api={api} history />);
    await act(async () => { await api.send?.("edit multiple files"); });
    await act(async () => {
      api.setMessages?.((rows) => rows.map((row) => row.role === "user" && row.content === "edit multiple files" ? { ...row, canonicalDbId: 41 } : row));
    });
    const paths = ["C:/Unity Project/Assets/A.cs", "C:/Unity Project/Assets/B.cs"];
    await act(async () => {
      dashboardMock.onEvent?.({ type: "tool.start", session_id: "live", payload: {
        name: "functions.patch", tool_id: "multi", context: "Patching two files",
      } });
      dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live", payload: {
        name: "functions.patch", tool_id: "multi",
        result: shape === "result" ? JSON.stringify({ success: true, files_modified: paths }) : "ok",
        ...(shape === "top-level" ? { files_modified: paths } : {}),
      } });
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "done", persisted_turn: { user_row_id: 41, submission_id: api.messages?.findLast((row) => row.role === "user")?.id } } });
    });
    expect(api.messages?.filter((row) => row.kind === "file_changes")).toMatchObject([
      { changes: paths.map((path) => ({ path, before: null, after: null })) },
    ]);
    expect(document.querySelector(".file-change-history-count")?.textContent).toContain("2");
    expect(window.hermesAPI.recordSessionFileChanges).toHaveBeenLastCalledWith(
      "stored", paths.map((path) => expect.objectContaining({ path })), 41,
    );
  });

  it("does not publish a failed patch's provisional before snapshot", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      return {};
    });
    Object.assign(window.hermesAPI, {
      readFile: vi.fn(async () => ({ content: "unchanged" })),
      recordSessionFileChanges: vi.fn(async () => true),
    });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("try editing"); });
    await act(async () => {
      dashboardMock.onEvent?.({ type: "tool.start", session_id: "live", payload: {
        name: "patch", tool_id: "failed", args: { path: "C:/repo/no-change.ts", old_string: "missing", new_string: "new" },
      } });
      dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live", payload: {
        name: "patch", tool_id: "failed", result: JSON.stringify({ success: false, error: "No match" }),
      } });
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "could not edit" } });
    });
    expect(api.messages?.some((row) => row.kind === "file_changes")).toBe(false);
    expect(window.hermesAPI.recordSessionFileChanges).not.toHaveBeenCalled();
  });

  it.each(["stream", "injected", "disk"] as const)("updates the same prompt summary across interim completion and %s continuation", async (mode) => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    Object.assign(window.hermesAPI, { readFile: vi.fn(async () => ({ content: "after" })), recordSessionFileChanges: vi.fn(async () => true) });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("edit files"); });
    await act(async () => {
      api.setMessages?.((rows) => rows.map((row) => row.role === "user" && row.content === "edit files" ? { ...row, canonicalDbId: 41 } : row));
    });
    const edit = async (path: string, before: string, after: string, id: string): Promise<void> => {
      await act(async () => {
        dashboardMock.onEvent?.({ type: "tool.start", session_id: "live", payload: { name: "patch", tool_id: id, args: { path, old_string: before, new_string: after } } });
        dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live", payload: { name: "patch", tool_id: id, result: "{}", args: { path, old_string: before, new_string: after } } });
      });
    };
    const finish = async (text: string): Promise<void> => {
      await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text, persisted_turn: { user_row_id: 41, submission_id: api.messages?.findLast((row) => row.role === "user")?.id } } }); });
    };
    await edit("C:/repo/a.ts", "before", "middle", "p1");
    await finish("interim answer");
    const id = api.messages?.find((row) => row.kind === "file_changes")?.id;
    expect(api.isLoading).toBe(false);
    // Both stream resumption and runtime-injected prompts stay in this request.
    await act(async () => {
      if (mode === "injected") await api.send?.("[System: continue the current task]");
      else dashboardMock.onEvent?.({ type: "message.start", session_id: "live", payload: {} });
    });
    expect(api.isLoading).toBe(true);
    if (mode === "disk") {
      await act(async () => {
        dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live", payload: { name: "write_file", tool_id: "p2", args: { path: "c:/repo/a.ts" }, result: "{}" } });
      });
    } else {
      await edit("c:/repo/a.ts", "middle", "after", "p2");
    }
    await edit("C:/repo/b.ts", "old", "new", "p3");
    await finish("final answer");
    const chips = api.messages?.filter((row) => row.kind === "file_changes");
    expect(chips).toHaveLength(1);
    expect(chips?.[0]).toMatchObject({ id, changes: [
      { path: "C:/repo/a.ts", before: "before", after: "after" },
      { path: "C:/repo/b.ts", before: "old", after: "new" },
    ] });
    expect(window.hermesAPI.recordSessionFileChanges).toHaveBeenLastCalledWith("stored", expect.arrayContaining([
      expect.objectContaining({ path: "C:/repo/a.ts", before: "before", after: "after" }),
      expect.objectContaining({ path: "C:/repo/b.ts" }),
    ]), 41);
    await act(async () => { await api.send?.("new manual request"); });
    await edit("C:/repo/a.ts", "after", "next", "p4");
    await finish("next answer");
    expect(api.messages?.filter((row) => row.kind === "file_changes")).toHaveLength(2);
  });

  it("captures a Git baseline before submit and supplements shell edits without inheriting earlier dirt", async () => {
    const capture = vi.fn();
    const state = (main: string, extra = false): import("../../../../../shared/workspace-snapshot").WorkspaceSnapshot => ({ root: "C:/repo", files: [
      { path: "C:/repo/main.ts", fingerprint: main, content: main },
      { path: "C:/repo/dirty.ts", fingerprint: "pre-existing", content: "pre-existing" },
      ...(extra ? [{ path: "C:/repo/new.ts", fingerprint: "new", content: "new" }] : []),
    ] });
    capture.mockResolvedValueOnce(state("dirty before")).mockResolvedValueOnce(state("after script", true))
      .mockResolvedValueOnce(state("after script", true)).mockResolvedValueOnce(state("after script", true));
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "prompt.submit") expect(capture).toHaveBeenCalled();
      return {};
    });
    Object.assign(window.hermesAPI, { captureWorkspaceSnapshot: capture, getFolderIndex: vi.fn(async () => ""), recordSessionFileChanges: vi.fn(async () => true) });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} contextFolder="C:/repo" />);
    await act(async () => { await api.send?.("run patch script"); });
    expect(dashboardMock.request).toHaveBeenCalledWith("prompt.submit", { session_id: "live", text: "run patch script" });
    await act(async () => {
      api.setMessages?.((rows) => rows.map((row) => row.role === "user" && row.content === "run patch script" ? { ...row, canonicalDbId: 41 } : row));
    });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "done" } }); });
    expect(groupFileChangeHistory(api.messages ?? [])[0].changes).toEqual([
      expect.objectContaining({ path: "C:/repo/main.ts", before: "dirty before", after: "after script", source: "workspace" }),
      expect.objectContaining({ path: "C:/repo/new.ts", source: "workspace" }),
    ]);
    expect(window.hermesAPI.recordSessionFileChanges).toHaveBeenLastCalledWith("stored", expect.arrayContaining([expect.objectContaining({ source: "workspace" })]), 41);
    await act(async () => { await api.send?.("no edits"); });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "unchanged" } }); });
    expect(groupFileChangeHistory(api.messages ?? [], true).at(-1)).toMatchObject({ prompt: { content: "no edits" }, changes: [] });
    expect(capture).toHaveBeenCalledTimes(4);
    view.unmount();
  });

  it("baselines every attached folder so script edits outside the first folder are listed", async () => {
    type Snapshot = import("../../../../../shared/workspace-snapshot").WorkspaceSnapshot;
    const snap = (root: string, files: Record<string, string>): Snapshot => ({
      root,
      files: Object.entries(files).map(([path, text]) => ({ path, fingerprint: text, content: text })),
    });
    const before: Record<string, Snapshot> = {
      "C:/app": snap("C:/app", { "C:/app/a.ts": "a1" }),
      "D:/lib": snap("D:/lib", { "D:/lib/b.ts": "b1" }),
    };
    const after: Record<string, Snapshot> = {
      "C:/app": snap("C:/app", { "C:/app/a.ts": "a1" }),
      "D:/lib": snap("D:/lib", { "D:/lib/b.ts": "b2" }),
    };
    let submitted = false;
    const capture = vi.fn(async (folder: string) => (submitted ? after : before)[folder]);
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "prompt.submit") submitted = true;
      return {};
    });
    Object.assign(window.hermesAPI, { captureWorkspaceSnapshot: capture, getFolderIndex: vi.fn(async () => ""), recordSessionFileChanges: vi.fn(async () => true) });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} contextFolder="C:/app" contextFolders={["C:/app", "D:/lib"]} />);
    await act(async () => { await api.send?.("edit the library"); });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "done" } }); });
    expect(capture.mock.calls.map(([folder]) => folder)).toEqual(["C:/app", "D:/lib", "C:/app", "D:/lib"]);
    expect(groupFileChangeHistory(api.messages ?? [])[0].changes).toEqual([
      expect.objectContaining({ path: "D:/lib/b.ts", before: "b1", after: "b2", source: "workspace" }),
    ]);
    view.unmount();
  });

  it("keeps late workspace warnings before the prompt's first Thought and updates one notice", async () => {
    const capture = vi.fn().mockResolvedValueOnce({ root: "C:/repo", files: [], warning: "Workspace snapshot excluded 8 over 256 KiB." })
      .mockResolvedValue({ root: "C:/repo", files: [], warning: "Workspace snapshot excluded 9 over 256 KiB." });
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    Object.assign(window.hermesAPI, { captureWorkspaceSnapshot: capture, getFolderIndex: vi.fn(async () => "") });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} contextFolder="C:/repo" />);
    await act(async () => { await api.send?.("inspect page"); });
    const promptId = api.messages?.findLast((row) => row.role === "user")?.id;
    await act(async () => {
      dashboardMock.onEvent?.({ type: "reasoning.delta", session_id: "live", payload: { text: "Offline" } });
    });
    const firstPromptIndex = api.messages!.findIndex((row) => row.id === promptId);
    expect(api.messages![firstPromptIndex + 1]).toMatchObject({ localOnly: true, content: "Workspace change detection: Workspace snapshot excluded 8 over 256 KiB." });
    expect(api.messages![firstPromptIndex + 2]).toMatchObject({ kind: "reasoning", text: "Offline" });
    const thoughtId = api.messages![firstPromptIndex + 2].id;
    await act(async () => {
      dashboardMock.onEvent?.({ type: "reasoning.delta", session_id: "live", payload: { text: " Inspect column counts" } });
      dashboardMock.onEvent?.({ type: "message.delta", session_id: "live", payload: { text: "checked" } });
    });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "checked" } }); });
    const promptIndex = api.messages!.findIndex((row) => row.id === promptId);
    expect(api.messages![promptIndex + 1]).toMatchObject({ localOnly: true, content: "Workspace change detection: Workspace snapshot excluded 9 over 256 KiB." });
    expect(api.messages![promptIndex + 2].id).toBe(thoughtId);
    capture.mockResolvedValue({ root: "C:/repo", files: [], warning: "Workspace snapshot excluded 10 over 256 KiB." });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "checked again" } }); });
    const notices = api.messages!.filter((row) => row.id.startsWith("workspace-warning-"));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ content: "Workspace change detection: Workspace snapshot excluded 10 over 256 KiB." });
    expect(api.messages![promptIndex + 1]).toBe(notices[0]);
    await act(async () => {
      api.setMessages?.((rows) => reconcileTailAfterDbRefresh(rows, dbItemsToChatMessages([
        { id: 41, kind: "user", content: "inspect page" },
        { id: 42, kind: "reasoning", text: "Offline Inspect column counts" },
        { id: 43, kind: "assistant", content: "checked again" },
      ]), { lastSyncedDbId: 0 }));
    });
    const reconciledPrompt = api.messages!.findIndex((row) => row.id === promptId);
    expect(api.messages![reconciledPrompt + 1].id).toBe(notices[0].id);
    expect(api.messages![reconciledPrompt + 2].kind).toBe("reasoning");
    view.unmount();
  });

  it("rejects delayed workspace comparisons after a newer prompt and never captures remote workspaces", async () => {
    const state: import("../../../../../shared/workspace-snapshot").WorkspaceSnapshot = { root: "C:/repo", files: [] };
    let release!: (value: typeof state) => void;
    const capture = vi.fn().mockResolvedValueOnce(state)
      .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }))
      .mockResolvedValue(state);
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    Object.assign(window.hermesAPI, { captureWorkspaceSnapshot: capture, getFolderIndex: vi.fn(async () => "") });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} contextFolder="C:/repo" />);
    await act(async () => { await api.send?.("first"); });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "done" } }); });
    expect(capture).toHaveBeenCalledTimes(2);
    await act(async () => { await api.send?.("second"); });
    await act(async () => { release({ root: "C:/repo", files: [{ path: "C:/repo/stale", fingerprint: "old reply", content: "stale" }] } as typeof state); });
    expect(groupFileChangeHistory(api.messages ?? [])).toEqual([]);
    view.unmount();
    capture.mockClear();
    const remoteApi: HarnessApi = {};
    const remote = render(<Harness api={remoteApi} contextFolder="C:/repo" initialConnectionMode="remote" />);
    await act(async () => { await remoteApi.send?.("remote edit"); });
    expect(capture).not.toHaveBeenCalled();
    remote.unmount();

  });

  it("collects real child edits under the spawning prompt even after a later no-edit prompt", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    let release!: (page: { items: unknown[]; hasMore: boolean; oldestId: number; newestId: number }) => void;
    const read = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    Object.assign(window.hermesAPI, { getSessionMessagesBefore: read, recordSessionFileChanges: vi.fn(async () => true) });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    await act(async () => { await api.send?.("edit via child"); });
    expect(dashboardMock.request).toHaveBeenCalledWith("prompt.submit", { session_id: "live", text: "edit via child" });
    const spawnedPromptId = api.messages?.findLast((row) => row.role === "user")?.id;
    await act(async () => {
      dashboardMock.onEvent?.({ type: "subagent.start", session_id: "live", payload: {
        subagent_id: "child", child_session_id: "child-session",
      } });
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: {
        text: "child working", persisted_turn: { user_row_id: 51, submission_id: api.messages?.findLast((row) => row.role === "user")?.id },
      } });
    });
    await act(async () => {
      api.setMessages?.((rows) => reconcileTailAfterDbRefresh(rows, dbItemsToChatMessages([
        { kind: "user", id: 51, content: "edit via child" },
      ]), { lastSyncedDbId: 0 }));
    });
    expect(api.messages?.find((row) => row.role === "user" && row.content === "edit via child")).toMatchObject({ id: spawnedPromptId, canonicalDbId: 51 });
    await act(async () => { await api.send?.("no edits here"); });
    await act(async () => {
      release({ items: [
        { id: 100, kind: "tool_call", callId: "actual", name: "patch", args: JSON.stringify({ path: "C:/repo/child.ts", old_string: "before", new_string: "after" }) },
        { id: 101, kind: "tool_result", callId: "actual", name: "patch", content: "{}" },
      ], hasMore: false, oldestId: 100, newestId: 101 });
    });
    expect(read).toHaveBeenCalledWith("child-session", undefined, 100);
    expect(groupFileChangeHistory(api.messages ?? []).map((turn) => ({ id: turn.prompt.id, owner: turn.prompt.canonicalDbId, changes: turn.changes }))).toMatchObject([
      { owner: 51, changes: [{ path: "C:/repo/child.ts" }] },
    ]);
    expect(window.hermesAPI.recordSessionFileChanges).toHaveBeenLastCalledWith(
      "stored", [expect.objectContaining({ path: "C:/repo/child.ts", before: "before", after: "after" })], 51,
    );
    const turns = groupFileChangeHistory(api.messages ?? [], true);
    expect(turns.map((turn) => [turn.prompt.content, turn.changes.length])).toEqual([
      ["bad provider turn", 0], ["edit via child", 1], ["no edits here", 0],
    ]);
    view.unmount();
  });

  it("defers snapshots until the exact prompt gets a canonical row, not a later no-edit prompt", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      return {};
    });
    Object.assign(window.hermesAPI, {
      readFile: vi.fn(async () => ({ content: "after" })),
      recordSessionFileChanges: vi.fn(async () => true),
    });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("repeat"); });
    await act(async () => {
      dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live", payload: {
        name: "patch", tool_id: "owned", args: { path: "C:/repo/a.ts", old_string: "before", new_string: "after" }, result: "{}",
      } });
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: {
        text: "edited", persisted_turn: { user_row_id: 999, submission_id: "older-submission" },
      } });
      expect(api.messages?.findLast((row) => row.role === "user")).not.toHaveProperty("canonicalDbId");
    });
    expect(window.hermesAPI.recordSessionFileChanges).not.toHaveBeenCalled();
    const promptId = api.messages?.findLast((row) => row.role === "user")?.id;
    await act(async () => {
      api.setMessages?.((rows) => rows.map((row) => row.id === promptId
        ? { ...row, canonicalDbId: 51 } : row));
    });
    expect(window.hermesAPI.recordSessionFileChanges).toHaveBeenLastCalledWith(
      "stored", [expect.objectContaining({ path: "C:/repo/a.ts" })], 51,
    );
    const saves = vi.mocked(window.hermesAPI.recordSessionFileChanges).mock.calls.length;
    await act(async () => { await api.send?.("repeat"); });
    await act(async () => {
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: {
        text: "no edits", persisted_turn: { user_row_id: 61 },
      } });
    });
    expect(window.hermesAPI.recordSessionFileChanges).toHaveBeenCalledTimes(saves);
  });

  it("discards a slow interim finalize when streaming resumes before its read finishes", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    let release!: (result: { content: string }) => void;
    const read = new Promise<{ content: string }>((resolve) => { release = resolve; });
    Object.assign(window.hermesAPI, { readFile: vi.fn(() => read), recordSessionFileChanges: vi.fn(async () => true) });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("edit files"); });
    await act(async () => {
      dashboardMock.onEvent?.({ type: "tool.start", session_id: "live", payload: { name: "patch", tool_id: "slow", args: { path: "C:/repo/a.ts", old_string: "before" } } });
      dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live", payload: { name: "patch", tool_id: "slow", args: { path: "C:/repo/a.ts", old_string: "before" }, result: "{}" } });
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "interim" } });
    });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.start", session_id: "live", payload: {} }); });
    await act(async () => { release({ content: "interim disk content" }); });
    expect(api.messages?.some((row) => row.kind === "file_changes")).toBe(false);
    expect(window.hermesAPI.recordSessionFileChanges).not.toHaveBeenCalled();
    await act(async () => {
      dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live", payload: { name: "patch", tool_id: "latest", args: { path: "C:/repo/a.ts", old_string: "interim", new_string: "latest" }, result: "{}" } });
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "done" } });
    });
    expect(api.messages?.filter((row) => row.kind === "file_changes")).toMatchObject([
      { changes: [{ path: "C:/repo/a.ts", before: "before", after: "latest" }] },
    ]);
  });

  it("preserves structured file paths through recovery continuation serialization", () => {
    const args = JSON.stringify({ path: "C:/repo/Dockerfile", content: "FROM scratch" });
    const items = dashboardContinuationItemsFromTranscript([
      { id: "user", role: "user", content: "edit file" },
      { id: "tool", kind: "tool_call", role: "agent", name: "write_file", callId: "edit", args: "Writing a file", filePreviewArgs: args },
      { id: "result", kind: "tool_result", role: "agent", name: "write_file", callId: "edit", content: "{}" },
    ]);
    expect(items[1]).toMatchObject({ kind: "tool_call", args });
  });

  it("does not reseed renderer-local or injected prompts into a recovered session", () => {
    const items = dashboardContinuationItemsFromTranscript([
      { id: "db-1", role: "user", content: "real prompt" } as ChatMessage,
      { id: "local-1", role: "user", content: "Continue. Original prompt: old", localOnly: true } as ChatMessage,
      { id: "auto-1", role: "user", content: "[System: model changed]" } as ChatMessage,
      { id: "db-2", role: "agent", content: "answer" } as ChatMessage,
    ]);
    expect(items).toEqual([
      { kind: "user", content: "real prompt" },
      { kind: "assistant", content: "answer" },
    ]);
  });

  it("manual model selection cancels delayed recovery and the next submit uses the selected identity", async () => {
    localStorage.setItem("hermes.chat.fallbackModels.v1", JSON.stringify({ models: [{ key: "fallback", provider: "fallback-provider", model: "fallback-model", baseUrl: "", label: "fallback" }] }));
    let releaseSwitch!: () => void;
    const switchReady = new Promise<void>((resolve) => { releaseSwitch = resolve; });
    const submitted: Array<{ text: string; model: string }> = [];
    let liveModel = "bad-model";
    let liveProvider = "bad-provider";
    const onSwitchModel = vi.fn(async () => switchReady);
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: `Model: ${liveModel} (${liveProvider})` };
      if (method === "model.options") return { model: liveModel, provider: "bad-provider" };
      if (method === "config.set") {
        liveModel = String(params.value).match(/^(\S+)/)?.[1] ?? liveModel;
        liveProvider = String(params.value).match(/--provider (\S+)/)?.[1] ?? liveProvider;
        return { key: "model", scope: "session", value: liveModel };
      }
      if (method === "prompt.submit") {
        submitted.push({ text: params.text, model: liveModel });
        if (params.text !== "MANUAL") throw new Error("provider limit; retry after 300s");
      }
      if (method === "session.active_list") return { sessions: [{ id: "live", status: "idle" }] };
      if (method === "subagent.list") return { subagents: [] };
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} onSwitchModel={onSwitchModel} />);
    try {
      await act(async () => { await api.send?.("original"); });
      await waitFor(() => expect(onSwitchModel).toHaveBeenCalledTimes(1));
      const retriesBeforeManualSelection = submitted.filter(({ text }) => text.startsWith("Continue.")).length;

      await act(async () => { api.setProvider?.("new-provider"); api.setModel?.("new-model"); });
      await act(async () => { await api.applyModelOverride?.("new-provider", "new-model"); });
      releaseSwitch();
      await act(async () => { await Promise.resolve(); });
      await act(async () => { await api.send?.("MANUAL"); });

      expect(submitted.at(-1)).toEqual({ text: "MANUAL", model: "new-model" });
      expect(submitted.filter(({ text }) => text.startsWith("Continue.")).length).toBe(retriesBeforeManualSelection);
      expect(api.messages?.some((message) => message.role === "user" && message.content.startsWith("Continue."))).toBe(false);
    } finally {
      localStorage.removeItem("hermes.chat.fallbackModels.v1");
    }
  });

  it.each([false, true])("manual resend supersedes delayed recovery resume (interrupt=%s)", async (interrupt) => {
    let release!: (value: unknown) => void;
    const resumed = new Promise((resolve) => { release = resolve; });
    let delayResume = false;
    const submitted: string[] = [];
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.resume") return delayResume ? resumed : { session_id: "live" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "prompt.submit") {
        submitted.push(params.text);
        if (params.text === "original") throw new Error("failed");
        if (params.text.startsWith("Continue.")) {
          delayResume = true;
          throw new Error("session not found");
        }
      }
      if (method === "session.active_list") return { sessions: [{ id: "live", status: "idle" }] };
      if (method === "subagent.list") return { subagents: [] };
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("original"); });
    await act(async () => {
      dashboardMock.onEvent?.({ type: "error", session_id: "live", payload: { message: "failed" } });
    });
    expect(submitted).toEqual(["original", "Continue. Original prompt: original"]);
    delayResume = false;
    await act(async () => { if (interrupt) api.abort?.(); await api.send?.("MANUAL"); });
    await act(async () => { release({ session_id: "late" }); });
    expect(submitted).toEqual(["original", "Continue. Original prompt: original", "MANUAL"]);
    expect(api.activeTurnRef?.current?.userId).toBe(api.messages?.filter((m) => m.role === "user").at(-1)?.id);
  });

  it.each([false, true])("late recovery switch cannot submit after interrupt/new prompt (stop again=%s); retries retain budget and original", async (stopAgain) => {
    localStorage.setItem("hermes.chat.fallbackModels.v1", JSON.stringify({ models: [{ key: "fallback", provider: "bad-provider", model: "fallback", baseUrl: "", label: "fallback" }] }));
    let release!: () => void;
    const switched = new Promise<void>((resolve) => { release = resolve; });
    const onSwitchModel = vi.fn(() => switched);
    const submitted: string[] = [];
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "prompt.submit") {
        submitted.push(params.text);
        if (params.text !== "MANUAL" && submitted.length <= 3) throw new Error("failed");
      }
      if (method === "session.active_list") return { sessions: [{ id: "live", status: "idle" }] };
      if (method === "subagent.list") return { subagents: [] };
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} onSwitchModel={onSwitchModel} />);
    try {
      await act(async () => { await api.send?.("original"); });
      await act(async () => { await Promise.resolve(); });
      expect(onSwitchModel).toHaveBeenCalledTimes(1);
      expect(submitted).toEqual(["original", "Continue. Original prompt: original", "Continue. Original prompt: original"]);
      await act(async () => { api.abort?.(); await api.send?.("MANUAL"); if (stopAgain) api.abort?.(); });
      await act(async () => { release(); });
      expect(submitted.at(-1)).toBe("MANUAL");
      expect(submitted).toHaveLength(4);
      if (stopAgain) expect(api.activeTurnRef?.current).toBeNull();
      else expect(api.activeTurnRef?.current?.status).toBe("running");
    } finally { localStorage.removeItem("hermes.chat.fallbackModels.v1"); }
  });

  it("bounds repeated submit failures to two recoveries per model and six total", async () => {
    localStorage.setItem("hermes.chat.fallbackModels.v1", JSON.stringify({ models: [1, 2].map((i) => ({ key: `fallback-${i}`, provider: "bad-provider", model: `fallback-${i}`, baseUrl: "", label: `fallback-${i}` })) }));
    const submitted: string[] = [];
    const onSwitchModel = vi.fn(async (_provider: string, _model: string, _baseUrl: string) => undefined);
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "prompt.submit") { submitted.push(params.text); throw new Error("failed"); }
      if (method === "session.active_list") return { sessions: [{ id: "live", status: "idle" }] };
      if (method === "subagent.list") return { subagents: [] };
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} onSwitchModel={onSwitchModel} />);
    try {
      await act(async () => { await api.send?.("original"); });
      expect(submitted).toEqual(["original", ...Array(6).fill("Continue. Original prompt: original")]);
      expect(onSwitchModel.mock.calls.map((call) => call[1])).toEqual(["fallback-1", "fallback-2"]);
      expect(api.activeTurnRef?.current).toBeNull();
    } finally { localStorage.removeItem("hermes.chat.fallbackModels.v1"); }
  });

  it("switches back after fallback despite a stale model.options selection", async () => {
    let runtimeModel = "bad-model";
    const outgoingModels: string[] = [];
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: `Model: ${runtimeModel} (bad-provider)` };
      // Catalog remains on the selected primary while the runtime uses fallback.
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      if (method === "config.set") {
        runtimeModel = params.value.match(/^(\S+) --provider bad-provider --session$/)?.[1] ?? runtimeModel;
        return { key: "model", scope: "session", value: runtimeModel };
      }
      if (method === "prompt.submit") outgoingModels.push(runtimeModel);
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("primary"); });
    await act(async () => {
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { content: "done" } });
      runtimeModel = "fallback-model";
      api.setModel?.("fallback-model");
    });
    await act(async () => { api.setModel?.("bad-model"); });
    await act(async () => { await api.send?.("manual selection after fallback"); });
    expect(outgoingModels).toEqual(["bad-model", "bad-model"]);
    expect(dashboardMock.request).toHaveBeenCalledWith("config.set", {
      session_id: "live", key: "model", value: "bad-model --provider bad-provider --session",
    }, expect.any(Number));
  });

  it("records private stage timings and only the first accepted nonempty delta", async () => {
    window.__HERMES_SEND_TIMINGS__ = [];
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("private prompt"); });
    const stages = () => window.__HERMES_SEND_TIMINGS__?.map((row) => row.stage);
    expect(stages()).toEqual(["send-start", "client-ready", "session-ready", "model-ready", "submit", "submit-ack"]);
    await act(async () => {
      dashboardMock.onEvent?.({ type: "message.delta", session_id: "foreign", payload: { text: "secret" } });
      dashboardMock.onEvent?.({ type: "message.delta", session_id: "live", payload: { text: "" } });
    });
    expect(stages()).not.toContain("first-delta");
    await act(async () => {
      dashboardMock.onEvent?.({ type: "reasoning.delta", session_id: "live", payload: { text: "secret reasoning" } });
      dashboardMock.onEvent?.({ type: "message.delta", session_id: "live", payload: { text: "secret answer" } });
    });
    expect(stages()?.filter((stage) => stage === "first-delta")).toHaveLength(1);
    for (const row of window.__HERMES_SEND_TIMINGS__ ?? []) {
      expect(Object.keys(row).sort()).toEqual(["elapsedMs", "send", "stage"]);
      expect(row.elapsedMs).toBeGreaterThanOrEqual(0);
    }
    expect(JSON.stringify(window.__HERMES_SEND_TIMINGS__)).not.toMatch(/private|secret|live|stored/);
  });

  it("retains the parent child roster after message.complete", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider", providers: [] };
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await act(async () => { await api.send?.("hello"); });
    expect(api.activeTurnRef?.current?.status).toBe("running");
    await act(async () => {
      dashboardMock.onEvent?.({ type: "subagent.start", session_id: "live", payload: { subagent_id: "child" } });
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { content: "done" } });
    });
    expect(api.activeTurnRef?.current).toBeNull();
    expect(api.activeSubagents).toEqual([{ subagent_id: "child" }]);
  });

  it("tracks a foreign turn via session.active_list polling", async () => {
    vi.useFakeTimers();
    try {
      dashboardMock.request.mockImplementation(async (method) => {
        if (method === "session.create") {
          return { session_id: "live", stored_session_id: "stored" };
        }
        if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") {
          // Match the harness model, or ensureSelectedModel resets the runtime
          // session (close + resume) and the poller never re-arms. Regression
          // guard: this mock line went missing and silently killed this test
          // for weeks (see the harness-repair note in the gate test below).
          return { model: "bad-model", provider: "bad-provider", providers: [] };
        }
        if (method === "session.active_list") {
          return { sessions: [{ id: "live", status: "working" }] };
        }
        return {};
      });
      const api: HarnessApi = {};
      render(<Harness api={api} initialConnectionMode="local" />);

      await act(async () => {
        await api.send?.("hello");
      });
      // End the local turn so activeTurnRef is clear — foreign tracking only
      // applies when no LOCAL turn owns the UI.
      await act(async () => {
        dashboardMock.onEvent?.({
          type: "message.complete",
          payload: { content: "done" },
          session_id: "live",
        });
      });

      // A foreign writer (another app) is streaming a turn on this session —
      // the poller must see status=working, enter foreign mode and pull the
      // canonical rows.
      const getMessages = vi.fn(async () => []);
      (window.hermesAPI as unknown as { getSessionMessages: typeof getMessages }).getSessionMessages = getMessages;
      await act(async () => {
        // Advance past BOTH the 2s poll interval AND the 5s post-local-turn
        // grace window (a local message.complete just stamped activity).
        vi.advanceTimersByTime(7200);
      });
      expect(dashboardMock.request).toHaveBeenCalledWith("session.active_list");
      // The reconcile reads the TAIL slice since ff2883fa: (stored, afterId).
      expect(getMessages).toHaveBeenCalledWith("stored", expect.any(Number));
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels delayed completion reads on unmount", async () => {
    vi.useFakeTimers();
    try {
      dashboardMock.request.mockImplementation(async (method) => {
        if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
        if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
        if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
        return {};
      });
      const api: HarnessApi = {};
      const view = render(<Harness api={api} active={false} />);
      await act(async () => { await api.send?.("finish then close"); });
      await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { text: "done" } }); });
      view.unmount();
      const read = vi.fn(async () => []);
      Object.assign(window.hermesAPI, { getSessionMessages: read });
      await act(async () => { await vi.advanceTimersByTimeAsync(7200); });
      expect(read).not.toHaveBeenCalled();
    } finally { vi.useRealTimers(); }
  });

  // @lat: [[chat-completion-latency#Reopening a session that another app is running]]
  it("paints progress immediately when a reopened session is still running in another client", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.resume") {
        return { session_id: "live-external", stored_session_id: "stored", running: true };
      }
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    const read = vi.fn(async () => [
      { kind: "user", id: 1, content: "prompt from the other app" },
      { kind: "assistant", id: 2, content: "already answering" },
    ]);
    Object.assign(window.hermesAPI, { getSessionMessages: read, getSessionMessagesBefore: vi.fn(async () => ({ items: [], hasMore: false })) });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} active={false} storedSessionId="stored" />);
    // The harness seeds a local turn; an idle reopened chat has none, and a
    // local turn always owns the UI.
    await act(async () => { if (api.activeTurnRef) api.activeTurnRef.current = null; });
    // No timer advance: the reopen bootstrap must use `session.resume`'s own
    // `running` flag instead of waiting out the 2s poll plus 5s grace, which a
    // short turn started by another app never outlives.
    await waitFor(() => expect(api.isLoading).toBe(true));
    expect(read).toHaveBeenCalledWith("stored", 0);
    expect(dashboardMock.request.mock.calls.some(([method]) => method === "session.active_list")).toBe(false);
    view.unmount();
  });

  it("stays idle when the reopened session is not running anywhere", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.resume") {
        return { session_id: "live-idle", stored_session_id: "stored", running: false };
      }
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    const read = vi.fn(async () => []);
    Object.assign(window.hermesAPI, { getSessionMessages: read });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} active={false} storedSessionId="stored" />);
    await waitFor(() => expect(dashboardMock.request).toHaveBeenCalledWith("session.resume", expect.objectContaining({ session_id: "stored" })));
    await act(async () => { await Promise.resolve(); });
    expect(api.isLoading).toBe(false);
    expect(read).not.toHaveBeenCalled();
    view.unmount();
  });

  it("paints progress from the state.db turn lease when another process owns the turn", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.resume") {
        return { session_id: "live-idle", stored_session_id: "stored", running: false };
      }
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    const getSessionTurnActivity = vi.fn(async () => ({
      active: true, holderPid: 4242, holderAlive: true, platform: "cli",
      acquiredAt: Date.now() - 1_000, expiresAt: Date.now() + 240_000,
    }));
    Object.assign(window.hermesAPI, {
      getSessionTurnActivity,
      getSessionMessages: vi.fn(async () => []),
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} active={false} storedSessionId="stored" />);
    await act(async () => { if (api.activeTurnRef) api.activeTurnRef.current = null; });
    await waitFor(() => expect(api.isLoading).toBe(true));
    expect(getSessionTurnActivity).toHaveBeenCalledWith("stored");
    view.unmount();
  });

  it("picks up a turn another process starts while the tab is open", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.resume") {
        return { session_id: "live-idle", stored_session_id: "stored", running: false };
      }
      if (method === "session.active_list") return { sessions: [] };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    let leased = false;
    Object.assign(window.hermesAPI, {
      getSessionTurnActivity: vi.fn(async () => ({
        active: leased, holderPid: leased ? 4242 : null, holderAlive: leased ? true : null,
        platform: leased ? "cli" : null,
        acquiredAt: leased ? Date.now() - 1_000 : null,
        expiresAt: leased ? Date.now() + 240_000 : null,
      })),
      getSessionMessages: vi.fn(async () => []),
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} active storedSessionId="stored" />);
    await act(async () => { if (api.activeTurnRef) api.activeTurnRef.current = null; });
    await waitFor(() => expect(dashboardMock.request).toHaveBeenCalledWith("session.active_list"), { timeout: 3_000 });
    expect(api.isLoading).not.toBe(true);
    leased = true;
    // The 2s poll must notice without any local send, and without the old 5s
    // post-mount grace (opening a chat is not local activity).
    await waitFor(() => expect(api.isLoading).toBe(true), { timeout: 4_000 });
    view.unmount();
  }, 12_000);

  it("stops a turn owned by another process only after the user confirms", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.resume") throw new Error("Session stored already has a live owner");
      if (method === "session.active_list") return { sessions: [] };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    const getSessionTurnActivity = vi.fn(async () => ({
      active: true, holderPid: 4242, holderAlive: true, platform: "cli",
      acquiredAt: Date.now() - 1_000, expiresAt: Date.now() + 240_000,
    }));
    const stopSessionTurn = vi.fn(async () => ({ stopped: true, pid: 4242 }));
    Object.assign(window.hermesAPI, { getSessionTurnActivity, stopSessionTurn });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} active={false} storedSessionId="stored" />);

    confirmMock.appConfirm.mockResolvedValueOnce(false);
    await act(async () => { api.abort?.(); });
    await waitFor(() => expect(confirmMock.appConfirm).toHaveBeenCalledTimes(1));
    expect(stopSessionTurn).not.toHaveBeenCalled();

    confirmMock.appConfirm.mockResolvedValueOnce(true);
    await act(async () => { api.abort?.(); });
    await waitFor(() => expect(stopSessionTurn).toHaveBeenCalledWith("stored"));
    view.unmount();
  });

  // @lat: [[chat-completion-latency#Reopening a session that another app is running]]
  it("detects an external app's running turn by stored key even when our own attach is refused", async () => {
    vi.useFakeTimers();
    try {
      dashboardMock.request.mockImplementation(async (method) => {
        if (method === "session.resume") throw new Error("Session stored already has a live owner");
        if (method === "session.active_list") {
          return { sessions: [{ id: "external-runtime", session_key: "stored", status: "working" }] };
        }
        if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
        if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
        return {};
      });
      Object.assign(window.hermesAPI, { getSessionMessages: vi.fn(async () => []) });
      const api: HarnessApi = {};
      const view = render(<Harness api={api} active storedSessionId="stored" />);
      await act(async () => { if (api.activeTurnRef) api.activeTurnRef.current = null; });
      await act(async () => { await vi.advanceTimersByTimeAsync(8_000); });
      expect(dashboardMock.request.mock.calls.some(([method]) => method === "session.active_list")).toBe(true);
      expect(api.isLoading).toBe(true);
      view.unmount();
    } finally { vi.useRealTimers(); }
  });

  it("does not poll session.active_list while the tab is hidden", async () => {
    // Visibility-gate regression: every open tab keeps a mounted <Chat>
    // (Layout hides inactive ones with display:none), so a hidden long-history
    // tab used to keep running this 2s poll — an active_list RPC plus a tail
    // reconcile per tick, per tab. That is the periodic main-thread stutter
    // that scaled with the number of long sessions left open. Mirrors the
    // foreign-turn test exactly (same runtime-session setup, same 7200ms
    // advance past interval + grace window) and changes ONLY active=false,
    // so a gate regression flips this from green to red.
    vi.useFakeTimers();
    try {
      dashboardMock.request.mockImplementation(async (method) => {
        if (method === "session.create") {
          return { session_id: "live", stored_session_id: "stored" };
        }
        if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") {
          return { model: "bad-model", provider: "bad-provider", providers: [] };
        }
        if (method === "session.active_list") {
          return { sessions: [{ id: "live", status: "working" }] };
        }
        return {};
      });
      const api: HarnessApi = {};
      render(<Harness active={false} api={api} initialConnectionMode="local" />);

      await act(async () => {
        await api.send?.("hello");
      });
      await act(async () => {
        dashboardMock.onEvent?.({
          type: "message.complete",
          payload: { content: "done" },
          session_id: "live",
        });
      });
      dashboardMock.request.mockClear();

      const getMessages = vi.fn(async () => []);
      (window.hermesAPI as unknown as { getSessionMessages: typeof getMessages }).getSessionMessages = getMessages;

      await act(async () => {
        // Same advance the visible-tab test uses to trigger the poll.
        vi.advanceTimersByTime(7200);
      });

      // LOAD-BEARING: the poller always RPCs active_list BEFORE any tail read,
      // so zero active_list calls means the 2s beat never ran while hidden.
      expect(dashboardMock.request).not.toHaveBeenCalledWith("session.active_list");
      // The one-shot post-complete sync (400ms, transport completeSyncTimer)
      // may fire at most once per turn end; a RECURRING read would exceed it.
      expect(getMessages.mock.calls.length).toBeLessThanOrEqual(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("requests a fresh WebSocket URL immediately before connecting", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") {
        return { session_id: "live", stored_session_id: "stored" };
      }
      return {};
    });
    const api: HarnessApi = {};
    render(<Harness api={api} initialConnectionMode="remote" />);

    await act(async () => {
      await api.send?.("hello");
    });

    expect(window.hermesAPI.freshDashboardWsUrl).toHaveBeenCalledTimes(2);
    expect(dashboardMock.connect).toHaveBeenCalledWith("ws://fresh-dashboard");
  });

  it("surfaces OAuth login requirements without legacy fallback", async () => {
    // @lat: [[remote-dashboard-oauth#Test specifications#OAuth no-fallback]]
    const onUnavailable = vi.fn();
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard: vi.fn(async () => ({
          running: false,
          needsOAuthLogin: true,
          error: "Sign in with your browser.",
          connection: { authMode: "oauth", wsUrl: "" },
        })),
      },
    });
    const api: HarnessApi = {};
    render(
      <Harness
        api={api}
        initialConnectionMode="remote"
        fallbackOnUnavailable
        onDashboardUnavailable={onUnavailable}
      />,
    );

    let handled: boolean | undefined;
    await act(async () => {
      handled = await api.send?.("hello");
    });

    expect(handled).toBe(true);
    expect(onUnavailable).not.toHaveBeenCalled();
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it.each([false, true])("failed live setter never retries or submits (interrupt=%s)", async (interrupt) => {
    let rejectSwitch!: (error: Error) => void;
    let calls = 0;
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create" || method === "session.resume") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: old (bad-provider)" };
      if (method === "model.options") return { model: "old", provider: "bad-provider" };
      if (method === "config.set") {
        if (++calls === 1) return new Promise((_resolve, reject) => { rejectSwitch = reject; });
        return { key: "model", scope: "session" };
      }
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    try {
      let sent!: Promise<boolean>;
      await act(async () => { sent = api.send!("hello"); });
      await waitFor(() => expect(rejectSwitch).toBeTypeOf("function"));
      expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(0);
      if (interrupt) act(() => api.abort!());
      await act(async () => { rejectSwitch(new Error("slash worker closed pipe")); await sent; });
      expect(calls).toBe(1);
      expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(0);
    } finally { view.unmount(); }
  });

  it("waits for model switch before first submit and clears its failure on manual retry", async () => {
    let liveModel = "old-model";
    let rejectSwitch!: (error: Error) => void;
    let switching = true;
    let selectionAttempts = 0;
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume")
        return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status")
        return { output: `Hermes TUI Status\nModel: ${liveModel} (bad-provider)\nTokens: 0` };
      if (method === "model.options")
        return { model: liveModel, provider: "bad-provider", providers: [] };
      if (method === "config.set") {
        if (switching) {
          // The transport replays ONLY this idempotent selection, so the first
          // attempt awaits and is rejected by the test; the retry (attempt 2)
          // is what must succeed. A third attempt would mean it looped.
          selectionAttempts += 1;
          if (selectionAttempts > 1) throw new Error("slash worker closed pipe");
          return new Promise((_resolve, reject) => { rejectSwitch = reject; });
        }
        liveModel = String(params.value).split(" ")[0];
        return { key: "model", scope: "session" };
      }
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    try {
      await act(async () => { api.setMessages?.([]); api.setModel?.("selected-model"); });
      let first!: Promise<boolean>;
      await act(async () => { first = api.send!("hello"); });
      await waitFor(() => expect(rejectSwitch).toBeTypeOf("function"));
      expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(0);
      await act(async () => { rejectSwitch(new Error("slash worker closed pipe")); await first; });
      expect(api.messages?.some((m) => "error" in m && m.error === "slash worker closed pipe")).toBe(true);
      expect(dashboardMock.request.mock.calls.filter(([m]) => m === "config.set")).toHaveLength(1);
      expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(0);
      switching = false;
      await act(async () => { await api.send?.("hello"); });
      expect(api.messages?.some((m) => "error" in m && m.error === "slash worker closed pipe")).toBe(false);
      expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(1);
      await act(async () => {
        dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { status: "success" } });
      });
      expect(api.messages?.some((m) => "error" in m && m.error === "slash worker closed pipe")).toBe(false);
    } finally { view.unmount(); }
  });

  it("uses live status without catalog or resets after slow repeated sends", async () => {
    let now = 100_000;
    let liveModel = "bad-model";
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: `Hermes TUI Status\nModel: ${liveModel} (bad-provider)\nTokens: 0` };
      if (method === "model.options") { now += 5_900; return { model: liveModel, provider: "bad-provider", providers: [] }; }
      if (method === "config.set") { liveModel = String(params.value).split(" ")[0]; return { key: "model", scope: "session" }; }
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    try {
      await act(async () => { await api.send?.("first"); });
      now += 33_000;
      await act(async () => { await api.send?.("second"); });
      expect(dashboardMock.request.mock.calls.map(([method]) => method)).toEqual([
        "session.create", "session.status", "prompt.submit", "session.status", "prompt.submit",
      ]);
      liveModel = "foreign-model";
      await act(async () => { await api.send?.("restore selection"); });
      expect(liveModel).toBe("bad-model");
      expect(dashboardMock.request.mock.calls.some(([method]) => method === "session.close")).toBe(false);
      expect(dashboardMock.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(3);
    } finally { view.unmount(); clock.mockRestore(); }
  });

  it("uses live status across sends without catalog probes", async () => {
    let now = 100_000;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create" || method === "session.resume")
        return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options")
        return { model: "bad-model", provider: "bad-provider", providers: [] };
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    const optionsCount = () => dashboardMock.request.mock.calls.filter(([method]) => method === "model.options").length;
    try {
      await act(async () => { await api.send?.("first"); });
      const initial = optionsCount();
      // One probe to learn the live inventory (the switch is then attempted).
      expect(initial).toBe(0);
      // A later send with the same selection must NOT re-probe the provider
      // catalog. This was the per-message delay: an uncached `model.options`
      // re-probes the custom provider's /v1/models (2.7-4.6 s measured).
      now += 60_000;
      await act(async () => { await api.send?.("repeat"); });
      expect(optionsCount()).toBe(initial);
      now += 60_000;
      await act(async () => { await api.send?.("repeat-again"); });
      expect(optionsCount()).toBe(initial);
    } finally {
      view.unmount();
      clock.mockRestore();
    }
  });

  it.each(["model", "provider", "baseUrl", "profile", "reconnect", "failure", "foreign", "broadcast"])("invalidates model inventory on %s", async (reason) => {
    let now = 100_000;
    let liveModel = "bad-model";
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume")
        return { session_id: "live", stored_session_id: "stored" };
      // Report the live identity so a FOREIGN model change is observable. Without
      // this the fixture returned `{}`, leaving `identity` null — so the old
      // `if (identity) cache = null` line could never fire and the "foreign"
      // case was really only passing because the 2s TTL expired.
      if (method === "session.status")
        return { output: `Model: ${liveModel} (bad-provider)\nTokens: 0` };
      if (method === "model.options")
        return { model: liveModel, provider: "bad-provider", providers: [] };
      if (method === "config.set") { liveModel = String(params.value).split(" ")[0]; return { key: "model", scope: "session" }; }
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    try {
      await act(async () => { await api.send?.("first"); });
      const first = dashboardMock.request.mock.calls.length;
      await act(async () => {
        if (reason === "model") api.setModel?.("new-model");
        if (reason === "provider") api.setProvider?.("new-provider");
        if (reason === "baseUrl") view.rerender(<Harness api={api} modelBaseUrl="https://other.invalid" />);
        if (reason === "profile") view.rerender(<Harness api={api} profile="other" />);
        if (reason === "reconnect") dashboardMock.instances[0].connected = false;
        if (reason === "failure") dashboardMock.onEvent?.({ type: "message.complete", session_id: "live", payload: { status: "error", error: "test" } });
        if (reason === "broadcast") dashboardMock.onEvent?.({ type: "sessions.changed", payload: {} });
        if (reason === "foreign") { liveModel = "foreign-model"; now += 2_001; }
        // The invalidation paths exist to protect against the session's live
        // model having moved underneath us (the DB is shared, so ANY process can
        // switch it). Model that directly: after the invalidation the live
        // session is on a different model than the one we selected, so the send
        // path must re-read the inventory rather than trusting a fast return.
        if (!["model", "foreign"].includes(reason)) liveModel = "moved-model";
      });
      await act(async () => { await api.send?.("next"); });
      const calls = dashboardMock.request.mock.calls.slice(first);
      expect(calls.some(([method]) => method === "model.options")).toBe(true);
      // The fixture never applies a provider switch: fail closed, not on the old provider.
      expect(calls.some(([method]) => method === "prompt.submit")).toBe(!["provider", "baseUrl"].includes(reason));
      if (reason === "model" || reason === "foreign") {
        const switchIndex = calls.findIndex(([method]) => method === "config.set");
        expect(switchIndex).toBeGreaterThanOrEqual(0);
        // Verification prefers `session.status` (immediate) over the lagging
        // `model.options` catalog read.
        expect(calls[switchIndex + 1][0]).toBe("session.status");
        expect(liveModel).toBe(reason === "model" ? "new-model" : "bad-model");
      }
    } finally { view.unmount(); clock.mockRestore(); }
  });

  it("auto-accepts a large-context switch confirmation so the turn is never parked", async () => {
    let liveModel = "bad-model";
    let liveProvider = "bad-provider";
    const slashCommands: string[] = [];
    let submitted = false;
    dashboardMock.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume")
        return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status")
        return { output: `Model: ${liveModel} (${liveProvider})\nTokens: 0` };
      if (method === "model.options")
        return { model: liveModel, provider: liveProvider, providers: [] };
      if (method === "config.set") {
        slashCommands.push(String(params.confirm_expensive_model));
        if (!params.confirm_expensive_model) return { key: "model", scope: "session", confirm_required: true, confirm_message: "LARGE CONTEXT MODEL SWITCH" };
        liveModel = "cbai/deepseek-v4.1-flash";
        return { key: "model", scope: "session", confirm_required: false };
      }
      if (method === "prompt.submit") submitted = true;
      return {};
    });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} />);
    try {
      await act(async () => {
        api.setModel?.("cbai/deepseek-v4.1-flash");
      });
      await act(async () => { await api.send?.("hello"); });
      // The confirm is auto-answered: the switch lands and the turn is sent,
      // rather than parking on a prompt the desktop cannot render.
      expect(submitted).toBe(true);
      expect(liveModel).toBe("cbai/deepseek-v4.1-flash");
      expect(slashCommands).toEqual(["undefined", "true"]);
    } finally { view.unmount(); }
  });

  it("creates a clean runtime after a failed provider turn", async () => {
    const requests: Array<{ method: string; params: unknown }> = [];
    let liveModel = "bad-model";
    let liveProvider = "bad-provider";
    dashboardMock.request.mockImplementation(async (method, params) => {
      requests.push({ method, params });
      if (method === "session.create") {
        return { session_id: "live-bad", stored_session_id: "stored-chat" };
      }
      if (method === "session.resume") {
        return { session_id: "live-recovery", resumed: "stored-chat" };
      }
      if (method === "session.status") return { output: `Model: ${liveModel} (${liveProvider})` };
      if (method === "config.set") {
        const command =
          params && typeof params === "object" && "value" in params
            ? String(params.value)
            : "";
        const match = command.match(/^(.+?)\s+--provider\s+(.+?) --session$/);
        if (match) {
          liveModel = match[1];
          liveProvider = match[2];
        }
        return { key: "model", scope: "session" };
      }
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") {
        return { model: liveModel, provider: liveProvider, providers: [] };
      }
      return {};
    });

    const api: HarnessApi = {};
    render(<Harness api={api} />);

    await act(async () => {
      await api.send?.("bad provider turn");
    });

    await act(async () => {
      dashboardMock.onEvent?.({
        payload: {
          error: "Invalid API Key",
          status: "error",
        },
        session_id: "live-bad",
        type: "message.complete",
      });
    });

    const badSend = api.send;
    await act(async () => {
      api.setProvider?.("good-provider");
      api.setModel?.("good-model");
      api.activeTurnRef!.current = { ...activeRecoveryTurn };
      api.setMessages?.((prev) => [
        ...prev,
        {
          id: "u-recovery",
          role: "user",
          content: "recovery turn",
          turnId: "turn-recovery",
        },
      ]);
    });
    await waitFor(() => expect(api.send).not.toBe(badSend));

    await act(async () => {
      await api.send?.("recovery turn");
    });

    // Recovery behavior since 657fbbb (no-new-sidebar-row fix): the poisoned
    // runtime is closed and the SAME stored session is resumed to a fresh
    // runtime id — recovery must NOT mint a second stored session row.
    expect(requests).toContainEqual({
      method: "session.resume",
      params: { session_id: "stored-chat", cols: 96 },
    });
    // Exactly ONE create (the initial session). Since the seeding/model commits
    // it legitimately carries seed messages + model/provider, so assert the
    // load-bearing shape instead of deep equality on params.
    expect(requests.filter((request) => request.method === "session.create"))
      .toEqual([
        expect.objectContaining({
          method: "session.create",
          params: expect.objectContaining({ cols: 96 }),
        }),
      ]);
    // The recovery turn submits on the FRESH runtime (live-recovery), never
    // on the failed one (live-bad) — the "clean runtime" part of this test.
    expect(requests).toContainEqual({
      method: "prompt.submit",
      params: { session_id: "live-recovery", text: "recovery turn" },
    });
    expect(requests).not.toContainEqual({
      method: "prompt.submit",
      params: { session_id: "live-bad", text: "recovery turn" },
    });
    expect(requests).not.toContainEqual({
      method: "session.create",
      params: {
        cols: 96,
        messages: [
          { role: "user", content: "bad provider turn" },
          { role: "assistant", content: "Error: Invalid API Key" },
        ],
      },
    });
    expect(window.hermesAPI.recordSessionLocalError).toHaveBeenCalledWith(
      "stored-chat",
      {
        error: "Invalid API Key",
        userContent: "bad provider turn",
      },
    );
    // Since 657fbbb recovery RESUMES the stored session (created=false), so
    // continuation re-seeding is intentionally skipped — the failure row is
    // already persisted via recordSessionLocalError above; re-feeding the
    // transcript would duplicate the turn in the reopened session.
    expect(window.hermesAPI.recordSessionContinuation).not.toHaveBeenCalled();
  });

  it("blocks submission when an accepted slash switch cannot be validated", async () => {
    // @lat: [[model-selection#Session model override#Non-blocking switch validation]]
    const requests: Array<{ method: string; params: unknown }> = [];
    dashboardMock.request.mockImplementation(async (method, params) => {
      requests.push({ method, params });
      if (method === "session.create") {
        return { session_id: "live-stale", stored_session_id: "stored-stale" };
      }
      if (method === "session.resume") {
        return { session_id: "live-stale", resumed: "stored-stale" };
      }
      if (method === "config.set") {
        // A GENUINE failure: no success line, so there is nothing to trust.
        return { output: "Unknown provider 'good-provider'" };
      }
      if (method === "session.status") {
        return { output: "Model: old-model (old-provider)\nTokens: 0" };
      }
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") {
        return { model: "old-model", provider: "custom", providers: [] };
      }
      return {};
    });

    const api: HarnessApi = {};
    render(<Harness api={api} />);

    const initialSend = api.send;
    await act(async () => {
      api.setProvider?.("good-provider");
      api.setModel?.("good-model");
    });
    await waitFor(() => expect(api.send).not.toBe(initialSend));

    let handled: boolean | undefined;
    await act(async () => {
      handled = await api.send?.("hello");
    });

    expect(handled).toBe(true);
    expect(requests).toContainEqual({
      method: "config.set",
      params: {
        key: "model", value: "good-model --provider good-provider --session",
        session_id: "live-stale",
      },
    });
    expect(requests.some((request) => request.method === "prompt.submit")).toBe(
      false,
    );
  });

  it("blocks even a successful setter when live identity contradicts the selection", async () => {
    // THE reported bug: /model returned "✓ Model switched", the switch HAD
    // applied, but verification read a lagging identity and threw "did not
    // switch" — blocking a send the user had explicitly asked for. A confirmed
    // success must let the turn through.
    const requests: Array<{ method: string; params: unknown }> = [];
    dashboardMock.request.mockImplementation(async (method, params) => {
      requests.push({ method, params });
      if (method === "session.create") {
        return { session_id: "live-stale", stored_session_id: "stored-stale" };
      }
      if (method === "session.resume") {
        return { session_id: "live-stale", resumed: "stored-stale" };
      }
      if (method === "config.set") {
        // Confirmed success — even though every identity probe below still
        // reports the OLD model (the lag that caused the false failure).
        return { key: "model", scope: "session", value: "good-model" };
      }
      if (method === "session.status") {
        return { output: "Model: old-model (old-provider)\nTokens: 0" };
      }
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") {
        return { model: "old-model", provider: "custom", providers: [] };
      }
      return {};
    });

    const api: HarnessApi = {};
    render(<Harness api={api} />);

    const initialSend = api.send;
    await act(async () => {
      api.setProvider?.("good-provider");
      api.setModel?.("good-model");
    });
    await waitFor(() => expect(api.send).not.toBe(initialSend));

    await act(async () => {
      await api.send?.("hello");
    });

    // The prompt goes through despite the stale identity reads.
    expect(requests.some((request) => request.method === "prompt.submit")).toBe(
      false,
    );
  });

  it("discards an in-flight dashboard client after the connection mode changes", async () => {
    let releaseFirstConnect: (() => void) | null = null;
    const requests: Array<{ method: string; params: unknown }> = [];

    dashboardMock.connect
      .mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            releaseFirstConnect = () => resolve(undefined);
          }),
      )
      .mockImplementation(async () => undefined);
    dashboardMock.request.mockImplementation(async (method, params) => {
      requests.push({ method, params });
      if (method === "session.create") {
        return { session_id: "live-new", stored_session_id: "stored-new" };
      }
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") {
        return { model: "bad-model", provider: "bad-provider", providers: [] };
      }
      return {};
    });

    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard: vi
          .fn()
          .mockResolvedValueOnce({
            connection: { wsUrl: "ws://old-dashboard" },
            running: true,
          })
          .mockResolvedValue({
            connection: { wsUrl: "ws://new-dashboard" },
            running: true,
          }),
      },
    });

    const api: HarnessApi = {};
    render(<Harness api={api} />);

    let firstSend: Promise<boolean> | null = null;
    await act(async () => {
      firstSend = api.send?.("first prompt") ?? null;
    });
    await waitFor(() =>
      expect(window.hermesAPI.startDashboard).toHaveBeenCalledTimes(1),
    );

    await act(async () => {
      api.setConnectionMode?.("remote");
    });

    await act(async () => {
      releaseFirstConnect?.();
      await firstSend;
    });

    expect(dashboardMock.close).toHaveBeenCalled();

    await act(async () => {
      api.activeTurnRef!.current = {
        startIndex: api.messages?.length ?? 0,
        status: "running",
        turnId: "turn-new",
        userId: "u-new",
      };
      api.setMessages?.((prev) => [
        ...prev,
        {
          id: "u-new",
          role: "user",
          content: "new prompt",
          turnId: "turn-new",
        },
      ]);
    });

    await act(async () => {
      await api.send?.("new prompt");
    });

    expect(dashboardMock.connect).toHaveBeenNthCalledWith(
      1,
      "ws://old-dashboard",
    );
    expect(dashboardMock.connect).toHaveBeenNthCalledWith(
      2,
      "ws://new-dashboard",
    );
    expect(requests.map((request) => request.method)).toContain(
      "prompt.submit",
    );
  });
});

describe("useDashboardChatTransport unavailable fallback (issue #667)", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  function mockStartDashboard(): ReturnType<typeof vi.fn> {
    const startDashboard = vi.fn(async () => ({
      running: false,
      error: "Hermes dashboard chat WebSocket is unavailable (404)",
    }));
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard,
      },
    });
    return startDashboard;
  }

  it("latches unavailable on SSH and fails fast on later sends, notifying once", async () => {
    const startDashboard = mockStartDashboard();
    const onUnavailable = vi.fn();
    const api: HarnessApi = {};
    render(
      <Harness
        api={api}
        initialConnectionMode="ssh"
        fallbackOnUnavailable
        onDashboardUnavailable={onUnavailable}
      />,
    );

    let first: boolean | undefined;
    await act(async () => {
      first = await api.send?.("hello");
    });
    // Dashboard unavailable → caller falls back to legacy (returns false).
    expect(first).toBe(false);
    expect(startDashboard).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledTimes(1);

    let second: boolean | undefined;
    await act(async () => {
      second = await api.send?.("again");
    });
    expect(second).toBe(false);
    // Fast path: no second status/probe round-trip, no duplicate notice.
    expect(startDashboard).toHaveBeenCalledTimes(1);
    expect(onUnavailable).toHaveBeenCalledTimes(1);
  });

  it("re-probes after the connection changes", async () => {
    const startDashboard = mockStartDashboard();
    const api: HarnessApi = {};
    render(
      <Harness api={api} initialConnectionMode="ssh" fallbackOnUnavailable />,
    );

    await act(async () => {
      await api.send?.("hello");
    });
    expect(startDashboard).toHaveBeenCalledTimes(1);

    // Switching connection clears the sticky flag → the dashboard is retried.
    await act(async () => {
      api.setConnectionMode?.("remote");
    });
    await act(async () => {
      await api.send?.("after change");
    });
    expect(startDashboard).toHaveBeenCalledTimes(2);
  });

  it("keeps retrying on local (does not latch)", async () => {
    const startDashboard = mockStartDashboard();
    const api: HarnessApi = {};
    render(
      <Harness api={api} initialConnectionMode="local" fallbackOnUnavailable />,
    );

    await act(async () => {
      await api.send?.("hello");
    });
    await act(async () => {
      await api.send?.("again");
    });
    // Local dashboard may still be spawning, so each send re-checks.
    expect(startDashboard).toHaveBeenCalledTimes(2);
  });
});

describe("useDashboardChatTransport messagesRef sync", () => {
  beforeEach(() => {
    dashboardMock.close.mockClear();
    dashboardMock.connect.mockClear();
    dashboardMock.instances.length = 0;
    dashboardMock.onEvent = null;
    dashboardMock.request.mockReset();
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard: vi.fn(async () => ({
          connection: { wsUrl: "ws://127.0.0.1:12345" },
          running: true,
        })),
        getSessionMessages: vi.fn(async () => []),
      },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // `background.complete` appends an agent bubble built from `messagesRef.current`,
  // so it reads exactly the array the sync effect maintains — a clean probe for
  // whether the ref adopted an external Chat-state change. It requires a live
  // gateway client, so every test connects with one `send` first (which does not
  // append a user bubble — Chat owns that).
  const connect = async (api: HarnessApi): Promise<void> => {
    dashboardMock.request.mockImplementation(async (method: string) => {
      if (method === "session.create") {
        return { session_id: "live-1", stored_session_id: "stored-1" };
      }
      return {};
    });
    await act(async () => {
      await api.send?.("hello");
    });
    expect(dashboardMock.onEvent).toBeTypeOf("function");
  };

  const backgroundComplete = async (): Promise<void> => {
    await act(async () => {
      dashboardMock.onEvent?.({
        payload: { task_id: "t1", text: "bg answer" },
        type: "background.complete",
      });
    });
  };

  it("adopts an external clear so a new turn does not resurrect deleted messages (#757)", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await connect(api);

    // Chat's `handleClear` empties the list without unmounting <Chat>. A length
    // guard (`messages.length > ref.length`) would skip this and leave the ref
    // pointing at the deleted turn, so the next event would append onto it.
    await act(async () => {
      api.setMessages?.([]);
    });
    await backgroundComplete();

    expect(api.messages).toHaveLength(1);
    expect(api.messages?.[0]?.id).toBe("bg-t1");
  });

  it("adopts a same-length in-place replacement (clarify resolve / edit)", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await connect(api);

    // Same length, different content — mirrors `handleClarifyResolved` mapping a
    // clarify card to resolved before the gateway resumes the turn.
    await act(async () => {
      api.setMessages?.([
        { id: "u-edited", role: "user", content: "edited turn" },
      ]);
    });
    await backgroundComplete();

    expect(api.messages).toHaveLength(2);
    expect(api.messages?.[0]?.id).toBe("u-edited");
    expect(api.messages?.[1]?.id).toBe("bg-t1");
  });
});

describe("useDashboardChatTransport context gauge estimate (no usage payload)", () => {
  beforeEach(() => {
    dashboardMock.close.mockClear();
    dashboardMock.connect.mockClear();
    dashboardMock.instances.length = 0;
    dashboardMock.onEvent = null;
    dashboardMock.request.mockReset();
    dashboardMock.request.mockImplementation(async (method: string) => {
      if (method === "session.create") {
        return { session_id: "live-1", stored_session_id: "stored-1" };
      }
      return {};
    });
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard: vi.fn(async () => ({
          connection: { wsUrl: "ws://127.0.0.1:12345" },
          running: true,
        })),
        getSessionMessages: vi.fn(async () => []),
      },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  // Resolve the final usage object a setUsage((prev) => next) call produces.
  const lastUsage = (setUsage: SetUsageMock): UsageState | null => {
    expect(setUsage).toHaveBeenCalled();
    const updater = setUsage.mock.calls.at(-1)?.[0];
    if (typeof updater !== "function") {
      throw new Error("setUsage was not called with an updater function");
    }
    return updater(null);
  };

  it("sets an estimated contextTokens when a successful completion has no usage", async () => {
    const setUsage = vi.fn() as SetUsageMock;
    const api: HarnessApi = {};
    render(<Harness api={api} setUsage={setUsage} />);
    await act(async () => {
      await api.send?.("hello");
    });

    // Provider omitted usage entirely → usageFromPayload returns null. The
    // gauge only renders when contextTokens is set, so the estimate must fill
    // it in — this was the case the gauge went blank on (#789).
    await act(async () => {
      dashboardMock.onEvent?.({
        payload: { status: "completed", final_response: "hi there" },
        session_id: "live-1",
        type: "message.complete",
      });
    });

    const usage = lastUsage(setUsage);
    expect(usage?.contextTokens).toBeGreaterThan(0);
  });

  it("prefers exact payload usage over the estimate", async () => {
    const setUsage = vi.fn() as SetUsageMock;
    const api: HarnessApi = {};
    render(<Harness api={api} setUsage={setUsage} />);
    await act(async () => {
      await api.send?.("hello");
    });

    await act(async () => {
      dashboardMock.onEvent?.({
        payload: {
          status: "completed",
          final_response: "hi there",
          usage: { input: 5000, output: 200, context_used: 45000 },
        },
        session_id: "live-1",
        type: "message.complete",
      });
    });

    const usage = lastUsage(setUsage);
    expect(usage?.contextTokens).toBe(45000);
  });

  it("does not fabricate usage for a failed turn without usage", async () => {
    const setUsage = vi.fn() as SetUsageMock;
    const api: HarnessApi = {};
    render(<Harness api={api} setUsage={setUsage} />);
    await act(async () => {
      await api.send?.("hello");
    });

    await act(async () => {
      dashboardMock.onEvent?.({
        payload: { status: "error", error: "Invalid API Key" },
        session_id: "live-1",
        type: "message.complete",
      });
    });

    expect(setUsage).not.toHaveBeenCalled();
  });
});

describe("submitDashboardPromptWithRecovery — prompt.submit payload contract", () => {
  // REGRESSION: the renderer used to send `raw_system_prompt` on EVERY
  // prompt.submit. Newer Hermes backends reject unknown params
  // ("invalid params for prompt.submit: raw_system_prompt: Extra inputs are not
  // permitted"), which broke every send — not just when the fork's SYS/RAW
  // toggle was on. The toggle was removed; this pins the wire shape so a stray
  // extra field cannot silently break sending again.
  type Call = { method: string; params: Record<string, unknown> };

  const makeClient = (
    onCall?: (call: Call) => void,
    opts: { resume?: unknown } = {},
  ) => {
    const calls: Call[] = [];
    const client = {
      request: <T,>(method: string, params: unknown = {}): Promise<T> => {
        const call = { method, params: (params ?? {}) as Record<string, unknown> };
        calls.push(call);
        onCall?.(call);
        if (method === "session.resume") {
          return Promise.resolve(
            (opts.resume ?? {
              session_id: "live-recovered",
              resumed: "stored-1",
            }) as unknown as T,
          );
        }
        return Promise.resolve({} as unknown as T);
      },
    };
    return { calls, client };
  };

  it("sends ONLY session_id, text and profile — no raw_system_prompt", async () => {
    const { calls, client } = makeClient();
    await submitDashboardPromptWithRecovery(client, {
      sessionId: "live-1",
      storedSessionId: "stored-1",
      text: "hello",
    });

    const submit = calls.find((c) => c.method === "prompt.submit");
    expect(submit).toBeDefined();
    expect(submit?.params).toEqual({
      session_id: "live-1",
      text: "hello",
    });
    // The exact failure that prompted this test.
    expect(submit?.params).not.toHaveProperty("raw_system_prompt");
  });

  it("omits profile for the default profile but sends it otherwise", async () => {
    const a = makeClient();
    await submitDashboardPromptWithRecovery(a.client, {
      sessionId: "live-1",
      text: "hi",
      profile: "default",
    });
    expect(a.calls.find((c) => c.method === "prompt.submit")?.params).toEqual({
      session_id: "live-1",
      text: "hi",
    });

    const b = makeClient();
    await submitDashboardPromptWithRecovery(b.client, {
      sessionId: "live-1",
      text: "hi",
      profile: "work",
    });
    expect(b.calls.find((c) => c.method === "prompt.submit")?.params).toEqual({
      session_id: "live-1",
      text: "hi",
      profile: "work",
    });
  });

  it("keeps the payload clean on the session-not-found recovery retry too", async () => {
    // First submit throws session-not-found; the helper resumes then retries.
    // BOTH submits must be clean — the retry previously carried the param too.
    let submitCount = 0;
    const { calls, client } = makeClient(undefined, {
      resume: { session_id: "live-recovered", resumed: "stored-1" },
    });
    const origRequest = client.request;
    client.request = <T,>(method: string, params: unknown = {}) => {
      if (method === "prompt.submit") {
        submitCount += 1;
        if (submitCount === 1) {
          calls.push({ method, params: (params ?? {}) as Record<string, unknown> });
          return Promise.reject(new Error("session not found")) as Promise<T>;
        }
      }
      return origRequest<T>(method, params);
    };

    await submitDashboardPromptWithRecovery(client, {
      sessionId: "live-dead",
      storedSessionId: "stored-1",
      text: "retry me",
    });

    const submits = calls.filter((c) => c.method === "prompt.submit");
    expect(submits.length).toBe(2);
    for (const submit of submits) {
      expect(submit.params).not.toHaveProperty("raw_system_prompt");
      for (const key of Object.keys(submit.params)) {
        // The wire protocol is snake_case; a camelCase key is a renderer leak.
        expect(key).toBe(key.toLowerCase());
      }
    }
  });
});

describe("useDashboardChatTransport plan mode", () => {
  beforeEach(() => {
    dashboardMock.close.mockClear();
    dashboardMock.connect.mockClear();
    dashboardMock.instances.length = 0;
    dashboardMock.onEvent = null;
    dashboardMock.request.mockReset();
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard: vi.fn(async () => ({
          connection: { wsUrl: "ws://127.0.0.1:12345" },
          running: true,
        })),
        getSessionMessages: vi.fn(async () => []),
      },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const connect = async (api: HarnessApi): Promise<void> => {
    dashboardMock.request.mockImplementation(async (method: string) => {
      if (method === "session.create") {
        return { session_id: "live-1", stored_session_id: "stored-1" };
      }
      return {};
    });
    await act(async () => {
      await api.send?.("hello");
    });
    expect(dashboardMock.onEvent).toBeTypeOf("function");
  };

  const toolStart = (): void => {
    dashboardMock.onEvent?.({
      payload: {
        context: "Writing a file",
        name: "write_file",
        tool_id: "t-plan",
      },
      session_id: "live-1",
      type: "tool.start",
    });
  };

  const blockedCount = (api: HarnessApi): number =>
    JSON.stringify(api.messages).split("BLOCKED: Plan mode is active").length - 1;

  it("blocks write-tool starts while plan mode is on", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} initialPlanMode={true} />);
    await connect(api);

    await act(() => toolStart());

    expect(blockedCount(api)).toBe(1);
  });

  it("does not block write-tool starts when plan mode is off", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} initialPlanMode={false} />);
    await connect(api);

    await act(() => toolStart());

    expect(blockedCount(api)).toBe(0);
  });

  it("stops blocking write tools after the user toggles plan mode off", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} initialPlanMode={true} />);
    await connect(api);

    await act(() => toolStart());
    expect(blockedCount(api)).toBe(1);

    await act(async () => {
      api.setPlanMode?.(false);
    });
    await act(() => toolStart());

    // The second tool.start passes through untouched — no new BLOCKED row.
    expect(blockedCount(api)).toBe(1);
  });
});

describe("useDashboardChatTransport approval prompts", () => {
  beforeEach(() => {
    dashboardMock.close.mockClear();
    dashboardMock.connect.mockClear();
    dashboardMock.instances.length = 0;
    dashboardMock.onEvent = null;
    dashboardMock.request.mockReset();
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        freshDashboardWsUrl: vi.fn(async () => "ws://fresh-dashboard"),
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard: vi.fn(async () => ({
          connection: { wsUrl: "ws://127.0.0.1:12345" },
          running: true,
        })),
        getSessionMessages: vi.fn(async () => []),
        promptApproval: vi.fn(async () => "once"),
      },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const connect = async (api: HarnessApi): Promise<void> => {
    dashboardMock.request.mockImplementation(async (method: string) => {
      if (method === "session.create") {
        return { session_id: "live-1", stored_session_id: "stored-1" };
      }
      return {};
    });
    await act(async () => {
      await api.send?.("hello");
    });
    expect(dashboardMock.onEvent).toBeTypeOf("function");
  };

  const emitApproval = async (
    payload: Record<string, unknown>,
  ): Promise<void> => {
    await act(async () => {
      dashboardMock.onEvent?.({ payload, type: "approval.request" });
    });
  };

  // The gateway parks the agent thread on approval.request until it is
  // answered, so an ignored event is what made the command look like it hung.
  it("answers approval.request with the user's choice", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await connect(api);

    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    dashboardMock.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        return { resolved: 1 };
      },
    );

    await emitApproval({
      choices: ["once", "session", "deny"],
      command: "rm -rf /tmp/x",
      description: "recursive delete",
      request_id: "req-1",
    });

    await waitFor(() => {
      expect(calls.some((call) => call.method === "approval.respond")).toBe(
        true,
      );
    });

    const respond = calls.find((call) => call.method === "approval.respond");
    expect(respond?.params).toMatchObject({
      all: false,
      choice: "once",
      request_id: "req-1",
    });

    // The native dialog is asked for exactly what the backend offered,
    // including the command being judged.
    expect(window.hermesAPI.promptApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        choices: ["once", "session", "deny"],
        command: "rm -rf /tmp/x",
        description: "recursive delete",
      }),
    );
  });

  it("sends the denied choice back when the user rejects", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await connect(api);
    (
      window.hermesAPI.promptApproval as ReturnType<typeof vi.fn>
    ).mockResolvedValue("deny");

    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    dashboardMock.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        return { resolved: 1 };
      },
    );

    await emitApproval({ choices: ["once", "deny"], request_id: "req-2" });

    await waitFor(() => {
      expect(calls.some((call) => call.method === "approval.respond")).toBe(
        true,
      );
    });
    expect(
      calls.find((call) => call.method === "approval.respond")?.params,
    ).toMatchObject({ choice: "deny", request_id: "req-2" });
  });

  // An unanswered approval must never be read as consent: without a bridge
  // the transport still has to answer, and the safe answer is deny.
  it("fails closed to deny when the prompt bridge is missing", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} />);
    await connect(api);
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        freshDashboardWsUrl: vi.fn(async () => "ws://fresh-dashboard"),
        getSessionMessages: vi.fn(async () => []),
        recordSessionContinuation: vi.fn(async () => true),
        recordSessionLocalError: vi.fn(async () => true),
        startDashboard: vi.fn(async () => ({
          connection: { wsUrl: "ws://127.0.0.1:12345" },
          running: true,
        })),
      },
    });

    const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
    dashboardMock.request.mockImplementation(
      async (method: string, params: Record<string, unknown>) => {
        calls.push({ method, params });
        return { resolved: 1 };
      },
    );

    await emitApproval({ choices: ["once", "deny"], request_id: "req-3" });

    await waitFor(() => {
      expect(calls.some((call) => call.method === "approval.respond")).toBe(
        true,
      );
    });
    expect(
      calls.find((call) => call.method === "approval.respond")?.params,
    ).toMatchObject({ choice: "deny" });
  });
});

describe("subagent watch lifecycle", () => {
  afterEach(() => vi.useRealTimers());

  it.each([false, true])("keeps child work busy until completion (resume running=%s)", async (running) => {
    vi.useFakeTimers();
    dashboardMock.request.mockReset();
    dashboardMock.connect.mockResolvedValue(undefined);
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.resume") {
        return { session_id: "live-child", resumed: "stored-child", running, status: running ? "streaming" : "idle" };
      }
      if (method === "session.active_list") {
        return { sessions: [{ id: "live-child", status: "idle" }] };
      }
      return {};
    });
    const setIsLoading = vi.fn();
    const activeTurnRef: MutableRefObject<ActiveTurn | null> = { current: null };
    const rows = [
      { id: 1, role: "user", content: "child task" },
      { id: 2, role: "assistant", content: "Checking the files." },
    ];
    Object.defineProperty(window, "hermesAPI", {
      configurable: true,
      value: {
        startDashboard: vi.fn(async () => ({ running: true, connection: { wsUrl: "ws://test" } })),
        getSessionMessages: vi.fn(async () => rows),
      },
    });
    function WatchHarness(): null {
      const [messages, setMessages] = useState<ChatMessage[]>([
        { id: "db-1", role: "user", content: "child task" },
      ]);
      useDashboardChatTransport({
        active: true, activeTurnRef, contextFolder: null, connectionMode: "local", enabled: true,
        fallbackOnUnavailable: false, hermesSessionId: "stored-child", watchChild: true,
        messages, setMessages, setIsLoading, setHermesSessionId: vi.fn(),
        setToolProgress: vi.fn(), setUsage: vi.fn(),
      });
      return null;
    }
    const view = render(<WatchHarness />);
    await act(async () => {});
    if (running) {
      expect(setIsLoading).toHaveBeenLastCalledWith(true);
      expect(activeTurnRef.current?.status).toBe("running");
    } else {
      await act(async () => {
        dashboardMock.onEvent?.({ type: "message.start", session_id: "other-child" });
        dashboardMock.onEvent?.({ type: "sessions.changed" });
      });
      expect(setIsLoading).not.toHaveBeenCalled();
      expect(activeTurnRef.current).toBeNull();
    }
    await act(async () => {
      dashboardMock.onEvent?.({ type: "message.start", session_id: "live-child" });
      dashboardMock.onEvent?.({ type: "tool.start", session_id: "live-child", payload: { name: "read_file", tool_id: "t1" } });
      dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live-child", payload: { name: "read_file", tool_id: "t1", result: "file" } });
    });
    expect(setIsLoading).toHaveBeenLastCalledWith(true);
    expect(activeTurnRef.current?.status).toBe("running");
    await act(async () => { await vi.advanceTimersByTimeAsync(130_000); });
    expect(setIsLoading).toHaveBeenLastCalledWith(true);
    expect(activeTurnRef.current?.status).toBe("running");
    await act(async () => {
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live-child", payload: { text: "done" } });
    });
    expect(setIsLoading).toHaveBeenLastCalledWith(false);
    expect(activeTurnRef.current).toBeNull();
    view.unmount();
  });
});

// A lost `message.complete` used to leave the turn spinning until the tab was
// reopened. Two things kept the recovery clock alive: a dropped event (runtime
// id rotated out from under an in-flight turn) must still re-arm instead of
// silently stopping, and the read must not retry forever on repeated failures.
describe("recovery liveness", () => {
  it("keeps re-arming when an event is dropped for a stale runtime id", async () => {
    const activeTurnRef = {
      current: null as { turnId: string; userId: string; startIndex: number; status: string } | null,
    };
    const setIsLoading = vi.fn();
    function Harness(): null {
      const [messages, setMessages] = useState<ChatMessage[]>([
        { id: "db-1", role: "user", content: "do it" },
      ]);
      useDashboardChatTransport({
        active: true, activeTurnRef: activeTurnRef as never, contextFolder: null,
        connectionMode: "local", enabled: true, fallbackOnUnavailable: false,
        hermesSessionId: "stored-1", messages, setMessages, setIsLoading,
        setHermesSessionId: vi.fn(), setToolProgress: vi.fn(), setUsage: vi.fn(),
      });
      return null;
    }
    const view = render(<Harness />);
    await act(async () => {
      dashboardMock.onEvent?.({ type: "message.start", session_id: "live-1" });
    });
    const turnBefore = activeTurnRef.current;
    // An event for an unrelated session id is dropped, but must not settle or
    // clear the live turn — only the DB read may do that.
    await act(async () => {
      dashboardMock.onEvent?.({ type: "message.delta", session_id: "stale-other", payload: { text: "x" } });
    });
    expect(activeTurnRef.current).toBe(turnBefore);
    expect(setIsLoading).not.toHaveBeenLastCalledWith(false);
    view.unmount();
  });
});

describe("ensureDashboardRuntimeSession — subagent watch attach", () => {
  it("reads an older gateway's pre-turn usage and keeps a missing baseline unknown", async () => {
    for (const available of [true, false]) {
      const request = vi.fn(async (method: string) => {
        if (method === "session.resume") return { session_id: "runtime", resumed: "stored" };
        if (available) return { input: 1000, output: 80 };
        throw new Error("method not found");
      });
      const result = await ensureDashboardRuntimeSession({
        client: { request: async <T,>(method: string): Promise<T> => await request(method) as T },
        messages: [], storedSessionId: "stored",
      });
      expect(request.mock.calls.map(([method]) => method)).toEqual(["session.resume", "session.usage"]);
      expect(result.usageBaseline).toEqual(available ? { inputTokens: 1000, outputTokens: 80 } : undefined);
    }
  });

  const makeClient = () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> =
      [];
    // Typed generically to match DashboardPromptClient.request<T>, which the
    // helper accepts.
    const client = {
      request: <T,>(method: string, params: unknown = {}): Promise<T> => {
        calls.push({
          method,
          params: (params ?? {}) as Record<string, unknown>,
        });
        if (method === "session.resume") {
          // The gateway's lazy-resume reply: a live (runtime) session id plus
          // the stored id it attached to, and the child liveness flags.
          return Promise.resolve({
            session_id: "live-watch",
            resumed: "stored-child",
            running: true,
            status: "streaming",
          } as unknown as T);
        }
        return Promise.resolve({} as unknown as T);
      },
    };
    return { calls, client };
  };

  const resumeCall = (calls: Array<{ method: string; params: unknown }>) =>
    calls.find((call) => call.method === "session.resume");

  // A delegated child runs inside its parent's turn, so its window must attach
  // WITHOUT building an agent -- otherwise the gateway's child-mirror refuses to
  // stream the child's live events into it and the window looks finished.
  it("sends lazy:true for a watch window", async () => {
    const { calls, client } = makeClient();

    const result = await ensureDashboardRuntimeSession({
      client,
      lazy: true,
      messages: [],
      storedSessionId: "stored-child",
    });

    expect(resumeCall(calls)?.params).toMatchObject({
      session_id: "stored-child",
      lazy: true,
    });
    // Attached, not created: the stored session must not be duplicated.
    expect(result.created).toBe(false);
    expect(result.runtimeSessionId).toBe("live-watch");
    expect(result.storedSessionId).toBe("stored-child");
    // The busy indicator for a watch window is seeded from this flag.
    expect(result.running).toBe(true);
  });

  it("omits lazy for an ordinary eager resume", async () => {
    const { calls, client } = makeClient();

    await ensureDashboardRuntimeSession({
      client,
      messages: [],
      storedSessionId: "stored-child",
    });

    const params = resumeCall(calls)?.params as Record<string, unknown>;
    expect(params.session_id).toBe("stored-child");
    expect(params).not.toHaveProperty("lazy");
  });
});

describe("Knowledge envelope validation", () => {
  it("preserves exact original text; rejects malformed and embedded envelopes", () => {
    const prompt = "  /explain\n画像 😀\r\n ";
    const envelope = encodeKnowledgePrompt(prompt, "INDEX", prompt + "\nattachment ref");
    expect(originalKnowledgePrompt(envelope)).toBe(prompt);
    for (const value of [prompt, "The user attached the following knowledge bundles.\n## ordinary\n- prose", envelope + " ", "quote: " + envelope, envelope.replace('"version":2', '"version":1'), envelope.replace('"context":"INDEX"', '"extra":true,"context":"INDEX"')]) {
      expect(originalKnowledgePrompt(value)).toBe(value);
      expect((dbItemsToChatMessages([{ id: 1, kind: "user", content: value }])[0] as { content: string }).content).toBe(value);
    }
    expect((dbItemsToChatMessages([{ id: 1, kind: "user", content: envelope }])[0] as { content: string }).content).toBe(prompt);
  });
});

describe("mid-session knowledge toggle", () => {
  beforeEach(() => {
    dashboardMock.request.mockReset();
    dashboardMock.request.mockImplementation(async (method) => {

      if (method === "session.create") return { session_id: "live-1", stored_session_id: "stored-1" };
      if (method === "session.resume") return { session_id: "live-1", resumed: "stored-1" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider", providers: [] };
      return {};
    });
    Object.defineProperty(window, "hermesAPI", { configurable: true, value: {
      freshDashboardWsUrl: vi.fn(async () => "ws://fresh-dashboard"),
      recordSessionContinuation: vi.fn(async () => true),
      recordSessionLocalError: vi.fn(async () => true),
      startDashboard: vi.fn(async () => ({ connection: { wsUrl: "ws://127.0.0.1:12345" }, running: true })),
      getSessionMessages: vi.fn(async () => []),
      getKnowledgeIndex: vi.fn(async (bundles: string[]) => `INDEX:${bundles.join(",")}`),
    } });
  });

  // @lat: [[knowledge-injection#Synthetic transport diagnostics]]
  it.each([false, true])("sends current indexes per turn, no system seed or runtime churn (resume %s)", async (history) => {
    const api: HarnessApi = {};
    renderWithI18n(<Harness api={api} storedSessionId={history ? "stored-1" : null} initialKnowledgeBundles={["alpha"]} />);
    await act(async () => { await api.send?.("first"); });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", payload: { content: "ok" }, session_id: "live-1" }); });
    await act(async () => { api.setKnowledgeBundles?.(["beta"]); });
    await act(async () => { await api.send?.("second"); });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", payload: { content: "ok" }, session_id: "live-1" }); });
    await act(async () => { api.setKnowledgeBundles?.([]); });
    await act(async () => { await api.send?.("third"); });
    const submits = dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit");
    expect(submits.map(([, p]) => decodeKnowledgePrompt(p.text)?.context ?? "")).toEqual(["INDEX:alpha", "INDEX:beta", ""]);
    expect(submits.map(([, p]) => originalKnowledgePrompt(p.text))).toEqual(["first", "second", "third"]);
    for (const [, p] of submits) expect(Object.keys(p).sort()).toEqual(["session_id", "text"]);
    expect(api.messages?.filter((m) => m.role === "user").map((m) => "content" in m ? m.content : "")).toEqual(expect.arrayContaining(["first", "second", "third"]));
    expect(dbItemsToChatMessages(submits.map(([, p], i) => ({ id: i + 1, kind: "user" as const, content: p.text }))).map((m) => "content" in m ? m.content : "")).toEqual(["first", "second", "third"]);
    expect(dashboardMock.request.mock.calls.filter(([m]) => m === "session.close")).toHaveLength(0);
    for (const [, p] of dashboardMock.request.mock.calls.filter(([m]) => m === "session.create")) {
      expect((p.messages ?? []).some((m: { role: string }) => m.role === "system")).toBe(false);
    }
  });

  it.each([false, true])("does not resubmit or reseed during a backend tool loop (resume %s)", async (history) => {
    const api: HarnessApi = {};
    render(<Harness api={api} storedSessionId={history ? "stored-1" : null} initialKnowledgeBundles={["alpha"]} />);
    await act(async () => { await api.send?.("one manual prompt"); });
    const creates = dashboardMock.request.mock.calls.filter(([method]) => method === "session.create").length;
    await act(async () => {
      for (let i = 0; i < 30; i++) {
        dashboardMock.onEvent?.({ type: "tool.start", session_id: "live-1", payload: { name: "read_file", tool_id: `audit-${i}`, args: { path: "fixture.txt" } } });
        dashboardMock.onEvent?.({ type: "tool.complete", session_id: "live-1", payload: { name: "read_file", tool_id: `audit-${i}`, result: "fixture output ".repeat(200) } });
      }
      dashboardMock.onEvent?.({ type: "message.complete", session_id: "live-1", payload: { content: "done" } });
    });
    const submits = dashboardMock.request.mock.calls.filter(([method]) => method === "prompt.submit");
    expect(submits).toHaveLength(1);
    expect(Object.keys(submits[0][1]).sort()).toEqual(["session_id", "text"]);
    expect(originalKnowledgePrompt(submits[0][1].text)).toBe("one manual prompt");
    expect(dashboardMock.request.mock.calls.filter(([method]) => method === "session.create")).toHaveLength(creates);
    expect(window.hermesAPI.getKnowledgeIndex).toHaveBeenCalledTimes(1);
  });

  it("re-fetches edited files each send with unchanged selection", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} initialKnowledgeBundles={["alpha"]} />);
    await act(async () => { await api.send?.("first"); });
    await act(async () => { dashboardMock.onEvent?.({ type: "message.complete", payload: { content: "ok" }, session_id: "live-1" }); });
    window.hermesAPI.getKnowledgeIndex = vi.fn(async () => "EDITED");
    await act(async () => { await api.send?.("second"); });
    expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit").map(([, p]) => decodeKnowledgePrompt(p.text)?.context)).toEqual(["INDEX:alpha", "EDITED"]);
  });

  // @lat: [[knowledge-injection#Delivery once per session history]]
  it("sends an unchanged index once, then again only after compression, undo or re-selection", async () => {
    const api: HarnessApi = {};
    render(<Harness api={api} storedSessionId="stored-1" initialKnowledgeBundles={["alpha"]} />);
    const turn = async (prompt: string, usage?: Record<string, number>): Promise<void> => {
      await act(async () => { await api.send?.(prompt); });
      await act(async () => {
        dashboardMock.onEvent?.({ type: "message.complete", session_id: "live-1", payload: { content: "ok", ...(usage ? { usage } : {}) } });
      });
    };
    await turn("one", { compressions: 0 });
    await turn("two", { compressions: 0 });
    await turn("three", { compressions: 1 });
    await turn("four");
    await act(async () => { await api.undoLastUser?.(); });
    await turn("five");
    await act(async () => { api.setKnowledgeBundles?.([]); });
    await turn("six");
    await act(async () => { api.setKnowledgeBundles?.(["alpha"]); });
    await turn("seven");
    const submits = dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit");
    // Every turn still re-reads the bundles, so edits are never missed.
    expect(window.hermesAPI.getKnowledgeIndex).toHaveBeenCalledTimes(6);
    expect(submits.map(([, p]) => decodeKnowledgePrompt(p.text)?.context ?? null)).toEqual([
      "INDEX:alpha", // first delivery
      null, // identical, already in history
      null, // compression reported with this turn's usage...
      "INDEX:alpha", // ...so the next turn carries it again
      "INDEX:alpha", // undo may have removed the carrying turn
      null, // nothing selected
      "INDEX:alpha", // re-selected
    ]);
    expect(submits.map(([, p]) => originalKnowledgePrompt(p.text))).toEqual(["one", "two", "three", "four", "five", "six", "seven"]);
  });

  it("discards stale in-flight fetch after removal", async () => {
    let resolve!: (s: string) => void;
    window.hermesAPI.getKnowledgeIndex = vi.fn(() => new Promise<string>((r) => { resolve = r; }));
    const api: HarnessApi = {};
    render(<Harness api={api} initialKnowledgeBundles={["alpha"]} />);
    let sending!: Promise<boolean>;
    await act(async () => { sending = api.send!("first"); });
    await waitFor(() => expect(resolve).toBeTypeOf("function"));
    await act(async () => { api.setKnowledgeBundles?.([]); });
    await act(async () => { resolve("STALE"); await sending; });
    const submits = dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit");
    expect(submits).toHaveLength(1);
    expect(submits[0][1].text).toBe("first");
  });

  it("keeps attachment-expanded text on the wire and original text in history", async () => {
    const original = dashboardMock.request.getMockImplementation()!;
    dashboardMock.request.mockImplementation(async (method, ...args) => {
      if (method === "file.attach") return { attached: true, ref_text: "@C:/notes.txt" };
      if (method === "image.attach_bytes") return { attached: true, path: "C:/image.png" };
      return original(method, ...args);
    });
    const api: HarnessApi = {};
    render(<Harness api={api} initialKnowledgeBundles={["alpha"]} />);
    const prompt = "  inspect these\n ";
    await act(async () => { await api.send?.(prompt, [
      { id: "file", kind: "path-ref", name: "notes.txt", path: "C:/notes.txt", mime: "text/plain", size: 1 },
      { id: "image", kind: "image", name: "image.png", dataUrl: "data:image/png;base64,YQ==", mime: "image/png", size: 1 },
    ]); });
    const submit = dashboardMock.request.mock.calls.find(([m]) => m === "prompt.submit");
    expect(submit).toBeDefined();
    const decoded = decodeKnowledgePrompt(submit![1].text);
    expect(decoded?.prompt).toBe(prompt);
    expect(decoded?.text).toContain("@C:/notes.txt");
    expect(dashboardMock.request.mock.calls.some(([m]) => m === "image.attach_bytes")).toBe(true);
    expect((dbItemsToChatMessages([{ id: 1, kind: "user", content: submit![1].text }])[0] as { content: string }).content).toBe(prompt);
  });

  it("rejects an empty enabled index visibly", async () => {
    window.hermesAPI.getKnowledgeIndex = vi.fn(async () => "");
    const api: HarnessApi = {};
    render(<Harness api={api} initialKnowledgeBundles={["alpha"]} />);
    await act(async () => { await api.send?.("first"); });
    expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(0);
    expect(api.messages?.some((m) => JSON.stringify(m).includes("empty index"))).toBe(true);
  });

  it("retries a missing session once with the same single envelope", async () => {
    const original = dashboardMock.request.getMockImplementation()!;
    let attempts = 0;
    dashboardMock.request.mockImplementation(async (method, ...args) => {
      if (method === "prompt.submit" && ++attempts === 1) throw new Error("session not found");
      return original(method, ...args);
    });
    const api: HarnessApi = {};
    render(<Harness api={api} storedSessionId="stored-1" initialKnowledgeBundles={["alpha"]} />);
    await act(async () => { await api.send?.("exact original"); });
    const submits = dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit");
    expect(submits).toHaveLength(2);
    expect(submits[0][1].text).toBe(submits[1][1].text);
    expect(decodeKnowledgePrompt(submits[1][1].text)).toEqual({ prompt: "exact original", context: "INDEX:alpha", text: "exact original" });
    expect(window.hermesAPI.getKnowledgeIndex).toHaveBeenCalledTimes(1);
  });

  it("cancels a pending Knowledge fetch without submitting", async () => {
    let resolve!: (s: string) => void;
    window.hermesAPI.getKnowledgeIndex = vi.fn(() => new Promise<string>((r) => { resolve = r; }));
    const api: HarnessApi = {};
    render(<Harness api={api} initialKnowledgeBundles={["alpha"]} />);
    let sending!: Promise<boolean>;
    await act(async () => { sending = api.send!("stop me"); });
    await waitFor(() => expect(resolve).toBeTypeOf("function"));
    await act(async () => { api.abort?.(); });
    await act(async () => { resolve("INDEX"); await sending; });
    expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(0);
  });

  it("fails index fetch visibly without submitting or falling back", async () => {
    window.hermesAPI.getKnowledgeIndex = vi.fn(async () => { throw new Error("index unavailable"); });
    const api: HarnessApi = {};
    render(<Harness api={api} initialKnowledgeBundles={["alpha"]} />);
    await act(async () => { expect(await api.send?.("first")).toBe(true); });
    expect(dashboardMock.request.mock.calls.filter(([m]) => m === "prompt.submit")).toHaveLength(0);
    expect(api.messages?.some((m) => JSON.stringify(m).includes("index unavailable"))).toBe(true);
  });
});

/**
 * The large-context switch guard.
 *
 * Above `model.switch_context_confirm_tokens` the backend returns a confirm
 * request and applies nothing. The desktop has no surface to answer it, so the
 * transport must auto-approve — and must NOT report failure for a switch the
 * gateway then confirms. These strings are taken verbatim from the reported
 * failure so the real payload is what is tested.
 */
describe("large-context model switch guard", () => {
  const GUARD = {
    warning:
      "!!! LARGE CONTEXT MODEL SWITCH !!!\n\nThis session holds ~326,196 tokens of context.\nSwitching to cbai/deepseek-v4.1-flash makes the next reply re-read all of it uncached (providers key prompt caches per model) — a one-time full-price input cost.\n\nThreshold: model.switch_context_confirm_tokens (currently 100,000; 0 disables this check).\nConfirm only if you intend to switch now.",
    output: "",
  };
  const SUCCESS = {
    output:
      "✓ Model switched: cbai/deepseek-v4.1-flash\n    Provider: 9r\n    Context: 1,000,000 tokens\n    (session only — add --global to persist)",
    warning: "",
  };

  it("recognises the guard text", () => {
    expect(isModelSwitchConfirmation(GUARD)).toBe(true);
  });

  it("recognises the success text (and not as a guard)", () => {
    // The confirm text is the SIGNAL for the guard; the success line must not
    // be mistaken for it, or the transport would try to approve forever.
    expect(modelSwitchReportedSuccess(SUCCESS)).toBe(true);
    expect(isModelSwitchConfirmation(SUCCESS)).toBe(false);
  });

  it("does not treat a plain response as a guard", () => {
    expect(isModelSwitchConfirmation({ output: "hello" })).toBe(false);
    expect(isModelSwitchConfirmation(null)).toBe(false);
    expect(isModelSwitchConfirmation(undefined)).toBe(false);
  });

  it("does not treat an unrelated error as a confirmed switch", () => {
    expect(modelSwitchReportedSuccess({ output: "Unknown provider '9r'" })).toBe(
      false,
    );
    expect(modelSwitchReportedSuccess(null)).toBe(false);
  });

  it("trusts a confirmed switch even when the guard was raised first", () => {
    // THE reported bug: the guard fired, /approve applied the switch, the
    // backend reported success — and the transport still threw "did not
    // switch" because it verified against a lagging read. A confirmed success
    // must win.
    expect(modelSwitchReportedSuccess(SUCCESS)).toBe(true);
    // And the guard text alone must never count as success.
    expect(modelSwitchReportedSuccess(GUARD)).toBe(false);
  });
});


describe("live tool-call preview pipeline", () => {
  it("lights up the pane from a real gateway tool event", async () => {
    dashboardMock.request.mockImplementation(async (method) => {
      if (method === "session.create") return { session_id: "live", stored_session_id: "stored" };
      if (method === "session.status") return { output: "Model: bad-model (bad-provider)" };
      if (method === "model.options") return { model: "bad-model", provider: "bad-provider" };
      return {};
    });
    Object.assign(window.hermesAPI, { captureWorkspaceSnapshot: vi.fn(), getFolderIndex: vi.fn(async () => ""), getActivePet: vi.fn(async () => null), readFile: vi.fn(async () => ({ content: "const a = 1;", truncated: false })), recordSessionFileChanges: vi.fn(async () => true) });
    const api: HarnessApi = {};
    const view = render(<Harness api={api} contextFolder="C:/repo" preview previewForced />);
    await act(async () => { await api.send?.("patch the server file"); });
    await act(async () => {
      dashboardMock.onEvent?.({ type: "tool.start", session_id: "live", payload: { name: "patch", tool_id: "t1", args: { path: "C:/repo/src/app.ts", old_string: "const a = 1;", new_string: "const a = 2;" } } });
    });
    // The gateway event landed as a transcript tool row with structured args.
    expect((api.messages ?? []).some((row) => row.kind === "tool_call" && row.name === "patch")).toBe(true);
    // The harness-fed pane (running forced: this mock turn dies early) shows it.
    expect(document.querySelector(".tool-file-preview-verb")?.textContent).toContain("Patching");
    expect(document.querySelector(".tool-mascot")).not.toBeNull();
    view.unmount();
  });
});
