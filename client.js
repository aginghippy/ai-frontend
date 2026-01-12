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

// 🔑 PATCH: optional manual stop
/*function stopListening() {
  if (voiceState !== "listening") return;

  console.log("[TURN] stop listening");
  voiceState = "idle";
  muteMic();
}*/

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
function onAudioProcess(event) {
  // if audio is being played - don't any resposne
  if (voiceState !== "listening") return;

  const input = event.inputBuffer.getChannelData(0);
  const pcm16 = floatTo16BitPCM(input);

  ws.send(pcm16);
}

/* -----------------------------
   Helpers
------------------------------ */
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

// ================================
// ASSISTANT AUDIO PLAYBACK
// ================================
let playbackQueue = [];
let isPlayingAudio = false;

// 🔑 PATCH: backend sends assistant_audio_start first
function handleAssistantAudioStart() {
  console.log("[ASSISTANT] audio start");

  voiceState = "playing";
  muteMic();
  playbackQueue = [];
  isPlayingAudio = false;
}

// 🔑 PATCH: backend sends raw wav bytes
function handleAssistantAudioChunk(arrayBuffer) {
  playbackQueue.push(arrayBuffer);

  if (!isPlayingAudio) {
    playNextChunk();
  }
}

async function playNextChunk() {
  if (playbackQueue.length === 0) {
    isPlayingAudio = false;
    return;
  }

  isPlayingAudio = true;
  const chunk = playbackQueue.shift();

  const audioBuffer = await audioContext.decodeAudioData(chunk.slice(0));
  const src = audioContext.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(audioContext.destination);

  src.onended = () => {
    playNextChunk();
  };

  src.start();
}

// 🔑 PATCH: backend sends assistant_audio_end
function handleAssistantAudioEnd() {
  console.log("[ASSISTANT] audio end");

  voiceState = "idle";
  startListening();

  // 🔁 OPTIONAL: auto-listen
  // setTimeout(startListening, 150);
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
        handleAssistantAudioStart();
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

//document.getElementById("stopBtn").onclick = stopListening;

