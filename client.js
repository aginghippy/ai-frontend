/**
 * AudioAvatarClient
 *
 * Frontend controller for:
 * - Media Plane (LiveKit / WebRTC audio)
 * - Control Plane (WebSocket: text, intent, UI, orchestration)
 *
 * NOT a chatbot.
 * Audio is just one output modality.
 *
 * Vanilla JS, single file, module pattern.
 */

var AudioAvatarClient = (function () {
  let audioUnlocked = false;
  let audioContext;
  let assistantAudioEl = null;

  // ============================================================
  // CONFIG
  // ============================================================
  // renderer will have to if then - use wss://ai-avatar-dev.visuel.ly/ws - so need to hardwire renderer - 
  // local ws://localhost:8000/ws
  // if its dev - use wss://ai-avatar-dev.visuel.ly/ws
  // if stg use - wss://ai-avatar-stg.visuel.ly/ws
  // if production use - wss://ai-avatar.visuel.ly/ws
  const Config = {
    WS_URL: "wss://ai-avatar-dev.visuel.ly/ws",
    //WS_URL: "ws://localhost:8000/ws",
    LIVEKIT_URL: "wss://visuelly-u9iiuubx.livekit.cloud" // injected by backend env
  };

  // ============================================================
  // SHARED STATE (lightweight, explicit)
  // ============================================================
  const State = {
    mode: "idle",        // idle | voice | text
    ws: null,
    room: null,
    liveKitToken: null,
    voiceStarted: false // if you send another voiceStarted - same session - will messup backend !important
  };

  // ============================================================
  // Playback TTS - for safari safe
  // ============================================================
  const AudioOutput = (function () {
      let audioEl = null;

      function unlock() {
        if (audioEl) return audioEl;

        audioEl = document.createElement("audio");
        audioEl.autoplay = true;
        audioEl.playsInline = true; // iOS Safari REQUIRED
        audioEl.muted = false;
        audioEl.volume = 1.0;

        audioEl.srcObject = new MediaStream();

        // MUST be called inside user gesture
        //audioEl.play().catch(() => {});
        audioEl.play().catch(e => console.warn("audio play failed", e));
        console.log("[AUDIO] output unlocked");

        return audioEl;
      }

      function attachTrack(track) {
        if (!audioEl) return;
        audioEl.srcObject = new MediaStream([track.mediaStreamTrack]);
        audioEl.play().catch(e => console.warn("audio play failed", e));
      }

      return {
        unlock,
        attachTrack
      };
    })();


  // ============================================================
  // CONTROL PLANE (WebSocket)
  // Purpose:
  // - Text input
  // - Intent metadata
  // - Visual / scene instructions
  // - Turn coordination
  // ============================================================
  const ControlPlane = (function () {

    function init() {
      State.ws = new WebSocket(Config.WS_URL); // listen to backend websocket

      State.ws.onopen = () => {
        console.log("[WS] connected");
      };

      State.ws.onclose = () => {
        console.log("[WS] disconnected");
      };

      State.ws.onmessage = onMessage;
    }

    function send(payload) {
      State.ws.send(JSON.stringify(payload));
    }

    function onMessage(event) {
      const msg = JSON.parse(event.data);
      console.log("[WS] received:", msg);

      switch (msg.type) {

        case "assistant_text":
          UI.renderAssistantText(msg.content);
          break;

        case "agent_state":
          TurnManager.onAgentState(msg.state);
          break;
        // backend sends the browser token to the front end
        // token used to connect to the room - in which tts and stt are present
        case "livekit_token":
          MediaPlane.connect(msg.token);
          break;

        case "assistant_done":
          console.log('completed one turn')
          break;

        // future:
        // case "scene_change":
        // case "visual_asset":
        // case "ui_action":

        default:
          console.warn("[WS] unhandled message", msg);
      }
    }

    return {
      init,
      send
    };

  })();

  // ============================================================
  // MEDIA PLANE (LiveKit)
  // Purpose:
  // - Audio transport ONLY
  // - No intent, no logic, no turns

  // ============================================================
  const MediaPlane = (function () {
    // browser token sent by backend in json message
    async function connect(token) {
      State.liveKitToken = token;

      // Room lifecycle - create a room
      State.room = new LivekitClient.Room({
        adaptiveStream: true,
        dynacast: true
      });

      //join the room using the unique token
      await State.room.connect(Config.LIVEKIT_URL, token);

      // Publish mic ONCE (always-on, WebRTC handles duplex safely)
      const micTrack = await LivekitClient.createLocalAudioTrack();
      console.log('audio track created');
      await State.room.localParticipant.publishTrack(micTrack);

      // Auto-play assistant audio
      /*State.room.on("trackSubscribed", track => {
        if (track.kind === "audio") {
          track.attach(); // browser handles playback
        }
      });*/
      /*State.room.on("trackSubscribed", track => {
        if (track.kind === "audio") {
          AudioOutput.attachTrack(track);
        }
      })*/

      State.room.on("trackSubscribed", (track, publication, participant) => {
        if (track.kind !== "audio") {
          console.log("[AUDIO] ignoring track not audio",track.kind);
          return;
        }

        if (participant.isLocal) {
          console.log("[AUDIO] ignoring local audio track (mic)");
          return;
        }

        console.log("[AUDIO] assistant track subscribed");
        AudioOutput.attachTrack(track);
      });


      console.log("[LiveKit] connected & mic published");
    }

    return {
      connect
    };

  })();

  // ============================================================
  // TURN MANAGER
  // Purpose:
  // - Semantic turns (not audio hardware)
  // - Voice vs text intent signaling
  // ============================================================
  const TurnManager = (function () {

    function startVoiceTurn() {
      State.mode = "voice";

      ControlPlane.send({
        type: "start_voice_turn"
      });

      console.log("[TURN] voice started");
    }

    function sendTextTurn(text) {
      State.mode = "text";

      ControlPlane.send({
        type: "human_text_message",
        content: text
      });

      console.log("[TURN] text sent");
    }

    function onAgentState(state) {
      // Example states: thinking | speaking | idle
      console.log("[AGENT STATE]", state);

      if (state === "idle") {
        State.mode = "idle";
      }
    }

    return {
      startVoiceTurn,
      sendTextTurn,
      onAgentState
    };

  })();

  // ============================================================
  // UI MODULE
  // Purpose:
  // - DOM wiring
  // - Display assistant output
  // ============================================================
  const UI = (function () {

    function init() {
      //document.getElementById("startMicBtn").onclick = () => {
      document.getElementById("startMicBtn").onclick = async () => {
        console.log("[UI] Start Mic clicked");
         // 🔑 NEW: tell backend user wants voice mode
        /*ControlPlane.send({
          type: "start_voice"
        });*/
        /*if (!audioUnlocked) {
          audioContext = new (window.AudioContext || window.webkitAudioContext)();
          if (audioContext.state === "suspended") {
            await audioContext.resume();
            console.log("[AUDIO] resdumed audioContext");
          }
          audioUnlocked = true;
          console.log("[AUDIO] unlocked");
        } else {
          console.log("[AUDIO] already unlocked");
        }*/
        AudioOutput.unlock();
        if (!State.voiceStarted) {
          console.log("[UI] start_voice sent (first time)");
          ControlPlane.send({
            type: "start_voice"
          });
          State.voiceStarted = true;
        } else {
          console.log("[UI] start_voice ignored (already active)");
        }
        TurnManager.startVoiceTurn();
        // dont activate the mic - until the backend responds to the start_voice with the livekit room token - since the output of the mic - will be sent to the livekit room
      };

      document.getElementById("sendTextBtn").onclick = () => {
        const el = document.getElementById("textInput");
        const text = el.value.trim();
        if (!text) return;

        TurnManager.sendTextTurn(text);
        el.value = "";
      };
    }

    function renderAssistantText(text) {
      const log = document.getElementById("assistantText");
      if (!log) return;

      const p = document.createElement("p");
      p.textContent = text;
      log.appendChild(p);
    }

    return {
      init,
      renderAssistantText
    };

  })();

  // ============================================================
  // BOOTSTRAP
  // ============================================================
  function init() {
    ControlPlane.init();
    UI.init();
  }

  // Public API
  return {
    init
  };

})();

// ============================================================
// APP START
// ============================================================
AudioAvatarClient.init();
