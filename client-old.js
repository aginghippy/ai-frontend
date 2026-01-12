const WS_URL = "ws://localhost:8000/ws"; // adjust later, same port as the one use by fastapi server - see backend code
const logEl = document.getElementById("log");

let ws;
let audioContext;
let processor;
let micStream;

// ⭐ NEW: assistant audio playback state
let currentAssistantAudio = null;
let expectingAudio = false;
let assistantAudioMime = "audio/wav";

function log(msg) {
  logEl.textContent += msg + "\n";
}

/* -----------------------------
   WebSocket
------------------------------ */

/* -----------------------------
   WebSocket
------------------------------ */

function connectWS() {
  ws = new WebSocket(WS_URL);

  ws.onopen = () => log("WebSocket connected");
  ws.onclose = () => log("WebSocket closed");
  ws.onerror = e => log("WebSocket error");

  // ✏️ CHANGED: support assistant audio responses
  ws.onmessage = async (e) => {

    // -----------------------------
    // JSON messages
    // -----------------------------
    if (typeof e.data === "string") {
      const msg = JSON.parse(e.data);

      // ✏️ CHANGED: explicit assistant text type
      if (msg.type === "assistant_text") {
        log("Assistant: " + msg.content);
        return;
      }

      // ⭐ NEW: assistant audio start
      if (msg.type === "assistant_audio_start") {
        expectingAudio = true;
        assistantAudioMime = msg.format === "wav" ? "audio/wav" : "audio/wav";
        return;
      }

      // ⭐ NEW: assistant audio end
      if (msg.type === "assistant_audio_end") {
        expectingAudio = false;
        return;
      }

      return;
    }

    // -----------------------------
    // Binary audio (WAV)
    // -----------------------------
    if (e.data instanceof Blob || e.data instanceof ArrayBuffer) {
      if (!expectingAudio) return;

      const blob = e.data instanceof Blob
        ? e.data
        : new Blob([e.data], { type: assistantAudioMime });

      playAssistantAudio(blob);
    }
  };
}

connectWS();

/* -----------------------------
   Text input
------------------------------ */

document.getElementById("sendTextBtn").onclick = () => {
  const text = document.getElementById("textInput").value.trim();
  if (!text) return;

  ws.send(JSON.stringify({
    type: "text",
    text
  }));

  log("You: " + text);
  document.getElementById("textInput").value = "";
};

/* -----------------------------
   Microphone streaming
------------------------------ */

document.getElementById("startMicBtn").onclick = async () => {
  //audioContext = new AudioContext({ sampleRate: 16000 }); dont force sample rate of 16000 - detect it and send it to backend
  audioContext = new AudioContext();
  micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const source = audioContext.createMediaStreamSource(micStream);

  processor = audioContext.createScriptProcessor(4096, 1, 1);
  source.connect(processor);
  processor.connect(audioContext.destination);
  const sampleRate = audioContext.sampleRate;
  console.log(sampleRate);

  ws.send(JSON.stringify({
    type: "audio_start",
    sample_rate: sampleRate,
    encoding: "linear16"
  }));

  processor.onaudioprocess = e => {
    const input = e.inputBuffer.getChannelData(0);
    const pcm16 = float32ToPCM16(input);
    ws.send(pcm16);
  };

  document.getElementById("startMicBtn").disabled = true;
  document.getElementById("stopMicBtn").disabled = false;

  log("Mic started");
};

/* -----------------------------
   Assistant audio playback
------------------------------ */

// ⭐ NEW
function playAssistantAudio(blob) {
  if (currentAssistantAudio) {
    currentAssistantAudio.pause();
    currentAssistantAudio = null;
  }

  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  currentAssistantAudio = audio;

  audio.play();

  audio.onended = () => {
    URL.revokeObjectURL(url);
    if (currentAssistantAudio === audio) {
      currentAssistantAudio = null;
    }
  };
}

/* -----------------------------
   Helpers
------------------------------ */

function float32ToPCM16(float32) {
  const buffer = new ArrayBuffer(float32.length * 2);
  const view = new DataView(buffer);
  let offset = 0;

  for (let i = 0; i < float32.length; i++, offset += 2) {
    let s = Math.max(-1, Math.min(1, float32[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }

  return buffer;
}
