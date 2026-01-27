// ================================
// CONFIG
// ================================
const WS_URL = "ws://localhost:8000/ws"; // 🔁 PATCH if needed

// ================================
// STATE MACHINE
// ================================
/*
idle       → not listening, not speaking
listening  → mic ON, sending audio
playing    → mic OFF, playing assistant audio
*/
let voiceState = "idle";
let audioCtx = null;

// ================================
// WEBSOCKET
// ================================
const ws = new WebSocket(WS_URL);
ws.binaryType = "arraybuffer";

ws.onopen = () => {
  console.log("[WS] connected");
};

ws.onclose = () => {
  console.log("[WS] disconnected");
};

// ================================
// AUDIO CONTEXT + MIC
// ================================
let audioContext;
let micStream;
let processorNode;
let sourceNode;
let sampleRate;

// 🔑 PATCH: init once on user gesture
async function initAudio() {
  audioContext = new AudioContext();

  micStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  sourceNode = audioContext.createMediaStreamSource(micStream);

  processorNode = audioContext.createScriptProcessor(4096, 1, 1);
  sourceNode.connect(processorNode);
  processorNode.connect(audioContext.destination);
  sampleRate = audioContext.sampleRate;
  console.log(sampleRate);
  processorNode.onaudioprocess = onAudioProcess;

  console.log("[AUDIO] initialized");
}



// ================================
// TURN CONTROL
// ================================

// 🔑 PATCH: call this when user presses mic / auto-listen
function startListening() {
  console.log("[TURN] open listening window");

  ws.send(JSON.stringify({
    type: "audio_start",
    sample_rate: audioContext.sampleRate,
  }));

  voiceState = "listening";
  unmuteMic();
}


// ================================
// MIC CONTROL
// ================================
function muteMic() {
  if (!micStream) return;
  micStream.getAudioTracks().forEach(t => (t.enabled = false));
}

function unmuteMic() {
  if (!micStream) return;
  micStream.getAudioTracks().forEach(t => (t.enabled = true));
}

// ================================
// AUDIO CAPTURE
// ================================

let pcmBuffer = [];

function onAudioProcess(e) {
  // if audio is being played - don't any resposne
  if (voiceState !== "listening") return;

  const input = e.inputBuffer.getChannelData(0);
  pcmBuffer.push(new Float32Array(input));

  if (pcmBuffer.length >= 5) { // ~100ms - send 100ms chunks - else backend gets a lot of epty frames
    const pcm16 = mergeAndConvert(pcmBuffer);
    ws.send(pcm16);
    pcmBuffer = [];
  }
}


/* -----------------------------
   Helpers
------------------------------ */
/** changes for stream **
 * Helper to merge Float32 chunks and convert to Int16 PCM.
 */
