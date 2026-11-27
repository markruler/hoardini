/* Capture jobs: record until complete, recover from page reloads, and save with any missing ranges listed. */
import * as MseCapture from '../../shared/mse-capture.js';
import { mergeAndSave } from '../jobs/merge.js';
import { $, state } from '../state.js';
import { progress } from '../ui/progress.js';
import { updateWorkLog } from '../ui/work-log.js';
import { CAPTURE_MAX_RECONNECTS, CAPTURE_MAX_RESUMES, CAPTURE_RECONNECT_TIMEOUT_MS } from './constants.js';
import { endCaptureConnection, waitForCapturePort, armCapture, disarmCapture } from './port.js';
import { createCaptureRecorder } from './recorder.js';
import { t } from '../../shared/i18n/index.js';

function recordUntilDone(port, recorder) {
  return new Promise((resolve, reject) => {
    let chain = Promise.resolve();
    let latestState = null;
    let settled = false;
    let concluding = false;
    let notice = '';
    let resumeAttempts = 0;
    const send = message => {
      try { port.postMessage(message); } catch { /* The disconnect handler reports the failure. */ }
    };
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      state.abortController.signal.removeEventListener('abort', onAbort);
      port.onMessage.removeListener(onMessage);
      port.onDisconnect.removeListener(onDisconnect);
      if (error) reject(error);
      else resolve(value);
    };
    const onAbort = () => finish(new DOMException('Download canceled', 'AbortError'));
    const onDisconnect = () => finish(Object.assign(
      new Error(t('capture.error.disconnected')),
      { reconnectable: true }
    ));
    const onMessage = message => {
      if (message?.type === 'state') {
        latestState = message;
        send({ type: 'ack' });
        return;
      }
      if (message?.type === 'end') {
        // endOfStream: every byte of that session is already queued ahead of this message.
        chain = chain.then(() => { if (!settled) send({ type: 'ack' }); conclude('stream-end'); }).catch(error => finish(error));
        return;
      }
      if (message?.type === 'fast-done') {
        send({ type: 'ack' });
        conclude('fast-done');
        return;
      }
      if (message?.type === 'fast-stalled') {
        send({ type: 'ack' });
        $('captureRealtime').classList.remove('visible');
        updateWorkLog(t('capture.phase.recording'), t('capture.mode.fastStalled'), 'capture-mode');
        return;
      }
      chain = chain.then(() => recorder.handle(message)).then(() => { if (!settled) send({ type: 'ack' }); }).catch(error => finish(error));
    };
    const conclude = async reason => {
      if (settled || concluding) return;
      concluding = true;
      try {
        await chain;
        await recorder.flush();
        const evaluation = recorder.evaluate({ streamEnded: reason !== 'complete' });
        if (!evaluation.kinds.length) {
          if (reason === 'manual') finish(new Error(t('capture.error.noData')));
          return;
        }
        const gaps = evaluation.kinds.flatMap(item => item.coverage.gaps).sort((left, right) => left[0] - right[0]);
        if (evaluation.complete || reason === 'manual') {
          recorder.report(evaluation, latestState);
          finish(null, { evaluation, gaps: evaluation.complete ? [] : gaps });
          return;
        }
        // An ad or other session ending is not the main video ending; keep recording quietly.
        if (reason === 'stream-end') return;
        if (reason === 'fast-done' && resumeAttempts < CAPTURE_MAX_RESUMES) {
          resumeAttempts++;
          send({ type: 'resume', from: gaps.length ? Math.max(0, gaps[0][0] - 1) : 0 });
          notice = t('capture.notice.resuming', { attempt: resumeAttempts, max: CAPTURE_MAX_RESUMES, gaps: MseCapture.describeGaps(gaps) });
          recorder.report(evaluation, latestState, notice);
          return;
        }
        notice = t('capture.notice.gaps', { gaps: MseCapture.describeGaps(gaps) });
        recorder.report(evaluation, latestState, notice);
      } catch (error) {
        finish(error);
      } finally {
        concluding = false;
        if (!settled) $('finishCapture').disabled = false;
      }
    };
    const timer = setInterval(() => {
      if (settled || concluding) return;
      const evaluation = recorder.evaluate();
      if (latestState && !latestState.ended && !resumeAttempts) notice = '';
      recorder.report(evaluation, latestState, notice);
      if (evaluation.complete) conclude('complete');
      else if (latestState?.ended && !latestState.queuedBytes && !notice) conclude('ended');
    }, 1000);
    state.abortController.signal.addEventListener('abort', onAbort, { once: true });
    port.onMessage.addListener(onMessage);
    port.onDisconnect.addListener(onDisconnect);
    state.captureConnection = {
      port,
      finish: () => conclude('manual'),
      realtime: () => {
        send({ type: 'mode', mode: 'realtime' });
        updateWorkLog(t('capture.phase.recording'), t('capture.mode.realtime'), 'capture-mode');
      }
    };
    $('finishCapture').classList.add('visible');
    $('captureRealtime').classList.add('visible');
    send({ type: 'ready' });
  });
}

async function captureMse(storage) {
  const expectedDuration = Number(state.job.expectedDuration) || 0;
  const token = crypto.randomUUID();
  progress(t('capture.phase.preparing'), 2, t('capture.prepare.reload'));
  const waiter = waitForCapturePort(token);
  try { await armCapture(token); }
  catch (error) {
    waiter.cancel();
    throw error;
  }
  progress(t('capture.phase.preparing'), 4, t('capture.prepare.waiting'));
  try {
    let port = await waiter.promise;
    updateWorkLog(t('capture.phase.recording'), t('capture.guide.fast'), 'capture-guide');
    for (let attempt = 0; ; attempt++) {
      const recorder = createCaptureRecorder(storage, expectedDuration);
      try {
        const result = await recordUntilDone(port, recorder);
        endCaptureConnection();
        const input = await recorder.assemble(result.evaluation);
        return { input, gaps: result.gaps };
      } catch (error) {
        await recorder.abort();
        endCaptureConnection();
        if (!error?.reconnectable || attempt >= CAPTURE_MAX_RECONNECTS) throw error;
        // The site reloaded itself (TikTok does this on first visits); the page stays armed, so start over.
        updateWorkLog(t('capture.phase.recording'), t('capture.reconnect', { attempt: attempt + 1, max: CAPTURE_MAX_RECONNECTS }), 'capture-reconnect');
        port = await waitForCapturePort(token, CAPTURE_RECONNECT_TIMEOUT_MS).promise;
      }
    }
  } finally {
    await disarmCapture();
  }
}

/** Runs a capture job; `allocateStorage` creates the OPFS directory that the runner removes afterwards. */
async function runCaptureJob(allocateStorage) {
  progress(t('capture.phase.storage'), 1, t('capture.storage'));
  const temporaryStorage = await allocateStorage();
  const captured = await captureMse(temporaryStorage);
  await mergeAndSave(captured.input, temporaryStorage, { audioOnly: captured.input.every(item => item.kind === 'audio') });
  if (captured.gaps.length) {
    updateWorkLog(t('capture.phase.done'), t('capture.done.gaps', { gaps: MseCapture.describeGaps(captured.gaps) }), 'capture-gaps');
    $('detail').textContent += t('capture.done.gapsSuffix', { gaps: MseCapture.describeGaps(captured.gaps) });
  }
}

export { runCaptureJob };
