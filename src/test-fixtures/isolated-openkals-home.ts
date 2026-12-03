import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

/**
 * The plugin reads machine settings, templates and ledgers from
 * `$OPENKALS_HOME`. A test that reads the developer's real home inherits their
 * pinned Factory slots and fails for reasons the test never set up.
 *
 * Every worker gets its own home, so parallel files cannot see each other's
 * state and no test can write to the real one.
 */
const home = mkdtempSync(path.join(tmpdir(), "openkals-plugin-test-home-"));
process.env.OPENKALS_HOME = home;

// The host model order is a module-level registry. A worker must not inherit
// the order another test file recorded.
const { clearHostModelOrder } = await import("../harness/provider-model-order.shared");
clearHostModelOrder();
