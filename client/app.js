let peerConnection = null;
let localStream = null;
let iceCandidateQueue = [];
let pendingOffer = null;
let currentCallType = 'video';
let remoteDeviceName = 'Remote Peer';
let heartbeatInterval = null;

// Call Duration Timer & Web Audio States
let callTimerInterval = null;
let callStartTime = 0;
let audioCtx = null;
let outgoingToneInterval = null;

let chatChannel = null;
let chatPeerConnection = null;
let chatSessionId = null;
let chatRemoteName = 'Remote Peer';
let chatSignalQueue = Promise.resolve();
const MAX_CHAT_LENGTH = 2000;
const MAX_CHAT_BUFFER = 64 * 1024;
const messageTimeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });

function setChatStatus(message) {
  const status = document.getElementById('chat-status');
  const ready = chatChannel?.readyState === 'open';
  status.textContent = message;
  status.classList.toggle('is-connected', ready && message === 'Chat connected');
  document.getElementById('chat-input').disabled = !ready;
  document.getElementById('chat-send').disabled = !ready;
}

function closeChat(message = 'Waiting for the other user...') {
  chatSessionId = null;
  if (chatPeerConnection) {
    chatPeerConnection.ondatachannel = null;
    chatPeerConnection.onicecandidate = null;
    chatPeerConnection.onconnectionstatechange = null;
    chatPeerConnection.close();
    chatPeerConnection = null;
  }
  if (chatChannel) {
    chatChannel.onopen = null;
    chatChannel.onmessage = null;
    chatChannel.onclose = null;
    chatChannel.onerror = null;
    chatChannel.close();
    chatChannel = null;
  }
  setChatStatus(message);
}

function appendChatMessage(sender, message, outgoing = false) {
  const messages = document.getElementById('chat-messages');
  const item = document.createElement('div');
  item.className = outgoing ? 'chat-message chat-message-outgoing' : 'chat-message';
  const bubble = document.createElement('p');
  bubble.className = 'message-copy';
  const label = document.createElement('strong');
  label.textContent = sender;
  const body = document.createElement('span');
  body.textContent = message;
  bubble.append(label, body);

  const now = new Date();
  const time = document.createElement('time');
  time.className = 'message-time';
  time.dateTime = now.toISOString();
  time.textContent = messageTimeFormat.format(now);
  item.append(bubble, time);
  messages.append(item);
  // Bound the in-memory transcript during long conversations.
  if (messages.children.length > 200) messages.firstElementChild.remove();
  messages.scrollTop = messages.scrollHeight;
}

function setupChatChannel(channel, pc) {
  if (pc !== chatPeerConnection || channel.label !== 'chat' || chatChannel) {
    channel.close();
    return;
  }
  chatChannel = channel;
  setChatStatus('Connecting chat...');
  channel.onopen = () => setChatStatus('Chat connected');
  channel.onclose = () => setChatStatus('Chat disconnected. Refresh to reconnect.');
  channel.onerror = () => setChatStatus('Chat error. Try sending again or refresh to reconnect.');
  channel.onmessage = (event) => {
    if (typeof event.data !== 'string' || event.data.length > MAX_CHAT_LENGTH || !event.data.trim()) return;
    appendChatMessage(chatRemoteName, event.data);
  };
  if (channel.readyState === 'open') setChatStatus('Chat connected');
}

document.getElementById('chat-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const input = document.getElementById('chat-input');
  const message = input.value.trim();
  if (!message) return;
  if (!chatChannel || chatChannel.readyState !== 'open') {
    setChatStatus('Chat is not connected.');
    return;
  }
  if (message.length > MAX_CHAT_LENGTH) {
    setChatStatus(`Keep messages under ${MAX_CHAT_LENGTH + 1} characters.`);
    return;
  }
  if (chatChannel.bufferedAmount > MAX_CHAT_BUFFER) {
    setChatStatus('Chat is busy. Wait a moment and try again.');
    return;
  }
  try {
    chatChannel.send(message);
    appendChatMessage('You', message, true);
    input.value = '';
    setChatStatus('Chat connected');
    input.focus();
  } catch (err) {
    console.error('Unable to send chat message:', err);
    setChatStatus('Message was not sent. Try again.');
  }
});

