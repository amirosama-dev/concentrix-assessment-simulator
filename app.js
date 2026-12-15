/* ============================================================================
   ENGLISH ASSESSMENT SIMULATOR — MAIN ENGINE (100% CLEAN ENGLISH)
   Amir Interview Podcast (@AmirInterviewPodcast)
   ============================================================================ */

(function () {
  "use strict";

  const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwh_DKtkw5Hi8ngRBL4ZDx6wEkUO3nrKK9sMpAIUKxkxN7LTkRNq1SdMV6PVfnJyvZ2/exec";
  const PUBLIC_SIMULATOR_URL = "https://amirosama-dev.github.io/concentrix-assessment-simulator/";
  const VIP_STORAGE_KEY = "amir_vip_unlocked_v1";
  const GROUP_PROMO_HASH = "v1_056baa5b";
  const GROUP_PROMO_EXPIRES_MS = Date.parse("2026-12-15T00:00:00+02:00");
  const PAID_VIP_HASHES = new Set(["v1_d8aa11b2"]);

  function hashVipCode(raw) {
    const clean = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (!clean) return "";
    const s = "AIP26::" + clean;
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return "v1_" + h.toString(16).padStart(8, "0");
  }
  function isVipUnlocked() {
    if (window.location.search.indexOf("preview=free") !== -1) return false;
    const v = safeGet(VIP_STORAGE_KEY, null);
    if (v === true) return true;
    if (v && typeof v === "object" && (v.tier === "paid" || v.tier === "promo")) return true;
    return false;
  }
  function tryUnlockVipCode(raw) {
    const h = hashVipCode(raw);
    if (PAID_VIP_HASHES.has(h)) {
      safeSet(VIP_STORAGE_KEY, { tier: "paid" });
      updateVipUi();
      return "ok";
    }
    if (h === GROUP_PROMO_HASH) {
      if (Date.now() < GROUP_PROMO_EXPIRES_MS) {
        safeSet(VIP_STORAGE_KEY, { tier: "promo", activatedAt: Date.now() });
        updateVipUi();
        return "ok";
      }
      return "expired";
    }
    return "invalid";
  }

  const WEIGHTS = {
    readAloud: 20,
    listenRepeat: 20,
    listening: 20,
    grammar: 12,
    vocabulary: 13,
    fluency: 15,
  };

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;
  const IS_MOBILE = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");

  function safeGet(k, fallback) {
    try {
      const v = window.localStorage.getItem(k);
      return v ? JSON.parse(v) : fallback;
    } catch (_) {
      return fallback;
    }
  }
  function safeSet(k, v) {
    try { window.localStorage.setItem(k, JSON.stringify(v)); } catch (_) {}
  }

  const state = {
    candidate: { name: "", email: "", phone: "" },
    formKey: "A",
    form: null,
    micCalibrated: false,
    micStream: null,
    audioCtx: null,
    analyser: null,
    meterRaf: null,
    examStartMs: 0,
    examTimerId: null,
    itemTimerId: null,
    activeAudio: null,
    voiceSession: null,

    sectionIdx: 0,
    phase: "intro",
    itemIdx: 0,
    retryUsed: {},

    readResults: [],
    lrResults: [],
    convAnswers: {},
    convPlays: {},
    grammarAnswers: {},
    vocabAnswers: {},
    fluencyResults: [],
    finalReport: null,
  };

  const SECTIONS = [
    { key: "readAloud", num: 1, title: "Section 1: Read Aloud", desc: "Read each sentence aloud clearly within 20 seconds." },
    { key: "listenRepeat", num: 2, title: "Section 2: Listen & Repeat", desc: "Listen once, then repeat the sentence accurately." },
    { key: "listening", num: 3, title: "Section 3: Listening Comprehension", desc: "Listen to each conversation and select the best answer." },
    { key: "grammar", num: 4, title: "Section 4: Grammar", desc: "Select the grammatically correct option or identify the error." },
    { key: "vocabulary", num: 5, title: "Section 5: Vocabulary", desc: "Select the best word, synonym, or antonym." },
    { key: "fluency", num: 6, title: "Section 6: Spoken Fluency", desc: "Respond aloud to each customer scenario within the time limit." },
  ];

  function $(id) { return document.getElementById(id); }

  function showToast(msg) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 2600);
  }

  function showScreen(id) {
    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));
    $(id).classList.add("active");
    $("topbar-meta").style.display = id === "screen-exam" ? "flex" : "none";
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatMMSS(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = String(Math.floor(s / 60)).padStart(2, "0");
    const r = String(s % 60).padStart(2, "0");
    return `${m}:${r}`;
  }

  function stopItemTimersAndAudio() {
    if (state.itemTimerId) {
      clearInterval(state.itemTimerId);
      state.itemTimerId = null;
    }
    if (state.activeAudio) {
      try { state.activeAudio.pause(); state.activeAudio.currentTime = 0; } catch (_) {}
      state.activeAudio = null;
    }
    if (state.meterRaf) {
      cancelAnimationFrame(state.meterRaf);
      state.meterRaf = null;
    }
  }

  function pickRandomForm(forceExclude) {
    if (!isVipUnlocked()) {
      state.formKey = "A";
      state.form = window.ASSESSMENT_FORMS["A"];
      updateCompletedNote();
      return;
    }
    const all = ["A", "B", "C"];
    const completed = safeGet("amir_cx_completed_forms_v1", []);
    let pool = all.filter((f) => !completed.includes(f) && f !== forceExclude);
    if (pool.length === 0) {
      pool = all.filter((f) => f !== forceExclude);
    }
    const chosen = pool[Math.floor(Math.random() * pool.length)] || "A";
    state.formKey = chosen;
    state.form = window.ASSESSMENT_FORMS[chosen];
    updateCompletedNote();
  }

  function updateVipUi() {
    const vip = isVipUnlocked();
    const bar = $("vip-bar");
    const badge = $("vip-status-badge");
    const row = $("vip-input-row");
    const pb = $("fl-pill-b");
    const pc = $("fl-pill-c");
    if (bar && badge && row) {
      bar.classList.toggle("unlocked", vip);
      badge.classList.toggle("unlocked", vip);
      badge.textContent = vip ? "✓ VIP Unlocked — Forms A, B & C" : "Free Access: Form A";
      row.style.display = vip ? "none" : "flex";
    }
    if (pb && pc) {
      pb.className = "fl-pill " + (vip ? "open" : "locked");
      pc.className = "fl-pill " + (vip ? "open" : "locked");
      pb.textContent = vip ? "✓ Form B (VIP)" : "🔒 Form B";
      pc.textContent = vip ? "✓ Form C (VIP)" : "🔒 Form C";
    }
    updateCompletedNote();
  }

  function updateCompletedNote() {
    const completed = safeGet("amir_cx_completed_forms_v1", []);
    const note = $("completed-forms-note");
    if (!note) return;
    if (!isVipUnlocked()) {
      note.textContent = completed.includes("A")
        ? "Form A completed • Enter a VIP Code to unlock Form B & Form C"
        : "Free Tier: Form A • Unlock Form B & C with a VIP Code";
      return;
    }
    if (completed.length === 0) {
      note.textContent = "VIP Active: All 3 forms (A, B, C) unlocked";
    } else if (completed.length < 3) {
      note.textContent = `VIP Active • Completed: ${completed.map((x) => "Form " + x).join(", ")} • Unseen form assigned next`;
    } else {
      note.textContent = "VIP Active • All 3 forms completed • Retake anytime";
    }
  }

  function checkBrowserCompatibility() {
    const ua = navigator.userAgent || "";
    const isAndroid = /Android/i.test(ua);
    const isIOS = /iPhone|iPad|iPod/i.test(ua);
    const isInApp = /(FBAN|FBAV|Instagram|WhatsApp|Line|Snapchat|BytedanceWebview|Musical_ly|TikTok|\bwv\b)/i.test(ua);
    const isAltAndroid = isAndroid && /(SamsungBrowser|OPR|Opera|Firefox|UCBrowser|MiuiBrowser|DuckDuckGo|YaBrowser)/i.test(ua);
    const box = $("browser-warning");
    if (!box) return;

    if (isAndroid && (isInApp || isAltAndroid || !SpeechRec)) {
      const stripped = window.location.href.replace(/^https?:\/\//i, "");
      const intentUrl = `intent://${stripped}#Intent;scheme=https;package=com.android.chrome;end`;
      box.style.display = "block";
      box.innerHTML =
        `<div style="font-weight:800; margin-bottom:6px;">Google Chrome Required for Accurate Voice Scoring</div>` +
        `<div style="margin-bottom:10px; font-size:0.86rem;">In-app or alternative Android browsers often block microphone recognition. Tap below to switch directly to Google Chrome:</div>` +
        `<a href="${intentUrl}" class="btn btn-gold-cta" style="width:100%; text-decoration:none; padding:11px 14px; display:inline-flex; justify-content:center;">🚀 Open in Google Chrome (1 Tap) →</a>` +
        `<div style="margin-top:8px; font-size:0.78rem; opacity:0.82;">If the button does not switch automatically, tap the top-corner menu (⋮) → <b>Open in Chrome</b>.</div>`;
    } else if (isIOS && (isInApp || !SpeechRec)) {
      box.style.display = "block";
      box.innerHTML =
        `<b>Safari Required on iPhone:</b> In-app browsers block microphone access. Tap the <b>⋯</b> or <b>Safari compass</b> icon at the corner and select <b>Open in Safari</b>.`;
    } else if (!SpeechRec) {
      box.style.display = "block";
      box.innerHTML =
        `<b>Unsupported Browser:</b> Voice scoring requires <b>Google Chrome</b>, <b>Microsoft Edge</b>, or <b>Safari</b>. Copy this link and open it in Chrome.`;
    } else {
      box.style.display = "none";
    }
  }

  function releaseMicStream() {
    if (state.micStream) {
      try { state.micStream.getTracks().forEach((t) => t.stop()); } catch (_) {}
      state.micStream = null;
    }
    if (state.audioCtx) {
      try { state.audioCtx.close(); } catch (_) {}
      state.audioCtx = null;
      state.analyser = null;
    }
  }

  async function ensureMicStream() {
    if (IS_MOBILE) return null; // Android/iOS OS locks mic exclusively if getUserMedia runs alongside SpeechRecognition!
    if (state.micStream && state.micStream.active) return state.micStream;
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
    state.micStream = stream;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (AudioCtx) {
      state.audioCtx = new AudioCtx();
      const src = state.audioCtx.createMediaStreamSource(stream);
      state.analyser = state.audioCtx.createAnalyser();
      state.analyser.fftSize = 256;
      src.connect(state.analyser);
    }
    return stream;
  }

  function startMobileMeter(barId, getPulse) {
    if (state.meterRaf) cancelAnimationFrame(state.meterRaf);
    const bar = $(barId);
    if (!bar) return;
    let t = 0;
    const tick = () => {
      t += 0.12;
      const base = getPulse ? getPulse() : 20;
      const wave = Math.round(base + Math.sin(t) * 10);
      bar.style.width = Math.min(96, Math.max(8, wave)) + "%";
      state.meterRaf = requestAnimationFrame(tick);
    };
    state.meterRaf = requestAnimationFrame(tick);
  }

  function startVolumeMeter(barId, onFrame) {
    if (state.meterRaf) cancelAnimationFrame(state.meterRaf);
    const bar = $(barId);
    if (!state.analyser || !bar) return;
    const data = new Uint8Array(state.analyser.frequencyBinCount);
    const tick = () => {
      state.analyser.getByteTimeDomainData(data);
      let sumSq = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / data.length);
      const pct = Math.min(100, Math.max(3, Math.round(rms * 380)));
      bar.style.width = pct + "%";
      if (onFrame) onFrame(rms);
      state.meterRaf = requestAnimationFrame(tick);
    };
    state.meterRaf = requestAnimationFrame(tick);
  }

  function createVoiceSession(opts) {
    const { targetText, onLiveUpdate, meterBarId } = opts || {};
    let active = false;
    let startTs = 0;
    let committedSegments = [];
    let currentRunFinals = {};
    let latestInterim = "";
    let confValues = [];
    let totalFrames = 0;
    let voicedFrames = 0;
    let rec = null;
    let restartTimer = null;
    let lastError = "";
    let mobilePulse = 22;
    let lastSpeechMs = 0;

    function allFinals() {
      const keys = Object.keys(currentRunFinals).map(Number).sort((a, b) => a - b);
      return committedSegments.concat(keys.map((k) => currentRunFinals[k]));
    }

    function buildBestTranscript() {
      const parts = allFinals().map((alts) => {
        if (!targetText || alts.length <= 1) return alts[0].transcript;
        let best = alts[0].transcript;
        let bestHits = -1;
        const targetSet = new Set(window.SpeechGrader.tokenize(targetText));
        alts.forEach((a) => {
          const toks = window.SpeechGrader.tokenize(a.transcript);
          const hits = toks.filter((w) => targetSet.has(w)).length;
          if (hits > bestHits) {
            bestHits = hits;
            best = a.transcript;
          }
        });
        return best;
      });
      if (latestInterim.trim()) parts.push(latestInterim.trim());
      return parts.join(" ").replace(/\s+/g, " ").trim();
    }

    function spawnRec() {
      if (!SpeechRec) return null;
      const r = new SpeechRec();
      r.lang = "en-US";
      r.continuous = !IS_MOBILE;
      r.interimResults = true;
      r.maxAlternatives = IS_MOBILE ? 1 : 3;

      r.onsoundstart = () => { mobilePulse = 48; lastSpeechMs = Date.now(); };
      r.onspeechstart = () => { mobilePulse = 68; lastSpeechMs = Date.now(); };
      r.onspeechend = () => { mobilePulse = 24; };

      r.onresult = (ev) => {
        lastSpeechMs = Date.now();
        mobilePulse = 78;
        let interim = "";
        for (let i = 0; i < ev.results.length; i++) {
          const res = ev.results[i];
          if (res.isFinal) {
            if (!currentRunFinals[i]) {
              const alts = [];
              for (let a = 0; a < res.length; a++) {
                alts.push({
                  transcript: res[a].transcript || "",
                  confidence: typeof res[a].confidence === "number" ? res[a].confidence : 0.88,
                });
              }
              if (alts.length > 0) {
                currentRunFinals[i] = alts;
                if (alts[0].confidence > 0) confValues.push(alts[0].confidence);
              }
            }
          } else {
            interim += (res[0] ? res[0].transcript : "") + " ";
          }
        }
        latestInterim = interim.trim();
        if (onLiveUpdate) onLiveUpdate(buildBestTranscript());
      };

      r.onerror = (ev) => {
        const code = ev && ev.error ? ev.error : "";
        if (code && code !== "no-speech" && code !== "aborted") {
          lastError = code;
        }
        if (code === "not-allowed" || code === "service-not-allowed") {
          active = false;
          showToast("Microphone permission blocked. Allow mic access in Chrome site settings.");
        } else if (code === "audio-capture") {
          showToast("Microphone busy — close other apps or Bluetooth audio and try again.");
        } else if (code === "network") {
          showToast("Speech service needs a stable internet connection.");
        }
      };

      r.onend = () => {
        const keys = Object.keys(currentRunFinals).map(Number).sort((a, b) => a - b);
        keys.forEach((k) => committedSegments.push(currentRunFinals[k]));
        currentRunFinals = {};
        if (active) {
          clearTimeout(restartTimer);
          restartTimer = setTimeout(() => {
            if (!active) return;
            rec = spawnRec();
            if (rec) {
              try { rec.start(); } catch (_) {}
            }
          }, IS_MOBILE ? 140 : 60);
        }
      };
      return r;
    }

    return {
      async start() {
        active = true;
        startTs = Date.now();
        committedSegments = [];
        currentRunFinals = {};
        latestInterim = "";
        confValues = [];
        totalFrames = 0;
        voicedFrames = 0;
        lastError = "";
        mobilePulse = 24;
        lastSpeechMs = 0;

        if (IS_MOBILE) {
          // Crucial on Android Chrome: NEVER hold getUserMedia open alongside SpeechRecognition,
          // and invoke rec.start() synchronously inside the user gesture!
          releaseMicStream();
          rec = spawnRec();
          if (rec) {
            try { rec.start(); } catch (err) { lastError = String(err && err.name || "start-failed"); }
          }
          if (meterBarId) {
            startMobileMeter(meterBarId, () => {
              const speakingNow = Date.now() - lastSpeechMs < 900;
              totalFrames++;
              if (speakingNow) voicedFrames++;
              return speakingNow ? mobilePulse : 22;
            });
          }
          return;
        }

        await ensureMicStream();
        if (!active) return;
        if (meterBarId) {
          startVolumeMeter(meterBarId, (rms) => {
            totalFrames++;
            if (rms > 0.018) voicedFrames++;
          });
        }
        rec = spawnRec();
        if (rec) {
          try { rec.start(); } catch (_) {}
        }
      },
      async stopAndFlush() {
        active = false;
        clearTimeout(restartTimer);
        if (state.meterRaf) {
          cancelAnimationFrame(state.meterRaf);
          state.meterRaf = null;
        }
        if (meterBarId && $(meterBarId)) {
          $(meterBarId).style.width = "4%";
        }
        if (rec) {
          try { rec.stop(); } catch (_) {}
        }
        await new Promise((resolve) => setTimeout(resolve, IS_MOBILE ? 600 : 750));
        const durationSec = Math.max(0.5, (Date.now() - startTs) / 1000);
        const transcript = buildBestTranscript();
        const avgConfidence = confValues.length
          ? confValues.reduce((a, b) => a + b, 0) / confValues.length
          : 0.87;
        const voicedRatio = IS_MOBILE
          ? (transcript.trim() ? Math.max(0.55, totalFrames > 0 ? voicedFrames / totalFrames : 0.65) : 0.1)
          : (totalFrames > 0 ? voicedFrames / totalFrames : 0.6);
        return { transcript, avgConfidence, durationSec, voicedRatio, lastError };
      },
      isActive() { return active; },
    };
  }

  // ---------------- SCREEN 1: REGISTRATION ----------------
  $("entry-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("cand-name").value.trim();
    const email = $("cand-email").value.trim();
    const phone = $("cand-phone").value.trim();
    if (!name || name.length < 2) {
      showToast("Please enter your full name.");
      return;
    }
    if (email && (!email.includes("@") || !email.includes("."))) {
      showToast("Please enter a valid email address.");
      return;
    }
    if (!phone || phone.replace(/\D/g, "").length < 8) {
      showToast("Please enter a valid phone number.");
      return;
    }
    const vipInput = $("vip-code-input");
    if (!isVipUnlocked() && vipInput && vipInput.value.trim()) {
      const codeStatus = tryUnlockVipCode(vipInput.value.trim());
      if (codeStatus !== "ok") {
        showToast(codeStatus === "expired"
          ? "This group promo code expired at 12:00 AM. Unlock Form B & C for 99 EGP or leave blank for Free Form A."
          : "Invalid VIP code. Leave blank to continue with Free Form A.");
        return;
      }
      vipInput.value = "";
      showToast("VIP Access Unlocked — Forms A, B & C are now available!");
    }
    state.candidate = { name, email, phone };
    pickRandomForm(null);
    state.sessionId = newSessionId("cx");
    syncStartLead();
    $("assigned-form-label").textContent = state.form.label;
    $("hud-form").textContent = state.form.code;
    showScreen("screen-mic");
  });

  $("btn-unlock-vip").addEventListener("click", () => {
    const inp = $("vip-code-input");
    const val = (inp && inp.value || "").trim();
    if (!val) { showToast("Enter your VIP Access Code first."); return; }
    const status = tryUnlockVipCode(val);
    if (status === "ok") {
      inp.value = "";
      showToast("VIP Unlocked! Forms A, B & C are now open.");
    } else if (status === "expired") {
      showToast("This limited-time group code expired at 12:00 AM. Unlock Form B & C for 99 EGP!");
      openVipModal("buy");
    } else {
      showToast("Invalid VIP code. Check the code in Amir's WhatsApp Group.");
    }
  });

  // ---------------- SCREEN 2: AUDIO & MIC CHECK ----------------
  $("btn-back-entry").addEventListener("click", () => {
    if (state.voiceSession && state.voiceSession.isActive()) {
      state.voiceSession.stopAndFlush();
    }
    showScreen("screen-entry");
  });

  $("btn-test-speaker").addEventListener("click", () => {
    const sampleUrl = state.form ? state.form.listenRepeat[0].audio : "audio/lr_01.mp3";
    stopItemTimersAndAudio();
    const a = new Audio(sampleUrl);
    state.activeAudio = a;
    $("speaker-status").textContent = "Playing...";
    a.onended = () => { $("speaker-status").textContent = "Audio OK"; };
    a.onerror = () => { $("speaker-status").textContent = "Playback error"; };
    a.play().catch(() => { $("speaker-status").textContent = "Tap again"; });
  });

  let micTestSession = null;
  let micTestTimeout = null;

  $("btn-test-mic").addEventListener("click", async () => {
    if (!SpeechRec) {
      showToast("Open this page in Chrome, Edge, or Safari for voice evaluation.");
      return;
    }
    stopItemTimersAndAudio();
    $("btn-test-mic").style.display = "none";
    $("btn-stop-mic-test").style.display = "inline-flex";
    const out = $("mic-test-output");
    out.style.display = "block";
    out.textContent = "Listening... speak now";

    try {
      micTestSession = createVoiceSession({
        targetText: "Hello my name is ready to start the English assessment",
        meterBarId: "mic-test-meter",
        onLiveUpdate: (txt) => {
          const ok = window.SpeechGrader.tokenize(txt).length >= 2;
          if (ok) {
            state.micCalibrated = true;
            $("btn-begin-exam").disabled = false;
          }
          out.innerHTML = ok
            ? `✅ <b>Microphone ready!</b> Heard: <i>"${escapeHtml(txt)}"</i>`
            : `<b>Heard:</b> "${escapeHtml(txt)}"`;
        },
      });
      await micTestSession.start();
      clearTimeout(micTestTimeout);
      micTestTimeout = setTimeout(() => finishMicTest(), 10000);
    } catch (_) {
      $("btn-test-mic").style.display = "inline-flex";
      $("btn-stop-mic-test").style.display = "none";
      out.textContent = "Microphone access denied. Enable mic permission in browser settings.";
    }
  });

  $("btn-stop-mic-test").addEventListener("click", () => finishMicTest());

  async function finishMicTest() {
    clearTimeout(micTestTimeout);
    if (!micTestSession) return;
    const sess = micTestSession;
    micTestSession = null;
    $("btn-stop-mic-test").disabled = true;
    const res = await sess.stopAndFlush();
    $("btn-stop-mic-test").disabled = false;
    $("btn-stop-mic-test").style.display = "none";
    $("btn-test-mic").style.display = "inline-flex";

    const out = $("mic-test-output");
    const words = window.SpeechGrader.tokenize(res.transcript);
    if (words.length >= 2) {
      state.micCalibrated = true;
      $("btn-begin-exam").disabled = false;
      out.innerHTML = `✅ <b>Microphone ready.</b> Captured: <i>"${escapeHtml(res.transcript)}"</i>`;
    } else if (res.lastError === "not-allowed" || res.lastError === "service-not-allowed") {
      out.innerHTML = `⚠️ <b>Microphone permission blocked.</b> Tap the lock/settings icon next to the URL, allow Microphone, and reload.`;
    } else if (res.lastError === "audio-capture") {
      out.innerHTML = `⚠️ <b>Microphone is busy in another app or Bluetooth device.</b> Close background apps, switch off Bluetooth, and tap Start Mic Test again.`;
    } else if (res.lastError === "network") {
      out.innerHTML = `⚠️ <b>Voice recognition needs a stable internet connection.</b> Check Wi-Fi/data and try again.`;
    } else {
      out.innerHTML = `⚠️ <b>No clear speech detected.</b> Speak clearly into your phone mic in <b>Google Chrome</b> (if using WhatsApp/FB browser, tap ⋮ → Open in Chrome).`;
    }
  }

  $("btn-begin-exam").addEventListener("click", () => {
    startNewExamSession();
  });

  // ---------------- EXAM ENGINE ----------------
  function startNewExamSession() {
    stopItemTimersAndAudio();
    state.sectionIdx = 0;
    state.phase = "intro";
    state.itemIdx = 0;
    state.retryUsed = {};
    state.readResults = [];
    state.lrResults = [];
    state.convAnswers = {};
    state.convPlays = {};
    state.grammarAnswers = {};
    state.vocabAnswers = {};
    state.fluencyResults = [];
    state.finalReport = null;

    state.examStartMs = Date.now();
    clearInterval(state.examTimerId);
    const totalBudgetSec = 25 * 60;
    state.examTimerId = setInterval(() => {
      const elapsed = Math.floor((Date.now() - state.examStartMs) / 1000);
      const left = totalBudgetSec - elapsed;
      const el = $("hud-timer");
      if (left >= 0) {
        el.textContent = "⏱ " + formatMMSS(left);
        el.classList.toggle("warn", left <= 180);
      } else {
        el.textContent = "⏱ +" + formatMMSS(Math.abs(left));
        el.classList.add("warn");
      }
    }, 1000);

    showScreen("screen-exam");
    renderCurrentStage();
  }

  function updateExamProgress() {
    const sec = SECTIONS[state.sectionIdx];
    $("hud-section").textContent = `Section ${sec.num}/6`;
    $("exam-step-label").textContent = sec.title;
    const pct = Math.min(99, Math.round((state.sectionIdx / SECTIONS.length) * 100));
    $("exam-progress-pct").textContent = `${pct}%`;
    $("exam-progress-fill").style.width = `${pct}%`;
  }

  function renderCurrentStage() {
    stopItemTimersAndAudio();
    updateExamProgress();
    const sec = SECTIONS[state.sectionIdx];
    if (state.phase === "intro") {
      renderSectionIntro(sec);
      return;
    }
    if (sec.key === "readAloud") renderReadAloudItem();
    else if (sec.key === "listenRepeat") renderListenRepeatItem();
    else if (sec.key === "listening") renderListeningConv();
    else if (sec.key === "grammar") renderGrammarItem();
    else if (sec.key === "vocabulary") renderVocabItem();
    else if (sec.key === "fluency") renderFluencyTask();
  }

  function renderSectionIntro(sec) {
    const icons = ["🗣️", "🎧", "💬", "📐", "📚", "🔥"];
    const counts = [
      `${state.form.readAloud.length} Items • 20 Points`,
      `${state.form.listenRepeat.length} Items • 20 Points`,
      `${state.form.conversations.length} Dialogues • 20 Points`,
      `${state.form.grammar.length} Items • 12 Points`,
      `${state.form.vocabulary.length} Items • 13 Points`,
      `${state.form.fluency.length} Tasks • 15 Points`,
    ];
    $("exam-stage").innerHTML = `
      <div class="section-intro">
        <div class="big-icon">${icons[state.sectionIdx]}</div>
        <div class="eyebrow">${counts[state.sectionIdx]}</div>
        <h2>${sec.title}</h2>
        <p class="muted" style="font-size:1rem; max-width:560px; margin:10px auto 24px;">${sec.desc}</p>
        <button class="btn btn-primary btn-lg" id="btn-start-sec">Begin Section →</button>
      </div>
    `;
    $("btn-start-sec").addEventListener("click", () => {
      state.phase = "item";
      state.itemIdx = 0;
      renderCurrentStage();
    });
  }

  function advanceSection() {
    if (state.sectionIdx + 1 < SECTIONS.length) {
      state.sectionIdx++;
      state.phase = "intro";
      state.itemIdx = 0;
      renderCurrentStage();
    } else {
      finalizeAndScoreAll();
    }
  }

  // ---------------- SECTION 1: READ ALOUD ----------------
  function renderReadAloudItem() {
    const list = state.form.readAloud;
    const item = list[state.itemIdx];
    const retryKey = "ra_" + state.itemIdx;

    $("exam-stage").innerHTML = `
      <div class="btn-row space-between">
        <span class="eyebrow">Read Aloud • ${state.itemIdx + 1} / ${list.length}</span>
        <span class="timer-badge-lg" id="ra-timer">20s</span>
      </div>

      <div class="prompt-card">
        <div class="read-sentence">${escapeHtml(item.text)}</div>
      </div>

      <div class="meter-wrap"><div class="meter-bar" id="ra-meter"></div></div>
      <div id="ra-status" style="min-height:32px; margin-bottom:12px;"></div>

      <div class="btn-row space-between">
        <button class="btn btn-primary btn-lg" id="btn-ra-rec">🎙️ Record</button>
        <button class="btn btn-success btn-lg" id="btn-ra-submit" style="display:none;">Submit &amp; Next →</button>
      </div>
    `;

    let sess = null;
    let secs = 20;

    $("btn-ra-rec").addEventListener("click", async () => {
      $("btn-ra-rec").style.display = "none";
      $("btn-ra-submit").style.display = "inline-flex";
      $("ra-status").innerHTML = `<span class="rec-banner"><span class="rec-dot"></span> Recording...</span>`;

      sess = createVoiceSession({ targetText: item.text, meterBarId: "ra-meter" });
      state.voiceSession = sess;
      await sess.start();

      state.itemTimerId = setInterval(() => {
        secs--;
        $("ra-timer").textContent = `${Math.max(0, secs)}s`;
        if (secs <= 0) submitRead();
      }, 1000);
    });

    $("btn-ra-submit").addEventListener("click", () => submitRead());

    async function submitRead() {
      stopItemTimersAndAudio();
      if (!sess) return;
      const activeSess = sess;
      sess = null;
      $("btn-ra-submit").disabled = true;
      $("ra-status").innerHTML = `<span class="muted">Processing...</span>`;

      const raw = await activeSess.stopAndFlush();
      const words = window.SpeechGrader.tokenize(raw.transcript);

      if (words.length === 0 && !state.retryUsed[retryKey]) {
        state.retryUsed[retryKey] = true;
        $("ra-status").innerHTML = `<div class="alert-box warn">No speech detected. Speak clearly and retry.</div>`;
        $("btn-ra-submit").disabled = false;
        $("btn-ra-submit").style.display = "none";
        $("btn-ra-rec").style.display = "inline-flex";
        secs = 20;
        $("ra-timer").textContent = "20s";
        return;
      }

      const graded = window.SpeechGrader.gradeSentence(item.text, raw.transcript, raw.avgConfidence, raw.durationSec);
      state.readResults[state.itemIdx] = { id: item.id, target: item.text, rawTranscript: raw.transcript, ...graded };

      if (state.itemIdx + 1 < list.length) {
        state.itemIdx++;
        renderReadAloudItem();
      } else {
        advanceSection();
      }
    }
  }

  // ---------------- SECTION 2: LISTEN & REPEAT ----------------
  function renderListenRepeatItem() {
    const list = state.form.listenRepeat;
    const item = list[state.itemIdx];
    const retryKey = "lr_" + state.itemIdx;
    let played = false;
    let sess = null;
    let secs = 18;

    $("exam-stage").innerHTML = `
      <div class="btn-row space-between">
        <span class="eyebrow">Listen &amp; Repeat • ${state.itemIdx + 1} / ${list.length}</span>
        <span class="timer-badge-lg" id="lr-timer">18s</span>
      </div>

      <div class="prompt-card" style="text-align:center;">
        <button class="btn btn-primary btn-lg" id="btn-lr-play">🔊 Play Audio (1 Play)</button>
        <div id="lr-status" style="margin-top:14px; min-height:28px;"></div>
      </div>

      <div class="meter-wrap"><div class="meter-bar" id="lr-meter"></div></div>

      <div class="btn-row space-between">
        <button class="btn btn-secondary" id="btn-lr-rec" style="display:none;">🎙️ Retry Recording</button>
        <button class="btn btn-success btn-lg" id="btn-lr-submit" style="display:none;">Submit &amp; Next →</button>
      </div>
    `;

    $("btn-lr-play").addEventListener("click", () => {
      if (played) return;
      played = true;
      $("btn-lr-play").disabled = true;
      $("btn-lr-play").textContent = "🔊 Playing...";
      const a = new Audio(item.audio);
      state.activeAudio = a;
      a.onended = () => {
        $("btn-lr-play").textContent = "✔ Played";
        $("lr-status").innerHTML = `<span class="pill">Get ready to repeat...</span>`;
        setTimeout(() => {
          if (state.sectionIdx === 1 && state.phase === "item" && state.itemIdx === list.indexOf(item)) {
            startLrRecording();
          }
        }, 900);
      };
      a.onerror = () => {
        showToast("Audio failed to load. Please retry.");
        played = false;
        $("btn-lr-play").disabled = false;
        $("btn-lr-play").textContent = "🔊 Play Audio (1 Play)";
      };
      a.play().catch(() => {
        played = false;
        $("btn-lr-play").disabled = false;
        $("btn-lr-play").textContent = "🔊 Play Audio (1 Play)";
      });
    });

    $("btn-lr-rec").addEventListener("click", () => startLrRecording());
    $("btn-lr-submit").addEventListener("click", () => submitLr());

    async function startLrRecording() {
      $("btn-lr-play").textContent = "✔ Played";
      $("btn-lr-rec").style.display = "none";
      $("btn-lr-submit").style.display = "inline-flex";
      $("lr-status").innerHTML = `<span class="rec-banner"><span class="rec-dot"></span> Recording — Repeat now</span>`;

      secs = 18;
      $("lr-timer").textContent = "18s";
      sess = createVoiceSession({ targetText: item.text, meterBarId: "lr-meter" });
      state.voiceSession = sess;
      await sess.start();

      state.itemTimerId = setInterval(() => {
        secs--;
        $("lr-timer").textContent = `${Math.max(0, secs)}s`;
        if (secs <= 0) submitLr();
      }, 1000);
    }

    async function submitLr() {
      stopItemTimersAndAudio();
      if (!sess) return;
      const activeSess = sess;
      sess = null;
      $("btn-lr-submit").disabled = true;
      $("lr-status").innerHTML = `<span class="muted">Processing...</span>`;

      const raw = await activeSess.stopAndFlush();
      const words = window.SpeechGrader.tokenize(raw.transcript);

      if (words.length === 0 && !state.retryUsed[retryKey]) {
        state.retryUsed[retryKey] = true;
        $("lr-status").innerHTML = `<div class="alert-box warn">No speech detected. Retry recording.</div>`;
        $("btn-lr-submit").disabled = false;
        $("btn-lr-submit").style.display = "none";
        $("btn-lr-rec").style.display = "inline-flex";
        return;
      }

      const graded = window.SpeechGrader.gradeSentence(item.text, raw.transcript, raw.avgConfidence, raw.durationSec);
      state.lrResults[state.itemIdx] = { id: item.id, target: item.text, rawTranscript: raw.transcript, ...graded };

      if (state.itemIdx + 1 < list.length) {
        state.itemIdx++;
        renderListenRepeatItem();
      } else {
        advanceSection();
      }
    }
  }

  // ---------------- SECTION 3: LISTENING COMPREHENSION ----------------
  function renderListeningConv() {
    const convs = state.form.conversations;
    const conv = convs[state.itemIdx];
    const plays = state.convPlays[state.itemIdx] || 0;
    const maxPlays = 2;

    const qHtml = conv.questions.map((q, qIdx) => {
      const key = `${state.itemIdx}_${qIdx}`;
      const chosen = state.convAnswers[key];
      const opts = q.options.map((opt, oIdx) => `
        <button type="button" class="mcq-opt ${chosen === oIdx ? "selected" : ""}" data-q="${qIdx}" data-o="${oIdx}">
          ${String.fromCharCode(65 + oIdx)}. ${escapeHtml(opt)}
        </button>
      `).join("");
      return `
        <div class="conv-q">
          <div><b>Q${qIdx + 1}.</b> ${escapeHtml(q.q)}</div>
          <div class="mcq-list">${opts}</div>
        </div>
      `;
    }).join("");

    $("exam-stage").innerHTML = `
      <div class="btn-row space-between">
        <span class="eyebrow">Listening • Dialogue ${state.itemIdx + 1} / ${convs.length}</span>
        <span class="pill" id="conv-plays-pill">Plays left: ${maxPlays - plays} / ${maxPlays}</span>
      </div>
      <h3>${escapeHtml(conv.title)}</h3>

      <div class="conv-block">
        <div class="btn-row">
          <button type="button" class="btn btn-primary" id="btn-conv-play" ${plays >= maxPlays ? "disabled" : ""}>
            🔊 Play Conversation
          </button>
          <span id="conv-audio-status" class="muted"></span>
        </div>
        ${qHtml}
      </div>

      <div class="btn-row space-between">
        <span class="muted" id="conv-answered-count"></span>
        <button type="button" class="btn btn-success btn-lg" id="btn-conv-next">
          ${state.itemIdx + 1 < convs.length ? "Next Dialogue →" : "Continue →"}
        </button>
      </div>
    `;

    function refreshCount() {
      let ans = 0;
      conv.questions.forEach((_, qi) => {
        if (state.convAnswers[`${state.itemIdx}_${qi}`] !== undefined) ans++;
      });
      $("conv-answered-count").textContent = `Answered: ${ans} / ${conv.questions.length}`;
    }
    refreshCount();

    $("btn-conv-play").addEventListener("click", () => {
      const used = state.convPlays[state.itemIdx] || 0;
      if (used >= maxPlays) return;
      stopItemTimersAndAudio();
      state.convPlays[state.itemIdx] = used + 1;
      $("conv-plays-pill").textContent = `Plays left: ${maxPlays - (used + 1)} / ${maxPlays}`;
      $("btn-conv-play").disabled = true;
      $("conv-audio-status").textContent = "Playing...";

      const a = new Audio(conv.audio);
      state.activeAudio = a;
      a.onended = () => {
        $("conv-audio-status").textContent = "Completed";
        if (state.convPlays[state.itemIdx] < maxPlays) $("btn-conv-play").disabled = false;
      };
      a.play().catch(() => {
        state.convPlays[state.itemIdx] = used;
        $("btn-conv-play").disabled = false;
        $("conv-audio-status").textContent = "Tap Play again";
      });
    });

    $("exam-stage").querySelectorAll(".mcq-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        const qi = Number(btn.dataset.q);
        const oi = Number(btn.dataset.o);
        state.convAnswers[`${state.itemIdx}_${qi}`] = oi;
        btn.parentElement.querySelectorAll(".mcq-opt").forEach((b) => b.classList.remove("selected"));
        btn.classList.add("selected");
        refreshCount();
      });
    });

    $("btn-conv-next").addEventListener("click", () => {
      const missing = conv.questions.some((_, qi) => state.convAnswers[`${state.itemIdx}_${qi}`] === undefined);
      if (missing) {
        showToast("Please answer all questions before continuing.");
        return;
      }
      if (state.itemIdx + 1 < convs.length) {
        state.itemIdx++;
        renderListeningConv();
      } else {
        advanceSection();
      }
    });
  }

  // ---------------- SECTION 4 & 5: GRAMMAR & VOCABULARY ----------------
  function renderMcqPool(pool, answerMap, sectionTitle) {
    const q = pool[state.itemIdx];
    const chosen = answerMap[state.itemIdx];
    const opts = q.options.map((opt, idx) => `
      <button type="button" class="mcq-opt ${chosen === idx ? "selected" : ""}" data-o="${idx}">
        ${String.fromCharCode(65 + idx)}. ${escapeHtml(opt)}
      </button>
    `).join("");

    $("exam-stage").innerHTML = `
      <div class="btn-row space-between">
        <span class="eyebrow">${sectionTitle} • ${state.itemIdx + 1} / ${pool.length}</span>
      </div>
      <div class="prompt-card">
        <div style="font-size:1.1rem; font-weight:700; color:#fff;">${escapeHtml(q.prompt)}</div>
        <div class="mcq-list">${opts}</div>
      </div>
      <div class="btn-row" style="justify-content:flex-end;">
        <button type="button" class="btn btn-success btn-lg" id="btn-mcq-next">
          ${state.itemIdx + 1 < pool.length ? "Next →" : "Continue →"}
        </button>
      </div>
    `;

    $("exam-stage").querySelectorAll(".mcq-opt").forEach((btn) => {
      btn.addEventListener("click", () => {
        answerMap[state.itemIdx] = Number(btn.dataset.o);
        btn.parentElement.querySelectorAll(".mcq-opt").forEach((b) => b.classList.remove("selected"));
        btn.classList.add("selected");
      });
    });

    $("btn-mcq-next").addEventListener("click", () => {
      if (answerMap[state.itemIdx] === undefined) {
        showToast("Select an answer to continue.");
        return;
      }
      if (state.itemIdx + 1 < pool.length) {
        state.itemIdx++;
        renderMcqPool(pool, answerMap, sectionTitle);
      } else {
        advanceSection();
      }
    });
  }

  function renderGrammarItem() {
    renderMcqPool(state.form.grammar, state.grammarAnswers, "Grammar");
  }
  function renderVocabItem() {
    renderMcqPool(state.form.vocabulary, state.vocabAnswers, "Vocabulary");
  }

  // ---------------- SECTION 6: SPOKEN FLUENCY ----------------
  function renderFluencyTask() {
    const list = state.form.fluency;
    const task = list[state.itemIdx];
    const retryKey = "fl_" + state.itemIdx;
    let prepLeft = task.prepSeconds || 20;
    let speakLeft = task.speakSeconds || 75;
    let spokenElapsed = 0;
    let sess = null;

    $("exam-stage").innerHTML = `
      <div class="btn-row space-between">
        <span class="eyebrow">Spoken Fluency • ${state.itemIdx + 1} / ${list.length}</span>
        <span class="timer-badge-lg" id="fl-timer">Prep: ${prepLeft}s</span>
      </div>

      <div class="prompt-card">
        <div style="font-size:1.08rem; font-weight:700; color:#fff; line-height:1.7;">${escapeHtml(task.prompt)}</div>
      </div>

      <div class="meter-wrap"><div class="meter-bar" id="fl-meter"></div></div>
      <div id="fl-status" style="min-height:34px; margin-bottom:12px;">
        <span class="pill">Preparation Time</span>
      </div>

      <div class="btn-row space-between">
        <button class="btn btn-primary btn-lg" id="btn-fl-start">🎙️ Start Speaking</button>
        <button class="btn btn-success btn-lg" id="btn-fl-finish" style="display:none;" disabled>Finish (min 15s)</button>
      </div>
    `;

    state.itemTimerId = setInterval(() => {
      prepLeft--;
      $("fl-timer").textContent = `Prep: ${Math.max(0, prepLeft)}s`;
      if (prepLeft <= 0) beginSpeaking();
    }, 1000);

    $("btn-fl-start").addEventListener("click", () => beginSpeaking());
    $("btn-fl-finish").addEventListener("click", () => finishFluency());

    async function beginSpeaking() {
      stopItemTimersAndAudio();
      $("btn-fl-start").style.display = "none";
      $("btn-fl-finish").style.display = "inline-flex";
      $("btn-fl-finish").disabled = true;
      spokenElapsed = 0;
      speakLeft = task.speakSeconds || 75;
      $("fl-timer").textContent = `Speak: ${speakLeft}s`;
      $("fl-status").innerHTML = `<span class="rec-banner"><span class="rec-dot"></span> Recording...</span>`;

      sess = createVoiceSession({
        meterBarId: "fl-meter",
        onLiveUpdate: (txt) => {
          const cnt = window.SpeechGrader.tokenize(txt).length;
          $("fl-status").innerHTML = `<span class="rec-banner"><span class="rec-dot"></span> Recording • ${cnt} words</span>`;
        },
      });
      state.voiceSession = sess;
      await sess.start();

      state.itemTimerId = setInterval(() => {
        spokenElapsed++;
        speakLeft--;
        $("fl-timer").textContent = `Speak: ${Math.max(0, speakLeft)}s`;
        if (spokenElapsed >= 15) {
          $("btn-fl-finish").disabled = false;
          $("btn-fl-finish").textContent = "Finish & Submit →";
        }
        if (speakLeft <= 0) finishFluency();
      }, 1000);
    }

    async function finishFluency() {
      stopItemTimersAndAudio();
      if (!sess) return;
      const activeSess = sess;
      sess = null;
      $("btn-fl-finish").disabled = true;
      $("fl-status").innerHTML = `<span class="muted">Scoring response...</span>`;

      const raw = await activeSess.stopAndFlush();
      const words = window.SpeechGrader.tokenize(raw.transcript);

      if (words.length < 4 && !state.retryUsed[retryKey]) {
        state.retryUsed[retryKey] = true;
        $("fl-status").innerHTML = `<div class="alert-box warn">No speech detected. Retry recording.</div>`;
        $("btn-fl-finish").style.display = "none";
        $("btn-fl-start").style.display = "inline-flex";
        $("btn-fl-start").textContent = "🎙️ Retry Speaking";
        return;
      }

      const graded = window.SpeechGrader.gradeFluency(task, raw.transcript, raw.avgConfidence, raw.durationSec, raw.voicedRatio);
      state.fluencyResults[state.itemIdx] = { id: task.id, title: task.title, prompt: task.prompt, ...graded };

      if (state.itemIdx + 1 < list.length) {
        state.itemIdx++;
        renderFluencyTask();
      } else {
        advanceSection();
      }
    }
  }

  // ---------------- FINAL SCORING ----------------
  function finalizeAndScoreAll() {
    stopItemTimersAndAudio();
    clearInterval(state.examTimerId);

    const raAvg = state.readResults.length
      ? state.readResults.reduce((s, r) => s + r.score, 0) / state.readResults.length
      : 0;
    const raPts = Math.round((raAvg / 100) * WEIGHTS.readAloud * 10) / 10;

    const lrAvg = state.lrResults.length
      ? state.lrResults.reduce((s, r) => s + r.score, 0) / state.lrResults.length
      : 0;
    const lrPts = Math.round((lrAvg / 100) * WEIGHTS.listenRepeat * 10) / 10;

    let convRight = 0, convTotal = 0;
    const missedMcqs = [];
    state.form.conversations.forEach((c, ci) => {
      c.questions.forEach((q, qi) => {
        convTotal++;
        const ans = state.convAnswers[`${ci}_${qi}`];
        if (ans === q.answer) convRight++;
        else {
          missedMcqs.push({
            sec: "Listening",
            prompt: `${c.title} — ${q.q}`,
            yours: ans !== undefined ? q.options[ans] : "(No answer)",
            right: q.options[q.answer],
          });
        }
      });
    });
    const listPct = convTotal ? Math.round((convRight / convTotal) * 100) : 0;
    const listPts = Math.round((convRight / Math.max(1, convTotal)) * WEIGHTS.listening * 10) / 10;

    let gRight = 0;
    state.form.grammar.forEach((q, i) => {
      const ans = state.grammarAnswers[i];
      if (ans === q.correct) gRight++;
      else {
        missedMcqs.push({
          sec: "Grammar",
          prompt: q.prompt,
          yours: ans !== undefined ? q.options[ans] : "(No answer)",
          right: q.options[q.correct] + (q.correction ? ` (${q.correction})` : ""),
        });
      }
    });
    const gPct = Math.round((gRight / state.form.grammar.length) * 100);
    const gPts = Math.round((gRight / state.form.grammar.length) * WEIGHTS.grammar * 10) / 10;

    let vRight = 0;
    state.form.vocabulary.forEach((q, i) => {
      const ans = state.vocabAnswers[i];
      if (ans === q.correct) vRight++;
      else {
        missedMcqs.push({
          sec: "Vocabulary",
          prompt: q.prompt,
          yours: ans !== undefined ? q.options[ans] : "(No answer)",
          right: q.options[q.correct],
        });
      }
    });
    const vPct = Math.round((vRight / state.form.vocabulary.length) * 100);
    const vPts = Math.round((vRight / state.form.vocabulary.length) * WEIGHTS.vocabulary * 10) / 10;

    const flAvg = state.fluencyResults.length
      ? state.fluencyResults.reduce((s, r) => s + r.score, 0) / state.fluencyResults.length
      : 0;
    const flPts = Math.round((flAvg / 100) * WEIGHTS.fluency * 10) / 10;

    const total = Math.min(100, Math.round(raPts + lrPts + listPts + gPts + vPts + flPts));

    let cefr, title, verdictClass, verdictText, summaryEn;
    if (total >= 88) {
      cefr = "C1";
      title = "Advanced";
      verdictClass = "verdict-pass";
      verdictText = "PASS — C1";
      summaryEn = "Strong accuracy, clarity, and spoken fluency above B2 hiring requirements.";
    } else if (total >= 75) {
      cefr = "B2";
      title = "Upper-Intermediate";
      verdictClass = "verdict-pass";
      verdictText = "PASS — B2";
      summaryEn = "Meets standard B2 English Call Center assessment requirements.";
    } else if (total >= 64) {
      cefr = "B1+";
      title = "High Intermediate";
      verdictClass = "verdict-mid";
      verdictText = "BORDERLINE";
      summaryEn = "Close to B2 threshold. Review lower-scoring sections below.";
    } else if (total >= 50) {
      cefr = "B1";
      title = "Intermediate";
      verdictClass = "verdict-fail";
      verdictText = "BELOW B2";
      summaryEn = "Below B2 pass threshold. Review missed items and voice breakdown below.";
    } else {
      cefr = "A2";
      title = "Elementary";
      verdictClass = "verdict-fail";
      verdictText = "FOUNDATION";
      summaryEn = "Below assessment pass threshold. Verify microphone clarity and practice core sections.";
    }

    const sectionsSummary = [
      { name: "1. Read Aloud", pts: raPts, max: WEIGHTS.readAloud, pct: Math.round(raAvg) },
      { name: "2. Listen & Repeat", pts: lrPts, max: WEIGHTS.listenRepeat, pct: Math.round(lrAvg) },
      { name: "3. Listening", pts: listPts, max: WEIGHTS.listening, pct: listPct },
      { name: "4. Grammar", pts: gPts, max: WEIGHTS.grammar, pct: gPct },
      { name: "5. Vocabulary", pts: vPts, max: WEIGHTS.vocabulary, pct: vPct },
      { name: "6. Fluency", pts: flPts, max: WEIGHTS.fluency, pct: Math.round(flAvg) },
    ];

    state.finalReport = { total, cefr, title, verdictClass, verdictText, summaryEn, sectionsSummary, missedMcqs };

    const completed = safeGet("amir_cx_completed_forms_v1", []);
    if (!completed.includes(state.formKey)) {
      completed.push(state.formKey);
      safeSet("amir_cx_completed_forms_v1", completed);
    }

    renderResultsScreen();
    syncToWebhook();
  }

  function renderResultsScreen() {
    const r = state.finalReport;
    const dateStr = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
    $("res-meta-line").textContent = `${state.candidate.name} • ${state.form.code} • ${dateStr}`;
    $("res-verdict-pill").textContent = r.verdictText;
    $("res-verdict-pill").className = "verdict-pill " + r.verdictClass;
    $("res-cefr").textContent = r.cefr;
    $("res-total").textContent = r.total;
    $("res-cefr-title").textContent = r.title;
    $("res-summary-en").textContent = r.summaryEn;

    $("res-section-bars").innerHTML = r.sectionsSummary.map((s) => `
      <div class="sec-bar-item">
        <div class="sec-bar-top">
          <span>${s.name}</span>
          <span style="color:var(--gold);">${s.pts} / ${s.max} (${s.pct}%)</span>
        </div>
        <div class="sec-bar-track"><div class="sec-bar-fill" style="width:${s.pct}%;"></div></div>
      </div>
    `).join("");

    const vip = isVipUnlocked();
    const freeSampleBox = $("diag-free-sample");
    const auditGate = $("diag-locked-gate");
    const auditWrap = $("diag-unlocked-wrap");
    const auditBadge = $("res-audit-badge");
    const printBtn = $("btn-print-report");

    if (!vip) {
      const readSlips = state.readResults.filter((x) => x.score < 90);
      const lrSlips = state.lrResults.filter((x) => x.score < 90);
      const fluencyWithIssues = state.fluencyResults.filter((f) => f.issues && f.issues.length > 0);
      const totalIssues =
        r.missedMcqs.length +
        readSlips.length +
        lrSlips.length +
        fluencyWithIssues.reduce((a, f) => a + f.issues.length, 0);

      // Build 1 Free Sample Mistake Teaser ("Try Before You Unlock") — real error + exact fix!
      let sampleSec = "";
      let sampleBodyHtml = "";
      if (r.missedMcqs.length > 0) {
        const m = r.missedMcqs[0];
        sampleSec = m.sec;
        sampleBodyHtml = `
          <div class="sample-prompt">${escapeHtml(m.prompt)}</div>
          <div class="sample-row-wrong"><b>❌ Your Answer:</b> ${escapeHtml(m.yours)}</div>
          <div class="sample-row-right"><b>✅ Correct Answer:</b> ${escapeHtml(m.right)}</div>
        `;
      } else if (lrSlips.length > 0 || readSlips.length > 0) {
        const pool = lrSlips.length > 0
          ? lrSlips.map((x) => ({ sec: "Listen & Repeat", item: x }))
          : readSlips.map((x) => ({ sec: "Read Aloud", item: x }));
        pool.sort((a, b) => a.item.score - b.item.score);
        const pick = pool[0];
        const colored = (pick.item.wordReport || []).map((w) => {
          const cls = w.status === "matched" ? "w-ok" : w.status === "close" ? "w-close" : "w-miss";
          return `<span class="${cls}">${escapeHtml(w.word)}</span>`;
        }).join(" ");
        sampleSec = `${pick.sec} • ${pick.item.score}%`;
        sampleBodyHtml = `
          <div class="sample-prompt">${colored || escapeHtml(pick.item.target || "")}</div>
          <div class="sample-row-wrong"><b>❌ What You Said:</b> "${escapeHtml(pick.item.rawTranscript || "(no clear speech captured)")}"</div>
          <div class="sample-row-right"><b>✅ Exact Target Sentence:</b> "${escapeHtml(pick.item.target || "")}"</div>
        `;
      } else if (fluencyWithIssues.length > 0) {
        const f = fluencyWithIssues[0];
        sampleSec = `Spoken Fluency • ${f.score}%`;
        sampleBodyHtml = `
          <div class="sample-prompt">${escapeHtml(f.title)} (${f.wordCount} words • ${f.wpm} WPM)</div>
          <div class="sample-row-wrong"><b>❌ Detected Issue:</b> ${escapeHtml(f.issues[0])}</div>
          <div class="sample-row-right"><b>✅ How to Fix It:</b> Speak smoothly for 60–90s at 110–145 WPM with clear empathy, exact action steps, and a polite closing.</div>
        `;
      }

      if (freeSampleBox) {
        if (totalIssues > 0 && sampleBodyHtml) {
          const badgeText = totalIssues > 1
            ? `🎁 FREE SAMPLE • 1 OF ${totalIssues} MISTAKES UNLOCKED`
            : "🎁 FREE SAMPLE • 1 MISTAKE UNLOCKED";
          const hookTitle = totalIssues > 1
            ? `⚠️ This is just <b>1 of ${totalIssues} mistakes</b> that lowered your score!`
            : `⚠️ That was <b>1 mistake</b> on Form A.`;
          freeSampleBox.innerHTML = `
            <div class="free-sample-top">
              <span class="free-sample-badge">${badgeText}</span>
              <span class="free-sample-sec">${escapeHtml(sampleSec)}</span>
            </div>
            <div class="free-sample-body">${sampleBodyHtml}</div>
            <div class="free-sample-hook">
              <div class="free-sample-hook-title">${hookTitle}</div>
              <div class="free-sample-hook-sub">
                <b>One payment of 99 EGP</b> unlocks 4 extra practice tests: Forms B &amp; C on Concentrix and Forms B &amp; C on TP HelloAI. You also get your full error breakdown.
              </div>
              <button type="button" class="btn btn-gold-cta btn-lg" id="btn-sample-unlock-cta" style="width:100%; white-space:normal;">
                🔓 Unlock Both Simulators for 99 EGP
              </button>
            </div>
          `;
          freeSampleBox.style.display = "block";
          const sBtn = $("btn-sample-unlock-cta");
          if (sBtn) sBtn.addEventListener("click", () => openVipModal("buy"));
        } else {
          freeSampleBox.style.display = "none";
          freeSampleBox.innerHTML = "";
        }
      }

      if ($("diag-lock-headline")) {
        if (totalIssues > 1) {
          const remainingErrs = totalIssues - 1;
          $("diag-lock-headline").textContent =
            `${remainingErrs} More Mistake${remainingErrs === 1 ? "" : "s"} & Your Full Word-by-Word Audit Are Locked`;
        } else if (totalIssues === 1) {
          $("diag-lock-headline").textContent = "Unlock Your Full Word-by-Word Audit + Form B & Form C";
        } else {
          $("diag-lock-headline").textContent = "Unlock Your Full Word-by-Word Audit & Forms B & C";
        }
      }
      if (auditGate) auditGate.style.display = "block";
      if (auditWrap) auditWrap.style.display = "none";
      if (auditBadge) { auditBadge.textContent = totalIssues > 0 ? `🎁 1/${totalIssues} FREE • 🔒 VIP` : "🔒 VIP ONLY"; auditBadge.style.color = "#fde68a"; }
      if (printBtn) printBtn.textContent = "🔒 Save Full PDF (VIP)";
      $("diag-fluency").innerHTML = "";
      $("diag-read").innerHTML = "";
      $("diag-lr").innerHTML = "";
      $("diag-mcq").innerHTML = "";
    } else {
      if (freeSampleBox) { freeSampleBox.style.display = "none"; freeSampleBox.innerHTML = ""; }
      if (auditGate) auditGate.style.display = "none";
      if (auditWrap) auditWrap.style.display = "block";
      if (auditBadge) { auditBadge.textContent = "✓ VIP UNLOCKED"; auditBadge.style.color = "#6ee7b7"; }
      if (printBtn) printBtn.textContent = "🖨️ Print / Save PDF";

      $("diag-fluency").innerHTML = state.fluencyResults.map((f) => `
        <div class="audit-row">
          <div><b>${escapeHtml(f.title)}</b> — <span style="color:var(--gold); font-weight:800;">${f.score}%</span> (${f.wordCount} words • ${f.wpm} WPM • ${f.durationSec}s)</div>
          <div class="heard-line">Flow ${f.breakdown.flow}% • Clarity ${f.breakdown.clarity}% • Interaction ${f.breakdown.interaction}% • Vocab ${f.breakdown.vocabulary}% • Grammar ${f.breakdown.grammar}%</div>
          ${f.issues.length ? `<div style="color:#fde68a; margin-top:4px;">Notes: ${f.issues.map(escapeHtml).join(" | ")}</div>` : ""}
          <div class="heard-line" style="margin-top:6px;"><i>Captured:</i> "${escapeHtml(f.transcript || "(none)")}"</div>
        </div>
      `).join("");

      const renderWordAudit = (items) => items.map((item, idx) => {
        const colored = item.wordReport.map((w) => {
          const cls = w.status === "matched" ? "w-ok" : w.status === "close" ? "w-close" : "w-miss";
          return `<span class="${cls}">${escapeHtml(w.word)}</span>`;
        }).join(" ");
        return `
          <div class="audit-row">
            <div style="display:flex; justify-content:space-between; gap:8px;">
              <span><b>#${idx + 1}.</b> ${colored}</span>
              <span style="color:var(--gold); font-weight:800; white-space:nowrap;">${item.score}%</span>
            </div>
            <div class="heard-line">Captured: "${escapeHtml(item.rawTranscript || "(none)")}"</div>
          </div>
        `;
      }).join("");

      $("diag-read").innerHTML = renderWordAudit(state.readResults);
      $("diag-lr").innerHTML = renderWordAudit(state.lrResults);

      $("diag-mcq").innerHTML = r.missedMcqs.length === 0
        ? `<div class="alert-box good">100% accuracy across Listening, Grammar, and Vocabulary.</div>`
        : r.missedMcqs.map((m) => `
            <div class="audit-row">
              <div><span class="pill" style="padding:2px 8px; font-size:0.75rem;">${m.sec}</span> <b>${escapeHtml(m.prompt)}</b></div>
              <div style="color:#fda4af; margin-top:4px;">Your answer: ${escapeHtml(m.yours)}</div>
              <div style="color:#6ee7b7;">Correct answer: ${escapeHtml(m.right)}</div>
            </div>
          `).join("");
    }

    renderResultsUpsellCard();
    showScreen("screen-results");
  }

  function renderResultsUpsellCard() {
    const box = $("res-vip-upsell");
    const nextBtn = $("btn-try-next-form");
    if (!box) return;
    const vip = isVipUnlocked();
    const completed = safeGet("amir_cx_completed_forms_v1", []);
    const remainingCount = Math.max(0, 3 - completed.length);

    box.style.display = "block";
    if (!vip) {
      box.className = "vip-upsell-card";
      box.innerHTML = `
        <div class="eyebrow">VIP PACK • FULL ERROR AUDIT + 2 MORE EXAM VERSIONS</div>
        <h3>Unlock Both Simulators</h3>
        <p><b>One payment of 99 EGP</b> unlocks 4 extra practice tests: Forms B &amp; C on Concentrix and Forms B &amp; C on TP HelloAI. Your full report includes word-by-word pronunciation errors, exact missed questions &amp; correct answers, PDF download.</p>
        <button type="button" class="btn btn-gold-cta btn-lg" id="btn-upsell-unlock" style="white-space:normal;">🔓 Unlock Both Simulators for 99 EGP</button>
      `;
      $("btn-upsell-unlock").addEventListener("click", () => openVipModal("buy"));
      if (nextBtn) nextBtn.textContent = "🔓 Unlock Both Simulators for 99 EGP";
    } else if (remainingCount > 0) {
      box.className = "vip-upsell-card vip-ready";
      box.innerHTML = `
        <div class="eyebrow">VIP ACCESS ACTIVE • ${remainingCount} UNSEEN FORM${remainingCount > 1 ? "S" : ""} REMAINING</div>
        <h3>Don't Stop at ${escapeHtml(state.form.code)} — You Never Know Which Version You'll Face</h3>
        <p>You still have <b>${remainingCount} unseen assessment version${remainingCount > 1 ? "s" : ""}</b> waiting in your VIP pack with brand-new audio clips, reading sentences, and speaking prompts.</p>
        <button type="button" class="btn btn-success btn-lg" id="btn-upsell-next">🔁 Start Next Unseen Form Now →</button>
      `;
      $("btn-upsell-next").addEventListener("click", launchNextForm);
      if (nextBtn) nextBtn.textContent = `🔁 Start Next Unseen Form (${remainingCount} Left)`;
    } else {
      box.className = "vip-upsell-card vip-ready";
      box.innerHTML = `
        <div class="eyebrow">VIP COMPLETE • ALL 3 FORMS FINISHED</div>
        <h3>🏆 You Completed All 3 Assessment Variations (Form A, B &amp; C)!</h3>
        <p>You have practiced across every version in the simulator. Retake any form anytime to push your score into solid B2/C1 territory.</p>
      `;
      if (nextBtn) nextBtn.textContent = "🔁 Retake Another Form";
    }
  }

  let selectedReceiptFile = null;

  function setVipModalTab(tab) {
    const isBuy = tab !== "code";
    $("tab-vip-buy").classList.toggle("active", isBuy);
    $("tab-vip-code").classList.toggle("active", !isBuy);
    $("panel-vip-buy").style.display = isBuy ? "block" : "none";
    $("panel-vip-code").style.display = isBuy ? "none" : "block";
    if (!isBuy && $("vip-modal-input")) $("vip-modal-input").focus();
  }

  function openVipModal(defaultTab) {
    const bg = $("vip-modal-bg");
    if (!bg) return;
    if ($("vip-modal-error")) $("vip-modal-error").style.display = "none";
    if ($("vip-buy-error")) $("vip-buy-error").style.display = "none";
    if ($("vip-modal-input")) $("vip-modal-input").value = "";
    if ($("vip-upload-step")) $("vip-upload-step").style.display = "block";
    if ($("vip-review-box")) $("vip-review-box").style.display = "none";
    const bn = $("vip-buyer-name");
    const bp = $("vip-buyer-phone");
    if (bn && !bn.value.trim()) bn.value = state.candidate.name || ($("cand-name") && $("cand-name").value.trim()) || "";
    if (bp && !bp.value.trim()) bp.value = state.candidate.phone || ($("cand-phone") && $("cand-phone").value.trim()) || "";
    setVipModalTab(defaultTab || "buy");
    bg.classList.add("open");
    bg.scrollTop = 0;
  }
  function closeVipModal() {
    const bg = $("vip-modal-bg");
    if (bg) bg.classList.remove("open");
  }
  function newSessionId(prefix) {
    return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function syncStartLead() {
    if (!APPS_SCRIPT_URL || !state.candidate || !state.form) return;
    const payload = {
      eventType: "exam_started",
      sessionId: state.sessionId || newSessionId("cx"),
      name: state.candidate.name,
      email: state.candidate.email,
      phone: state.candidate.phone,
      goal: `Concentrix Simulator — ${state.form.code} (${isVipUnlocked() ? "VIP" : "Free"})`,
      cefr: "Started (In Progress)",
      totalScore: "",
    };
    fetch(APPS_SCRIPT_URL, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload),
    }).catch(() => {});
  }

  function launchNextForm() {
    const prev = state.formKey;
    pickRandomForm(prev);
    state.sessionId = newSessionId("cx");
    syncStartLead();
    $("assigned-form-label").textContent = state.form.label;
    $("hud-form").textContent = state.form.code;
    startNewExamSession();
  }

  async function syncToWebhook() {
    const el = $("res-sync-status");
    if (!APPS_SCRIPT_URL) {
      el.textContent = "Use Print / Save PDF to keep a copy of your score report.";
      return;
    }
    el.textContent = "Saving score report...";
    const s = state.finalReport.sectionsSummary;
    const weakest = s.slice().sort((a, b) => a.pct - b.pct)[0];
    const fluencyIssues = state.fluencyResults.flatMap((f) => f.issues || []);
    const payload = {
      eventType: "exam_completed",
      sessionId: state.sessionId || "",
      name: state.candidate.name,
      email: state.candidate.email,
      phone: state.candidate.phone,
      goal: `Concentrix Simulator — ${state.form.code} (${isVipUnlocked() ? "VIP" : "Free"})`,
      cefr: state.finalReport.cefr,
      cefrTitle: `${state.finalReport.title} (${state.finalReport.verdictText})`,
      totalScore: state.finalReport.total,
      grammarScore: `Read ${s[0].pct}% | Gram ${s[3].pct}%`,
      listeningScore: `L&R ${s[1].pct}% | Conv ${s[2].pct}%`,
      vocabScore: `Vocab ${s[4].pts}/${s[4].max} (${s[4].pct}%)`,
      writingScore: `Fluency ${s[5].pts}/${s[5].max} (${s[5].pct}%)`,
      weakestSkill: `${weakest.name} (${weakest.pct}%)`,
      focusWarnings: 0,
      pasteAttempts: 0,
      writingIssues: isVipUnlocked()
        ? fluencyIssues
        : ["Unlock the All-Access VIP Pack (99 EGP) to view your word-by-word pronunciation audit, exact missed questions, correct answers, downloadable PDF, and Forms B & C."],
      roadmap: state.finalReport.summaryEn,
      w1Text: (state.fluencyResults[0] && state.fluencyResults[0].transcript) || "",
      w2Text: (state.fluencyResults[1] && state.fluencyResults[1].transcript) || "",
    };
    try {
      await fetch(APPS_SCRIPT_URL, {
        method: "POST",
        mode: "no-cors",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
      });
      el.textContent = state.candidate.email
        ? `Report saved and emailed to ${state.candidate.email}.`
        : "Report saved! Use Print / Save PDF to keep a copy.";
    } catch (_) {
      el.textContent = "Use Print / Save PDF to keep a copy of your score report.";
    }
  }

  $("btn-try-next-form").addEventListener("click", () => {
    if (!isVipUnlocked()) {
      openVipModal("buy");
      return;
    }
    launchNextForm();
  });

  $("btn-open-buy-vip").addEventListener("click", () => openVipModal("buy"));
  $("fl-pill-b").addEventListener("click", () => { if (!isVipUnlocked()) openVipModal("buy"); });
  $("fl-pill-c").addEventListener("click", () => { if (!isVipUnlocked()) openVipModal("buy"); });
  $("tab-vip-buy").addEventListener("click", () => setVipModalTab("buy"));
  $("tab-vip-code").addEventListener("click", () => setVipModalTab("code"));
  $("btn-vip-modal-x").addEventListener("click", closeVipModal);
  $("btn-vip-modal-close").addEventListener("click", closeVipModal);
  $("vip-modal-bg").addEventListener("click", (e) => { if (e.target === $("vip-modal-bg")) closeVipModal(); });

  $("btn-copy-transfer").addEventListener("click", () => {
    const num = "01158169323";
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(num).then(() => showToast("Transfer number 01158169323 copied!")).catch(() => showToast("Transfer number: 01158169323"));
    } else {
      showToast("Transfer number: 01158169323");
    }
  });

  $("vip-receipt-file").addEventListener("change", (e) => {
    const file = e.target.files && e.target.files[0];
    const err = $("vip-buy-error");
    if (err) err.style.display = "none";
    if (!file) return;
    selectedReceiptFile = file;
    $("vip-file-label").textContent = `✅ Selected: ${file.name}`;
    const reader = new FileReader();
    reader.onload = () => {
      const prev = $("vip-receipt-preview");
      if (prev) { prev.src = reader.result; prev.style.display = "block"; }
    };
    reader.readAsDataURL(file);
  });

  $("btn-submit-receipt").addEventListener("click", async () => {
    const err = $("vip-buy-error");
    if (err) err.style.display = "none";
    const candName = (($("vip-buyer-name") && $("vip-buyer-name").value) || state.candidate.name || "").trim();
    const candPhone = (($("vip-buyer-phone") && $("vip-buyer-phone").value) || state.candidate.phone || "").trim();
    const candEmail = (state.candidate.email || ($("cand-email") && $("cand-email").value) || "").trim() || "whatsapp@vip";
    const cleanDigits = candPhone.replace(/\D/g, "");

    if (candName.length < 2) {
      if (err) { err.textContent = "Please enter your full name so we can verify your transfer."; err.style.display = "block"; }
      return;
    }
    if (cleanDigits.length < 10) {
      if (err) { err.textContent = "Please enter a valid WhatsApp number (e.g. 010xxxxxxxx) so we can send your VIP code."; err.style.display = "block"; }
      return;
    }

    const orderRef = "VIP-" + String(Date.now()).slice(-4);
    const receiptName = selectedReceiptFile ? selectedReceiptFile.name : "Sending via WhatsApp";
    const waMsg = encodeURIComponent(
      `Hello Amir! I transferred 99 EGP (50% OFF) for the VIP Assessment Pack.\nOrder ID: ${orderRef}\nName: ${candName}\nWhatsApp: ${candPhone}\nSimulator: Concentrix\n(Attaching payment screenshot now)`
    );
    $("btn-wa-fasttrack").href = `https://wa.me/201158169323?text=${waMsg}`;
    if ($("vip-order-ref")) $("vip-order-ref").textContent = `Order ${orderRef} • WhatsApp: ${candPhone}`;
    $("vip-upload-step").style.display = "none";
    $("vip-review-box").style.display = "block";
    showToast(`Order ${orderRef} registered! Tap WhatsApp to send your screenshot.`);

    try {
      await fetch(APPS_SCRIPT_URL, {
        method: "POST",
        mode: "no-cors",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({
          name: candName,
          email: candEmail,
          phone: candPhone,
          goal: `VIP PAYMENT PENDING — 99 EGP (Concentrix • ${orderRef})`,
          cefr: "VIP",
          cefrTitle: "Pending Receipt Review",
          totalScore: 99,
          grammarScore: "99 EGP (Was 200)",
          listeningScore: "InstaPay / Cash 01158169323",
          vocabScore: receiptName,
          writingScore: "Awaiting Activation",
          weakestSkill: `Send VIP Code to ${candPhone}`,
          focusWarnings: 0,
          pasteAttempts: 0,
          writingIssues: [],
          roadmap: `VIP checkout submitted on Concentrix Simulator (${orderRef})`,
          w1Text: "",
          w2Text: "",
        }),
      });
    } catch (_) {}
  });

  if ($("btn-review-enter-code")) {
    $("btn-review-enter-code").addEventListener("click", () => setVipModalTab("code"));
  }

  if ($("btn-unlock-audit-cta")) {
    $("btn-unlock-audit-cta").addEventListener("click", () => openVipModal("buy"));
  }

  $("btn-vip-modal-submit").addEventListener("click", () => {
    const inp = $("vip-modal-input");
    const err = $("vip-modal-error");
    const status = tryUnlockVipCode(inp ? inp.value : "");
    if (status === "ok") {
      closeVipModal();
      showToast("VIP Unlocked! Full error audit, correct answers, PDF & Forms B & C are now open!");
      if (state.finalReport) renderResultsScreen();
    } else if (err) {
      err.textContent = status === "expired"
        ? "This limited-time group code expired at 12:00 AM. Switch to 'Pay 99 EGP' to get permanent VIP access!"
        : "Invalid VIP Access Code. Please check your code or contact 01158169323.";
      err.style.display = "block";
    }
  });
  $("vip-modal-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); $("btn-vip-modal-submit").click(); }
  });

  $("btn-copy-whatsapp").addEventListener("click", () => {
    const r = state.finalReport;
    const lines = r.sectionsSummary.map((s) => `• ${s.name}: ${s.pct}%`).join("\n");
    const txt =
      `English Assessment Result — Amir Interview Podcast\n` +
      `Name: ${state.candidate.name}\n` +
      `Form: ${state.form.code}\n` +
      `Level: ${r.cefr} (${r.total}/100) — ${r.verdictText}\n\n` +
      `${lines}\n\n` +
      `Try the assessment: ${PUBLIC_SIMULATOR_URL}`;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(txt).then(() => showToast("Result copied.")).catch(() => showToast("Ready to screenshot."));
    } else {
      showToast("Ready to screenshot.");
    }
  });

  $("btn-print-report").addEventListener("click", () => {
    if (!isVipUnlocked()) {
      showToast("Unlock VIP Access to download your full diagnostic PDF report!");
      openVipModal("buy");
      return;
    }
    window.print();
  });

  checkBrowserCompatibility();
  updateVipUi();
})();
