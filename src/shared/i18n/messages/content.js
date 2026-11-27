/* Content script and capture-relay messages. Keys start with "content." and both languages must define the same keys and {placeholders}. */
export default {
  ko: {
    'content.picker.tip': '비디오 영역을 클릭한 뒤 확장 팝업을 다시 여세요 · Esc 취소',
    'content.chzzk.detailFailed': 'CHZZK 클립 정보를 읽지 못했습니다 (HTTP {status}).',
    'content.chzzk.noVideoId': 'CHZZK 클립의 비디오 ID를 찾지 못했습니다.',
    'content.chzzk.cardFailed': 'CHZZK 재생 정보를 읽지 못했습니다 (HTTP {status}).',
    'content.chzzk.noHls': 'CHZZK 메인 클립의 HLS 주소를 찾지 못했습니다.',
    // Error codes sent by the MAIN-world hook and the relay; the side panel translates them.
    'content.errors.hookQueueOverflow': '녹화 데이터를 확장 프로그램에 전달하지 못해 대기 데이터가 너무 커졌습니다.',
    'content.errors.relayQueueOverflow': '녹화 데이터가 사이드 패널로 전달되는 속도보다 빠르게 쌓였습니다. 배속을 낮춰 다시 시도하세요.',
  },
  en: {
    'content.picker.tip': 'Click the video area, then open the extension popup again · Esc to cancel',
    'content.chzzk.detailFailed': 'Could not read the CHZZK clip information (HTTP {status}).',
    'content.chzzk.noVideoId': 'Could not find the CHZZK clip video ID.',
    'content.chzzk.cardFailed': 'Could not read the CHZZK playback information (HTTP {status}).',
    'content.chzzk.noHls': 'Could not find the HLS URL of the main CHZZK clip.',
    'content.errors.hookQueueOverflow': 'Captured data could not reach the extension, and the pending data grew too large.',
    'content.errors.relayQueueOverflow': 'Captured data piled up faster than it could reach the side panel. Lower the playback speed and try again.',
  },
};
