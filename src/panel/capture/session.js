/* Capture jobs: record until complete, recover from page reloads, and save with any missing ranges listed. */
import * as MseCapture from '../../shared/mse-capture.js';
import { mergeAndSave } from '../jobs/merge.js';
import { $, state } from '../state.js';
import { progress } from '../ui/progress.js';
import { updateWorkLog } from '../ui/work-log.js';
import { CAPTURE_MAX_RECONNECTS, CAPTURE_MAX_RESUMES, CAPTURE_RECONNECT_TIMEOUT_MS } from './constants.js';
import { endCaptureConnection, waitForCapturePort, armCapture, disarmCapture } from './port.js';
import { createCaptureRecorder } from './recorder.js';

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
      new Error('녹화 중 페이지와의 연결이 끊어졌습니다. 녹화가 끝날 때까지 탭을 닫거나 다른 페이지로 이동하지 마세요.'),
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
        updateWorkLog('재생 녹화', '빠른 녹화가 멈춰 일반 재생 녹화로 전환했습니다. 영상이 끝까지 재생되어야 저장됩니다.', 'capture-mode');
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
          if (reason === 'manual') finish(new Error('녹화된 데이터가 없습니다. 페이지에서 영상이나 오디오를 재생했는지 확인하세요.'));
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
          notice = `빠진 구간을 다시 받는 중입니다 (${resumeAttempts}/${CAPTURE_MAX_RESUMES}): ${MseCapture.describeGaps(gaps)}`;
          recorder.report(evaluation, latestState, notice);
          return;
        }
        notice = `재생이 끝났지만 녹화되지 않은 구간이 있습니다: ${MseCapture.describeGaps(gaps)} · 해당 위치를 다시 재생하거나 '지금까지 저장'을 누르세요.`;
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
        updateWorkLog('재생 녹화', '일반 재생 녹화로 전환했습니다. 영상이 끝까지 재생되어야 저장됩니다.', 'capture-mode');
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
  progress('녹화 준비', 2, '페이지를 새로고침해 영상을 처음부터 녹화할 준비를 합니다.');
  const waiter = waitForCapturePort(token);
  try { await armCapture(token); }
  catch (error) {
    waiter.cancel();
    throw error;
  }
  progress('녹화 준비', 4, '새로고침한 페이지에서 플레이어가 시작되기를 기다리고 있습니다.');
  try {
    let port = await waiter.promise;
    updateWorkLog('재생 녹화', '빠른 녹화: 영상을 재생하지 않고 다음 구간을 미리 받아 옵니다. 탭을 닫지 마세요.', 'capture-guide');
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
        updateWorkLog('재생 녹화', `페이지가 다시 로드되어 녹화를 처음부터 다시 시작합니다 (${attempt + 1}/${CAPTURE_MAX_RECONNECTS}).`, 'capture-reconnect');
        port = await waitForCapturePort(token, CAPTURE_RECONNECT_TIMEOUT_MS).promise;
      }
    }
  } finally {
    await disarmCapture();
  }
}

/** Runs a capture job; `allocateStorage` creates the OPFS directory that the runner removes afterwards. */
async function runCaptureJob(allocateStorage) {
  progress('임시 저장소 준비', 1, '녹화 데이터를 메모리가 아닌 브라우저 임시 디스크에 저장합니다.');
  const temporaryStorage = await allocateStorage();
  const captured = await captureMse(temporaryStorage);
  await mergeAndSave(captured.input, temporaryStorage, { audioOnly: captured.input.every(item => item.kind === 'audio') });
  if (captured.gaps.length) {
    updateWorkLog('완료', `일부 구간이 녹화되지 않은 채 저장했습니다: ${MseCapture.describeGaps(captured.gaps)}`, 'capture-gaps');
    $('detail').textContent += ` · 누락 구간 ${MseCapture.describeGaps(captured.gaps)}`;
  }
}

export { runCaptureJob };
