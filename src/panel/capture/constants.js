/* Playback-capture timing and tolerance constants shared by the port, recorder, and session. */
const CAPTURE_PORT_NAME = 'MEDIA_MSE_CAPTURE';
const CAPTURE_ARM_KEY = 'media-catcher:capture-arm';
const CAPTURE_CONNECT_TIMEOUT_MS = 45000;
const CAPTURE_DURATION_TOLERANCE = 2;
const CAPTURE_MAX_RESUMES = 3;
const CAPTURE_MAX_RECONNECTS = 3;
const CAPTURE_RECONNECT_TIMEOUT_MS = 20000;
// Mid-stream, the tail may only be 0.1 s short; after the page ends the stream, allow 1 s for duration metadata drift.
const CAPTURE_END_TOLERANCE = 0.1;
const CAPTURE_END_TOLERANCE_ENDED = 1;

export {
  CAPTURE_PORT_NAME, CAPTURE_ARM_KEY, CAPTURE_CONNECT_TIMEOUT_MS, CAPTURE_DURATION_TOLERANCE, CAPTURE_MAX_RESUMES,
  CAPTURE_MAX_RECONNECTS, CAPTURE_RECONNECT_TIMEOUT_MS, CAPTURE_END_TOLERANCE, CAPTURE_END_TOLERANCE_ENDED,
};
