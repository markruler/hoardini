import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const contentScript = readFileSync(new URL("../generated/content.js", import.meta.url), "utf8");

function runContent(sendMessage, fetchResource = () => Promise.reject(new Error('unused')), pageUrl = "https://example.com/") {
  const media = {
    currentSrc: "https://example.com/video.mp4",
    closest: () => null,
    getAttribute: () => ""
  };
  const listeners = [];
  let onConnect;
  let onRuntimeMessage;
  let observer;
  const document = {
    title: "Test page",
    documentElement: {},
    querySelectorAll: selector => selector === "video" ? [] : [media],
    addEventListener: (...args) => listeners.push(args)
  };
  class MutationObserver {
    constructor(callback) { observer = this; this.callback = callback; this.disconnected = false; }
    observe() { this.observing = true; }
    disconnect() { this.disconnected = true; }
  }
  runInNewContext(contentScript, {
    document,
    location: { href: pageUrl },
    chrome: { runtime: {
      sendMessage,
      onConnect: { addListener: listener => { onConnect = listener; } },
      onMessage: { addListener: listener => { onRuntimeMessage = listener; } }
    } },
    fetch: fetchResource,
    btoa,
    MutationObserver,
    AbortController,
    URL,
    URLSearchParams,
    clearTimeout,
    setTimeout
  });
  return { observer, listeners, connect: port => onConnect(port), runtimeMessage: (...args) => onRuntimeMessage(...args) };
}

test("content script stops after a synchronous extension context error", () => {
  let calls = 0;
  const { observer, listeners } = runContent(() => {
    calls++;
    throw new Error("Extension context invalidated.");
  });
  assert.equal(calls, 1);
  assert.equal(observer.observing, undefined);
  assert.equal(listeners.length, 0);
});

test("content script disconnects after an asynchronous extension context error", async () => {
  let calls = 0;
  const { observer, listeners } = runContent(() => {
    calls++;
    return Promise.reject(new Error("Extension context invalidated."));
  });
  await Promise.resolve();
  assert.equal(observer.disconnected, true);
  assert.ok(listeners.every(([, , options]) => options.signal.aborted));
  observer.callback();
  assert.equal(calls, 1);
});

test("content script streams a page-origin cache response over its port", async () => {
  let requestOptions;
  const data = new Uint8Array([0, 1, 254, 255]);
  const { connect } = runContent(() => Promise.resolve(), async (_url, options) => {
    requestOptions = options;
    return {
      ok: true,
      body: new ReadableStream({ start(controller) { controller.enqueue(data); controller.close(); } })
    };
  });
  let onMessage;
  const messages = [];
  let complete;
  const done = new Promise(resolve => { complete = resolve; });
  const port = {
    name: 'MEDIA_PAGE_FETCH',
    onMessage: { addListener: listener => { onMessage = listener; } },
    onDisconnect: { addListener: () => {} },
    postMessage: message => {
      messages.push(message);
      if (message.type === 'CHUNK') queueMicrotask(() => onMessage({ type: 'ACK', id: message.id }));
      if (message.type === 'DONE') complete();
    }
  };
  connect(port);
  onMessage({ type: 'FETCH', id: 3, url: 'https://example.com/seg.ts' });
  await done;
  assert.equal(requestOptions.cache, 'force-cache');
  assert.equal(requestOptions.credentials, 'include');
  assert.deepEqual(Buffer.from(messages.find(message => message.type === 'CHUNK').data, 'base64'), Buffer.from(data));
});

test("content script rescans media on request", async () => {
  const messages = [];
  const { runtimeMessage } = runContent(message => {
    messages.push(message);
    return Promise.resolve({ ok: true });
  });
  assert.equal(messages.filter(message => message.type === "PAGE_MEDIA").length, 1);
  const response = await new Promise(resolve => {
    const asynchronous = runtimeMessage({ type: "RESCAN_MEDIA" }, {}, resolve);
    assert.equal(asynchronous, true);
  });
  assert.equal(response.ok, true);
  assert.equal(messages.filter(message => message.type === "PAGE_MEDIA").length, 2);
});

