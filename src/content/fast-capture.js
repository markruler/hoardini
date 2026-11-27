/* Fast-capture decisions: when to seek, nudge playback, or fall back to realtime recording. */
const FAST_NUDGE_AFTER_MS = 3000;
const FAST_NUDGE_PLAY_MS = 1500;
const FAST_FALLBACK_AFTER_MS = 20000;

/** Chooses the next fast-capture action from the observed main-video buffer state. */
function decideFastStep(state, observation) {
  const { now, currentTime, duration, bufferedEnd, adShowing } = observation;
  if (adShowing) {
    state.lastGrowthAt = now;
    return { action: "ad" };
  }
  if (bufferedEnd > state.lastEnd + 0.05) {
    state.lastEnd = bufferedEnd;
    state.lastGrowthAt = now;
  }
  if (duration > 0 && bufferedEnd >= duration - 0.5) return { action: "done" };
  if (state.nudgeUntil) {
    if (now < state.nudgeUntil) return { action: "wait" };
    state.nudgeUntil = 0;
    return { action: "end-nudge" };
  }
  const stalledFor = now - state.lastGrowthAt;
  if (stalledFor >= FAST_FALLBACK_AFTER_MS) return { action: "fallback" };
  if (stalledFor >= FAST_NUDGE_AFTER_MS && now - state.lastNudgeAt >= FAST_NUDGE_AFTER_MS) {
    state.lastNudgeAt = now;
    state.nudgeUntil = now + FAST_NUDGE_PLAY_MS;
    return { action: "nudge" };
  }
  if (bufferedEnd > currentTime + 1) return { action: "seek", time: bufferedEnd - 0.5 };
  return { action: "wait" };
}

export { decideFastStep };
