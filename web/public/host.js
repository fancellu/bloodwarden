// Runs the game's WebAssembly module: hands it WebGL2, Web Audio and localStorage, collects the
// controls, and calls it once per frame. The graphics quality logic is in quality.js.
"use strict";

const canvas = document.getElementById("game");
const gl = canvas.getContext("webgl2", {
  alpha: false,
  antialias: false,
  depth: false,
  powerPreference: "high-performance",
});

let wasm = null;
// The module's memory can move whenever it grows, so views of it are made fresh for every call.
// Addresses arrive as signed numbers.
const bytes = (at, n) => new Uint8Array(wasm.memory.buffer, at >>> 0, n >>> 0);
const floats = (at, n) => new Float32Array(wasm.memory.buffer, at >>> 0, n >>> 0);
const text = (at, n) => new TextDecoder().decode(bytes(at, n));

let stopped = false;
// Shows why the game cannot go on, and keeps the first reason if more follow.
function fail(why) {
  if (stopped) return;
  stopped = true;
  const box = document.getElementById("loading");
  box.classList.remove("done");
  box.classList.add("failed");
  box.setAttribute("role", "alert");
  box.innerHTML = "<b>BLOODWARDEN</b>";
  box.append(why);
}

// --- Graphics -------------------------------------------------------------------------------------

// Everything made on the graphics card, by the number the game knows it by.
let made = new Map();
let nextName = 1;
let current = null;
let canGlow = false;
const VERTEX_BYTES = 36;

function name(thing) {
  made.set(nextName, thing);
  return nextName++;
}

function startGraphics() {
  made = new Map();
  current = null;
  // Without floating-point targets there is no glow, and the game is drawn in its "lite" mode.
  canGlow = !!gl.getExtension("EXT_color_buffer_float");
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.bindVertexArray(gl.createVertexArray());
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.vertexAttribPointer(0, 3, gl.FLOAT, false, VERTEX_BYTES, 0);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, VERTEX_BYTES, 12);
  gl.vertexAttribPointer(2, 4, gl.FLOAT, false, VERTEX_BYTES, 20);
  for (let i = 0; i < 3; i++) gl.enableVertexAttribArray(i);
}

function texture(kind) {
  const t = gl.createTexture();
  gl.bindTexture(kind, t);
  gl.texParameteri(kind, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(kind, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(kind, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(kind, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function shader(kind, source) {
  const s = gl.createShader(kind);
  gl.shaderSource(s, "#version 300 es\nprecision highp float;\nprecision highp sampler3D;\n" + source);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(gl.getShaderInfoLog(s));
  return s;
}

const graphics = {
  js_program(va, vn, fa, fn) {
    const p = gl.createProgram();
    gl.attachShader(p, shader(gl.VERTEX_SHADER, text(va, vn)));
    gl.attachShader(p, shader(gl.FRAGMENT_SHADER, text(fa, fn)));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(gl.getProgramInfoLog(p));
    gl.useProgram(p);
    gl.uniform1i(gl.getUniformLocation(p, "u_tex0"), 0);
    gl.uniform1i(gl.getUniformLocation(p, "u_tex1"), 1);
    return name({ program: p, place: gl.getUniformLocation(p, "u_place") });
  },
  js_target(w, h, format) {
    const t = texture(gl.TEXTURE_2D);
    const [inner, shape, of] = [
      [gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT],
      [gl.R11F_G11F_B10F, gl.RGB, gl.HALF_FLOAT],
      [gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE],
    ][format];
    gl.texImage2D(gl.TEXTURE_2D, 0, inner, w, h, 0, shape, of, null);
    const frame = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return name({ texture: t, kind: gl.TEXTURE_2D, frame });
  },
  js_drop_target(id) {
    const t = made.get(id);
    made.delete(id);
    if (!t) return;
    gl.deleteFramebuffer(t.frame);
    gl.deleteTexture(t.texture);
  },
  js_atlas(size) {
    const t = texture(gl.TEXTURE_2D);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, size, size);
    return name({ texture: t, kind: gl.TEXTURE_2D });
  },
  js_patch(id, x, y, w, h, at, n) {
    gl.bindTexture(gl.TEXTURE_2D, made.get(id).texture);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RED, gl.UNSIGNED_BYTE, bytes(at, n));
  },
  js_table(size, at, n) {
    const t = texture(gl.TEXTURE_3D);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA16F, size, size, size, 0, gl.RGBA, gl.FLOAT, floats(at, n));
    return name({ texture: t, kind: gl.TEXTURE_3D });
  },
  js_clear() {
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
  },
  js_begin(id, w, h) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, id ? made.get(id).frame : null);
    gl.viewport(0, 0, w, h);
  },
  js_use_program(id) {
    current = made.get(id);
    gl.useProgram(current.program);
  },
  js_bind(unit, id) {
    const t = made.get(id);
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(t.kind, t.texture);
    gl.activeTexture(gl.TEXTURE0);
  },
  js_place(x, y, z, w) {
    gl.uniform4f(current.place, x, y, z, w);
  },
  js_blend(mode, k) {
    if (mode === 0) return gl.disable(gl.BLEND);
    gl.enable(gl.BLEND);
    if (mode === 1) return gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.blendColor(k, k, k, k);
    gl.blendFunc(gl.CONSTANT_COLOR, gl.ONE_MINUS_CONSTANT_COLOR);
  },
  js_draw(at, n) {
    if (!n) return;
    gl.bufferData(gl.ARRAY_BUFFER, bytes(at, n * VERTEX_BYTES), gl.STREAM_DRAW);
    gl.drawArrays(gl.TRIANGLES, 0, n);
  },
  js_fill() {
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  },
};

