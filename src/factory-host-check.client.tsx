import { useRpc } from "@openkals/plugin";
import { useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import { PrimaryButton, SecondaryButton, type FloorStyles } from "./factory-floor-kit.client";
import type { FactorySnapshot } from "./projections/factory-snapshot.shared";
import {
  ExplicitHostReadyPathSchema,
  factoryHostReproofGetRpc,
  factoryHostReproofRpc,
  type FactoryHostReproofContext,
} from "./readiness-recovery.shared";

interface FactoryHostCheckProps {
  cwd: string;
  workspaceId: string;
  factoryId: string;
  styles: FloorStyles;
  onSnapshot: (snapshot: FactorySnapshot) => void;
}

// Mount with a workspace/Factory key so unfinished requests cannot update a
// different Factory's settings. Host context is fetched only on explicit open.
export function FactoryHostCheck({
  cwd,
  workspaceId,
  factoryId,
  styles,
  onSnapshot,
}: FactoryHostCheckProps) {
  const getContext = useRpc(factoryHostReproofGetRpc);
  const reprove = useRpc(factoryHostReproofRpc);
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState<FactoryHostReproofContext | null>(null);
  const [readyPath, setReadyPath] = useState("/");
  const [pending, setPending] = useState<"loading" | "checking" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);
  const inFlight = useRef(false);
  const request = useRef<{ key: string; id: string } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  async function load() {
    if (inFlight.current) return;
    inFlight.current = true;
    setOpen(true);
    setPending("loading");
    setError(null);
    try {
      const next = await getContext({ cwd, workspaceId, factoryId });
      if (!mounted.current) return;
      setContext(next);
      setReadyPath(next.attemptedPath ?? "/");
    } catch {
      if (mounted.current) setError("Could not load the host check. Refresh to try again.");
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(null);
    }
  }

  async function check() {
    if (
      inFlight.current ||
      !context?.available ||
      context.revision === null ||
      !context.captureDigest ||
      !context.startCommandDigest
    )
      return;
    const parsed = ExplicitHostReadyPathSchema.safeParse(readyPath.trim());
    if (!parsed.success) {
      setError("Enter a local path such as / or /health.");
      return;
    }
    const key = JSON.stringify([
      context.revision,
      context.captureDigest,
      context.startCommandDigest,
      parsed.data,
    ]);
    if (request.current?.key !== key) {
      request.current = {
        key,
        id: `host_check_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      };
    }
    inFlight.current = true;
    setPending("checking");
    setError(null);
    try {
      const result = await reprove({
        requestId: request.current.id,
        cwd,
        workspaceId,
        factoryId,
        expectedRevision: context.revision,
        expectedCaptureDigest: context.captureDigest,
        expectedStartCommandDigest: context.startCommandDigest,
        readyPath: parsed.data,
      });
      if (!mounted.current) return;
      setContext(result.context);
      if (!result.ok)
        setError(result.message ?? "The host check did not pass. Review the path and retry.");
      if (result.snapshot) onSnapshot(result.snapshot);
    } catch {
      if (mounted.current)
        setError("The host check could not finish. Refresh its status before retrying.");
    } finally {
      inFlight.current = false;
      if (mounted.current) setPending(null);
    }
  }

  return (
    <View style={{ gap: 10 }}>
      <SecondaryButton
        styles={styles}
        label={open ? "Hide host check settings" : "Host check settings"}
        disabled={pending !== null}
        onPress={() => (open ? setOpen(false) : void load())}
      />
      {open ? (
        <>
          <Text style={styles.body}>Recheck the saved app without restarting its agents.</Text>
          {pending === "loading" ? <Text style={styles.muted}>Loading host check…</Text> : null}
          {context?.attemptedPath ? (
            <Text
              style={styles.muted}
            >{`The last host check tried ${context.attemptedPath}.`}</Text>
          ) : null}
          {context && !context.available ? (
            <Text style={styles.muted}>{context.reason}</Text>
          ) : null}
          {context?.available ? (
            <>
              <Text style={styles.body}>Readiness path</Text>
              <TextInput
                accessibilityLabel="Readiness path"
                style={styles.field}
                value={readyPath}
                onChangeText={setReadyPath}
                editable={pending === null}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <PrimaryButton
                styles={styles}
                label={pending === "checking" ? "Checking app…" : "Retry host check"}
                disabled={pending !== null}
                onPress={() => void check()}
              />
            </>
          ) : null}
          {error ? (
            <Text accessibilityRole="alert" style={styles.danger}>
              {error}
            </Text>
          ) : null}
          <SecondaryButton
            styles={styles}
            label="Refresh host check"
            disabled={pending !== null}
            onPress={() => void load()}
          />
        </>
      ) : null}
    </View>
  );
}
