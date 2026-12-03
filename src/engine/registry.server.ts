import { createEngineRegistry } from "../ports.shared";
import { createNativeWorkflowEngine } from "./native-engine.server";

export const createWorkflowEngine = createEngineRegistry({
  "native.v1": createNativeWorkflowEngine,
});