// Socket-style Clean Hostname Generator
function getDeviceHostName() {
  const ua = navigator.userAgent;
  let os = "PC";
  if (ua.includes("Win")) os = "Windows-PC";
  else if (ua.includes("Mac")) os = "macOS-Device";
  else if (ua.includes("Linux")) os = "Linux-Workstation";
  else if (ua.includes("Android")) os = "Android-Device";
  else if (ua.includes("iPhone") || ua.includes("iPad")) os = "iOS-Device";

  const hostId = Math.floor(1000 + Math.random() * 9000);
  return `${os}-${hostId}`;
}

const deviceName = getDeviceHostName();

// Audio Context Helper
function getAudioContext() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

// Outgoing Dial Tone (Synthesized Ringback Tone)
function playOutgoingDialTone() {
  stopOutgoingDialTone();
  try {
    const ctx = getAudioContext();
    const playBeep = () => {
      try {
        const osc1 = ctx.createOscillator();
        const osc2 = ctx.createOscillator();
        const gain = ctx.createGain();

        // Standard 440 Hz + 480 Hz US dual ringback tone
        osc1.frequency.value = 440;
        osc2.frequency.value = 480;
        gain.gain.value = 0.05; // Smooth volume

        osc1.connect(gain);
        osc2.connect(gain);
        gain.connect(ctx.destination);

        osc1.start();
        osc2.start();

        // 1.5 seconds ring duration
        setTimeout(() => {
          try {
            osc1.stop();
            osc2.stop();
          } catch (e) {}
        }, 1500);
      } catch (e) {
        console.warn('Outgoing tone play error:', e);
      }
    };

    playBeep();
    // Repeat ringback tone every 4.5 seconds until answered
    outgoingToneInterval = setInterval(playBeep, 4500);
  } catch (e) {
    console.warn('Audio Context init error:', e);
  }
}

function stopOutgoingDialTone() {
  if (outgoingToneInterval) {
    clearInterval(outgoingToneInterval);
    outgoingToneInterval = null;
  }
}

// Incoming Audio Ringtone (HTML5 Audio Element)
function playRingtone() {
  const audio = document.getElementById('incoming-ringtone');
  if (audio) {
    audio.currentTime = 0;
    audio.play().catch(err => console.warn('Ringtone autoplay prevented by browser:', err));
  }
}

function stopRingtone() {
  const audio = document.getElementById('incoming-ringtone');
  if (audio) {
    audio.pause();
    audio.currentTime = 0;
  }
}