// --- Sound ----------------------------------------------------------------------------------------

// The browser mixes on its own thread, so a slow frame can delay a sound but never break one up.
const RATE = 22050;
const Audio = window.AudioContext || window.webkitAudioContext;
let speakers = null;
try {
  if (Audio) speakers = new Audio();
} catch (e) {
  console.warn("The game will be silent:", e);
}
const recordings = [];
let rumble = null;

function recording(at, n) {
  const b = speakers.createBuffer(1, n, RATE);
  b.getChannelData(0).set(floats(at, n));
  return b;
}

function start(buffer, volume, loop) {
  const source = speakers.createBufferSource();
  const gain = speakers.createGain();
  source.buffer = buffer;
  source.loop = loop;
  gain.gain.value = volume;
  source.connect(gain).connect(speakers.destination);
  source.start();
  return gain;
}

const sound = {
  js_load(slot, at, n) {
    if (speakers) recordings[slot] = recording(at, n);
  },
  js_play(slot, volume) {
    // Until the first key press or tap the browser keeps audio suspended, and anything started now
    // would all play at once when it resumes.
    if (speakers && speakers.state === "running") start(recordings[slot], volume, false);
  },
  js_start_loop(at, n) {
    if (speakers) rumble = start(recording(at, n), 0, true).gain;
  },
  js_loop_volume(volume) {
    if (rumble) rumble.value = volume;
  },
};

// Browsers only allow sound after the player has done something on the page. Gamepad buttons do not
// count in most of them, so someone playing with a controller is told while the sound is waiting.
const hint = document.getElementById("hint");
function wakeSpeakers() {
  if (speakers && speakers.state !== "running") speakers.resume().catch(() => {});
}
function showHint() {
  hint.hidden = !wasm || !speakers || speakers.state === "running";
}
if (speakers) speakers.addEventListener("statechange", showHint);
// The start of a touch does not count for browsers, only its end, so listening for it would not help.
// These stay for good: a phone can suspend audio again later, for example during a call.
for (const e of ["click", "mousedown", "pointerup", "touchend", "keydown", "keyup"]) {
  document.addEventListener(e, wakeSpeakers);
}

// --- Best score -----------------------------------------------------------------------------------

const KEY = "bloodwarden.best";
const storage = {
  js_read(at, room) {
    try {
      const saved = new TextEncoder().encode(localStorage.getItem(KEY) || "");
      if (saved.length > room) return 0;
      bytes(at, room).set(saved);
      return saved.length;
    } catch (e) {
      return 0;
    }
  },
  js_write(at, n) {
    try {
      localStorage.setItem(KEY, text(at, n));
    } catch (e) {}
  },
  js_now: () => Date.now() / 1000,
};

// --- Controls -------------------------------------------------------------------------------------

// One bit per control, in the order `Buttons.from_bits` in input.blood unpacks them.
const [LEFT, RIGHT, UP, DOWN, FIRE, SPRINT, MISSILE, BOMB, PAUSE, ENTER] = Array.from({ length: 10 }, (_, i) => 1 << i);
const KEYS = {
  ArrowLeft: LEFT, KeyA: LEFT, ArrowRight: RIGHT, KeyD: RIGHT, ArrowUp: UP, KeyW: UP, ArrowDown: DOWN, KeyS: DOWN,
  Space: FIRE, ShiftLeft: SPRINT, ShiftRight: SPRINT, KeyX: MISSILE, KeyB: BOMB, KeyP: PAUSE, Enter: ENTER,
};
const held = new Set();
let tapped = 0;

window.addEventListener("keydown", (e) => {
  const bit = KEYS[e.code];
  if (!bit || e.ctrlKey || e.metaKey || e.altKey) return;
  e.preventDefault();
  if (!e.repeat) tapped |= bit;
  held.add(e.code);
});
window.addEventListener("keyup", (e) => held.delete(e.code));
// A Mac never says that a key was let go while Command was held.
window.addEventListener("keyup", (e) => e.key === "Meta" && held.clear());

