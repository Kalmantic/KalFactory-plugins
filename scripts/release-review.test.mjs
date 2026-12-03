import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";

const pluginSha = "21728e3d2cad2e4cdd7cf0a818af341ebe30d58f";
const hostSha = "454d11aff97a5a76a7ebf67ae67e2c0e3054624a";
const checkoutSha = "11d5960a326750d5838078e36cf38b85af677262";
const setupNodeSha = "49933ea5288caeca8642d1e84afbd3f7d6820020";
const appActionRevision = "bcd2ba49218906704ab6c1aa796996da409d3eb1";
const workflowPath = fileURLToPath(
  new URL("../.github/workflows/release-review.yml", import.meta.url),
);
const workflow = await readFile(workflowPath, "utf8");
const parsedWorkflow = parse(workflow);
const steps = parsedWorkflow.jobs["release-review"].steps;

const indexOf = (value) => {
  const index = workflow.indexOf(value);
  assert.notEqual(index, -1, "missing workflow contract: " + value);
  return index;
};

const count = (pattern) => (workflow.match(pattern) ?? []).length;
const stepNamed = (name) => {
  const step = steps.find((candidate) => candidate.name === name);
  assert.ok(step, "missing workflow step: " + name);
  return step;
};

assert.match(workflow, /^on:\n  push:\n    branches:\n      - codex\/release-0\.79-ci$/m);
assert.match(workflow, /^permissions:\n  contents: read$/m);
assert.match(workflow, /^    runs-on: ubuntu-24\.04$/m);
assert.match(workflow, /^    environment: release-host-read$/m);
assert.match(workflow, /^    timeout-minutes: 45$/m);
assert.equal(parsedWorkflow.on.push.branches.length, 1);
assert.equal(parsedWorkflow.on.push.branches[0], "codex/release-0.79-ci");
assert.equal(parsedWorkflow.jobs["release-review"].environment, "release-host-read");
assert.match(
  workflow,
  /^concurrency:\n  group: release-review-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}\n  cancel-in-progress: true$/m,
);
assert.match(workflow, /^      NODE_OPTIONS: --max-old-space-size=2048$/m);
assert.match(workflow, new RegExp("actions/checkout@" + checkoutSha));
assert.equal(count(new RegExp("actions/checkout@" + checkoutSha, "g")), 2);
assert.match(workflow, new RegExp("actions/setup-node@" + setupNodeSha));
assert.match(
  workflow,
  /path: Software-Factory-Plugins\n          fetch-depth: 0\n          persist-credentials: false/,
);
assert.match(workflow, new RegExp("trusted_source=" + pluginSha));
assert(workflow.includes('git merge-base --is-ancestor "$trusted_source" HEAD'));
assert(
  workflow.includes(
    "git diff --exit-code \"$trusted_source\"...HEAD -- . \\\n            ':(exclude).github/workflows/release-review.yml' \\\n            ':(exclude)scripts/release-review.test.mjs'",
  ),
  "source guard must exclude only its two CI files",
);
assert.equal(count(/':\(exclude\)/g), 2);

assert.match(workflow, new RegExp("actions/create-github-app-token@" + appActionRevision));
assert.equal(count(/actions\/create-github-app-token@/g), 1);
assert.match(
  workflow,
  /client-id: \$\{\{ vars\.OPENKALS_READER_APP_CLIENT_ID \}\}\n          private-key: \$\{\{ secrets\.OPENKALS_READER_APP_PRIVATE_KEY \}\}\n          owner: Kalmantic\n          repositories: openKals\n          permission-contents: read/,
);
assert.doesNotMatch(workflow, /skip-token-revoke:/);
assert.equal(count(/secrets\./g), 1);
assert.equal(count(/steps\.app-token\.outputs\.token/g), 3);
const appTokenStep = workflow.slice(
  indexOf("- name: Mint scoped openKals reader token"),
  indexOf("- name: Checkout exact openKals host revision"),
);
assert.deepEqual(appTokenStep.match(/^          permission-[^:\n]+: .+$/gm), [
  "          permission-contents: read",
]);
assert.deepEqual(stepNamed("Mint scoped openKals reader token"), {
  name: "Mint scoped openKals reader token",
  id: "app-token",
  uses: "actions/create-github-app-token@" + appActionRevision,
  with: {
    "client-id": "${{ vars.OPENKALS_READER_APP_CLIENT_ID }}",
    "private-key": "${{ secrets.OPENKALS_READER_APP_PRIVATE_KEY }}",
    owner: "Kalmantic",
    repositories: "openKals",
    "permission-contents": "read",
  },
});
assert.doesNotMatch(workflow, /\bapp-id:/);
assert.match(
  workflow,
  new RegExp(
    "repository: Kalmantic/openKals\\n          ref: " +
      hostSha +
      "\\n          path: openKals\\n          fetch-depth: 1\\n          persist-credentials: false\\n          token: \\$\\{\\{ steps\\.app-token\\.outputs\\.token \\}\\}",
  ),
);
assert.deepEqual(stepNamed("Checkout exact openKals host revision"), {
  name: "Checkout exact openKals host revision",
  uses: "actions/checkout@" + checkoutSha,
  with: {
    repository: "Kalmantic/openKals",
    ref: hostSha,
    path: "openKals",
    "fetch-depth": 1,
    "persist-credentials": false,
    token: "${{ steps.app-token.outputs.token }}",
  },
});

assert.match(workflow, /if: \$\{\{ always\(\) && steps\.app-token\.outputs\.token != '' \}\}/);
assert.match(workflow, /OPENKALS_READER_TOKEN: \$\{\{ steps\.app-token\.outputs\.token \}\}/);
assert.match(workflow, /--request DELETE/);
assert.equal(count(/--connect-timeout 10 --max-time 30/g), 2);
assert.match(workflow, /https:\/\/api\.github\.com\/installation\/token/);
assert.match(workflow, /test "\$revoke_status" = 204/);
assert.match(workflow, /https:\/\/api\.github\.com\/installation\/repositories/);
assert.match(workflow, /test "\$revoked_status" = 401/);
assert.doesNotMatch(
  workflow,
  /revoke_status.*\|\| true|revoked_status.*\|\| true|curl.*\|\| true/s,
);

const revokeStep = stepNamed("Revoke openKals reader token");
assert.equal(revokeStep.if, "${{ always() && steps.app-token.outputs.token != '' }}");
assert.deepEqual(revokeStep.env, {
  OPENKALS_READER_TOKEN: "${{ steps.app-token.outputs.token }}",
});
const curlFixtureDir = await mkdtemp(join(tmpdir(), "release-review-curl-"));
const fakeCurlPath = join(curlFixtureDir, "curl");
const curlLogPath = join(curlFixtureDir, "calls.log");

await writeFile(
  fakeCurlPath,
  [
    "#!/usr/bin/env bash",
    "set -eu",
    'if [[ "$*" == *"--request DELETE"* ]]; then',
    '  printf "%s\\n" DELETE >> "$FAKE_CURL_LOG"',
    '  if [[ "$FAKE_CURL_MODE" == "delete-transport" ]]; then exit 7; fi',
    '  printf "%s" "$FAKE_DELETE_STATUS"',
    "else",
    '  printf "%s\\n" GET >> "$FAKE_CURL_LOG"',
    '  if [[ "$FAKE_CURL_MODE" == "get-timeout" ]]; then exit 28; fi',
    '  printf "%s" "$FAKE_GET_STATUS"',
    "fi",
    "",
  ].join("\n"),
);
await chmod(fakeCurlPath, 0o700);

const runRevoke = async (mode, deleteStatus, getStatus) => {
  await writeFile(curlLogPath, "");
  const result = spawnSync("bash", ["-c", revokeStep.run], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: curlFixtureDir + ":" + process.env.PATH,
      OPENKALS_READER_TOKEN: "dummy-token",
      FAKE_CURL_LOG: curlLogPath,
      FAKE_CURL_MODE: mode,
      FAKE_DELETE_STATUS: deleteStatus,
      FAKE_GET_STATUS: getStatus,
    },
    timeout: 1_000,
  });
  return { result, calls: await readFile(curlLogPath, "utf8") };
};