// Synthesized Hangup / Disconnect Tone
function playHangupSound() {
  stopRingtone();
  stopOutgoingDialTone();
  try {
    const ctx = getAudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.setValueAtTime(400, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(150, ctx.currentTime + 0.3);
    gain.gain.setValueAtTime(0.12, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.01, ctx.currentTime + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch (e) {
    console.warn('Hangup audio effect error:', e);
  }
}

// Live Call Duration Timer
function startCallTimer() {
  stopCallTimer();
  callStartTime = Date.now();
  const timerDisplay = document.getElementById('call-timer');
  if (timerDisplay) {
    timerDisplay.innerText = '00:00';
    timerDisplay.classList.remove('hidden');
  }

  callTimerInterval = setInterval(() => {
    const elapsedSeconds = Math.floor((Date.now() - callStartTime) / 1000);
    const mins = String(Math.floor(elapsedSeconds / 60)).padStart(2, '0');
    const secs = String(elapsedSeconds % 60).padStart(2, '0');
    if (timerDisplay) timerDisplay.innerText = `${mins}:${secs}`;
  }, 1000);
}

function stopCallTimer() {
  if (callTimerInterval) {
    clearInterval(callTimerInterval);
    callTimerInterval = null;
  }
  const timerDisplay = document.getElementById('call-timer');
  if (timerDisplay) {
    timerDisplay.innerText = '00:00';
    timerDisplay.classList.add('hidden');
  }
}

// A separately reachable TURN service can override these defaults at runtime.
const configuredTurnServers = Array.isArray(window.WEBRTC_TURN_SERVERS)
  ? window.WEBRTC_TURN_SERVERS
  : (/^(localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(window.location.hostname) ? [{
      urls: [
        `turn:${window.location.hostname}:3478?transport=udp`,
        `turn:${window.location.hostname}:3478?transport=tcp`
      ],
      username: 'webrtcuser',
      credential: 'webrtcpass'
    }] : []);

const rtcConfig = {
  iceTransportPolicy: window.WEBRTC_FORCE_RELAY === true ? 'relay' : 'all',
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
    ...configuredTurnServers
  ]
};

// URL Params & Room Setup
const urlParams = new URLSearchParams(window.location.search);
const roomId = urlParams.get('room') || 'default-room';

// WebSocket Signaling Server Connection
const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
const ws = new WebSocket(`${protocol}//${window.location.host}/ws`);

ws.onopen = () => {
  const statusText = document.getElementById('status-text');
  if (statusText) statusText.innerText = 'Connected to Server';
  ws.send(JSON.stringify({ type: 'join', roomId, deviceName }));

  if (heartbeatInterval) clearInterval(heartbeatInterval);
  heartbeatInterval = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'ping' }));
    }
  }, 30000);
};

ws.onclose = () => {
  if (heartbeatInterval) clearInterval(heartbeatInterval);
  heartbeatInterval = null;
  closeChat('Disconnected from server. Refresh to reconnect.');
};

ws.onerror = () => setChatStatus('Signaling connection error.');

ws.onmessage = async (event) => {
  try {
    const data = JSON.parse(event.data);
    console.log('Received signaling message:', data.type);

    if (['peer-ready', 'peer-left', 'room-full', 'chat-offer', 'chat-answer', 'chat-candidate'].includes(data.type)) {
      chatSignalQueue = chatSignalQueue.then(() => handleChatSignal(data)).catch((err) => {
        console.error('Chat signaling failed:', err);
        closeChat('Chat connection failed. Refresh to reconnect.');
      });
      await chatSignalQueue;
      return;
    }
    if (data.type === 'offer') await handleOffer(data);
    else if (data.type === 'answer') await handleAnswer(data);
    else if (data.type === 'candidate') await handleCandidate(data);
    else if (data.type === 'hangup' || data.type === 'reject') handleRemoteHangup();
  } catch (err) {
    console.error('Error handling WebSocket message:', err);
  }
};

// Chat signaling is serialized independently from media call signaling.
function sendChatSignal(type, fields = {}) {
  if (ws.readyState !== WebSocket.OPEN) throw new Error('Signaling is disconnected.');
  ws.send(JSON.stringify({ type, sessionId: chatSessionId, ...fields }));
}

