/* Progress bar and phase text; the displayed percentage never moves backwards within one phase. */
import { recordDiagnostic } from '../diagnostics.js';
import { $, state } from '../state.js';
import { updateWorkLog } from './work-log.js';

let displayedProgressPhase = '';
let displayedProgressPercent = 0;

function progress(phase, percent, detail, logKey = phase) {
  const phaseChanged = state.diagnosticPhase !== phase;
  const boundedPercent = Math.max(0, Math.min(100, percent));
  if (displayedProgressPhase !== phase) {
    displayedProgressPhase = phase;
    displayedProgressPercent = boundedPercent;
  } else {
    displayedProgressPercent = Math.max(displayedProgressPercent, boundedPercent);
  }
  state.diagnosticPhase = phase;
  state.diagnosticDetail = detail;
  $('phase').textContent = phase;
  $('percent').textContent = `${Math.round(displayedProgressPercent)}%`;
  $('bar').style.width = `${displayedProgressPercent}%`;
  $('detail').textContent = detail;
  updateWorkLog(phase, detail, logKey);
  if (state.active && phaseChanged) recordDiagnostic('running');
}

export { progress };
