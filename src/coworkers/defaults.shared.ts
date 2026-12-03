import type { RolePromptConfiguration, RolePromptRole } from "../role-prompts/contracts.shared";
import type { CoworkerConfiguration, CoworkerLibrary } from "./contracts.shared";

const SAMPLES: ReadonlyArray<{ role: RolePromptRole; name: string; purpose: string }> = [
  { role: "pm", name: "Dan Shipper", purpose: "Turn a brief into a clear project plan." },
  {
    role: "approach",
    name: "Boris Cherny",
    purpose: "Test key assumptions and organize a practical delivery plan.",
  },
  {
    role: "discovery",
    name: "Jason Cohen",
    purpose: "Define the customer problem, constraints and desired outcome.",
  },
  {
    role: "research",
    name: "Teresa Torres",
    purpose: "Organize evidence and surface questions needing research.",
  },
  {
    role: "design",
    name: "Julie Zhuo",
    purpose: "Turn the approved problem into a clear, accessible design.",
  },
  {
    role: "approachReview",
    name: "Marty Cagan",
    purpose: "Review scope, risks and whether the plan is testable.",
  },
  {
    role: "architecture",
    name: "Peter Steinbergh",
    purpose: "Define system boundaries, tradeoffs and integration contracts.",
  },
  {
    role: "architectureReview",
    name: "Michael Bolton",
    purpose: "Challenge architecture assumptions and identify untested risks.",
  },
  {
    role: "implementation",
    name: "Kent Beck",
    purpose: "Implement the requested change in small, verifiable steps.",
  },
  {
    role: "integration",
    name: "Martin Fowler",
    purpose: "Join the pieces and verify the combined behavior.",
  },
  {
    role: "checking",
    name: "Lisa Crispin",
    purpose: "Review the result against requirements and evidence.",
  },
];

export function defaultCoworkerLibrary(
  roles: RolePromptConfiguration,
  saveFolder: string,
): CoworkerLibrary {
  const coworkers: CoworkerConfiguration[] = SAMPLES.map(({ role, name, purpose }) => {
    const active = roles.activeByRole.find((entry) => entry.role === role);
    const guidance = roles.profiles.find((profile) => profile.id === active?.profileId);
    const builtin = roles.profiles.find((profile) => profile.id === role);
    if (!guidance || !builtin) throw new Error(`Missing coworker role guidance: ${role}`);
    return {
      id: `coworker_${role}`,
      name,
      role: builtin.name,
      description: purpose,
      instructions: guidance.prompt,
      checklist: [
        {
          id: "context",
          text: "Read the task and supplied references; identify unavailable evidence.",
          required: true,
        },
        {
          id: "work",
          text: `Complete the requested ${builtin.name.toLowerCase()} work.`,
          required: true,
        },
        { id: "review", text: "Check the deliverables and report remaining work.", required: true },
      ],
      deliverables: [
        {
          id: "result",
          title: `${builtin.name} document`,
          filename: `${role}.md`,
          format: "markdown",
          required: true,
        },
      ],
      references: [],
      saveFolder,
      model: null,
      group: guidance.group,
      tags: [...guidance.tags],
      icon: guidance.icon,
    };
  });
  const pm = coworkers.find((coworker) => coworker.id === "coworker_pm")!;
  coworkers.push({
    ...structuredClone(pm),
    id: "coworker_progress",
    role: "Progress reporter",
    description: "Report observed progress, missing evidence, blockers and next steps.",
    instructions: `${pm.instructions}\n\nReport progress from observed work and supplied evidence. Separate completed, in-progress, blocked and unverified work. Do not turn a plan, missing test result or agent claim into completion.`,
    deliverables: [
      {
        id: "report",
        title: "Project progress report",
        filename: "progress-report.md",
        format: "markdown",
        required: true,
      },
    ],
  });
  return { schemaVersion: 1, revision: 0, coworkers, assets: [] };
}