async function handleChatSignal(data) {
  if (data.type === 'peer-ready') {
    closeChat();
    chatSessionId = data.sessionId;
    chatRemoteName = data.deviceName || 'Remote Peer';
    const pc = new RTCPeerConnection(rtcConfig);
    chatPeerConnection = pc;
    pc.ondatachannel = (event) => setupChatChannel(event.channel, pc);
    // Send SDP before candidates, including browsers that gather ICE early.
    const candidates = [];
    let descriptionSent = false;
    pc.sendDescription = (type, fields) => {
      if (pc !== chatPeerConnection) return;
      sendChatSignal(type, fields);
      descriptionSent = true;
      candidates.splice(0).forEach(candidate => sendChatSignal('chat-candidate', { candidate }));
    };
    pc.onicecandidate = (event) => {
      if (pc !== chatPeerConnection || !event.candidate) return;
      if (!descriptionSent) candidates.push(event.candidate);
      else if (ws.readyState === WebSocket.OPEN) sendChatSignal('chat-candidate', { candidate: event.candidate });
    };
    pc.onconnectionstatechange = () => {
      if (pc === chatPeerConnection && pc.connectionState === 'failed') {
        closeChat('Chat connection failed. Refresh to reconnect.');
      }
    };
    setChatStatus('Connecting chat...');
    if (data.initiator) {
      setupChatChannel(pc.createDataChannel('chat'), pc);
      await pc.setLocalDescription(await pc.createOffer());
      pc.sendDescription('chat-offer', { offer: pc.localDescription });
    }
    return;
  }
  if (data.type === 'peer-left') {
    closeChat();
    handleRemoteHangup();
    return;
  }
  if (data.type === 'room-full') {
    closeChat('This room already has two users. Choose another room.');
    return;
  }
  const pc = chatPeerConnection;
  if (!pc || data.sessionId !== chatSessionId) return;
  if (data.type === 'chat-offer') {
    await pc.setRemoteDescription(data.offer);
    await pc.setLocalDescription(await pc.createAnswer());
    pc.sendDescription('chat-answer', { answer: pc.localDescription });
  } else if (data.type === 'chat-answer') {
    await pc.setRemoteDescription(data.answer);
  } else if (data.type === 'chat-candidate' && data.candidate) {
    await pc.addIceCandidate(data.candidate);
  }
}

// Request Camera / Microphone Stream
async function getMedia(callType = currentCallType) {
  currentCallType = callType === 'voice' ? 'voice' : 'video';
  const enableVideo = currentCallType === 'video';
  const localVideo = document.getElementById('localVideo');
  const videoContainer = document.getElementById('video-container');

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: enableVideo
        ? { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }
        : false
    });

    localStream = stream;
    if (localVideo) localVideo.srcObject = enableVideo ? stream : null;
    if (videoContainer) videoContainer.classList.toggle('hidden', !enableVideo);
    const cameraButton = document.getElementById('camera-btn');
    if (cameraButton) cameraButton.hidden = !enableVideo;
    updateCallControl('mute-btn', false);
    updateCallControl('camera-btn', false);
    return true;
  } catch (err) {
    console.error('Media access error:', err);
    alert(`Unable to access ${enableVideo ? 'camera and microphone' : 'microphone'}. Check browser permissions.`);
    endCall(false);
    return false;
  }
}

// Peer Connection Setup
function createPeerConnection() {
  if (peerConnection) {
    peerConnection.ontrack = null;
    peerConnection.onicecandidate = null;
    peerConnection.onconnectionstatechange = null;
    peerConnection.close();
    peerConnection = null;
  }

  if (!localStream) throw new Error('Local media must be captured before creating peer connection.');

  const pc = new RTCPeerConnection(rtcConfig);
  peerConnection = pc;
  localStream.getTracks().forEach(track => pc.addTrack(track, localStream));

  pc.onicecandidate = (event) => {
    if (event.candidate && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'candidate', candidate: event.candidate, roomId }));
    }
  };

  pc.ontrack = (event) => {
    const remoteVideo = document.getElementById('remoteVideo');
    const waitingOverlay = document.getElementById('waiting-overlay');
    if (!remoteVideo) return;

    try {
      if (event.streams && event.streams[0]) {
        remoteVideo.srcObject = event.streams[0];
      } else {
        const remoteStream = remoteVideo.srcObject || new MediaStream();
        if (!remoteStream.getTracks().some(track => track.id === event.track.id)) {
          remoteStream.addTrack(event.track);
        }
        remoteVideo.srcObject = remoteStream;
      }

      if (waitingOverlay) waitingOverlay.classList.add('hidden');
      remoteVideo.play().catch(err => console.error('Could not play remote media:', err));
    } catch (err) {
      console.error('Could not attach remote media stream:', err);
      endCall(false);
    }
  };

  let disconnectTimer = null;

  pc.onconnectionstatechange = () => {
    const statusText = document.getElementById('status-text');
    const waitingOverlay = document.getElementById('waiting-overlay');
    console.log('Peer connection state:', pc.connectionState);

    if (pc.connectionState === 'connected') {
      stopOutgoingDialTone(); // Silence outgoing dial tone once media connects
      if (disconnectTimer) {
        clearTimeout(disconnectTimer);
        disconnectTimer = null;
      }
      if (statusText) statusText.innerText = `Connected (${currentCallType.toUpperCase()} call with ${remoteDeviceName})`;
      if (waitingOverlay) waitingOverlay.classList.add('hidden');
      
      if (!callTimerInterval) startCallTimer();
    } else if (pc.connectionState === 'disconnected') {
      if (statusText) statusText.innerText = 'Reconnecting call...';
      if (!disconnectTimer) {
        disconnectTimer = setTimeout(() => {
          if (peerConnection === pc && pc.connectionState === 'disconnected') endCall(false);
        }, 10000);
      }
    } else if (['failed', 'closed'].includes(pc.connectionState)) {
      if (disconnectTimer) clearTimeout(disconnectTimer);
      endCall(false);
    }
  };

  return pc;
}

