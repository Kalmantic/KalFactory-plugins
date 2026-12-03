export interface RunAppActionInput {
  ready: boolean;
  previewUrl: string | null;
  previewAutoStartSuppressed?: boolean;
  startCommand: readonly string[];
}

export function isSimpleLocalApp(startCommand: readonly string[]): boolean {
  const joined = startCommand.join(" ").toLowerCase();
  if (
    joined.includes("docker") ||
    joined.includes("compose") ||
    joined.includes("kubectl") ||
    joined.includes("helm")
  ) {
    return false;
  }
  const bin = startCommand[0]?.split(/[/\\]/).pop()?.toLowerCase() ?? "";
  return (
    bin === "node" ||
    bin === "nodejs" ||
    bin === "npm" ||
    bin === "npx" ||
    bin === "pnpm" ||
    bin === "yarn" ||
    bin === "bun" ||
    bin === "deno" ||
    bin === "python" ||
    bin === "python3"
  );
}

export function displayRunCommand(startCommand: readonly string[]): string {
  const [bin, ...args] = startCommand;
  if (!bin) {
    return startCommand.join(" ");
  }
  const base = bin.split(/[/\\]/).pop() ?? bin;
  if (base === "node" || base === "nodejs") {
    return ["node", ...args].join(" ");
  }
  return startCommand.join(" ");
}

export function canStartApp(input: RunAppActionInput): boolean {
  if (input.previewUrl) {
    return true;
  }
  return input.startCommand.length > 0;
}

export function runAppAction(input: RunAppActionInput): { label: string; hint: string } {
  const command = displayRunCommand(input.startCommand);
  if (input.previewUrl) {
    return { label: "Open in browser", hint: input.previewUrl };
  }
  if (!canStartApp(input)) {
    return {
      label: "Start this app",
      hint: "Unlocks after a crash-free prove.",
    };
  }
  if (isSimpleLocalApp(input.startCommand)) {
    return {
      label: "Start this app",
      hint: command ? `Runs ${command} on this machine.` : "Starts the proven local app.",
    };
  }
  return {
    label: "Start locally",
    hint: command
      ? `This is more than one local page. Factory will run: ${command}`
      : "Start the proven process on this machine.",
  };
}

export function shouldAutoStartApp(input: RunAppActionInput): boolean {
  if (!input.ready || input.previewUrl || input.previewAutoStartSuppressed) {
    return false;
  }
  return isSimpleLocalApp(input.startCommand);
}
