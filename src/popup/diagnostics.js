/* Recent-job diagnostic summary and the copyable report. */
import { t } from "../shared/i18n/index.js";
import { state, $ } from "./state.js";

function formatDiagnosticBytes(bytes) {
  return Number.isFinite(bytes) ? `${(bytes / 1048576).toFixed(1)} MB` : t("popup.report.unknown");
}

function diagnosticReport() {
  const diagnostic = state.diagnostic;
  if (!diagnostic) return "";
  const unknown = t("popup.report.unknown");
  const none = t("popup.report.none");
  const stale = diagnostic.status === "running" && Date.now() - diagnostic.updatedAt > 12000;
  const statusKeys = { running: "popup.report.statusRunning", failed: "popup.report.statusFailed" };
  let status = statusKeys[diagnostic.status] ? t(statusKeys[diagnostic.status]) : diagnostic.status;
  if (stale) status = t("popup.report.statusStale");
  const memory = diagnostic.memory
    ? t("popup.report.memory", {
      used: formatDiagnosticBytes(diagnostic.memory.usedBytes),
      total: formatDiagnosticBytes(diagnostic.memory.totalBytes),
      limit: formatDiagnosticBytes(diagnostic.memory.limitBytes),
    })
    : t("popup.report.unavailable");
  return [
    t("popup.report.title"),
    t("popup.report.version", { value: diagnostic.version || unknown }),
    t("popup.report.status", { value: status }),
    t("popup.report.phase", { value: diagnostic.phase || unknown }),
    t("popup.report.detail", { value: diagnostic.detail || none }),
    t("popup.report.started", { value: diagnostic.startedAt ? new Date(diagnostic.startedAt).toISOString() : unknown }),
    t("popup.report.updated", { value: diagnostic.updatedAt ? new Date(diagnostic.updatedAt).toISOString() : unknown }),
    t("popup.report.media", { kind: diagnostic.job?.kind || unknown, format: diagnostic.job?.format || unknown, host: diagnostic.job?.host || unknown }),
    t("popup.report.memoryLine", { value: memory }),
    t("popup.report.error", { name: diagnostic.error?.name || none, message: diagnostic.error?.message || none }),
    diagnostic.error?.stack ? t("popup.report.stack", { value: diagnostic.error.stack }) : t("popup.report.noStack"),
    t("popup.report.browser", { value: diagnostic.userAgent || navigator.userAgent }),
  ].join("\n");
}

function renderDiagnostic() {
  const diagnostic = state.diagnostic;
  const visible = diagnostic && ["running", "failed"].includes(diagnostic.status);
  const panel = $("diagnosticPanel");
  panel.classList.toggle("visible", Boolean(visible));
  if (!visible) {
    panel.removeAttribute("open");
    return;
  }
  const stale = diagnostic.status === "running" && Date.now() - diagnostic.updatedAt > 12000;
  const failed = diagnostic.status === "failed";
  let stateKey = "popup.diagnostic.stateRunning";
  if (failed) stateKey = "popup.diagnostic.stateFailed";
  else if (stale) stateKey = "popup.diagnostic.stateStale";
  $("diagnosticState").textContent = t(stateKey);
  if (failed) {
    $("diagnosticSummary").textContent = t("popup.diagnostic.summaryFailed", { phase: diagnostic.phase || t("popup.diagnostic.unknownPhase") });
  } else if (stale) {
    $("diagnosticSummary").textContent = t("popup.diagnostic.summaryStale", { phase: diagnostic.phase || t("popup.diagnostic.unknownPhase") });
  } else {
    $("diagnosticSummary").textContent = t("popup.diagnostic.summaryRunning", { phase: diagnostic.phase || t("popup.diagnostic.preparingPhase") });
  }
}

export { diagnosticReport, renderDiagnostic };