// Call Handlers
async function startCall(callType) {
  currentCallType = callType === 'voice' ? 'voice' : 'video';
  iceCandidateQueue = [];

  try {
    if (!await getMedia(currentCallType)) return;

    const pc = createPeerConnection();
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);

    ws.send(JSON.stringify({
      type: 'offer',
      offer: pc.localDescription,
      callType: currentCallType,
      deviceName,
      roomId
    }));

    const statusText = document.getElementById('status-text');
    if (statusText) statusText.innerText = `Calling... (${currentCallType.toUpperCase()})`;
    document.getElementById('lobby-controls')?.classList.add('hidden');
    document.getElementById('incall-controls')?.classList.remove('hidden');

    // Play synthesized outgoing dial tone while waiting for answer
    playOutgoingDialTone();
  } catch (err) {
    console.error('Error starting call:', err);
    endCall(false);
  }
}

async function handleOffer(data, acceptedPeerConnection = null) {
  if (!acceptedPeerConnection) {
    if (!data?.offer || peerConnection || pendingOffer) return;

    iceCandidateQueue = [];
    pendingOffer = data;
    currentCallType = data.callType === 'voice' ? 'voice' : 'video';
    remoteDeviceName = data.deviceName || 'Remote Peer';

    const incomingType = document.getElementById('incoming-type-text');
    const callerName = document.getElementById('caller-name');
    if (incomingType) incomingType.innerText = `Incoming ${currentCallType.toUpperCase()} Call`;
    if (callerName) callerName.innerText = `From: ${remoteDeviceName}`;

    document.getElementById('incoming-modal')?.classList.remove('hidden');
    playRingtone();
    return;
  }

  try {
    await acceptedPeerConnection.setRemoteDescription(new RTCSessionDescription(data.offer));
    await processBufferedCandidates(acceptedPeerConnection);
  } catch (err) {
    console.error('Error setting remote offer:', err);
    endCall(false);
    throw err;
  }
}

async function acceptCall() {
  stopRingtone();
  try {
    if (!pendingOffer) throw new Error('No incoming offer to accept.');

    if (!await getMedia(currentCallType)) return;

    const offer = pendingOffer;
    const pc = createPeerConnection();
    await handleOffer(offer, pc);

    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);

    ws.send(JSON.stringify({
      type: 'answer',
      answer: pc.localDescription,
      callType: currentCallType,
      deviceName,
      roomId
    }));

    pendingOffer = null;
    document.getElementById('incoming-modal')?.classList.add('hidden');
    document.getElementById('lobby-controls')?.classList.add('hidden');
    document.getElementById('incall-controls')?.classList.remove('hidden');
  } catch (err) {
    console.error('Error accepting call:', err);
    endCall(false);
  }
}

function rejectCall() {
  stopRingtone();
  playHangupSound();
  document.getElementById('incoming-modal')?.classList.add('hidden');
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type: 'reject', roomId }));
  }
  pendingOffer = null;
  iceCandidateQueue = [];
}

