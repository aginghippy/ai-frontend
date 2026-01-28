/**
 * AudioAvatarClient
 *
 * Frontend controller for:
 * - Media Plane (LiveKit / WebRTC audio)
 * - Control Plane (WebSocket: text, intent, user_xface, orchestration)
 *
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



  // ============================================================
  // Web socket connection to backend
  // - Text input
  // - Intent metadata
  // - Visual / scene instructions
  // - Turn coordination
  // ============================================================
  const ws = (function () {
    // create connection to backend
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
    // handle messages from backend
    function onMessage(event) {
      const msg = JSON.parse(event.data);
      console.log("[WS] received:", msg);

      switch (msg.type) {
        // response to user query
        case "assistant_text":
          user_xface.renderLMMResponse(msg.content);
          break;

       /* case "agent_state":
          TurnManager.onAgentState(msg.state);
          break;*/

        // backend sends the browser token to the front end
        // token used to connect to the room - in which tts and stt are present
        case "livekit_token":
          livekit_xface.connect(msg.token);
          break;

        // sent after every turn - but really not used in the front end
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
  const livekit_xface = (function () {
    // browser token sent by backend in json message
    async function connect(token) {

      State.liveKitToken = token;

      // Room lifecycle - create a room
      State.room = new LivekitClient.Room({
        adaptiveStream: true,
        dynacast: true,
        autoSubscribe: true
      });

      // life-cycle event handlers - first a track is published, then a track is subscribed
      // track is a real time mediastream produced by a participant - such as the browswer mic or the tts feed from backend
      // stt participant will generate a track - it is a listener
      // participants are tts, stt, and browser

      // track published fires for mic and stt
      //  
      State.room.on("trackPublished", (publication, participant) => {
        // publish means a remote participant is publishing a new track  to the room - but the browser is not receiving  it
        alert("[DEBUG-1] Track published by: " + participant.identity + ", kind: " + publication.kind);
      });
      
      // trackSubcribed means that mediastream on this client track is being received by the browser
      // since stt is the only publisher - it means the browser is recieving stt
      // trackSubsribed is only for remote participants
      State.room.on("trackSubscribed", track => {
        if (track.kind === "audio") {
          alert("[DEBUG-2] assistant track attached");
          console.log("[AUDIO] assistant track attached");
          track.attach(assistantAudioEl);
          // Explicitly trigger play (important for both Chrome and Safari)
          assistantAudioEl.play().catch(e => {
            console.error("[AUDIO] play failed:", e);
            alert("[AUDIO] play failed: " + e.message);
          });
          //track.attach(); // browser handles playback
        } else {
          alert("[DEBUG] NOT audio track, kind: " + track.kind);
        }
      });
      //join the room using the unique token
      // IMPORTANT - the connect should be initiated AFTER the life cycle event handlers have been registered 
      // we had the connect above the life cycle registrations - and on safari the trackSubscribed fired immediately after connect - and as a result State.room.on("trackSubscribed" - code never got executed  - else there is a risk (happened on safari) tha 
      await State.room.connect(Config.LIVEKIT_URL, token);
      
      // Publish mic ONCE (always-on, WebRTC handles duplex safely)
      const micTrack = await LivekitClient.createLocalAudioTrack();
      await State.room.localParticipant.publishTrack(micTrack);
      alert("[DEBUG-3] Mic track created");;
    }

    return {
      connect
    };

  })();

  // ============================================================
  // TURN MANAGER
  // Purpose:
  // - sends voice or text query to the backend
  // ============================================================
  const TurnManager = (function () {

    function startVoiceTurn() {
      State.mode = "voice";

      ws.send({
        type: "start_voice_turn"
      });

      console.log("[TURN] voice started");
    }

    function sendTextTurn(text) {
      State.mode = "text";

      ws.send({
        type: "human_text_message",
        content: text
      });

      console.log("[TURN] text sent");
    }

    /*function onAgentState(state) {
      
      console.log("[AGENT STATE]", state);

      if (state === "idle") {
        State.mode = "idle";
      }
    }*/

    return {
      startVoiceTurn, // to backend
      sendTextTurn,
      //onAgentState
    };

  })();

  // ============================================================
  // user_xface MODULE
  // Purpose:
  // - creates an audio element and adds it to dom - for stt 
  // - adds an event handler to activate the mic button
  // - displays the text response to user query - in the text box
  // ============================================================
  
  const user_xface = (function () {

    function init() {
      // important!! for safari - need to create a dom audio element with autplay and playsInline FIRST before user gesture
      assistantAudioEl = document.createElement("audio");
      assistantAudioEl.autoplay = true;
      assistantAudioEl.playsInline = true; // Critical for iOS
      assistantAudioEl.muted = false;
      assistantAudioEl.volume = 1.0;
      document.body.appendChild(assistantAudioEl); // Keep in DOM

      // user gesture to turn on mic handler
      document.getElementById("startMicBtn").onclick = async () => {
        console.log("[user_xface] Start Mic clicked");

        if (!audioContext) {
          audioContext = new (window.AudioContext || window.webkitAudioContext)();
        }
  
        if (audioContext.state === "suspended") {
          await audioContext.resume();
        }
        // for safari - play a silent note - on the audio element after the user gesture
        if (!audioUnlocked) {
          const buffer = audioContext.createBuffer(1, 1, 22050);
          const source = audioContext.createBufferSource();
          source.buffer = buffer;
          source.connect(audioContext.destination);
          source.start(0);
          audioUnlocked = true;
          console.log("[user_xface] unlocked");
        } else {
          console.log("[user_xface] already unlocked");
        }
        // the way backend knows that user has opted for voice - is by sending start_voice to backend - after user has activaited mic
        if (!State.voiceStarted) {
          console.log("[user_xface] start_voice sent (first time)");
          ws.send({
            type: "start_voice"
          });
          State.voiceStarted = true;
        } else {
          console.log("[user_xface] start_voice ignored (already active)");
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

    function renderLMMResponse(text) {
      const log = document.getElementById("assistantText");
      if (!log) return;

      const p = document.createElement("p");
      p.textContent = text;
      log.appendChild(p);
    }

    return {
      init,
      renderLMMResponse
    };

  })();

  // ============================================================
  // BOOTSTRAP
  // ============================================================
  function init() {
    ws.init();
    user_xface.init();
  }

  // Public API
  return {
    init
  };

})();

// ============================================================
// APP START - initiate websocket - and 
// ============================================================
AudioAvatarClient.init();