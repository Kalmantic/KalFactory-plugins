import type { PluginHost, PluginRepoInsightsResult } from "@openkals/plugin";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  aidaStateFromReport,
  type FactoryAidaState,
  type FactoryAidaCheckpoint,
} from "./factory-aida.shared";

const POLL_MS = 2_000;

interface InspectorOwner {
  scope: string;
  factoryId: string | null;
  available: boolean;
}

export function useFactoryAidaSession(input: {
  host: PluginHost;
  scope: string;
  factoryId: string | null;
  sourceReady: boolean;
  checkpoint: FactoryAidaCheckpoint | null;
}): {
  state: FactoryAidaState;
  refreshing: boolean;
  refresh: () => void;
  scanReason: string | null;
} {
  const { host, scope, factoryId, sourceReady, checkpoint } = input;
  const capability = host.repoInsights;
  const available = Boolean(capability);
  const capabilityRef = useRef(capability);
  capabilityRef.current = capability;
  const sourceInputRef = useRef({ sourceReady, checkpoint });
  sourceInputRef.current = { sourceReady, checkpoint };
  const serial = useRef(0);
  const owner = useRef<InspectorOwner | null>(null);
  const seen = useRef(new Set<string>());
  const queued = useRef<{ kind: "readiness" | "checkpoint"; reason: string } | null>(null);
  const automaticReady = useRef(false);
  const inFlight = useRef(false);
  const lastReport = useRef<PluginRepoInsightsResult | null>(null);
  const [state, setState] = useState<FactoryAidaState>({
    kind: "waiting",
    message: "Automatic inspection starts after the first source checkpoint.",
  });
  const [refreshing, setRefreshing] = useState(false);
  const [scanReason, setScanReason] = useState<string | null>(null);
  const [pollEpoch, setPollEpoch] = useState(0);
  const [polling, setPolling] = useState(false);

  const showPendingReport = useCallback((report: PluginRepoInsightsResult) => {
    if (report.state !== "pending" || report.generatedAt === null) return false;
    const previous = { ...report, state: "ready" as const, error: null };
    lastReport.current = previous;
    setState({ kind: "report", report: previous });
    return true;
  }, []);

  const showFinished = useCallback((report: PluginRepoInsightsResult) => {
    if (report.state === "ready") {
      lastReport.current = report;
      setState(aidaStateFromReport(report));
    } else if (report.state === "error" && lastReport.current) {
      setState({
        kind: "report",
        report: {
          ...lastReport.current,
          error: report.error?.trim() || "The latest inspection could not finish. Try again.",
        },
      });
    } else {
      setState(aidaStateFromReport(report));
    }
  }, []);

  const showFailure = useCallback((message: string) => {
    if (lastReport.current) {
      setState({ kind: "report", report: { ...lastReport.current, error: message } });
    } else {
      setState({ kind: "error", message });
    }
  }, []);

  const startScan = useCallback(
    (refreshReport: boolean, reason: string) => {
      const active = capabilityRef.current;
      if (!active || inFlight.current) return;
      const request = ++serial.current;
      inFlight.current = true;
      setRefreshing(true);
      setScanReason(reason);
      if (lastReport.current) {
        setState({ kind: "report", report: { ...lastReport.current, error: null } });
      } else {
        setState({ kind: "analyzing" });
      }
      void (refreshReport ? active.start({ refresh: true }) : active.start())
        .then((report) => {
          if (serial.current !== request) return;
          inFlight.current = report.state === "pending";
          setPolling(inFlight.current);
          if (inFlight.current) showPendingReport(report);
          if (!inFlight.current) {
            showFinished(report);
            setRefreshing(false);
          }
        })
        .catch(() => {
          if (serial.current !== request) return;
          inFlight.current = false;
          setPolling(false);
          setRefreshing(false);
          showFailure("The repo analysis could not start. Try again.");
        });
    },
    [showFailure, showFinished, showPendingReport],
  );

  useLayoutEffect(() => {
    const previous = owner.current;
    owner.current = { scope, factoryId, available };
    const sameRepository = previous?.scope === scope;
    const sameCapability = previous?.available === available;
    const sameFactory = previous?.factoryId === factoryId;
    const adoptingFactory = previous?.factoryId === null && factoryId !== null;
    const preservesInspection =
      previous !== null && sameRepository && sameCapability && (sameFactory || adoptingFactory);
    // A workspace can accept Run before its initial Factory snapshot arrives.
    if (preservesInspection) return;

    serial.current += 1;
    setPollEpoch((epoch) => epoch + 1);
    const initial = sourceInputRef.current;
    seen.current = new Set(
      initial.sourceReady && initial.checkpoint ? [initial.checkpoint.token] : [],
    );
    queued.current = null;
    automaticReady.current = initial.sourceReady && Boolean(capabilityRef.current);
    lastReport.current = null;
    inFlight.current = false;
    setPolling(false);
    setScanReason(null);
    setRefreshing(false);
    if (!capabilityRef.current) {
      setState({ kind: "unsupported" });
      return;
    }
    const active = capabilityRef.current;
    const request = ++serial.current;
    inFlight.current = true;
    setRefreshing(true);
    setState({ kind: "waiting", message: "Loading the last repository inspection…" });
    const startIfNeeded = () => {
      inFlight.current = false;
      setRefreshing(false);
      const current = sourceInputRef.current;
      if (current.sourceReady) {
        queued.current = null;
        automaticReady.current = true;
        startScan(false, current.checkpoint?.label ?? "Repository opened");
      } else {
        setState({
          kind: "waiting",
          message:
            "Automatic inspection starts after two saved stations or the first build output. You can inspect the existing repository now.",
        });
      }
    };
    void active.status().then(
      (report) => {
        if (serial.current !== request) return;
        if (report.state === "ready") {
          inFlight.current = false;
          if (queued.current?.kind === "readiness") queued.current = null;
          showFinished(report);
          setRefreshing(false);
        } else if (report.state === "pending") {
          if (!showPendingReport(report)) setState({ kind: "analyzing" });
          setPolling(true);
        } else {
          startIfNeeded();
        }
      },
      () => {
        if (serial.current === request) startIfNeeded();
      },
    );
  }, [scope, factoryId, available, showFinished, showPendingReport, startScan]);

  useLayoutEffect(
    () => () => {
      serial.current += 1;
      owner.current = null;
      queued.current = null;
      inFlight.current = false;
      lastReport.current = null;
      automaticReady.current = false;
    },
    [],
  );

  useEffect(() => {
    if (!sourceReady) {
      automaticReady.current = false;
      queued.current = null;
      return;
    }
    if (!capabilityRef.current || automaticReady.current) return;
    automaticReady.current = true;
    const milestone = sourceInputRef.current.checkpoint;
    if (milestone) seen.current.add(milestone.token);
    // Readiness is a scan intent, not an invented station checkpoint. A pending
    // manual scan keeps its generation and the latest real milestone can queue.
    const next = {
      kind: milestone ? ("checkpoint" as const) : ("readiness" as const),
      reason: milestone?.label ?? "Repository source available",
    };
    if (inFlight.current) queued.current = next;
    else startScan(true, next.reason);
  }, [scope, sourceReady, Boolean(capability), startScan]);

  useEffect(() => {
    if (!polling || !capabilityRef.current) return;
    const request = serial.current;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      if (!alive || serial.current !== request) return;
      const active = capabilityRef.current;
      if (!active) return;
      try {
        const report = await active.status();
        if (!alive || serial.current !== request) return;
        if (report.state === "pending") {
          showPendingReport(report);
          timer = setTimeout(() => void poll(), POLL_MS);
          return;
        }
        inFlight.current = false;
        setPolling(false);
        showFinished(report);
        setRefreshing(false);
      } catch {
        if (alive && serial.current === request) {
          inFlight.current = false;
          setPolling(false);
          showFailure("The repo analysis could not finish. Try again.");
          setRefreshing(false);
        }
      }
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [pollEpoch, polling, scanReason, showFailure, showFinished, showPendingReport]);

  const refresh = useCallback(() => {
    if (!capabilityRef.current || inFlight.current) return;
    startScan(true, "Manual inspection");
  }, [startScan]);

  useEffect(() => {
    if (!sourceReady) {
      queued.current = null;
      return;
    }
    if (!checkpoint) {
      if (queued.current?.kind === "checkpoint") queued.current = null;
      return;
    }
    if (!capabilityRef.current) return;
    if (seen.current.has(checkpoint.token)) return;
    seen.current.add(checkpoint.token);
    if (inFlight.current) queued.current = { kind: "checkpoint", reason: checkpoint.label };
    else startScan(true, checkpoint.label);
  }, [checkpoint?.token, sourceReady, startScan]);

  useEffect(() => {
    if (inFlight.current || !sourceReady || !queued.current) return;
    const next = queued.current;
    queued.current = null;
    startScan(true, next.reason);
  }, [state, sourceReady, startScan]);

  return { state, refreshing, refresh, scanReason };
}
