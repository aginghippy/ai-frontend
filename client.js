const WS_URL = "ws://localhost:8000/ws"; // adjust later, same port as the one use by fastapi server - see backend code
const logEl = document.getElementById("log");

let ws;
let audioContext;
let processor;
let micStream;

function log(msg) {
  logEl.textContent += msg + "\n";
}

/* -----------------------------
   WebSocket
------------------------------ */

function connectWS() {
  ws = new WebSocket(WS_URL);

  ws.onopen = () => log("WebSocket connected");
  ws.onclose = () => log("WebSocket closed");
  ws.onerror = e => log("WebSocket error");

  ws.onmessage = e => {
    const msg = JSON.parse(e.data);
    if (msg.type === "text") {
      log("Assistant: " + msg.text);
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

document.getElementById("stopMicBtn").onclick = () => {
  processor.disconnect();
  micStream.getTracks().forEach(t => t.stop());
  audioContext.close();

  ws.send(JSON.stringify({ type: "audio_stop" }));

  document.getElementById("startMicBtn").disabled = false;
  document.getElementById("stopMicBtn").disabled = true;

  log("Mic stopped");
};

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
