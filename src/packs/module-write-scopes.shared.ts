export function scopeBase(scope: string): string {
  return scope.replace(/\/+$/, "");
}

export function moduleOwnsPackageJson(scopes: readonly string[]): boolean {
  return scopes.some((scope) => {
    const prefix = scopeBase(scope);
    return prefix === "package.json" || prefix.endsWith("/package.json");
  });
}

export function moduleOwnsProcessEntry(scopes: readonly string[]): boolean {
  return scopes.some((scope) => {
    const prefix = scopeBase(scope);
    return (
      prefix === "server.mjs" ||
      prefix.endsWith("/server.mjs") ||
      prefix === "server.js" ||
      prefix.endsWith("/server.js")
    );
  });
}

export function moduleOwnsStartable(scopes: readonly string[]): boolean {
  return moduleOwnsPackageJson(scopes) || moduleOwnsProcessEntry(scopes);
}

export function moduleOwnsTests(scopes: readonly string[]): boolean {
  return scopes.some((scope) => {
    const prefix = scopeBase(scope);
    return prefix === "tests" || prefix.startsWith("tests/");
  });
}

export function moduleOwnsUi(scopes: readonly string[]): boolean {
  return scopes.some((scope) => {
    const prefix = scopeBase(scope);
    return prefix === "public" || prefix.startsWith("public/") || prefix === "index.html";
  });
}

export function architectureNeedsHttpProcess(architecture: {
  modules: ReadonlyArray<{
    responsibility: string;
    interfaces: readonly string[];
    acceptanceChecks: readonly string[];
  }>;
  integrationChecks: readonly string[];
}): boolean {
  const text = [
    ...architecture.modules.flatMap((module) => [
      module.responsibility,
      ...module.interfaces,
      ...module.acceptanceChecks,
    ]),
    ...architecture.integrationChecks,
  ].join("\n");
  return /GET\s+\//i.test(text) || /\/health/i.test(text);
}

export function architectureNeedsTestsDir(architecture: {
  modules: ReadonlyArray<{ acceptanceChecks: readonly string[] }>;
}): boolean {
  return architecture.modules.some((module) =>
    module.acceptanceChecks.some(
      (check) => /\btests\//i.test(check) || /npm run verify/i.test(check),
    ),
  );
}

export function packageJsonOffHttpModule(architecture: {
  modules: ReadonlyArray<{ writeScopes: readonly string[] }>;
}): boolean {
  const entryOwners = architecture.modules.filter((module) =>
    moduleOwnsProcessEntry(module.writeScopes),
  );
  const manifestOwners = architecture.modules.filter((module) =>
    moduleOwnsPackageJson(module.writeScopes),
  );
  if (entryOwners.length === 0 || manifestOwners.length === 0) {
    return false;
  }
  return !entryOwners.some((entry) => manifestOwners.includes(entry));
}
