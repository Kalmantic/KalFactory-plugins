import type { openKalsApi, openKalsAgentHandle } from "@openkals/client";

export type ProviderUsageSnapshot = Awaited<
  ReturnType<NonNullable<openKalsApi["providers"]["listUsage"]>>
>;

interface ControlledProviderPorts {
  providers: Partial<openKalsApi["providers"]>;
  agents?: Partial<openKalsApi["agents"]>;
  workspaces?: Partial<openKalsApi["workspaces"]>;
}

function unexpectedCall(): never {
  throw new Error("This controlled test does not authorize that SDK operation");
}

/** Complete SDK adapter: unused operations fail instead of reaching a daemon. */
export function providerPreflightApi(ports: ControlledProviderPorts): openKalsApi {
  return {
    providers: {
      snapshot: async () => ({ entries: [] }),
      listModes: async () => ({ modes: [] }),
      ...ports.providers,
    },
    agents: {
      list: async () => ({ entries: [] }),
      create: unexpectedCall,
      ref: unexpectedCall,
      ...ports.agents,
    },
    workspaces: {
      list: async () => ({ entries: [] }),
      create: unexpectedCall,
      ref: unexpectedCall,
      ...ports.workspaces,
    },
  };
}

export function controlledPlannerHandle(id: string): openKalsAgentHandle {
  return {
    id,
    send: async () => {},
    waitForFinish: unexpectedCall,
    cancel: unexpectedCall,
    archive: unexpectedCall,
    refresh: async () => null,
    current: () => null,
  };
}