test("content script discovers only the main CHZZK clip playlists", async () => {
  const messages = [];
  const requests = [];
  const mainBase = 'https://b02-kr-smp-vod.pstatic.net/glive-clip/c/read/v2/VOD_ALPHA/main-clip/hls/';
  const fetchResource = async (url, options) => {
    requests.push({ url: String(url), options });
    if (String(url).includes('/service/v1/clips/')) return {
      ok: true,
      json: async () => ({ content: { videoId: 'video-1', clipTitle: 'Main clip', duration: 52, recId: '{"seedClipUID":"clip-1"}' } })
    };
    return {
      ok: true,
      json: async () => ({ body: { card: { content: { vod: { playback: {
        MPD: [{ Period: [{ AdaptationSet: [{ '@nvod:m3u': `${mainBase}master.m3u8?hdnts=token` },
          { Representation: [{ '@nvod:m3u': `${mainBase}media.m3u8?hdnts=token` }] }] }] }]
      } } } } } })
    };
  };
  runContent(message => { messages.push(message); return Promise.resolve({ ok: true }); }, fetchResource,
    'https://chzzk.naver.com/clips/clip-1');
  for (let index = 0; index < 10 && !messages.some(message => message.items?.some(item => item.primaryMedia)); index++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  const discovery = messages.find(message => message.items?.some(item => item.primaryMedia));
  assert.equal(discovery.items.length, 2);
  assert.ok(discovery.items.every(item => item.primaryMedia && item.title === 'Main clip' && item.duration === 52));
  assert.ok(requests[1].url.includes('seedMediaId=video-1'));
  assert.ok(requests.every(request => request.options.credentials === 'include' && request.options.cache === 'no-cache'));
});

function runContentWithHook(sendMessage, connect) {
  const windowListeners = [];
  let hookPort = null;
  const win = {
    postMessage: (data, _origin, ports) => { if (data?.mediaCatcher === 'mse-port') hookPort = ports[0]; },
    addEventListener: (...args) => windowListeners.push(args)
  };
  const document = {
    title: 'Hooked page',
    documentElement: {},
    querySelectorAll: () => [],
    addEventListener: () => {}
  };
  class MutationObserver { observe() {} disconnect() {} }
  runInNewContext(contentScript, {
    document,
    window: win,
    location: { href: 'https://video.example/watch' },
    chrome: { runtime: {
      sendMessage,
      connect,
      onConnect: { addListener: () => {} },
      onMessage: { addListener: () => {} }
    } },
    fetch: () => Promise.reject(new Error('unused')),
    btoa,
    MessageChannel,
    MutationObserver,
    AbortController,
    URL,
    URLSearchParams,
    clearTimeout,
    setTimeout
  });
  return { hookPort: () => hookPort };
}

function nextMessage(port) {
  return new Promise(resolve => { port.onmessage = event => resolve(event.data); });
}

test('content script reports MSE sessions and relays armed capture data with acknowledgements', async () => {
  const runtimeMessages = [];
  const posted = [];
  let panelListener;
  let disconnected = false;
  const panelPort = {
    onMessage: { addListener: listener => { panelListener = listener; } },
    onDisconnect: { addListener: () => {} },
    postMessage: message => posted.push(message),
    disconnect: () => { disconnected = true; }
  };
  const { hookPort } = runContentWithHook(message => { runtimeMessages.push(message); return Promise.resolve(); }, () => panelPort);
  const hook = hookPort();
  assert.ok(hook, 'content script must hand a MessagePort to the MAIN-world hook');
  try {
    hook.postMessage({ type: 'session', sessionId: 4, duration: 90, mimeTypes: ['video/webm; codecs="vp9"'], blobUrl: '' });
    hook.postMessage({ type: 'armed', token: 'token-1', expectedDuration: 90 });
    const bytes = new Uint8Array(300 * 1024).map((_, index) => index % 251);
    hook.postMessage({ type: 'buffer', bufferId: 1, sessionId: 4, mimeType: 'video/webm' });
    hook.postMessage({ type: 'data', bufferId: 1, offset: 0, bytes: bytes.buffer }, [bytes.buffer]);
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(runtimeMessages.find(message => message.type === 'MSE_MEDIA').item.captureId, '4');
    assert.deepEqual(JSON.parse(JSON.stringify(posted)), [{ type: 'hello', token: 'token-1', expectedDuration: 90 }]);
    panelListener({ type: 'ready' });
    const received = [];
    for (let index = 0; index < 4; index++) {
      received.push(posted[posted.length - 1]);
      panelListener({ type: 'ack' });
    }
    assert.deepEqual(JSON.parse(JSON.stringify(received.map(message => message.type))), ['session', 'buffer', 'data', 'data']);
    const relayed = Buffer.concat(received.filter(message => message.type === 'data').map(message => Buffer.from(message.data, 'base64')));
    assert.equal(relayed.length, 300 * 1024);
    assert.equal(relayed[1000], 1000 % 251);
    const stopped = nextMessage(hook);
    panelListener({ type: 'stop' });
    assert.deepEqual(await stopped, { type: 'stop' });
    assert.equal(disconnected, true);
  } finally {
    hook.close();
  }
});

test('content script forwards fast-capture controls from the side panel to the hook', async () => {
  let panelListener;
  const panelPort = {
    onMessage: { addListener: listener => { panelListener = listener; } },
    onDisconnect: { addListener: () => {} },
    postMessage: () => {},
    disconnect: () => {}
  };
  const { hookPort } = runContentWithHook(() => Promise.resolve(), () => panelPort);
  const hook = hookPort();
  try {
    hook.postMessage({ type: 'armed', token: 'token-2', expectedDuration: 30 });
    await new Promise(resolve => setTimeout(resolve, 10));
    const controls = [];
    hook.onmessage = event => controls.push(event.data);
    panelListener({ type: 'resume', from: '12.5' });
    panelListener({ type: 'mode', mode: 'realtime' });
    panelListener({ type: 'mode', mode: 'unexpected' });
    await new Promise(resolve => setTimeout(resolve, 10));
    assert.deepEqual(JSON.parse(JSON.stringify(controls)), [
      { type: 'resume', from: 12.5 },
      { type: 'mode', mode: 'realtime' },
      { type: 'mode', mode: 'fast' }
    ]);
  } finally {
    hook.close();
  }
});

test("content script reports linked audio and video files", () => {
  const messages = [];
  const anchors = [
    { getAttribute: () => "/music/song.mp3?token=1" },
    { getAttribute: () => "/docs/readme.html" },
    { getAttribute: () => "https://cdn.example/clip.webm" }
  ];
  const document = {
    title: "Links page",
    documentElement: {},
    querySelectorAll: selector => selector === "a[href]" ? anchors : [],
    addEventListener: () => {}
  };
  class MutationObserver { observe() {} disconnect() {} }
  runInNewContext(contentScript, {
    document,
    location: { href: "https://example.com/page" },
    chrome: { runtime: { sendMessage: message => { messages.push(message); return Promise.resolve(); }, onConnect: { addListener: () => {} }, onMessage: { addListener: () => {} } } },
    fetch: () => Promise.reject(new Error("unused")),
    btoa, MutationObserver, AbortController, URL, URLSearchParams, clearTimeout, setTimeout
  });
  const urls = messages.filter(message => message.type === "PAGE_MEDIA").flatMap(message => message.items.map(item => item.url));
  assert.deepEqual(JSON.parse(JSON.stringify(urls)), ["https://example.com/music/song.mp3?token=1", "https://cdn.example/clip.webm"]);
});
