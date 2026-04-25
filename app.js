(() => {
  'use strict';

  const canvas = document.getElementById('sim');
  const ctx = canvas.getContext('2d', { alpha: false });
  const stick = document.getElementById('stick');
  const stickKnob = document.getElementById('stickKnob');
  const throttle = document.getElementById('throttle');
  const throttleFill = document.getElementById('throttleFill');
  const throttleKnob = document.getElementById('throttleKnob');
  const soundBtn = document.getElementById('soundBtn');
  const toast = document.getElementById('toast');
  const mission = document.getElementById('mission');

  const TAU = Math.PI * 2;
  const DEG = Math.PI / 180;
  const MS_TO_KT = 1.943844492;
  const MS_TO_FPM = 196.850394;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const smoothstep = (a, b, x) => {
    const t = clamp((x - a) / (b - a), 0, 1);
    return t * t * (3 - 2 * t);
  };

  let W = 1, H = 1, DPR = 1;
  let t = 0;
  let last = performance.now();
  let toastTimer = 5.5;
  let flash = 0;
  let touchdownPulse = 0;
  let crashPulse = 0;
  let audioStarted = false;
  let muted = false;

  const keys = new Set();
  const clouds = [];
  const birds = [];
  const particles = [];

  const world = {
    finishX: 8200,
    runways: [
      { x: -120, y: 0, w: 960, name: 'Ouest' },
      { x: 7850, y: 0, w: 1260, name: 'Est' }
    ]
  };

  const C172 = {
    stallAoa: 15 * DEG,
    criticalAoa: 18.5 * DEG,
    bestClimbSpeed: 38.5, // ~75 kt
    rotateSpeed: 28.5,    // ~55 kt / 103 km/h
    idleRpm: 680,
    maxRpm: 2700
  };

  const plane = {
    x: 110,
    y: 4,
    vx: 0,
    vy: 0,
    pitch: 1.5 * DEG,
    pitchRate: 0,
    throttle: 0,
    targetThrottle: 0.16,
    elevator: 0,
    aoa: 0,
    stallSeverity: 0,
    rpm: C172.idleRpm,
    engineLoad: 0,
    onGround: true,
    crashed: false,
    landed: false,
    stall: false,
    fuelGlow: 0,
    bestAltitude: 0,
    distanceScore: 0
  };

  const input = {
    pitch: 0,
    throttle: 0.16,
    stickPointer: null,
    throttlePointer: null
  };

  const camera = { x: 0, y: 120, scale: 1 };

  const audio = {
    ctx: null,
    master: null,
    engineOsc: null,
    engineSub: null,
    engineGain: null,
    propOsc: null,
    propGain: null,
    windNoise: null,
    windGain: null,
    rollNoise: null,
    rollGain: null,
    filter: null,
    stallOsc: null,
    stallGain: null
  };

  function resize() {
    DPR = clamp(window.devicePixelRatio || 1, 1, 2.25);
    W = Math.floor(window.innerWidth);
    H = Math.floor(window.innerHeight);
    canvas.width = Math.floor(W * DPR);
    canvas.height = Math.floor(H * DPR);
    canvas.style.width = `${W}px`;
    canvas.style.height = `${H}px`;
    ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
  }

  function reset() {
    Object.assign(plane, {
      x: 110,
      y: 4,
      vx: 0,
      vy: 0,
      pitch: 1.5 * DEG,
      pitchRate: 0,
      throttle: 0,
      targetThrottle: 0.16,
      elevator: 0,
      aoa: 0,
      stallSeverity: 0,
      rpm: C172.idleRpm,
      engineLoad: 0,
      onGround: true,
      crashed: false,
      landed: false,
      stall: false,
      fuelGlow: 0,
      bestAltitude: 0,
      distanceScore: 0
    });
    input.pitch = 0;
    input.throttle = 0.16;
    flash = 0;
    crashPulse = 0;
    touchdownPulse = 0;
    showToast('Prêt au décollage ✈️<br/>Puissance à droite, cabre doucement vers 105 km/h.', 4.5);
    updateControlsUI();
  }

  function terrainHeight(x) {
    for (const r of world.runways) {
      if (x >= r.x - 80 && x <= r.x + r.w + 80) return r.y;
    }
    const hills =
      42 * Math.sin(x / 740 + 1.6) +
      26 * Math.sin(x / 315 - 0.3) +
      14 * Math.sin(x / 132 + 2.4);
    const valley = -34 * smoothstep(1200, 2600, x) + 34 * smoothstep(6200, 7400, x);
    return Math.max(-18, hills + valley);
  }

  function terrainSlope(x) {
    return (terrainHeight(x + 4) - terrainHeight(x - 4)) / 8;
  }

  function isOnRunway(x) {
    return world.runways.some(r => x >= r.x && x <= r.x + r.w && Math.abs(terrainHeight(x) - r.y) < 2);
  }

  function panelHeight() {
    if (W < 620) return Math.max(170, Math.min(245, H * 0.285));
    return Math.max(160, Math.min(230, H * 0.25));
  }

  function simHeight() {
    return H - panelHeight();
  }

  function worldToScreen(x, y) {
    const sh = simHeight();
    return {
      x: (x - camera.x) * camera.scale + W * 0.34,
      y: sh * 0.72 - (y - camera.y) * camera.scale
    };
  }

  function screenGroundY(xWorld) {
    return worldToScreen(xWorld, terrainHeight(xWorld)).y;
  }

  function initDecor() {
    clouds.length = 0;
    birds.length = 0;
    for (let i = 0; i < 28; i++) {
      clouds.push({
        x: i * 420 + Math.random() * 340 - 300,
        y: 360 + Math.random() * 520,
        s: 0.55 + Math.random() * 1.45,
        v: 5 + Math.random() * 12,
        a: 0.35 + Math.random() * 0.36
      });
    }
    for (let i = 0; i < 11; i++) {
      birds.push({
        x: 700 + i * 780 + Math.random() * 350,
        y: 130 + Math.random() * 410,
        s: 0.7 + Math.random() * 0.9,
        phase: Math.random() * TAU
      });
    }
  }

  function showToast(html, duration = 3) {
    toast.innerHTML = html;
    toast.classList.add('visible');
    toastTimer = duration;
  }

  function hideToastSoon(dt) {
    toastTimer -= dt;
    if (toastTimer <= 0) toast.classList.remove('visible');
  }

  function updateControlsUI() {
    const max = stick.clientWidth * 0.33;
    stickKnob.style.transform = `translate(calc(-50% + 0px), calc(-50% + ${input.pitch * max}px))`;
    throttleFill.style.height = `${input.throttle * 100}%`;
    throttleKnob.style.bottom = `${input.throttle * 100}%`;
  }

  function pointerPos(e, el) {
    const r = el.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  }

  stick.addEventListener('pointerdown', e => {
    startAudio();
    input.stickPointer = e.pointerId;
    stick.setPointerCapture(e.pointerId);
    handleStick(e);
  });
  stick.addEventListener('pointermove', e => {
    if (input.stickPointer === e.pointerId) handleStick(e);
  });
  stick.addEventListener('pointerup', releaseStick);
  stick.addEventListener('pointercancel', releaseStick);

  function handleStick(e) {
    const p = pointerPos(e, stick);
    const cx = p.w / 2, cy = p.h / 2;
    const dx = (p.x - cx) / (p.w * 0.34);
    const dy = (p.y - cy) / (p.h * 0.34);
    const mag = Math.max(1, Math.hypot(dx, dy));
    input.pitch = clamp(dy / mag, -1, 1);
    updateControlsUI();
  }

  function releaseStick(e) {
    if (input.stickPointer !== e.pointerId) return;
    input.stickPointer = null;
    input.pitch = 0;
    updateControlsUI();
  }

  throttle.addEventListener('pointerdown', e => {
    startAudio();
    input.throttlePointer = e.pointerId;
    throttle.setPointerCapture(e.pointerId);
    handleThrottle(e);
  });
  throttle.addEventListener('pointermove', e => {
    if (input.throttlePointer === e.pointerId) handleThrottle(e);
  });
  throttle.addEventListener('pointerup', releaseThrottle);
  throttle.addEventListener('pointercancel', releaseThrottle);

  function handleThrottle(e) {
    const p = pointerPos(e, throttle);
    input.throttle = clamp(1 - p.y / p.h, 0, 1);
    updateControlsUI();
  }

  function releaseThrottle(e) {
    if (input.throttlePointer !== e.pointerId) return;
    input.throttlePointer = null;
  }

  window.addEventListener('keydown', e => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'r', 'R', 'm', 'M'].includes(e.key)) e.preventDefault();
    keys.add(e.key);
    startAudio();
    if (e.key === 'r' || e.key === 'R') reset();
    if (e.key === 'm' || e.key === 'M') toggleMute();
  });
  window.addEventListener('keyup', e => keys.delete(e.key));
  window.addEventListener('resize', resize);
  soundBtn.addEventListener('click', () => {
    const wasStarted = audioStarted;
    startAudio();
    if (audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume();
    if (wasStarted) {
      toggleMute();
    } else {
      muted = false;
      if (audio.master) audio.master.gain.setTargetAtTime(0.72, audio.ctx.currentTime, 0.04);
      soundBtn.textContent = '🔊 Son';
    }
  });

  function makeNoiseBuffer(ctx, seconds = 1.25) {
    const sampleRate = ctx.sampleRate;
    const buffer = ctx.createBuffer(1, Math.floor(sampleRate * seconds), sampleRate);
    const data = buffer.getChannelData(0);
    let lastOut = 0;
    for (let i = 0; i < data.length; i++) {
      const white = Math.random() * 2 - 1;
      lastOut = (lastOut + 0.035 * white) / 1.035;
      data[i] = lastOut * 3.2;
    }
    return buffer;
  }

  function startAudio() {
    if (audioStarted) {
      if (audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    audioStarted = true;
    audio.ctx = new AC();
    const ac = audio.ctx;

    audio.master = ac.createGain();
    audio.master.gain.value = 0.72;
    audio.master.connect(ac.destination);

    audio.filter = ac.createBiquadFilter();
    audio.filter.type = 'lowpass';
    audio.filter.frequency.value = 900;
    audio.filter.Q.value = 0.8;
    audio.filter.connect(audio.master);

    audio.engineOsc = ac.createOscillator();
    audio.engineOsc.type = 'sawtooth';
    audio.engineGain = ac.createGain();
    audio.engineGain.gain.value = 0.0001;
    audio.engineOsc.connect(audio.engineGain).connect(audio.filter);
    audio.engineOsc.start();

    audio.engineSub = ac.createOscillator();
    audio.engineSub.type = 'triangle';
    const subGain = ac.createGain();
    subGain.gain.value = 0.055;
    audio.engineSub.connect(subGain).connect(audio.filter);
    audio.engineSub.start();

    audio.propOsc = ac.createOscillator();
    audio.propOsc.type = 'square';
    audio.propGain = ac.createGain();
    audio.propGain.gain.value = 0.0001;
    audio.propOsc.connect(audio.propGain).connect(audio.filter);
    audio.propOsc.start();

    audio.windNoise = ac.createBufferSource();
    audio.windNoise.buffer = makeNoiseBuffer(ac, 1.7);
    audio.windNoise.loop = true;
    const windFilter = ac.createBiquadFilter();
    windFilter.type = 'highpass';
    windFilter.frequency.value = 520;
    audio.windGain = ac.createGain();
    audio.windGain.gain.value = 0.0001;
    audio.windNoise.connect(windFilter).connect(audio.windGain).connect(audio.master);
    audio.windNoise.start();

    audio.rollNoise = ac.createBufferSource();
    audio.rollNoise.buffer = makeNoiseBuffer(ac, 0.8);
    audio.rollNoise.loop = true;
    const rollFilter = ac.createBiquadFilter();
    rollFilter.type = 'bandpass';
    rollFilter.frequency.value = 110;
    rollFilter.Q.value = 0.9;
    audio.rollGain = ac.createGain();
    audio.rollGain.gain.value = 0.0001;
    audio.rollNoise.connect(rollFilter).connect(audio.rollGain).connect(audio.master);
    audio.rollNoise.start();

    audio.stallOsc = ac.createOscillator();
    audio.stallOsc.type = 'sine';
    audio.stallGain = ac.createGain();
    audio.stallGain.gain.value = 0.0001;
    audio.stallOsc.connect(audio.stallGain).connect(audio.master);
    audio.stallOsc.frequency.value = 830;
    audio.stallOsc.start();

    soundBtn.textContent = '🔊 Son';
  }

  function toggleMute() {
    muted = !muted;
    if (audio.master) audio.master.gain.setTargetAtTime(muted ? 0 : 0.72, audio.ctx.currentTime, 0.04);
    soundBtn.textContent = muted ? '🔇 Son' : '🔊 Son';
  }

  function playImpact(strength = 1) {
    if (!audio.ctx || muted) return;
    const ac = audio.ctx;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    const filt = ac.createBiquadFilter();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(70, ac.currentTime);
    osc.frequency.exponentialRampToValueAtTime(28, ac.currentTime + 0.22);
    filt.type = 'lowpass';
    filt.frequency.value = 260;
    gain.gain.setValueAtTime(0.001, ac.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.22 * strength, ac.currentTime + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.34);
    osc.connect(filt).connect(gain).connect(audio.master);
    osc.start();
    osc.stop(ac.currentTime + 0.38);
  }

  function updateAudio(dt) {
    if (!audio.ctx) return;
    const ac = audio.ctx;
    const speed = Math.hypot(plane.vx, plane.vy);
    const rpm = plane.rpm || (C172.idleRpm + (C172.maxRpm - C172.idleRpm) * plane.throttle);
    const load = plane.engineLoad || plane.throttle;
    const rpm01 = clamp((rpm - C172.idleRpm) / (C172.maxRpm - C172.idleRpm), 0, 1.15);
    const firing = rpm / 120; // 4 temps, 4 cylindres : sensation de pulsation basse fréquence
    const prop = rpm / 60;
    audio.engineOsc.frequency.setTargetAtTime(firing * (1.65 + load * 0.18), ac.currentTime, 0.045);
    audio.engineSub.frequency.setTargetAtTime(firing * 0.82, ac.currentTime, 0.065);
    audio.propOsc.frequency.setTargetAtTime(prop * 2.05, ac.currentTime, 0.055);
    audio.engineGain.gain.setTargetAtTime(0.022 + 0.095 * rpm01 + 0.035 * load, ac.currentTime, 0.06);
    audio.propGain.gain.setTargetAtTime(0.004 + 0.028 * rpm01 + 0.012 * clamp(speed / 85, 0, 1), ac.currentTime, 0.06);
    audio.filter.frequency.setTargetAtTime(430 + 1850 * rpm01 + 520 * load + speed * 3.5, ac.currentTime, 0.075);
    audio.windGain.gain.setTargetAtTime(clamp((speed - 20) / 125, 0, 1) * 0.11, ac.currentTime, 0.12);
    audio.rollGain.gain.setTargetAtTime(plane.onGround && speed > 4 ? clamp(speed / 62, 0, 1) * 0.12 : 0.0001, ac.currentTime, 0.04);
    const stallTone = plane.stall && !plane.onGround ? (Math.sin(t * 24) > -0.2 ? 0.13 : 0.001) : 0.001;
    audio.stallGain.gain.setTargetAtTime(stallTone, ac.currentTime, 0.014);
  }

  function spawnSpark(x, y, n = 10, color = '#ffcd6b') {
    for (let i = 0; i < n; i++) {
      particles.push({
        x, y,
        vx: (Math.random() - 0.5) * 70 - plane.vx * 0.1,
        vy: Math.random() * 75 + 25,
        life: 0.45 + Math.random() * 0.55,
        age: 0,
        r: 1.5 + Math.random() * 4,
        color
      });
    }
  }

  function updatePhysics(dt) {
    if (keys.has('ArrowLeft')) input.throttle = clamp(input.throttle - dt * 0.55, 0, 1);
    if (keys.has('ArrowRight')) input.throttle = clamp(input.throttle + dt * 0.55, 0, 1);
    let keyPitch = 0;
    if (keys.has('ArrowUp')) keyPitch -= 1;
    if (keys.has('ArrowDown')) keyPitch += 1;
    if (keyPitch) input.pitch = lerp(input.pitch, keyPitch, 1 - Math.exp(-dt * 8));
    else if (!input.stickPointer) input.pitch = lerp(input.pitch, 0, 1 - Math.exp(-dt * 4.8));

    if (plane.crashed || plane.landed) {
      plane.throttle = lerp(plane.throttle, 0, 1 - Math.exp(-dt * 1.7));
      plane.rpm = lerp(plane.rpm, C172.idleRpm, 1 - Math.exp(-dt * 2));
      plane.vx *= Math.exp(-dt * 1.7);
      plane.vy *= Math.exp(-dt * 2.2);
      updateControlsUI();
      return;
    }

    plane.targetThrottle = input.throttle;
    plane.throttle = lerp(plane.throttle, plane.targetThrottle, 1 - Math.exp(-dt * 1.8));
    plane.elevator = lerp(plane.elevator, input.pitch, 1 - Math.exp(-dt * 5.8));

    const ground = terrainHeight(plane.x);
    const altitude = Math.max(0, plane.y - ground);
    const speed = Math.hypot(plane.vx, plane.vy);
    const flightPath = Math.atan2(plane.vy, Math.max(2, plane.vx));
    plane.aoa = clamp(plane.pitch - flightPath, -12 * DEG, 25 * DEG);
    const absAoa = Math.abs(plane.aoa);
    plane.stallSeverity = smoothstep(C172.stallAoa, C172.criticalAoa + 8 * DEG, absAoa) * smoothstep(22, 45, speed);

    const airspeed = Math.max(0, speed);
    const speedNorm = clamp(airspeed / 75, 0, 1.9);
    const authority = 0.7 + smoothstep(16, 55, airspeed) * 2.1;
    const trimPitch = 2.2 * DEG;
    const targetPitch = clamp(trimPitch + plane.elevator * 16 * DEG - plane.stallSeverity * 7 * DEG, -15 * DEG, 22 * DEG);
    plane.pitchRate += (targetPitch - plane.pitch) * authority * dt;
    plane.pitchRate += clamp(plane.aoa / (18 * DEG), -1, 1) * plane.stallSeverity * -1.25 * dt;
    plane.pitchRate *= Math.exp(-dt * (2.6 + speedNorm * 0.55));
    plane.pitch += plane.pitchRate * dt;
    plane.pitch = clamp(plane.pitch, -22 * DEG, 27 * DEG);

    const forward = { x: Math.cos(plane.pitch), y: Math.sin(plane.pitch) };
    const normal = { x: -Math.sin(plane.pitch), y: Math.cos(plane.pitch) };
    const speedForward = Math.max(0, plane.vx * forward.x + plane.vy * forward.y);
    const climbLoad = clamp(1 - plane.vy / 55, 0.72, 1.18);
    const ramAir = clamp(0.92 + speedForward / 230, 0.92, 1.22);
    const rpmTarget = C172.idleRpm + (C172.maxRpm - C172.idleRpm) * plane.throttle * climbLoad * ramAir;
    plane.rpm = lerp(plane.rpm, clamp(rpmTarget, C172.idleRpm, C172.maxRpm + 120), 1 - Math.exp(-dt * 3.6));
    plane.engineLoad = clamp(plane.throttle * (1.08 - speedForward / 155) + Math.max(0, plane.vy) / 95, 0, 1.15);

    const groundBoost = plane.onGround ? 1.08 : 1;
    const thrust = (14 + 86 * plane.throttle) * groundBoost * clamp(1.08 - speedForward / 185, 0.35, 1.08);
    let ax = forward.x * thrust;
    let ay = forward.y * thrust;

    const aoaLift = clamp(plane.aoa / C172.stallAoa, -0.55, 1.18);
    const cl = (0.22 + 1.18 * aoaLift) * (1 - 0.78 * plane.stallSeverity);
    const lift = speedForward * speedForward * 0.026 * cl;
    ax += normal.x * lift;
    ay += normal.y * lift;
    ay -= 9.81 * 6.2;

    const parasiteDrag = 0.0068 + 0.010 * Math.abs(plane.elevator) + 0.038 * plane.stallSeverity;
    const inducedDrag = Math.max(0, cl) * Math.max(0, cl) * 0.013;
    const drag = parasiteDrag + inducedDrag + 0.003 * plane.throttle;
    ax -= plane.vx * Math.abs(plane.vx) * drag;
    ay -= plane.vy * Math.abs(plane.vy) * drag * 0.34;

    const turbulence = !plane.onGround ? Math.sin(t * 1.5 + plane.x * 0.004) * 1.5 + Math.sin(t * 3.1) * 0.8 : 0;
    ay += turbulence;

    if (plane.onGround) {
      const slope = terrainSlope(plane.x);
      plane.vy = 0;
      plane.y = ground + 4;
      plane.pitch = lerp(plane.pitch, clamp(slope + 1.5 * DEG, -0.08, 0.11), 1 - Math.exp(-dt * 4));
      const rollingFriction = isOnRunway(plane.x) ? 0.18 : 0.72;
      ax -= plane.vx * rollingFriction;
      if (speedForward > C172.rotateSpeed && plane.elevator > 0.32) {
        const rotateLift = (speedForward - C172.rotateSpeed) * plane.elevator * 2.6;
        ay += rotateLift;
      }
      if (ay > 12 && speedForward > C172.rotateSpeed * 1.03 && plane.elevator > 0.24) {
        plane.onGround = false;
        plane.vy = Math.max(5.5, plane.elevator * 12);
        plane.pitch = Math.max(plane.pitch, 5.5 * DEG);
        showToast('Rotation C172 🛫<br/>Vise 120–140 km/h et évite de trop cabrer.', 3);
      }
    }

    plane.vx += ax * dt;
    plane.vy += ay * dt;
    plane.vx = clamp(plane.vx, -18, 142);
    plane.vy = clamp(plane.vy, -96, 82);
    plane.x += plane.vx * dt;
    plane.y += plane.vy * dt;

    const newGround = terrainHeight(plane.x);
    const clearance = plane.y - newGround;
    const onRunway = isOnRunway(plane.x);
    if (clearance <= 4) {
      if (plane.onGround) {
        plane.y = newGround + 4;
        if (plane.vy < 0) plane.vy = 0;
      } else {
        const impact = Math.abs(plane.vy);
        const pitchOk = plane.pitch > -4 * DEG && plane.pitch < 10 * DEG;
        const speedOk = plane.vx > 28 && plane.vx < 76;
        touchdownPulse = 1;
        playImpact(clamp(impact / 36, 0.15, 1));
        spawnSpark(plane.x, newGround + 5, onRunway ? 8 : 20, onRunway ? '#ffe19b' : '#ff667c');
        if (!onRunway || impact > 29 || !pitchOk || !speedOk || plane.stallSeverity > 0.72) {
          plane.crashed = true;
          crashPulse = 1;
          flash = 1;
          playImpact(1.4);
          spawnSpark(plane.x, newGround + 8, 42, '#ff667c');
          showToast('Atterrissage hors domaine C172 💥<br/>Vitesse/pente/assiette trop sévères. R pour recommencer.', 6);
        } else {
          plane.onGround = true;
          plane.y = newGround + 4;
          plane.vy = 0;
          plane.pitchRate = 0;
          if (world.runways[1].x < plane.x && plane.x < world.runways[1].x + world.runways[1].w && plane.vx < 54) {
            plane.landed = true;
            showToast('Mission réussie 🏁✨<br/>Posé C172 propre sur la piste Est !', 9);
          } else if (plane.x > 1200 && onRunway) {
            showToast('Toucher correct 👌<br/>Garde le nez doux et réduis la puissance.', 2.4);
          }
        }
      }
    }

    plane.stall = !plane.onGround && (absAoa > C172.stallAoa || speedForward < 24) && plane.pitch > 7 * DEG;
    if (plane.stall) {
      plane.pitchRate -= dt * (0.55 + plane.stallSeverity * 1.4);
      plane.vy -= dt * (8 + plane.stallSeverity * 24);
    }

    plane.bestAltitude = Math.max(plane.bestAltitude, altitude);
    plane.distanceScore = Math.max(plane.distanceScore, plane.x);

    if (plane.x > 6400 && !plane.landed && !plane.crashed && mission.textContent.indexOf('Approche') < 0) {
      mission.textContent = 'Approche finale piste Est — C172 : 110–125 km/h';
      showToast('Piste Est en vue 🛬<br/>Réduis, stabilise 110–125 km/h, assiette faible.', 4);
    }

    updateControlsUI();
  }

  function updateCamera(dt) {
    const sh = simHeight();
    const speed = Math.hypot(plane.vx, plane.vy);
    const wantedScale = clamp(W / 760, 0.74, 1.42) * clamp(1.18 - speed / 360, 0.78, 1.12);
    camera.scale = lerp(camera.scale, wantedScale, 1 - Math.exp(-dt * 1.8));
    const lookAhead = clamp(plane.vx * 2.4, 70, 360);
    const wantedX = plane.x + lookAhead;
    const wantedY = plane.y + clamp(plane.vy * 1.1, -90, 110) + sh / camera.scale * 0.08;
    camera.x = lerp(camera.x, wantedX, 1 - Math.exp(-dt * 2.2));
    camera.y = lerp(camera.y, wantedY, 1 - Math.exp(-dt * 2.0));
  }

  function updateParticles(dt) {
    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.age += dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vy -= 90 * dt;
      if (p.age >= p.life) particles.splice(i, 1);
    }
  }

  function drawSky() {
    const sh = simHeight();
    const altitude = Math.max(0, plane.y - terrainHeight(plane.x));
    const dayShift = clamp(plane.x / world.finishX, 0, 1);
    const top = lerpColor('#123c78', '#4d2c80', dayShift * 0.65);
    const horizon = lerpColor('#83d8ff', '#ffb56e', dayShift * 0.55);
    const g = ctx.createLinearGradient(0, 0, 0, sh);
    g.addColorStop(0, top);
    g.addColorStop(0.57, horizon);
    g.addColorStop(1, '#e8f8ff');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, sh);

    const sunX = W * (0.12 + dayShift * 0.68);
    const sunY = sh * (0.2 + 0.08 * Math.sin(dayShift * Math.PI));
    const rg = ctx.createRadialGradient(sunX, sunY, 8, sunX, sunY, Math.max(W, sh) * 0.42);
    rg.addColorStop(0, 'rgba(255,245,186,0.95)');
    rg.addColorStop(0.09, 'rgba(255,214,110,0.50)');
    rg.addColorStop(1, 'rgba(255,214,110,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, W, sh);

    const haze = ctx.createLinearGradient(0, sh * 0.45, 0, sh);
    haze.addColorStop(0, 'rgba(255,255,255,0)');
    haze.addColorStop(1, `rgba(255,255,255,${0.12 + clamp(altitude / 2000, 0, 0.18)})`);
    ctx.fillStyle = haze;
    ctx.fillRect(0, sh * 0.45, W, sh * 0.55);
  }

  function lerpColor(a, b, amount) {
    const ah = parseInt(a.replace('#', ''), 16);
    const ar = ah >> 16, ag = ah >> 8 & 0xff, ab = ah & 0xff;
    const bh = parseInt(b.replace('#', ''), 16);
    const br = bh >> 16, bg = bh >> 8 & 0xff, bb = bh & 0xff;
    return '#' + (
      0x1000000 +
      Math.round(ar + amount * (br - ar)) * 0x10000 +
      Math.round(ag + amount * (bg - ag)) * 0x100 +
      Math.round(ab + amount * (bb - ab))
    ).toString(16).slice(1);
  }

  function drawCloud(cx, cy, s, alpha = 0.55) {
    ctx.save();
    ctx.globalAlpha = alpha;
    const g = ctx.createLinearGradient(cx, cy - 30 * s, cx, cy + 28 * s);
    g.addColorStop(0, 'rgba(255,255,255,0.95)');
    g.addColorStop(1, 'rgba(205,232,255,0.68)');
    ctx.fillStyle = g;
    blob(cx - 46 * s, cy + 8 * s, 38 * s, 22 * s);
    blob(cx - 18 * s, cy - 8 * s, 42 * s, 31 * s);
    blob(cx + 26 * s, cy - 2 * s, 52 * s, 28 * s);
    blob(cx + 62 * s, cy + 12 * s, 34 * s, 18 * s);
    ctx.restore();
  }

  function blob(x, y, rx, ry) {
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, TAU);
    ctx.fill();
  }

  function drawBackground() {
    const sh = simHeight();
    drawSky();

    for (let layer = 0; layer < 3; layer++) {
      const depth = [0.16, 0.32, 0.52][layer];
      const amp = [90, 125, 88][layer];
      const base = sh * [0.77, 0.82, 0.88][layer];
      const color = ['rgba(53,85,124,0.40)', 'rgba(38,91,103,0.48)', 'rgba(42,115,88,0.54)'][layer];
      ctx.beginPath();
      ctx.moveTo(0, sh);
      for (let sx = -40; sx <= W + 50; sx += 34) {
        const wx = camera.x + (sx - W * 0.34) / camera.scale;
        const y = base - Math.sin(wx * 0.0018 + layer * 1.7) * amp * 0.55 - Math.sin(wx * 0.0041) * amp * 0.24;
        ctx.lineTo(sx, y + camera.y * depth * 0.035);
      }
      ctx.lineTo(W, sh);
      ctx.closePath();
      ctx.fillStyle = color;
      ctx.fill();
    }

    for (const c of clouds) {
      const x = ((c.x - camera.x * 0.26 + t * c.v) % 9800 + 9800) % 9800 - 700;
      const y = simHeight() * 0.18 + (900 - c.y) * 0.18 + Math.sin(t * 0.35 + c.x) * 8;
      if (x > -180 && x < W + 180) drawCloud(x, y, c.s, c.a);
    }

    for (const b of birds) {
      const sx = worldToScreen(b.x, b.y).x;
      const sy = worldToScreen(b.x, b.y).y;
      if (sx < -50 || sx > W + 50 || sy < 20 || sy > sh - 50) continue;
      const flap = Math.sin(t * 9 + b.phase) * 7 * b.s;
      ctx.strokeStyle = 'rgba(19,34,52,0.58)';
      ctx.lineWidth = 1.6 * b.s;
      ctx.beginPath();
      ctx.moveTo(sx - 10 * b.s, sy);
      ctx.quadraticCurveTo(sx - 4 * b.s, sy - flap, sx, sy);
      ctx.quadraticCurveTo(sx + 4 * b.s, sy - flap, sx + 10 * b.s, sy);
      ctx.stroke();
    }
  }

  function drawTerrain() {
    const sh = simHeight();
    const startX = camera.x - W / camera.scale * 0.6;
    const endX = camera.x + W / camera.scale * 0.9;

    ctx.beginPath();
    let first = true;
    for (let wx = startX; wx <= endX; wx += 18) {
      const p = worldToScreen(wx, terrainHeight(wx));
      if (first) { ctx.moveTo(p.x, p.y); first = false; }
      else ctx.lineTo(p.x, p.y);
    }
    ctx.lineTo(W + 50, sh + 20);
    ctx.lineTo(-50, sh + 20);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, sh * 0.54, 0, sh);
    g.addColorStop(0, '#4baa62');
    g.addColorStop(0.4, '#2f824e');
    g.addColorStop(1, '#1b5639');
    ctx.fillStyle = g;
    ctx.fill();

    ctx.strokeStyle = 'rgba(205,255,198,0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();

    for (const r of world.runways) drawRunway(r);
    drawTrees(startX, endX);
  }

  function drawRunway(r) {
    const y = worldToScreen(r.x, r.y).y;
    const a = worldToScreen(r.x, r.y);
    const b = worldToScreen(r.x + r.w, r.y);
    const h = clamp(22 * camera.scale, 12, 34);
    ctx.save();
    ctx.fillStyle = '#202936';
    roundRect(a.x, y - h * 0.35, b.x - a.x, h, 5);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.74)';
    for (let x = a.x + 34 * camera.scale; x < b.x - 30; x += 92 * camera.scale) {
      roundRect(x, y + h * 0.04, 42 * camera.scale, 3.8, 2);
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(255,221,105,0.85)';
    roundRect(a.x + 8, y - h * 0.28, 6, h * 0.86, 2);
    roundRect(b.x - 14, y - h * 0.28, 6, h * 0.86, 2);
    ctx.fill();
    ctx.font = `${clamp(10 * camera.scale, 8, 13)}px system-ui`;
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.textAlign = 'center';
    ctx.fillText(`PISTE ${r.name.toUpperCase()}`, (a.x + b.x) / 2, y - h * 0.72);
    ctx.restore();
  }

  function drawTrees(startX, endX) {
    for (let wx = Math.floor(startX / 85) * 85; wx < endX; wx += 85) {
      if (isOnRunway(wx)) continue;
      const h = terrainHeight(wx);
      const p = worldToScreen(wx, h);
      const s = clamp(camera.scale * (0.72 + 0.3 * Math.sin(wx)), 0.45, 1.4);
      if (p.x < -20 || p.x > W + 20 || p.y < -20 || p.y > simHeight() + 30) continue;
      ctx.fillStyle = '#5b3623';
      ctx.fillRect(p.x - 2 * s, p.y - 16 * s, 4 * s, 17 * s);
      ctx.fillStyle = wx % 2 ? '#166947' : '#1f7a50';
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 45 * s);
      ctx.lineTo(p.x - 18 * s, p.y - 10 * s);
      ctx.lineTo(p.x + 18 * s, p.y - 10 * s);
      ctx.closePath();
      ctx.fill();
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 31 * s);
      ctx.lineTo(p.x - 15 * s, p.y - 2 * s);
      ctx.lineTo(p.x + 15 * s, p.y - 2 * s);
      ctx.closePath();
      ctx.fill();
    }
  }

  function roundRect(x, y, w, h, r) {
    const rr = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }

  function drawPlane() {
    const p = worldToScreen(plane.x, plane.y + 6);
    const s = clamp(camera.scale * 0.74, 0.62, 1.55);
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(-plane.pitch);

    const glow = ctx.createRadialGradient(-28 * s, 0, 0, -28 * s, 0, 78 * s);
    glow.addColorStop(0, `rgba(84,224,255,${0.12 + plane.throttle * 0.18})`);
    glow.addColorStop(1, 'rgba(84,224,255,0)');
    ctx.fillStyle = glow;
    ctx.fillRect(-100 * s, -70 * s, 150 * s, 140 * s);

    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.ellipse(4 * s, 30 * s, 48 * s, 8 * s, 0, 0, TAU);
    ctx.fill();

    ctx.fillStyle = '#f7f3e9';
    ctx.strokeStyle = '#263342';
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.moveTo(-48 * s, 4 * s);
    ctx.quadraticCurveTo(-28 * s, -16 * s, 30 * s, -11 * s);
    ctx.quadraticCurveTo(55 * s, -7 * s, 65 * s, 1 * s);
    ctx.quadraticCurveTo(49 * s, 12 * s, 8 * s, 14 * s);
    ctx.quadraticCurveTo(-30 * s, 15 * s, -54 * s, 7 * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#72cdf5';
    ctx.beginPath();
    ctx.moveTo(-4 * s, -10 * s);
    ctx.lineTo(24 * s, -9 * s);
    ctx.quadraticCurveTo(16 * s, 3 * s, -9 * s, 2 * s);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = '#253247';
    ctx.beginPath();
    ctx.moveTo(-8 * s, 0);
    ctx.lineTo(-88 * s, -4 * s);
    ctx.lineTo(-94 * s, 7 * s);
    ctx.lineTo(-12 * s, 11 * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#e63b42';
    ctx.fillRect(-67 * s, -4.8 * s, 22 * s, 3.2 * s);
    ctx.fillRect(-70 * s, 8.6 * s, 26 * s, 3 * s);

    ctx.fillStyle = '#f7f3e9';
    ctx.beginPath();
    ctx.moveTo(-44 * s, 5 * s);
    ctx.lineTo(-80 * s, -25 * s);
    ctx.lineTo(-70 * s, 5 * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(-50 * s, 6 * s);
    ctx.lineTo(-83 * s, 24 * s);
    ctx.lineTo(-57 * s, 12 * s);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = '#1b2533';
    ctx.lineWidth = 2.2 * s;
    ctx.beginPath();
    ctx.moveTo(-14 * s, 12 * s);
    ctx.lineTo(-4 * s, 28 * s);
    ctx.lineTo(21 * s, 28 * s);
    ctx.moveTo(-4 * s, 28 * s);
    ctx.lineTo(-16 * s, 28 * s);
    ctx.stroke();
    ctx.fillStyle = '#111a25';
    ctx.beginPath();
    ctx.arc(21 * s, 28 * s, 5.2 * s, 0, TAU);
    ctx.arc(-16 * s, 28 * s, 4.7 * s, 0, TAU);
    ctx.fill();

    const propSpin = plane.throttle * 0.8 + Math.hypot(plane.vx, plane.vy) / 180;
    ctx.save();
    ctx.translate(66 * s, 1 * s);
    ctx.rotate(t * (22 + propSpin * 65));
    ctx.strokeStyle = `rgba(255,255,255,${0.25 + propSpin * 0.32})`;
    ctx.lineWidth = 3 * s;
    ctx.beginPath();
    ctx.moveTo(0, -25 * s);
    ctx.lineTo(0, 25 * s);
    ctx.moveTo(-5 * s, -20 * s);
    ctx.lineTo(5 * s, 20 * s);
    ctx.stroke();
    ctx.restore();

    if (plane.stall) {
      ctx.fillStyle = 'rgba(255,85,106,0.72)';
      ctx.font = `${18 * s}px system-ui`;
      ctx.fillText('⚠️', -8 * s, -38 * s);
    }

    ctx.restore();
  }

  function drawParticles() {
    for (const p of particles) {
      const s = worldToScreen(p.x, p.y);
      const a = 1 - p.age / p.life;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(s.x, s.y, p.r * camera.scale, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawRouteMarkers() {
    const sh = simHeight();
    const r = world.runways[1];
    const a = worldToScreen(r.x + r.w / 2, r.y + 130);
    if (a.x > -80 && a.x < W + 80) {
      ctx.save();
      ctx.globalAlpha = 0.86;
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      ctx.strokeStyle = 'rgba(84,224,255,0.70)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(a.x, a.y, 34 + Math.sin(t * 3) * 4, 0, TAU);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.88)';
      ctx.font = '800 12px system-ui';
      ctx.textAlign = 'center';
      ctx.fillText('PISTE EST', a.x, a.y - 44);
      ctx.restore();
    }

    const remaining = Math.max(0, world.finishX - plane.x);
    ctx.save();
    ctx.fillStyle = 'rgba(7,17,31,0.36)';
    roundRect(12, sh - 46, Math.min(320, W - 24), 30, 14);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.72)';
    ctx.font = '800 12px system-ui';
    ctx.textAlign = 'left';
    ctx.fillText(`Distance piste Est : ${(remaining / 1000).toFixed(1)} km`, 26, sh - 26);
    ctx.restore();
  }

  function drawPanel() {
    const ph = panelHeight();
    const y0 = H - ph;
    ctx.save();
    const g = ctx.createLinearGradient(0, y0, 0, H);
    g.addColorStop(0, 'rgba(15,24,35,0.94)');
    g.addColorStop(1, 'rgba(3,8,14,0.98)');
    ctx.fillStyle = g;
    ctx.fillRect(0, y0, W, ph);
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, y0 + 0.5);
    ctx.lineTo(W, y0 + 0.5);
    ctx.stroke();

    const n = W < 540 ? 4 : 5;
    const gap = W < 540 ? 8 : 18;
    const usable = W - gap * (n + 1);
    const r = clamp(Math.min(usable / n / 2, ph * 0.39), 33, 72);
    const cy = y0 + ph * 0.5;
    const start = (W - ((n - 1) * (2 * r + gap))) / 2;
    const speedKt = Math.hypot(plane.vx, plane.vy) * MS_TO_KT;
    const altitudeM = Math.max(0, plane.y - terrainHeight(plane.x));
    const varioFpm = plane.vy * MS_TO_FPM;

    drawHorizon(start, cy, r);
    drawAirspeedIndicator(start + (2 * r + gap), cy, r, speedKt);
    drawVario(start + 2 * (2 * r + gap), cy, r, varioFpm);
    drawAltimeter(start + 3 * (2 * r + gap), cy, r, altitudeM);
    if (n === 5) drawRpmGauge(start + 4 * (2 * r + gap), cy, r, plane.rpm);

    ctx.fillStyle = 'rgba(255,255,255,0.58)';
    ctx.font = '800 11px system-ui';
    ctx.textAlign = 'center';
    const status = plane.crashed ? 'CRASH' : plane.landed ? 'POSÉ' : plane.stall ? 'DÉCROCHAGE' : plane.onGround ? 'ROULAGE' : 'EN VOL';
    ctx.fillText(`${status} · PWR ${Math.round(plane.throttle * 100)}% · ALT ${Math.round(altitudeM)} m`, W / 2, H - 10);
    ctx.restore();
  }

  function gaugeBase(cx, cy, r, label) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = '#07101b';
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, TAU);
    ctx.fill();
    const rim = ctx.createLinearGradient(-r, -r, r, r);
    rim.addColorStop(0, '#ffffff');
    rim.addColorStop(0.18, '#6d7e8d');
    rim.addColorStop(0.5, '#1a2633');
    rim.addColorStop(1, '#aab6c1');
    ctx.strokeStyle = rim;
    ctx.lineWidth = Math.max(3, r * 0.08);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.font = `900 ${Math.max(8, r * 0.16)}px system-ui`;
    ctx.textAlign = 'center';
    ctx.fillText(label, 0, -r * 0.52);
  }

  function drawGauge(cx, cy, r, label, value, min, max, unit, color) {
    gaugeBase(cx, cy, r, label);
    const start = 135 * DEG;
    const end = 405 * DEG;
    for (let i = 0; i <= 10; i++) {
      const a = start + (end - start) * i / 10;
      const major = i % 2 === 0;
      ctx.strokeStyle = major ? 'rgba(255,255,255,0.86)' : 'rgba(255,255,255,0.42)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78);
      ctx.lineTo(Math.cos(a) * r * 0.90, Math.sin(a) * r * 0.90);
      ctx.stroke();
    }
    const norm = clamp((value - min) / (max - min), 0, 1);
    const a = start + (end - start) * norm;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, r * 0.055);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * r * 0.68, Math.sin(a) * r * 0.68);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.08, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.90)';
    ctx.font = `900 ${Math.max(12, r * 0.22)}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(Math.round(value).toString(), 0, r * 0.38);
    ctx.fillStyle = 'rgba(255,255,255,0.48)';
    ctx.font = `800 ${Math.max(7, r * 0.12)}px system-ui`;
    ctx.fillText(unit, 0, r * 0.58);
    ctx.restore();
  }

  function drawRpmGauge(cx, cy, r, rpm) {
    gaugeBase(cx, cy, r, 'RPM');
    const start = 135 * DEG;
    const end = 405 * DEG;
    const min = 0;
    const max = 3000;
    const angleForRpm = value => start + (end - start) * clamp((value - min) / (max - min), 0, 1);

    function arcZone(fromRpm, toRpm, color, width = 0.09) {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(4, r * width);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.70, angleForRpm(fromRpm), angleForRpm(toRpm));
      ctx.stroke();
    }

    // Tachymètre C172 simplifié : régime de croisière en vert, zone rouge proche/redline.
    arcZone(1900, 2600, 'rgba(92,255,154,0.84)', 0.095);
    arcZone(2700, 3000, 'rgba(255,86,112,0.94)', 0.105);

    for (let value = 0; value <= 3000; value += 250) {
      const a = angleForRpm(value);
      const major = value % 500 === 0;
      ctx.strokeStyle = major ? 'rgba(255,255,255,0.86)' : 'rgba(255,255,255,0.42)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78);
      ctx.lineTo(Math.cos(a) * r * 0.91, Math.sin(a) * r * 0.91);
      ctx.stroke();
      if (major && value > 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.72)';
        ctx.font = `800 ${Math.max(7, r * 0.105)}px system-ui`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(value / 100), Math.cos(a) * r * 0.56, Math.sin(a) * r * 0.56);
      }
    }

    const a = angleForRpm(rpm);
    const color = rpm >= 2700 ? '#ff667c' : rpm >= 1900 ? '#77ffad' : '#ffcd6b';
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, r * 0.055);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * r * 0.68, Math.sin(a) * r * 0.68);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.08, 0, TAU);
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `900 ${Math.max(12, r * 0.20)}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(Math.round(rpm).toString(), 0, r * 0.36);
    ctx.fillStyle = 'rgba(255,255,255,0.50)';
    ctx.font = `800 ${Math.max(7, r * 0.12)}px system-ui`;
    ctx.fillText('tr/min', 0, r * 0.57);
    ctx.restore();
  }

  function drawAirspeedIndicator(cx, cy, r, speedKt) {
    gaugeBase(cx, cy, r, 'BADIN');
    const start = 135 * DEG;
    const end = 405 * DEG;
    const min = 0;
    const max = 140;
    const angleForSpeed = v => start + (end - start) * clamp((v - min) / (max - min), 0, 1);

    function arcZone(fromKt, toKt, color, width = 0.085) {
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(4, r * width);
      ctx.lineCap = 'butt';
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.70, angleForSpeed(fromKt), angleForSpeed(toKt));
      ctx.stroke();
    }

    // Arcs typiques C172 simplifiés : volets blanc, plage normale verte, survitesse rouge.
    arcZone(33, 85, 'rgba(255,255,255,0.88)', 0.075);
    arcZone(44, 127, 'rgba(92,255,154,0.84)', 0.095);
    arcZone(127, 140, 'rgba(255,86,112,0.92)', 0.105);

    for (let kt = 0; kt <= 140; kt += 10) {
      const a = angleForSpeed(kt);
      const major = kt % 20 === 0;
      ctx.strokeStyle = major ? 'rgba(255,255,255,0.86)' : 'rgba(255,255,255,0.42)';
      ctx.lineWidth = major ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78);
      ctx.lineTo(Math.cos(a) * r * 0.91, Math.sin(a) * r * 0.91);
      ctx.stroke();
      if (major && kt > 0) {
        ctx.fillStyle = 'rgba(255,255,255,0.72)';
        ctx.font = `800 ${Math.max(7, r * 0.115)}px system-ui`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(kt), Math.cos(a) * r * 0.57, Math.sin(a) * r * 0.57);
      }
    }

    const a = angleForSpeed(speedKt);
    ctx.strokeStyle = '#54e0ff';
    ctx.lineWidth = Math.max(2, r * 0.055);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * r * 0.68, Math.sin(a) * r * 0.68);
    ctx.stroke();
    ctx.fillStyle = '#54e0ff';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.08, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `900 ${Math.max(12, r * 0.22)}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(Math.round(speedKt).toString(), 0, r * 0.36);
    ctx.fillStyle = 'rgba(255,255,255,0.50)';
    ctx.font = `800 ${Math.max(7, r * 0.12)}px system-ui`;
    ctx.fillText('kt', 0, r * 0.57);
    ctx.restore();
  }

  function drawVario(cx, cy, r, fpm) {
    gaugeBase(cx, cy, r, 'VARIO');
    const maxFpm = 2000;
    const angleForVario = value => -clamp(value / maxFpm, -1, 1) * 90 * DEG;

    ctx.strokeStyle = 'rgba(255,255,255,0.20)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-r * 0.82, 0);
    ctx.lineTo(r * 0.82, 0);
    ctx.stroke();

    for (let v = -2000; v <= 2000; v += 500) {
      const a = angleForVario(v);
      const major = v % 1000 === 0;
      ctx.strokeStyle = v === 0 ? 'rgba(255,255,255,0.92)' : major ? 'rgba(255,255,255,0.70)' : 'rgba(255,255,255,0.38)';
      ctx.lineWidth = v === 0 ? 2.4 : major ? 1.8 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.72, Math.sin(a) * r * 0.72);
      ctx.lineTo(Math.cos(a) * r * 0.90, Math.sin(a) * r * 0.90);
      ctx.stroke();
      if (major) {
        ctx.fillStyle = 'rgba(255,255,255,0.70)';
        ctx.font = `800 ${Math.max(7, r * 0.115)}px system-ui`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = v === 0 ? '0' : `${Math.abs(v / 1000)}`;
        ctx.fillText(label, Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55);
      }
    }

    const a = angleForVario(fpm);
    const color = fpm >= 0 ? '#77ffad' : '#ffcd6b';
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(2, r * 0.055);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(a) * r * 0.68, Math.sin(a) * r * 0.68);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.08, 0, TAU);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.font = `900 ${Math.max(10, r * 0.18)}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(`${Math.round(fpm)}`, 0, r * 0.38);
    ctx.fillStyle = 'rgba(255,255,255,0.50)';
    ctx.font = `800 ${Math.max(7, r * 0.11)}px system-ui`;
    ctx.fillText('ft/mn', 0, r * 0.58);
    ctx.restore();
  }

  function drawAltimeter(cx, cy, r, altitudeM) {
    gaugeBase(cx, cy, r, 'ALTI');
    for (let i = 0; i < 10; i++) {
      const a = (-90 + i * 36) * DEG;
      ctx.strokeStyle = 'rgba(255,255,255,0.76)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.75, Math.sin(a) * r * 0.75);
      ctx.lineTo(Math.cos(a) * r * 0.89, Math.sin(a) * r * 0.89);
      ctx.stroke();
    }
    const hundreds = ((altitudeM % 1000) / 1000) * TAU - Math.PI / 2;
    const thousands = ((altitudeM % 10000) / 10000) * TAU - Math.PI / 2;
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = Math.max(2, r * 0.045);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(hundreds) * r * 0.72, Math.sin(hundreds) * r * 0.72);
    ctx.stroke();
    ctx.strokeStyle = '#ffcd6b';
    ctx.lineWidth = Math.max(3, r * 0.065);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(Math.cos(thousands) * r * 0.48, Math.sin(thousands) * r * 0.48);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.90)';
    ctx.font = `900 ${Math.max(11, r * 0.20)}px ui-monospace, monospace`;
    ctx.textAlign = 'center';
    ctx.fillText(`${Math.round(altitudeM)}`, 0, r * 0.42);
    ctx.fillStyle = 'rgba(255,255,255,0.48)';
    ctx.font = `800 ${Math.max(7, r * 0.12)}px system-ui`;
    ctx.fillText('mètres', 0, r * 0.60);
    ctx.restore();
  }

  function drawHorizon(cx, cy, r) {
    gaugeBase(cx, cy, r, 'HORIZON');

    // gaugeBase laisse le contexte déjà translaté au centre de l'instrument.
    // On dessine donc l'horizon en coordonnées locales autour de (0, 0).
    const inner = r * 0.82;
    const pitchOffset = clamp((plane.pitch / (20 * DEG)) * r * 0.62 + plane.vy * 0.045, -r * 0.68, r * 0.68);

    ctx.save();
    ctx.beginPath();
    ctx.arc(0, 0, inner, 0, TAU);
    ctx.clip();

    // Ciel + sol : nez haut => l'horizon descend, nez bas => il monte.
    const sky = ctx.createLinearGradient(0, -inner, 0, pitchOffset);
    sky.addColorStop(0, '#2f9cff');
    sky.addColorStop(1, '#79caff');
    ctx.fillStyle = sky;
    ctx.fillRect(-inner, -inner, inner * 2, inner + pitchOffset);

    const ground = ctx.createLinearGradient(0, pitchOffset, 0, inner);
    ground.addColorStop(0, '#9b6a38');
    ground.addColorStop(1, '#5d3724');
    ctx.fillStyle = ground;
    ctx.fillRect(-inner, pitchOffset, inner * 2, inner - pitchOffset);

    ctx.strokeStyle = 'rgba(255,255,255,0.94)';
    ctx.lineWidth = Math.max(2, r * 0.035);
    ctx.beginPath();
    ctx.moveTo(-inner, pitchOffset);
    ctx.lineTo(inner, pitchOffset);
    ctx.stroke();

    // Repères de tangage simplifiés.
    ctx.strokeStyle = 'rgba(255,255,255,0.45)';
    ctx.lineWidth = 1;
    for (let deg = -20; deg <= 20; deg += 10) {
      if (deg === 0) continue;
      const y = pitchOffset - (deg / 20) * r * 0.56;
      if (y < -inner || y > inner) continue;
      const half = deg % 20 === 0 ? r * 0.26 : r * 0.18;
      ctx.beginPath();
      ctx.moveTo(-half, y);
      ctx.lineTo(half, y);
      ctx.stroke();
    }
    ctx.restore();

    // Symbole avion fixe au centre.
    ctx.strokeStyle = '#ffcd6b';
    ctx.lineWidth = Math.max(2, r * 0.045);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-r * 0.46, 0);
    ctx.lineTo(-r * 0.16, 0);
    ctx.moveTo(r * 0.16, 0);
    ctx.lineTo(r * 0.46, 0);
    ctx.moveTo(0, -r * 0.07);
    ctx.lineTo(0, r * 0.07);
    ctx.stroke();
    ctx.fillStyle = '#ffcd6b';
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.045, 0, TAU);
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,0.86)';
    ctx.font = `900 ${Math.max(8, r * 0.15)}px system-ui`;
    ctx.textAlign = 'center';
    ctx.fillText('HORIZON', 0, -r * 0.52);

    ctx.restore();
  }

  function drawVignette() {
    const sh = simHeight();
    const g = ctx.createRadialGradient(W / 2, sh * 0.43, Math.min(W, sh) * 0.2, W / 2, sh * 0.42, Math.max(W, sh) * 0.7);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(0,0,0,0.25)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, sh);
    if (flash > 0) {
      ctx.fillStyle = `rgba(255,80,92,${flash * 0.32})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (touchdownPulse > 0) {
      ctx.fillStyle = `rgba(255,255,255,${touchdownPulse * 0.18})`;
      ctx.fillRect(0, 0, W, H);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, W, H);
    drawBackground();
    drawRouteMarkers();
    drawTerrain();
    drawParticles();
    drawPlane();
    drawVignette();
    drawPanel();
  }

  function loop(now) {
    let dt = Math.min(0.033, (now - last) / 1000 || 0.016);
    last = now;
    t += dt;
    hideToastSoon(dt);
    updatePhysics(dt);
    updateCamera(dt);
    updateParticles(dt);
    updateAudio(dt);
    flash = Math.max(0, flash - dt * 1.4);
    touchdownPulse = Math.max(0, touchdownPulse - dt * 2.8);
    crashPulse = Math.max(0, crashPulse - dt * 0.8);
    draw();
    requestAnimationFrame(loop);
  }

  resize();
  initDecor();
  updateControlsUI();
  requestAnimationFrame(loop);
})();
