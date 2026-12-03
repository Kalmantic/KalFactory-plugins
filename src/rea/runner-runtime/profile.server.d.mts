export const PROFILE_VERSION: "owned-static-attestation-v2";
export function createProfile(roots: {
  jobRoot: string;
  runtimeRoot: string;
  frameworkRoot: string;
  helper: string;
  userReadRoot: string;
}): string;