try {
  const success = await runRevoke("success", "204", "401");
  assert.equal(success.result.status, 0);
  assert.equal(success.calls, "DELETE\nGET\n");

  const deleteFailure = await runRevoke("success", "500", "401");
  assert.notEqual(deleteFailure.result.status, 0);
  assert.equal(deleteFailure.calls, "DELETE\n");

  const transportFailure = await runRevoke("delete-transport", "204", "401");
  assert.notEqual(transportFailure.result.status, 0);
  assert.equal(transportFailure.calls, "DELETE\n");

  const revocationMissing = await runRevoke("success", "204", "200");
  assert.notEqual(revocationMissing.result.status, 0);
  assert.equal(revocationMissing.calls, "DELETE\nGET\n");

  const timeoutFailure = await runRevoke("get-timeout", "204", "401");
  assert.notEqual(timeoutFailure.result.status, 0);
  assert.equal(timeoutFailure.calls, "DELETE\nGET\n");
} finally {
  await rm(curlFixtureDir, { recursive: true, force: true });
}

assert(workflow.includes('test "$(git -C openKals rev-parse HEAD)" = ' + hostSha));
assert.match(workflow, /git -C openKals remote remove origin/);
assert.match(
  workflow,
  /git -C openKals config --name-only --get http\.https:\/\/github\.com\/.extraheader > \/dev\/null 2>&1/,
);
assert.match(
  workflow,
  /git -C openKals config --name-only --get http\.extraheader > \/dev\/null 2>&1/,
);
assert.match(
  workflow,
  /! git -C openKals config --name-only --get-regexp '\^http\\\.\.\*\\\.extraheader\$' > \/dev\/null 2>&1/,
);
const hostBuildStep = stepNamed("Install and build host plugin dependency");
assert.equal(hostBuildStep["working-directory"], "openKals");
assert.equal(
  hostBuildStep.run,
  "npm ci --no-audit --no-fund\nnpm run build:client\nnpm run build:plugin\n",
);
assert(
  steps.indexOf(stepNamed("Gate host code on verified token revocation")) <
    steps.indexOf(hostBuildStep),
  "host build must remain after the credential-erasure gate",
);
assert.match(workflow, /node scripts\/release-review\.test\.mjs/);
assert.match(workflow, /npm run format:check/);
assert.match(workflow, /npm run lint/);
assert.match(workflow, /npm run typecheck/);
assert.match(workflow, /npm test -- --maxWorkers=1 --no-file-parallelism/);
assert.match(workflow, /git -C openKals diff --exit-code/);
assert.match(workflow, /git -C Software-Factory-Plugins diff --exit-code/);
assert.doesNotMatch(
  workflow,
  /OPENKALS_READONLY_DEPLOY_KEY|ssh-keyscan|ssh-key:|id-token:|workflow_dispatch|pull_request|permission-contents: write|contents: write/,
);

assert(
  indexOf("- name: Guard plugin source") < indexOf("- name: Mint scoped openKals reader token") &&
    indexOf("- name: Mint scoped openKals reader token") <
      indexOf("- name: Checkout exact openKals host revision") &&
    indexOf("- name: Checkout exact openKals host revision") <
      indexOf("- name: Revoke openKals reader token") &&
    indexOf("- name: Revoke openKals reader token") <
      indexOf("- name: Gate host code on verified token revocation") &&
    indexOf("- name: Gate host code on verified token revocation") <
      indexOf("- name: Install and build host plugin dependency"),
  "source guard, token lifecycle, and host code must remain ordered",
);