async function handleAnswer(data) {
  stopOutgoingDialTone(); // Stop outgoing tone when answer is received
  try {
    if (!peerConnection) throw new Error('Cannot apply answer without active peer connection.');
    const pc = peerConnection;
    if (data.deviceName) remoteDeviceName = data.deviceName;
    await pc.setRemoteDescription(new RTCSessionDescription(data.answer));
    await processBufferedCandidates(pc);
  } catch (err) {
    console.error('Error setting remote answer:', err);
    endCall(false);
  }
}

async function handleCandidate(data) {
  try {
    if (!data || !data.candidate) return;
    const candidate = new RTCIceCandidate(data.candidate);
    if (peerConnection && peerConnection.remoteDescription) {
      await peerConnection.addIceCandidate(candidate);
    } else {
      iceCandidateQueue.push(candidate);
    }
  } catch (err) {
    console.warn('Non-fatal candidate error:', err);
  }
}

async function processBufferedCandidates(pc = peerConnection) {
  if (!pc || !pc.remoteDescription) return;
  while (iceCandidateQueue.length > 0) {
    const candidate = iceCandidateQueue.shift();
    try {
      await pc.addIceCandidate(candidate);
    } catch (err) {
      console.warn('Ignored candidate buffer error:', err);
    }
  }
}

function toggleMute() {
  const audioTrack = localStream?.getAudioTracks()[0];
  if (!audioTrack) return;
  audioTrack.enabled = !audioTrack.enabled;
  updateCallControl('mute-btn', !audioTrack.enabled);
}

function toggleCamera() {
  const videoTrack = localStream?.getVideoTracks()[0];
  if (!videoTrack) return;
  videoTrack.enabled = !videoTrack.enabled;
  updateCallControl('camera-btn', !videoTrack.enabled);
}

function updateCallControl(id, pressed) {
  document.getElementById(id)?.setAttribute('aria-pressed', String(pressed));
}

function toggleVideoChat() {
  const button = document.getElementById('video-chat-btn');
  const open = button.getAttribute('aria-expanded') !== 'true';
  button.setAttribute('aria-expanded', String(open));
  if (open) {
    const messages = document.getElementById('chat-messages');
    messages.scrollTop = messages.scrollHeight;
  }
}

function endCall(notifyRemote = true) {
  stopRingtone();
  stopOutgoingDialTone();
  playHangupSound();

  if (notifyRemote && ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify({ type: 'hangup', roomId }));
    } catch (err) {
      console.error('Unable to send hangup signal:', err);
    }
  }

  if (peerConnection) {
    peerConnection.ontrack = null;
    peerConnection.onicecandidate = null;
    peerConnection.onconnectionstatechange = null;
    peerConnection.close();
    peerConnection = null;
  }

  if (localStream) {
    localStream.getTracks().forEach(track => track.stop());
    localStream = null;
  }

  resetCallUI();
}

function handleRemoteHangup() {
  endCall(false);
}

function resetCallUI() {
  stopCallTimer();
  stopRingtone();
  stopOutgoingDialTone();

  pendingOffer = null;
  iceCandidateQueue = [];
  currentCallType = 'video';
  remoteDeviceName = 'Remote Peer';

  const statusText = document.getElementById('status-text');
  const waitingOverlay = document.getElementById('waiting-overlay');
  if (statusText) statusText.innerText = 'Call Ended';
  if (waitingOverlay) waitingOverlay.classList.remove('hidden');

  document.getElementById('incoming-modal')?.classList.add('hidden');
  document.getElementById('video-container')?.classList.add('hidden');
  document.getElementById('video-chat-btn')?.setAttribute('aria-expanded', 'false');
  document.getElementById('incall-controls')?.classList.add('hidden');
  document.getElementById('lobby-controls')?.classList.remove('hidden');

  const localVideo = document.getElementById('localVideo');
  const remoteVideo = document.getElementById('remoteVideo');
  if (localVideo) localVideo.srcObject = null;
  if (remoteVideo) remoteVideo.srcObject = null;
}
