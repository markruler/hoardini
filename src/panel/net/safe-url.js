/* Accepts only HTTP(S) URLs before any request or header rule uses them. */
function safeUrl(value, base) {
  const url = new URL(value, base);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('HTTP(S) 주소만 처리할 수 있습니다.');
  return url.href;
}

export { safeUrl };
