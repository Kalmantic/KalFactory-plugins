export function bindFactoryFloorStartComposer() {}

export function useRpc() {
  throw new Error("The launcher test must provide an RPC adapter.");
}

/** A host with no agent timelines: the Floor dock shows the run's events only. */
export function useopenKals() {
  return { agents: { ref: () => ({ timeline: null }) } };
}
