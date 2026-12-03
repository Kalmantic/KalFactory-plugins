import { FACTORY_LABEL_FACTORY_ID } from "../recovery/ledger-state.shared";
import type { AgentHost, HostedAgentSnapshot } from "./agent-host.shared";

export async function interruptFactoryConversations(input: {
  host: AgentHost;
  factoryId: string;
}): Promise<void> {
  const listed = await input.host.list();
  const matches = listed.filter(
    (agent) =>
      agent.labels[FACTORY_LABEL_FACTORY_ID] === input.factoryId &&
      (agent.status === "running" || agent.status === "initializing"),
  );
  for (const agent of matches) {
    await interruptOne(input.host, agent);
  }
}

async function interruptOne(host: AgentHost, agent: HostedAgentSnapshot): Promise<void> {
  try {
    await host.ref(agent.id).cancel();
  } catch {
    // A provider that ignores cancel still leaves the Factory running.
  }
}