const fingers = new Map();
// Safari's own touch numbers can be huge or negative, which the game's numbers cannot hold.
let nextFinger = 1;
function touched(e) {
  e.preventDefault();
  for (const t of e.changedTouches) {
    const old = fingers.get(t.identifier);
    if (e.type === "touchstart") fingers.set(t.identifier, { id: nextFinger++, x: t.clientX, y: t.clientY, fresh: true, gone: false });
    else if (!old) continue;
    else if (e.type === "touchmove") Object.assign(old, { x: t.clientX, y: t.clientY });
    // A tap shorter than a frame still has to be seen by the next one.
    else if (old.fresh) old.gone = true;
    else fingers.delete(t.identifier);
  }
}
for (const e of ["touchstart", "touchmove", "touchend", "touchcancel"]) {
  canvas.addEventListener(e, touched, { passive: false });
}

// Whatever happens next happens somewhere else, so nothing is held any more.
function letGo() {
  held.clear();
  fingers.clear();
}
window.addEventListener("blur", letGo);
document.addEventListener("visibilitychange", letGo);

// Standard gamepad layout.
const PAD = [[0, FIRE], [1, BOMB], [2, MISSILE], [5, SPRINT], [9, PAUSE], [12, UP], [13, DOWN], [14, LEFT], [15, RIGHT]];
function readPads() {
  const out = [];
  for (const pad of navigator.getGamepads ? navigator.getGamepads() : []) {
    let bits = 0;
    if (pad) for (const [i, bit] of PAD) if (pad.buttons[i] && pad.buttons[i].pressed) bits |= bit;
    // A pad that is not there keeps its place, with nothing held.
    out.push(bits, pad ? pad.axes[0] || 0 : 0, pad ? -(pad.axes[1] || 0) : 0);
  }
  return out;
}

// In case this browser does let a gamepad turn on the sound.
setInterval(() => {
  if (!speakers || speakers.state === "running" || !navigator.getGamepads) return;
  for (const pad of navigator.getGamepads()) if (pad && pad.buttons.some((b) => b.pressed)) return wakeSpeakers();
}, 250);

// --- The game -------------------------------------------------------------------------------------

const ROOM = 256; // numbers for pads, and as many for fingers

async function run() {
  if (!gl) return fail("This game needs a browser with WebGL2.");
  let game = null;
  let lost = false;
  // Listening from the start: a loss while loading has to be answered too, or it is for good.
  canvas.addEventListener("webglcontextlost", (e) => {
    e.preventDefault();
    lost = true;
  });
  canvas.addEventListener("webglcontextrestored", () => {
    startGraphics();
    if (game !== null) wasm.game_graphics_lost(game);
    lost = false;
  });
  const imports = { env: { ...graphics, ...sound, ...storage } };
  const response = await fetch("bloodwarden.wasm");
  if (!response.ok) throw new Error("the server answered " + response.status);
  const { instance } = await WebAssembly.instantiate(await response.arrayBuffer(), imports);
  wasm = instance.exports;
  if (wasm.__wasm_call_ctors) wasm.__wasm_call_ctors();
  startGraphics();
  game = wasm.game_open(new URLSearchParams(location.search).has("demo") ? 1 : 0);
  const scratch = wasm.blood_alloc(ROOM * 8, 16) >>> 0;
  if (!scratch) return fail("There is not enough memory.");

  let last = performance.now();
  function frame(now) {
    if (stopped) return;
    requestAnimationFrame(frame);
    const dt = Math.max(0, now - last) / 1000;
    last = now;
    if (lost) return;

    // Quality settings shrink the stage and stretch it back, so measure what is really on screen.
    const stage = canvas.parentElement;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(stage.clientWidth * dpr));
    const h = Math.max(1, Math.round(stage.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    const box = canvas.getBoundingClientRect();
    const scale = w / Math.max(1, box.width);

    let keys = 0;
    for (const k of held) keys |= KEYS[k];
    const pads = readPads().slice(0, ROOM);
    const touches = [];
    for (const [key, f] of fingers) {
      touches.push(f.id, (f.x - box.left) * scale, (f.y - box.top) * scale, f.fresh ? 1 : 0);
      f.fresh = false;
      if (f.gone) fingers.delete(key);
    }
    floats(scratch, ROOM).set(pads);
    floats(scratch + ROOM * 4, ROOM).set(touches.slice(0, ROOM));
    const lite = window.bloodwardenLite || !canGlow ? 1 : 0;
    const tap = tapped;
    tapped = 0;
    wasm.game_frame(game, dt, w, h, scale, lite, keys, tap, scratch, pads.length, scratch + ROOM * 4, Math.min(ROOM, touches.length));
  }
  requestAnimationFrame(frame);
  document.getElementById("loading").classList.add("done");
  canvas.focus();
  showHint();
  window.dispatchEvent(new Event("bloodwarden-started"));
}

window.addEventListener("error", (e) => fail("The game has stopped: " + e.message));
run().catch((e) => {
  console.error(e);
  fail("The game could not start: " + e.message);
});
