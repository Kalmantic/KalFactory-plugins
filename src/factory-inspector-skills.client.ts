/**
 * The host's enabled skills for the Bottleneck Inspector, read once while it is open.
 * Null until the host answers, and null when it cannot: the Inspector then says the list is
 * not recorded instead of claiming there are none.
 */
import { useEffect, useRef, useState } from "react";
import { useRpc } from "@openkals/plugin";
import { factorySkillsListRpc } from "./factory-rpc.shared";
import type { InspectorSkill } from "./projections/bottleneck-inspector.shared";

export function useInspectorSkills(): readonly InspectorSkill[] | null {
  const rpc = useRpc(factorySkillsListRpc);
  const rpcRef = useRef(rpc);
  rpcRef.current = rpc;
  const [skills, setSkills] = useState<readonly InspectorSkill[] | null>(null);
  useEffect(() => {
    let alive = true;
    void rpcRef
      .current({})
      .then((result) => {
        if (alive && result?.ok) setSkills(result.skills);
      })
      .catch(() => {
        // An older plugin server or a host without a Skills library: the list stays unknown.
      });
    return () => {
      alive = false;
    };
  }, []);
  return skills;
}
