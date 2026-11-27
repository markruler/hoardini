/* Recent-job diagnostic summary and the copyable report. */
import { state, $ } from "./state.js";

function formatDiagnosticBytes(bytes) {
  return Number.isFinite(bytes) ? `${(bytes / 1048576).toFixed(1)} MB` : "알 수 없음";
}

function diagnosticReport() {
  if (!state.diagnostic) return "";
  const stale = state.diagnostic.status === "running" && Date.now() - state.diagnostic.updatedAt > 12000;
  const status = stale ? "비정상 종료 추정" : ({ running: "진행 중", failed: "실패" }[state.diagnostic.status] || state.diagnostic.status);
  const memory = state.diagnostic.memory
    ? `${formatDiagnosticBytes(state.diagnostic.memory.usedBytes)} 사용 / ${formatDiagnosticBytes(state.diagnostic.memory.totalBytes)} 할당 / ${formatDiagnosticBytes(state.diagnostic.memory.limitBytes)} 한도`
    : "확인 불가";
  return [
    "Hoardini 진단 보고서",
    `버전: ${state.diagnostic.version || "알 수 없음"}`,
    `상태: ${status}`,
    `단계: ${state.diagnostic.phase || "알 수 없음"}`,
    `상세: ${state.diagnostic.detail || "없음"}`,
    `시작: ${state.diagnostic.startedAt ? new Date(state.diagnostic.startedAt).toISOString() : "알 수 없음"}`,
    `마지막 기록: ${state.diagnostic.updatedAt ? new Date(state.diagnostic.updatedAt).toISOString() : "알 수 없음"}`,
    `미디어: ${state.diagnostic.job?.kind || "알 수 없음"} / ${state.diagnostic.job?.format || "알 수 없음"} / ${state.diagnostic.job?.host || "알 수 없음"}`,
    `메모리: ${memory}`,
    `오류: ${state.diagnostic.error?.name || "없음"}: ${state.diagnostic.error?.message || "없음"}`,
    state.diagnostic.error?.stack ? `스택:\n${state.diagnostic.error.stack}` : "스택: 없음",
    `브라우저: ${state.diagnostic.userAgent || navigator.userAgent}`
  ].join("\n");
}

function renderDiagnostic() {
  const visible = state.diagnostic && ["running", "failed"].includes(state.diagnostic.status);
  const panel = $("diagnosticPanel");
  panel.classList.toggle("visible", Boolean(visible));
  if (!visible) {
    panel.removeAttribute("open");
    return;
  }
  const stale = state.diagnostic.status === "running" && Date.now() - state.diagnostic.updatedAt > 12000;
  $("diagnosticState").textContent = state.diagnostic.status === "failed" ? "실패" : stale ? "비정상 종료" : "진행 중";
  $("diagnosticSummary").textContent = state.diagnostic.status === "failed"
    ? `최근 작업이 ‘${state.diagnostic.phase || "알 수 없는 단계"}’에서 실패했습니다. 아래 버튼으로 오류 내용을 복사할 수 있습니다.`
    : stale
      ? `이전 작업이 ‘${state.diagnostic.phase || "알 수 없는 단계"}’에서 비정상 종료된 것으로 보입니다.`
      : `현재 ‘${state.diagnostic.phase || "작업 준비"}’ 단계의 진단 정보를 기록하고 있습니다.`;
}

export { diagnosticReport, renderDiagnostic };
