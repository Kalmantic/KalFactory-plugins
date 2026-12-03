import assert from "node:assert/strict";
import path from "node:path";
export const PROFILE_VERSION = "owned-static-attestation-v2";
/** Trusted parent composition only; no descriptor/RPC-selected policy roots.
 * @param {{jobRoot:string,runtimeRoot:string,frameworkRoot:string,helper:string,userReadRoot:string}} roots
 */
export function createProfile(roots) {
  /** @param {string} value */
  function literal(value) {
    assert(
      typeof value === "string" &&
        path.posix.normalize(value) === value &&
        value.startsWith("/") &&
        value !== "/",
    );
    assert(!Array.from(value).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127));
    return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
  }
  const appRoot = path.dirname(path.dirname(path.dirname(roots.runtimeRoot)));
  const product = path.basename(appRoot, ".app");
  assert(appRoot.endsWith(".app") && /^[A-Za-z0-9][A-Za-z0-9 -]{0,79}$/u.test(product));
  assert(roots.runtimeRoot === path.join(appRoot, "Contents/Resources/rea"));
  assert(roots.frameworkRoot === path.join(appRoot, "Contents/Frameworks"));
  assert(
    roots.helper ===
      path.join(roots.frameworkRoot, `${product} Helper.app/Contents/MacOS/${product} Helper`),
  );
  assert(
    roots.jobRoot !== appRoot &&
      !roots.jobRoot.startsWith(appRoot + "/") &&
      !appRoot.startsWith(roots.jobRoot + "/"),
  );
  const job = literal(roots.jobRoot),
    runtime = literal(roots.runtimeRoot),
    framework = literal(roots.frameworkRoot),
    helper = literal(roots.helper),
    user = literal(roots.userReadRoot),
    app = literal(appRoot);
  assert(roots.helper.startsWith(`${roots.frameworkRoot}/`));
  return `(version 1)
(allow default)
(deny network*)
(deny file-write* (require-not (subpath ${job})))
(deny file-read-data (require-all (subpath ${user}) (require-not (require-any (subpath ${job}) (subpath ${runtime}) (subpath ${framework}) (subpath ${app})))))
(deny file-read-data (subpath "/Library/Keychains"))
(deny mach-lookup (global-name "com.apple.SecurityServer"))
(deny mach-lookup (global-name "com.apple.securityd"))
(deny mach-lookup (global-name "com.apple.securityd.xpc"))
(deny mach-lookup (global-name "com.apple.cfprefsd.agent"))
(deny mach-lookup (global-name "com.apple.cfprefsd.daemon"))
(deny process-exec)
(allow process-exec (literal "/usr/bin/codesign") (literal ${helper}) (literal ${literal(`${roots.jobRoot}/observer`)}) (literal ${literal(`${roots.jobRoot}/group-observer`)}))
(deny signal (require-not (target same-sandbox)))
`;
}
