import { afterEach, describe, expect, test, vi } from "vitest";
import { openReaForm, type ReaFormPorts } from "./form-model.client";
const unavailable = {
  state: "unavailable",
  reason: "runtime_unverified",
  bundleConfigured: true,
  bundleExpectedVersion: "6.5.0",
  runtimeVerified: false,
  version: null,
  capabilities: [],
};
const ready = {
  ...unavailable,
  state: "ready",
  reason: "ready",
  runtimeVerified: true,
  version: "6.5.0",
  capabilities: ["static_directory"],
};
function fixture() {
  const ports = {
    availability: vi.fn<ReaFormPorts["availability"]>(async () => unavailable),
    verify: vi.fn<ReaFormPorts["verify"]>(async () => ({
      ok: true,
      jobId: "verify1",
      state: "verifying",
    })),
    start: vi.fn<ReaFormPorts["start"]>(async () => ({
      ok: true,
      jobId: "analysis1",
      state: "validating",
    })),
    get: vi.fn<ReaFormPorts["get"]>(async () => ({ ok: false, code: "not_found" })),
    cancel: vi.fn<ReaFormPorts["cancel"]>(async () => ({
      ok: true,
      job: {
        jobId: "analysis1",
        state: "cancelled",
        cleanupComplete: true,
        code: "cancelled",
        report: null,
      },
    })),
  };
  const form = openReaForm(
    { hostId: "h", workspaceId: "w", cwd: "/owned" },
    ports,
    () => "request_1",
  );
  return { ports, form };
}
const closes: Array<() => void> = [];
afterEach(() => {
  for (const close of closes.splice(0)) close();
  vi.useRealTimers();
});
async function refresh(form: ReturnType<typeof openReaForm>) {
  await form.refreshAvailability();
  await form.recover();
}
describe("owned REA form", () => {
  test("mount/refresh reads only; explicit Verify then actual verified projection enables consented analysis", async () => {
    const { ports, form } = fixture();
    closes.push(() => form.close());
    await refresh(form);
    expect(ports.verify).not.toHaveBeenCalled();
    expect(ports.start).not.toHaveBeenCalled();
    expect(form.getState().canVerify).toBe(true);
    ports.get.mockResolvedValueOnce({
      ok: true,
      job: { jobId: "verify1", state: "verified", cleanupComplete: true, code: null, report: null },
    });
    ports.availability.mockResolvedValueOnce(ready);
    await form.verify();
    await form.recover();
    expect(ports.verify).toHaveBeenCalledWith({ workspaceId: "w", cwd: "/owned" });
    expect(ports.start).not.toHaveBeenCalled();
    form.setTarget("src");
    expect(form.getState().canSubmit).toBe(false);
    form.setConsent(true);
    await vi.waitFor(() => expect(form.getState().canSubmit).toBe(true));
    await form.analyze();
    expect(ports.start).toHaveBeenCalledTimes(1);
    expect(ports.start).toHaveBeenCalledWith({
      workspaceId: "w",
      cwd: "/owned",
      relativeDirectory: "src",
      consent: true,
      requestId: "request_1",
    });
    expect(form.getState().consent).toBe(false);
  });
  test("target and connection replacement clear consent and stale result cannot grant readiness", async () => {
    const { ports, form } = fixture();
    closes.push(() => form.close());
    ports.availability.mockResolvedValue(ready);
    await refresh(form);
    form.setTarget("src");
    form.setConsent(true);
    form.setTarget("lib");
    expect(form.getState().consent).toBe(false);
    let resolve!: (value: unknown) => void;
    const delayed: ReaFormPorts = {
      ...ports,
      availability: () =>
        new Promise((r) => {
          resolve = r;
        }),
    };
    form.replacePorts(delayed);
    const next = {
      ...ports,
      availability: vi.fn<ReaFormPorts["availability"]>(async () => unavailable),
    };
    form.replacePorts(next);
    await form.recover();
    resolve(ready);
    await Promise.resolve();
    expect(form.getState().availability?.state).not.toBe("ready");
    expect(form.getState().consent).toBe(false);
  });
  test("lost admission blocks duplicate start until owned recovery, preserving captured request identity", async () => {
    const { ports, form } = fixture();
    closes.push(() => form.close());
    ports.availability.mockResolvedValue(ready);
    await refresh(form);
    form.setTarget("src");
    form.setConsent(true);
    ports.start.mockRejectedValueOnce(Error("transport"));
    await form.analyze();
    expect(form.getState().admissionUncertain).toBe(true);
    await form.analyze();
    expect(ports.start).toHaveBeenCalledTimes(1);
    await form.recover();
    await form.analyze();
    expect(ports.start).toHaveBeenCalledTimes(2);
    expect(ports.start.mock.calls[0][0]).toEqual(ports.start.mock.calls[1][0]);
  });
  test("cleanup uncertainty blocks new jobs and normal cancel uses only the retained owned job", async () => {
    const { ports, form } = fixture();
    closes.push(() => form.close());
    ports.availability.mockResolvedValue(ready);
    await refresh(form);
    form.setTarget("src");
    form.setConsent(true);
    ports.get.mockResolvedValueOnce({
      ok: true,
      job: {
        jobId: "analysis1",
        state: "running",
        cleanupComplete: false,
        code: null,
        report: null,
      },
    });
    await form.analyze();
    await form.recover();
    await form.cancel();
    expect(ports.cancel).toHaveBeenCalledWith({
      workspaceId: "w",
      cwd: "/owned",
      jobId: "analysis1",
    });
    ports.get.mockResolvedValueOnce({
      ok: true,
      job: {
        jobId: "analysis1",
        state: "cleanup_incomplete",
        cleanupComplete: false,
        code: "cleanup_incomplete",
        report: null,
      },
    });
    await form.recover();
    form.setConsent(true);
    expect(form.getState().canSubmit).toBe(false);
    expect(form.getState().canVerify).toBe(false);
  });
  test("effect replay can reattach without automatic verification or reviving prior consent", async () => {
    const { ports, form } = fixture();
    closes.push(() => form.close());
    ports.availability.mockResolvedValue(ready);
    await refresh(form);
    form.setTarget("src");
    form.setConsent(true);
    form.close();
    form.attach();
    await refresh(form);
    expect(form.getState().consent).toBe(false);
    expect(ports.verify).not.toHaveBeenCalled();
    expect(ports.start).not.toHaveBeenCalled();
  });
});

test("an older running poll cannot revive a job after Cancel acknowledged terminal", async () => {
  const { ports, form } = fixture();
  closes.push(() => form.close());
  ports.availability.mockResolvedValue(ready);
  await refresh(form);
  form.setTarget("src");
  form.setConsent(true);
  let resolve!: (value: unknown) => void;
  ports.get.mockImplementationOnce(
    () =>
      new Promise((r) => {
        resolve = r;
      }),
  );
  await form.analyze();
  await form.cancel();
  expect(form.getState().job?.state).toBe("cancelled");
  resolve({
    ok: true,
    job: { jobId: "analysis1", state: "running", cleanupComplete: false, code: null, report: null },
  });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(form.getState().job?.state).toBe("cancelled");
  expect(form.getState().activeJobId).toBeNull();
});