function mergeAndConvert(chunks) {
  let length = 0;
  chunks.forEach(c => length += c.length);

  const merged = new Float32Array(length);
  let offset = 0;
  chunks.forEach(c => {
    merged.set(c, offset);
    offset += c.length;
  });

  return floatTo16BitPCM(merged);
}
// 🔑 REQUIRED: Float32 → Int16
function floatTo16BitPCM(float32Array) {
  const buffer = new ArrayBuffer(float32Array.length * 2);
  const view = new DataView(buffer);

  let offset = 0;
  for (let i = 0; i < float32Array.length; i++, offset += 2) {
    let s = Math.max(-1, Math.min(1, float32Array[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return buffer;
}

/** changes for stream **
 * Resample Float32 PCM from srcRate → dstRate
 * Good enough for speech, fast, stable.
 * browser playback is at 44100 - backend tts stream is at 48000
 */
function resampleFloat32(input, srcRate, dstRate) {
  if (srcRate === dstRate) return input;

  const ratio = srcRate / dstRate;
  const outputLength = Math.floor(input.length / ratio);
  const output = new Float32Array(outputLength);

  for (let i = 0; i < outputLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;

    const s1 = input[idx] || 0;
    const s2 = input[idx + 1] || s1;

    output[i] = s1 + (s2 - s1) * frac;
  }

  return output;
}

// ================================
// ASSISTANT AUDIO PLAYBACK
// ================================
let playbackQueue = [];
let isPlayingAudio = false;
let playbackNode = null; // /** changes for stream ** declare playback node */
let currentChunk = null;   // /** changes for stream ** keep current chunk across callbacks */
let chunkOffset = 0;       // /** changes for stream ** read pointer into currentChunk */
let audioProcessCount = 0; // /** changes for stream ** debug counter */
let audioStreamEnded = false; // /** changes for stream ** backend finished sending */
/*
 * Create a dedicated AudioContext for assistant playback.
 * Must match backend TTS sample rate (48000).
 */
function getPlaybackContext(sampleRate) {
  if (!audioCtx) {
    audioCtx = new AudioContext({ sampleRate });
  }
  return audioCtx;
}

// ================================
// ASSISTANT AUDIO PLAYBACK (STREAMING PCM)
// ================================
/** changes for stream **
 * Replace WAV playback queue with PCM ring buffer playback.
 */


/** changes for stream **
 * Initialize streaming playback when assistant_audio_start arrives.
 */
async function handleAssistantAudioStart(sampleRate) {
  console.log("[ASSISTANT] audio start (streaming)");

  /** 
   * Hard stop any previous playback (turn boundary)
   */
  if (playbackNode) {
    playbackNode.disconnect();
    playbackNode = null;
  }

  voiceState = "playing";
  muteMic();
  playbackQueue = [];

  const ctx = getPlaybackContext(sampleRate);
  if (ctx.state === "suspended") await ctx.resume();

  console.log("[ASSISTANT] ctx =", ctx.state, ctx.sampleRate);

  playbackNode = ctx.createScriptProcessor(4096, 1, 1);
  let audioProcessCount = 0;
  audioStreamEnded = false; // /** changes for stream ** reset per turn */
  playbackNode.onaudioprocess = (e) => {
    audioProcessCount++;
    const out = e.outputBuffer.getChannelData(0);
    let i = 0;
    while (i < out.length) {
      if (!currentChunk || chunkOffset >= currentChunk.length) {
        if (playbackQueue.length === 0) {
          out.fill(0, i);
          return;
        }
        currentChunk = playbackQueue.shift();
        chunkOffset = 0;
      }

      const remaining = currentChunk.length - chunkOffset;
      const toCopy = Math.min(remaining, out.length - i);

      out.set(
        currentChunk.subarray(chunkOffset, chunkOffset + toCopy),
        i
      );

      chunkOffset += toCopy;
      i += toCopy;
      if (audioProcessCount % 50 === 0) {
      console.log(
        "[ASSISTANT][onaudioprocess]",
        "outLen =", out.length,
        "queueLen =", playbackQueue.length,
        "currentChunkLen =", currentChunk ? currentChunk.length : null,
        "chunkOffset =", chunkOffset
      );
    }
    }
  };

  playbackNode.connect(ctx.destination);
}

/** changes for stream **
 * Handle raw PCM16 chunks instead of WAV blobs.
 */
function handleAssistantAudioChunk(arrayBuffer) {
  console.log(
    "[ASSISTANT] audio chunk received, bytes =",
    arrayBuffer.byteLength
  );
  const pcm16 = new Int16Array(arrayBuffer);
  const float32 = new Float32Array(pcm16.length);

  for (let i = 0; i < pcm16.length; i++) {
    float32[i] = pcm16[i] / 32768;
  }
  const ctx = audioCtx; // playback AudioContext
  /** changes for stream **
   * Resample Deepgram 48k → browser playback rate (usually 44.1k)
   */
  const resampled = resampleFloat32(
    float32,
    48000,         // Deepgram TTS sample rate
    ctx.sampleRate // actual browser playback rate
  );

  playbackQueue.push(resampled);
}

/** changes for stream **
 * Cleanly stop playback and resume listening.
 */
function handleAssistantAudioEnd() {
  console.log("[ASSISTANT] audio end");
 
  audioStreamEnded = true; // /** changes for stream **/
  /*if (playbackNode) {
    playbackNode.disconnect();
    playbackNode = null;
  }

  voiceState = "idle";
  startListening();
  */
}

// ================================
// TEXT DISPLAY (ALWAYS SUPPORTED)
// ================================
function renderAssistantText(text) {
  console.log("[ASSISTANT TEXT]", text);

  const log = document.getElementById("assistantText");
  if (!log) return;

  const p = document.createElement("p");
  p.textContent = text;
  log.appendChild(p);
}


// ================================
// WEBSOCKET MESSAGE HANDLER
// ================================
ws.onmessage = (event) => {
  if (typeof event.data === "string") {
    const msg = JSON.parse(event.data);

    switch (msg.type) {
      case "assistant_audio_start":
        handleAssistantAudioStart(msg.sample_rate); // /** changes for stream ** pass TTS sample rate */
        console.log(msg.sample_rate, "audtion start sample rate from backend")
        break;

      case "assistant_audio_end":
        handleAssistantAudioEnd();
        break;

      case "assistant_text":
        renderAssistantText(msg.content);
        break;
    }
  } else {
    // 🔑 binary audio
    handleAssistantAudioChunk(event.data);
  }
};

// ================================
// UI WIRING (EXAMPLE)
// ================================

// 🔑 PATCH: call initAudio() on user gesture (required by browser)
document.getElementById("startMicBtn").onclick = async () => {
  await initAudio();
  startListening();
};



