import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";

import { CityShaderEngine } from "./shaders.js";
import { CitySkyAtmosphere } from "./sky.js";
import { WorldChunkManager, CHUNK_SIZE } from "./chunker.js";
import {
  loadInstancedTrees,
  loadInstancedVehicles,
  loadInstancedExpansionBlocks,
  loadInstancedTrains,
} from "./instances.js?v=74b";

const ASSET_VER = "v74b";
const withVer = (u) => (u ? `${u}${u.includes("?") ? "&" : "?"}v=${ASSET_VER}` : u);

// =========================================================================
// DOM REFERENCES
// =========================================================================
const canvas = document.getElementById("city-canvas");
const loadingOverlay = document.getElementById("loading-overlay");
const bootProgress = document.getElementById("boot-progress");
const loadingStatus = document.getElementById("loading-status");
const streamBadge = document.getElementById("stream-badge");
const statsLine = document.getElementById("stats-line");
const vpCountEl = document.getElementById("vp-count");
const vpCategoryBar = document.getElementById("vp-category-bar");
const vpListEl = document.getElementById("vp-list");
const layerListEl = document.getElementById("layer-list");

const sliderNight = document.getElementById("slider-night");
const valNight = document.getElementById("val-night");
const sliderSun = document.getElementById("slider-sun");
const valSun = document.getElementById("val-sun");
const sliderSunElev = document.getElementById("slider-sunelev");
const valSunElev = document.getElementById("val-sunelev");
const sliderBloom = document.getElementById("slider-bloom");
const valBloom = document.getElementById("val-bloom");
const sliderFlySpeed = document.getElementById("slider-flyspeed");
const valFlySpeed = document.getElementById("val-flyspeed");
const sliderLod = document.getElementById("slider-lod");
const valLod = document.getElementById("val-lod");
const chkFog = document.getElementById("chk-fog");
const chkBloom = document.getElementById("chk-bloom");
const chkChunkGrid = document.getElementById("chk-chunk-grid");
const chkAutoRd = document.getElementById("chk-auto-rd");

const btnModeOrbit = document.getElementById("btn-mode-orbit");
const btnModeFly = document.getElementById("btn-mode-fly");
const btnTour = document.getElementById("btn-tour");
const btnToggleHud = document.getElementById("btn-toggle-hud");
const btnRestoreHud = document.getElementById("btn-restore-hud");
const btnOpenHelp = document.getElementById("btn-open-help");
const helpDialog = document.getElementById("help-dialog");

const teleCoords = document.getElementById("tele-coords");
const teleFocus = document.getElementById("tele-focus");
const teleHint = document.getElementById("tele-hint");
const teleFps = document.getElementById("tele-fps");
const perfDetail = document.getElementById("perf-detail");

// =========================================================================
// CORE THREE.JS RENDERER, COMPOSER & SCENE
// Hardware Early-Z enabled (dynamic near/far prevents Z-fighting AND unlocks crisp PCFSoftShadowMap!)
// =========================================================================
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: true,
  powerPreference: "high-performance",
  logarithmicDepthBuffer: false,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.shadowMap.autoUpdate = false; // Dirty-flag shadow caching: 0 shadow cost on steady frames!
renderer.shadowMap.needsUpdate = true;
renderer.info.autoReset = false;

const scene = new THREE.Scene();
scene.environmentIntensity = 0.85;

const camera = new THREE.PerspectiveCamera(46, window.innerWidth / window.innerHeight, 3.0, 48000);
camera.position.set(-235, 175, 1180);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.065;
controls.maxDistance = 32000;
controls.minDistance = 8;
controls.maxPolarAngle = Math.PI * 0.495; // Prevent camera clipping below ocean plane
controls.screenSpacePanning = false;
controls.target.set(10, 215, 310);
controls.update();

// Post-processing pipeline (quarter-res UnrealBloomPass — active ONLY at dusk/night so bright daytime renders directly to screen!)
const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(Math.floor(window.innerWidth * 0.35), Math.floor(window.innerHeight * 0.35)),
  0.36,
  0.42,
  0.88
);
const outputPass = new OutputPass();
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(outputPass);

// Draco-enabled GLTF Loader (100% self-contained local WASM decoder for both local & GitHub Pages!)
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath("./vendor/three/examples/jsm/libs/draco/gltf/");
const gltfLoader = new GLTFLoader();
gltfLoader.setDRACOLoader(dracoLoader);

// Atmosphere, Sky & Minecraft-Style 1km World Chunk Manager
const sky = new CitySkyAtmosphere(scene, renderer);
const chunkManager = new WorldChunkManager(scene);

// State
let shaderEngine = null;
let sceneManifest = null;
const layerGroups = new Map();     // groupKey -> { group: THREE.Group, label, bytes, defaultVisible, checkbox }
const modelObjects = new Map();    // modelId -> THREE.Object3D
const lodControllers = [];         // Spatial LOD systems with updateLOD(cameraPos, renderDist)
let currentNightFactor = 0.0;
let bloomUserStrength = 0.36;
let bloomEnabled = true;
let renderChunks = 8;              // Minecraft-style Render Distance in 1km chunks (2..32)
let renderDistanceMeters = renderChunks * CHUNK_SIZE;
let navMode = "orbit"; // "orbit" | "fly"
let flySpeed = 450;
let activeCategory = "全部";
let activeViewpointId = "cbd_twintowers";

// Smooth camera + atmosphere transition state
let camAnim = null;
let tourActive = false;
let tourIndex = 0;
let tourTimer = 0;

// Free-Fly keyboard & mouse look state
const pressedKeys = new Set();
let flyPointerDown = false;
let flyLastX = 0;
let flyLastY = 0;
const flyEuler = new THREE.Euler(0, 0, 0, "YXZ");

// =========================================================================
// UI HELPERS (Modern Web Guidance slider progress sync)
// =========================================================================
function syncSliderCSS(el) {
  el.style.setProperty("--attr-min", el.min || "0");
  el.style.setProperty("--attr-max", el.max || "1");
  el.style.setProperty("--control-value", el.value);
}

function formatNightLabel(nf) {
  const pct = Math.round(nf * 100);
  if (nf < 0.14) return `日间 ${pct}%`;
  if (nf < 0.44) return `黄金时刻 ${pct}%`;
  if (nf < 0.78) return `蓝调黄昏 ${pct}%`;
  return `万家灯火 ${pct}%`;
}

function applyNightFactor(nf, syncUI = true) {
  currentNightFactor = THREE.MathUtils.clamp(nf, 0, 1);
  sky.setNightFactor(currentNightFactor);
  if (shaderEngine) {
    shaderEngine.setNightFactor(currentNightFactor);
    shaderEngine.setSunDirection(sky.sunDir);
  }
  // Rich Sky PMREM reflections by day, subtle indigo twilight shimmer at night
  scene.environmentIntensity = THREE.MathUtils.lerp(0.95, 0.35, currentNightFactor);
  renderer.toneMappingExposure = THREE.MathUtils.lerp(1.04, 1.02, currentNightFactor);

  // Daytime Fast Path: bypass 10-pass HalfFloat Bloom completely in bright daylight (nf <= 0.24),
  // smoothly ramping crisp neon/ribbon bloom only during twilight & night!
  const bloomRamp = THREE.MathUtils.smoothstep(currentNightFactor, 0.24, 0.78);
  bloomPass.strength = bloomEnabled ? bloomUserStrength * 0.90 * bloomRamp : 0;
  bloomPass.threshold = THREE.MathUtils.lerp(1.05, 0.84, currentNightFactor);

  if (syncUI) {
    sliderNight.value = currentNightFactor.toFixed(2);
    syncSliderCSS(sliderNight);
    const label = formatNightLabel(currentNightFactor);
    valNight.textContent = label;
    sliderNight.setAttribute("aria-valuetext", label);

    document.querySelectorAll("[data-time-preset]").forEach((btn) => {
      const p = Number(btn.dataset.timePreset);
      btn.classList.toggle("is-active", Math.abs(p - currentNightFactor) < 0.08);
    });
  }
}

function applyRenderChunks(chunks, syncUI = true) {
  renderChunks = THREE.MathUtils.clamp(Math.round(chunks), 2, 32);
  renderDistanceMeters = renderChunks * CHUNK_SIZE;
  if (syncUI) {
    sliderLod.value = String(renderChunks);
    syncSliderCSS(sliderLod);
    valLod.textContent = `${renderChunks} 区块 · ${renderChunks}km`;
    sliderLod.setAttribute("aria-valuetext", `${renderChunks}个区块，${renderChunks}公里`);
    document.querySelectorAll("[data-rd-preset]").forEach((b) => {
      b.classList.toggle("is-active", Number(b.dataset.rdPreset) === renderChunks);
    });
  }
  updateDynamicCameraClipAndLOD();
}

function flyToViewpoint(vp, durationSec = 1.8) {
  if (!vp) return;
  activeViewpointId = vp.id;
  teleFocus.textContent = vp.title;
  highlightActiveViewpoint();

  // Auto-expand render distance cleanly when jumping to ultra-wide 24km panoramas (if checkbox enabled)
  if (chkAutoRd && chkAutoRd.checked && (vp.id === "full_day" || vp.id === "full_night") && renderChunks < 22) {
    applyRenderChunks(22, true);
  }

  const startPos = camera.position.clone();
  const endPos = new THREE.Vector3(...vp.position);
  const startTgt = controls.target.clone();
  const endTgt = new THREE.Vector3(...vp.target);

  camAnim = {
    elapsed: 0,
    duration: durationSec,
    startPos,
    endPos,
    startTgt,
    endTgt,
    startNight: currentNightFactor,
    endNight: vp.nightFactor !== undefined ? vp.nightFactor : currentNightFactor,
  };
}

function setNavMode(mode) {
  navMode = mode;
  const isFly = mode === "fly";
  controls.enabled = !isFly;
  btnModeOrbit.classList.toggle("is-active", !isFly);
  btnModeOrbit.setAttribute("aria-pressed", String(!isFly));
  btnModeFly.classList.toggle("is-active", isFly);
  btnModeFly.setAttribute("aria-pressed", String(isFly));

  if (isFly) {
    flyEuler.setFromQuaternion(camera.quaternion, "YXZ");
    teleHint.textContent = "WASD 飞行 · Q/E 升降 · 按住左键转向 · Shift 3倍加速 · 按 F 返回轨道";
  } else {
    // Place Orbit target cleanly in front of current camera direction
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion);
    controls.target.copy(camera.position).addScaledVector(forward, 380);
    controls.update();
    teleHint.textContent = "左键旋转 · 右键平移 · 滚轮缩放 · 双击建筑聚焦 · 按 F 切换飞行";
  }
}

function setRenderMode(mode) {
  document.querySelectorAll("[data-render-mode]").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.renderMode === mode);
  });

  const showMallsInt = mode === "STREET_MALL";
  const showMetro = mode === "PLANNING";

  setLayerVisible("malls_int", showMallsInt);
  setLayerVisible("metro_ug", showMetro);
  if (shaderEngine) {
    shaderEngine.setPlanningXray(showMetro);
  }
  sky.markShadowsDirty();
}

function getOrCreateLayer(groupKey, label, defaultVisible = true) {
  if (layerGroups.has(groupKey)) return layerGroups.get(groupKey);
  const group = new THREE.Group();
  group.name = `Layer_${groupKey}`;
  group.visible = defaultVisible;
  scene.add(group);
  const entry = { key: groupKey, group, label, bytes: 0, defaultVisible, checkbox: null, sizeEl: null };
  layerGroups.set(groupKey, entry);
  return entry;
}

function setLayerVisible(groupKey, visible) {
  const entry = layerGroups.get(groupKey);
  if (!entry) return;
  entry.group.visible = visible;
  if (entry.checkbox) entry.checkbox.checked = visible;
}

function renderLayerChecklist() {
  layerListEl.innerHTML = "";
  const ordered = [
    "cbd", "env", "infra", "scenics", "malls", "urban", "ports",
    "suburbs", "airport", "expansion", "rail", "trees", "vehicles",
    "malls_int", "metro_ug",
  ];
  for (const key of ordered) {
    const entry = layerGroups.get(key);
    if (!entry) continue;
    const li = document.createElement("li");
    li.className = "layer-item";
    const lbl = document.createElement("label");
    lbl.className = "layer-toggle";
    const left = document.createElement("span");
    left.className = "layer-toggle-left";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = entry.group.visible;
    cb.addEventListener("change", () => {
      entry.group.visible = cb.checked;
      if (key === "metro_ug" && shaderEngine) {
        shaderEngine.setPlanningXray(cb.checked);
      }
      sky.markShadowsDirty();
    });
    const text = document.createElement("span");
    text.textContent = entry.label;
    left.append(cb, text);

    const sz = document.createElement("span");
    sz.className = "layer-size";
    sz.textContent = entry.bytes > 0 ? `${(entry.bytes / 1024 / 1024).toFixed(2)} MB` : "载入中";

    lbl.append(left, sz);
    li.append(lbl);
    layerListEl.append(li);
    entry.checkbox = cb;
    entry.sizeEl = sz;
  }
}

// =========================================================================
// VIEWPOINTS UI
// =========================================================================
function buildViewpointsUI(viewpoints) {
  vpCountEl.textContent = String(viewpoints.length);
  const categories = ["全部", ...new Set(viewpoints.map((v) => v.category))];

  vpCategoryBar.innerHTML = "";
  for (const cat of categories) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "cat-btn" + (cat === activeCategory ? " is-active" : "");
    btn.textContent = cat;
    btn.addEventListener("click", () => {
      activeCategory = cat;
      vpCategoryBar.querySelectorAll(".cat-btn").forEach((b) =>
        b.classList.toggle("is-active", b.textContent === cat)
      );
      renderViewpointList(viewpoints);
    });
    vpCategoryBar.append(btn);
  }
  renderViewpointList(viewpoints);
}

function renderViewpointList(viewpoints) {
  vpListEl.innerHTML = "";
  const filtered = activeCategory === "全部"
    ? viewpoints
    : viewpoints.filter((v) => v.category === activeCategory);

  for (const vp of filtered) {
    const li = document.createElement("li");
    li.className = "vp-item";
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "vp-btn" + (vp.id === activeViewpointId ? " is-active" : "");
    btn.dataset.vpId = vp.id;

    const title = document.createElement("span");
    title.className = "vp-btn-title";
    title.textContent = vp.title;

    const meta = document.createElement("span");
    meta.className = "vp-btn-meta";
    meta.textContent = vp.nightFactor >= 0.7 ? "夜" : (vp.nightFactor >= 0.15 ? "暮" : "昼");

    btn.append(title, meta);
    btn.addEventListener("click", () => {
      stopTour();
      if (navMode === "fly") setNavMode("orbit");
      flyToViewpoint(vp, 1.8);
    });
    li.append(btn);
    vpListEl.append(li);
  }
}

function highlightActiveViewpoint() {
  vpListEl.querySelectorAll(".vp-btn").forEach((b) => {
    b.classList.toggle("is-active", b.dataset.vpId === activeViewpointId);
  });
}

// =========================================================================
// AUTO-TOUR MODE
// =========================================================================
const TOUR_IDS = [
  "cbd_twintowers",
  "bayfront_skyline",
  "central_axis",
  "airport_4f",
  "botanical_day",
  "fantasy_castle",
  "cloudcliff",
  "v74_observatory",
  "v74_north_river",
  "v74_west_tech",
  "st01_north",
  "cbd_night",
  "full_night",
];

function startTour() {
  if (!sceneManifest) return;
  tourActive = true;
  tourTimer = 0;
  btnTour.setAttribute("aria-pressed", "true");
  btnTour.textContent = "■ 停止巡航";
  if (navMode === "fly") setNavMode("orbit");
  const vp = sceneManifest.viewpoints.find((v) => v.id === TOUR_IDS[tourIndex % TOUR_IDS.length]);
  if (vp) flyToViewpoint(vp, 2.4);
}

function stopTour() {
  if (!tourActive) return;
  tourActive = false;
  btnTour.setAttribute("aria-pressed", "false");
  btnTour.innerHTML = '<span aria-hidden="true">▶</span> 自动巡航';
}

// =========================================================================
// DOUBLE-CLICK RAYCAST FOCUS
// =========================================================================
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

canvas.addEventListener("dblclick", (ev) => {
  if (navMode === "fly") return;
  stopTour();
  const rect = canvas.getBoundingClientRect();
  ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
  ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
  raycaster.setFromCamera(ndc, camera);

  // Intersect primary structural modules (skip sky dome and instanced trees for snappy response)
  const targets = [];
  for (const key of ["cbd", "env", "infra", "scenics", "malls", "urban", "ports", "suburbs", "airport", "rail"]) {
    const entry = layerGroups.get(key);
    if (entry && entry.group.visible) targets.push(entry.group);
  }
  const hits = raycaster.intersectObjects(targets, true);
  if (hits.length > 0) {
    const pt = hits[0].point;
    const hitObj = hits[0].object;
    const offset = camera.position.clone().sub(controls.target);
    const desiredDist = Math.max(90, Math.min(900, offset.length() * 0.52));
    offset.normalize().multiplyScalar(desiredDist);
    const endPos = pt.clone().add(offset);
    if (endPos.y < pt.y + 18) endPos.y = pt.y + 35;

    teleFocus.textContent = `聚焦: ${(hitObj.name || "城市建筑").replace(/_/g, " ").slice(0, 28)}`;
    camAnim = {
      elapsed: 0,
      duration: 1.25,
      startPos: camera.position.clone(),
      endPos,
      startTgt: controls.target.clone(),
      endTgt: pt.clone(),
      startNight: currentNightFactor,
      endNight: currentNightFactor,
    };
  }
});

// =========================================================================
// KEYBOARD & FREE-FLY INPUTS
// =========================================================================
window.addEventListener("keydown", (e) => {
  if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
  const k = e.key.toLowerCase();
  pressedKeys.add(k);

  if (k === "f") {
    stopTour();
    setNavMode(navMode === "fly" ? "orbit" : "fly");
  } else if (k === "n") {
    applyNightFactor(currentNightFactor > 0.5 ? 0.0 : 1.0);
  } else if (k === "h") {
    toggleHud();
  } else if (k === "g") {
    const next = !chkChunkGrid.checked;
    chkChunkGrid.checked = next;
    chunkManager.setGridVisible(next);
  } else if (k === "[") {
    applyRenderChunks(renderChunks - 1, true);
  } else if (k === "]") {
    applyRenderChunks(renderChunks + 1, true);
  }
});

window.addEventListener("keyup", (e) => {
  pressedKeys.delete(e.key.toLowerCase());
});

canvas.addEventListener("pointerdown", (e) => {
  if (camAnim) camAnim = null;
  stopTour();
  if (navMode === "fly" && e.button === 0) {
    flyPointerDown = true;
    flyLastX = e.clientX;
    flyLastY = e.clientY;
    canvas.setPointerCapture(e.pointerId);
  }
});

canvas.addEventListener("pointermove", (e) => {
  if (navMode === "fly" && flyPointerDown) {
    const dx = e.clientX - flyLastX;
    const dy = e.clientY - flyLastY;
    flyLastX = e.clientX;
    flyLastY = e.clientY;
    flyEuler.y -= dx * 0.0028;
    flyEuler.x = THREE.MathUtils.clamp(flyEuler.x - dy * 0.0028, -Math.PI * 0.47, Math.PI * 0.47);
    camera.quaternion.setFromEuler(flyEuler);
  }
});

canvas.addEventListener("pointerup", (e) => {
  if (flyPointerDown) {
    flyPointerDown = false;
    try { canvas.releasePointerCapture(e.pointerId); } catch {}
  }
});

// =========================================================================
// UI EVENT WIRING
// =========================================================================
function toggleHud() {
  const hidden = document.body.classList.toggle("hud-hidden");
  btnRestoreHud.hidden = !hidden;
  btnToggleHud.setAttribute("aria-pressed", String(hidden));
}

btnToggleHud.addEventListener("click", toggleHud);
btnRestoreHud.addEventListener("click", toggleHud);
btnModeOrbit.addEventListener("click", () => { stopTour(); setNavMode("orbit"); });
btnModeFly.addEventListener("click", () => { stopTour(); setNavMode("fly"); });
btnTour.addEventListener("click", () => (tourActive ? stopTour() : startTour()));
btnOpenHelp.addEventListener("click", () => helpDialog.showModal());

document.querySelectorAll("[data-collapse]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const el = document.getElementById(btn.dataset.collapse);
    if (!el) return;
    const collapsed = el.classList.toggle("is-collapsed");
    btn.textContent = collapsed ? "+" : "−";
  });
});

document.querySelectorAll("[data-time-preset]").forEach((btn) => {
  btn.addEventListener("click", () => {
    stopTour();
    const targetNight = Number(btn.dataset.timePreset);
    // Smoothly transition lighting over 0.8s
    camAnim = {
      elapsed: 0,
      duration: 0.75,
      startPos: camera.position.clone(),
      endPos: camera.position.clone(),
      startTgt: controls.target.clone(),
      endTgt: controls.target.clone(),
      startNight: currentNightFactor,
      endNight: targetNight,
    };
  });
});

document.querySelectorAll("[data-render-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setRenderMode(btn.dataset.renderMode));
});

document.querySelectorAll("[data-dpr]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const dpr = Math.min(window.devicePixelRatio || 1, Number(btn.dataset.dpr));
    renderer.setPixelRatio(dpr);
    composer.setPixelRatio(dpr);
    document.querySelectorAll("[data-dpr]").forEach((b) => b.classList.toggle("is-active", b === btn));
  });
});

sliderNight.addEventListener("input", () => {
  camAnim = null;
  applyNightFactor(Number(sliderNight.value), true);
});
syncSliderCSS(sliderNight);

sliderSun.addEventListener("input", () => {
  const deg = Number(sliderSun.value);
  syncSliderCSS(sliderSun);
  valSun.textContent = `${deg}°`;
  sliderSun.setAttribute("aria-valuetext", `${deg}度`);
  sky.setSunAzimuth(deg);
  if (shaderEngine) shaderEngine.setSunDirection(sky.sunDir);
});
syncSliderCSS(sliderSun);

sliderSunElev.addEventListener("input", () => {
  const deg = Number(sliderSunElev.value);
  syncSliderCSS(sliderSunElev);
  valSunElev.textContent = `${deg >= 0 ? "+" : ""}${deg}°`;
  sliderSunElev.setAttribute("aria-valuetext", `${deg}度`);
  sky.setSunElevationOffset(deg);
  if (shaderEngine) shaderEngine.setSunDirection(sky.sunDir);
});
syncSliderCSS(sliderSunElev);

sliderLod.addEventListener("input", () => {
  applyRenderChunks(Number(sliderLod.value), true);
});
syncSliderCSS(sliderLod);

document.querySelectorAll("[data-rd-preset]").forEach((btn) => {
  btn.addEventListener("click", () => {
    applyRenderChunks(Number(btn.dataset.rdPreset), true);
  });
});

chkChunkGrid.addEventListener("change", () => {
  chunkManager.setGridVisible(chkChunkGrid.checked);
});

document.querySelectorAll("[data-shadow]").forEach((btn) => {
  btn.addEventListener("click", () => {
    const size = Number(btn.dataset.shadow);
    sky.setShadowQuality(size);
    document.querySelectorAll("[data-shadow]").forEach((b) => b.classList.toggle("is-active", b === btn));
  });
});

sliderBloom.addEventListener("input", () => {
  bloomUserStrength = Number(sliderBloom.value);
  syncSliderCSS(sliderBloom);
  valBloom.textContent = bloomUserStrength.toFixed(2);
  sliderBloom.setAttribute("aria-valuetext", bloomUserStrength.toFixed(2));
  applyNightFactor(currentNightFactor, false);
});
syncSliderCSS(sliderBloom);

sliderFlySpeed.addEventListener("input", () => {
  flySpeed = Number(sliderFlySpeed.value);
  syncSliderCSS(sliderFlySpeed);
  valFlySpeed.textContent = `${flySpeed} m/s`;
  sliderFlySpeed.setAttribute("aria-valuetext", `${flySpeed}米每秒`);
});
syncSliderCSS(sliderFlySpeed);

chkFog.addEventListener("change", () => sky.setFogEnabled(chkFog.checked));
chkBloom.addEventListener("change", () => {
  bloomEnabled = chkBloom.checked;
  applyNightFactor(currentNightFactor, false);
});

// =========================================================================
// PROGRESSIVE CITY LOADER
// =========================================================================
async function bootCity() {
  try {
    loadingStatus.textContent = "读取 67city V7.4 场景与材质清单...";
    const [sceneData, matsData] = await Promise.all([
      fetch(withVer("assets/scene_manifest.json")).then((r) => r.json()),
      fetch(withVer("assets/materials_manifest.json")).then((r) => r.json()),
    ]);
    // Stamp cache-busting query token onto all model/instance URLs so users never hit stale GitHub Pages CDN caches!
    for (const m of Object.values(sceneData.models || {})) {
      if (m.url) m.url = withVer(m.url);
      if (m.protoUrl) m.protoUrl = withVer(m.protoUrl);
      if (m.binUrl) m.binUrl = withVer(m.binUrl);
      if (m.jsonUrl) m.jsonUrl = withVer(m.jsonUrl);
    }
    for (const inst of Object.values(sceneData.instances || {})) {
      if (inst.binUrl) inst.binUrl = withVer(inst.binUrl);
      if (inst.protoUrl) inst.protoUrl = withVer(inst.protoUrl);
    }
    sceneManifest = sceneData;
    bootProgress.value = 12;

    buildViewpointsUI(sceneManifest.viewpoints || []);

    const treeTotal = sceneManifest.instances?.trees?.count || 66000;
    const vehTotal = sceneManifest.instances?.vehicles?.count || 2172;
    const blkTotal = sceneManifest.models?.["07_expansion_blocks_inst"]?.count || 1574;

    // Pre-register UI layer groups cleanly
    const layerDefs = [
      ["cbd", "核心 CBD · 67双子塔 · 十大超级地标", true],
      ["env", "42km 有机山海地形与深蓝海洋", true],
      ["infra", "四环高速 · 跨海大桥 · 高架轨交", true],
      ["scenics", "山巅天文台 · 31km北河 · 20大新城地标", true],
      ["malls", "超级商业综合体与沿街商铺", true],
      ["urban", "万家灯火住区 · 公建与科创园", true],
      ["ports", "深水集装箱港 · 邮轮母港与物流", true],
      ["suburbs", "奇幻王国 · 恐龙F1 · 植物园 · 北山", true],
      ["airport", "4F 国际机场离岸人工岛与机队", true],
      ["expansion", `4倍扩容现代新城 (${blkTotal.toLocaleString()}街区+五环)`, true],
      ["rail", "8大高铁枢纽站与72列复兴号", true],
      ["trees", `${treeTotal.toLocaleString()} 棵全城与北山真实生态树`, true],
      ["vehicles", `${vehTotal.toLocaleString()} 辆真实 3D 城市车流`, true],
      ["malls_int", "商场室内中庭与 B2/B3 车库", false],
      ["metro_ug", "地下 14 线地铁规划管网", false],
    ];
    for (const [k, lbl, vis] of layerDefs) {
      getOrCreateLayer(k, lbl, vis);
    }
    renderLayerChecklist();

    // Initialize Procedural Shader Engine & Shared PBR Textures
    loadingStatus.textContent = "加载 Poly Haven 共享 PBR 材质库...";
    shaderEngine = new CityShaderEngine(matsData, sceneManifest.textures);
    await shaderEngine.preloadSharedTextures();
    applyNightFactor(0.0, true);
    bootProgress.value = 26;

    // Sort all model tasks by priority (Terrain + CBD load FIRST!)
    const modelEntries = Object.entries(sceneManifest.models || {})
      .sort((a, b) => (a[1].priority || 9) - (b[1].priority || 9));

    const totalTasks = modelEntries.length + 2; // + trees + vehicles
    let doneTasks = 0;

    const updateProgress = (msg) => {
      doneTasks++;
      const pct = Math.min(100, Math.round(26 + (doneTasks / totalTasks) * 74));
      bootProgress.value = pct;
      streamBadge.textContent = doneTasks < totalTasks
        ? `流式加载 ${doneTasks}/${totalTasks}`
        : `全城就绪 · 100%`;
      if (doneTasks >= totalTasks) {
        streamBadge.classList.add("is-ready");
        statsLine.textContent = `42km×24km V7.4 全模块就绪 · ${treeTotal.toLocaleString()} 贴地生态树 · ${blkTotal.toLocaleString()} 现代街区 · 20大新城地标`;
      } else {
        statsLine.textContent = msg;
      }
      loadingStatus.textContent = msg;
    };

    // Phase 1 (Blocking Splash): Load Priority 1 modules (Terrain/Ocean + CBD Hero Skyline) in parallel!
    const p1 = modelEntries.filter(([, m]) => (m.priority || 9) === 1);
    const rest = modelEntries.filter(([, m]) => (m.priority || 9) > 1);

    loadingStatus.textContent = "正在载入核心 CBD 双子塔与山海地形...";
    await Promise.all(p1.map(([id, spec]) => loadSingleModule(id, spec, updateProgress)));

    // Reveal the 3D city immediately once CBD & Terrain are live!
    loadingOverlay.classList.add("is-hidden");

    // Phase 2 (Background Streaming): Load all remaining city modules smoothly
    for (const [id, spec] of rest) {
      await loadSingleModule(id, spec, updateProgress);
    }

    // Phase 3: Load REAL Blender Sapling 3D Trees (58,125) & REAL 3D Sculpted Vehicles (2,172)
    if (sceneManifest.instances?.trees) {
      const tInfo = sceneManifest.instances.trees;
      const treeSys = await loadInstancedTrees(gltfLoader, tInfo);
      const layer = getOrCreateLayer("trees", "58,125 棵真实 Sapling 生态树", true);
      layer.group.add(treeSys.group);
      layer.bytes += tInfo.bytes;
      if (layer.sizeEl) layer.sizeEl.textContent = `${(layer.bytes / 1024 / 1024).toFixed(2)} MB`;
      lodControllers.push(treeSys);
      treeSys.updateLOD(camera.position, renderDistanceMeters);
      updateProgress(`已生成 ${treeSys.count.toLocaleString()} 棵真实 Sapling 3D 生态树`);
    }

    if (sceneManifest.instances?.vehicles) {
      const vInfo = sceneManifest.instances.vehicles;
      const vehSys = await loadInstancedVehicles(gltfLoader, shaderEngine, vInfo);
      const layer = getOrCreateLayer("vehicles", "2,172 辆真实 3D 城市车流", true);
      layer.group.add(vehSys.group);
      layer.bytes += vInfo.bytes;
      if (layer.sizeEl) layer.sizeEl.textContent = `${(layer.bytes / 1024 / 1024).toFixed(2)} MB`;
      lodControllers.push(vehSys);
      vehSys.updateLOD(camera.position, renderDistanceMeters);
      updateProgress(`已生成 ${vehSys.count.toLocaleString()} 辆真实 3D 城市车流`);
    }
  } catch (err) {
    console.error("[67city] Boot error:", err);
    loadingStatus.textContent = `加载出错: ${err.message}`;
  }
}

async function loadSingleModule(id, spec, onDone) {
  try {
    const layer = getOrCreateLayer(spec.group || id, spec.label || id, spec.defaultVisible !== false);
    let obj;
    if (spec.type === "instanced_blocks") {
      const res = await loadInstancedExpansionBlocks(gltfLoader, shaderEngine, spec);
      obj = res.group;
      lodControllers.push(res);
      res.updateLOD(camera.position, renderDistanceMeters);
    } else if (spec.type === "instanced_trains") {
      const res = await loadInstancedTrains(gltfLoader, shaderEngine, spec);
      obj = res.group;
      lodControllers.push(res);
      res.updateLOD(camera.position, renderDistanceMeters);
    } else {
      const gltf = await gltfLoader.loadAsync(spec.url);
      shaderEngine.upgradeObjectMaterials(gltf.scene);
      // Lift standalone 4F Airport slightly (+1.35m) so runways, markings & apron sit cleanly proud of island terrain!
      if (id === "07_airport_4f") {
        gltf.scene.position.y += 1.35;
      }
      // Slice large city-spanning static meshes into Minecraft-style 1km x 1km chunks!
      obj = chunkManager.ingestStaticModule(id, gltf.scene);
      chunkManager.update(camera.position, renderChunks);
    }
    obj.name = id;
    layer.group.add(obj);
    layer.bytes += spec.bytes || 0;
    if (layer.sizeEl) {
      layer.sizeEl.textContent = `${(layer.bytes / 1024 / 1024).toFixed(2)} MB`;
    }
    modelObjects.set(id, obj);
    // Ensure newly added day/night emissive materials match current time of day & refresh shadow map
    shaderEngine.setNightFactor(currentNightFactor);
    sky.markShadowsDirty();
    onDone(`已载入 ${spec.label}`);
  } catch (err) {
    console.error(`[67city] Failed module ${id}:`, err);
    onDone(`跳过异常模块 ${id}`);
  }
}

// =========================================================================
// MAIN ANIMATION LOOP
// =========================================================================
const clock = new THREE.Clock();
let fpsFrames = 0;
let fpsAccum = 0;
let lodFrameCounter = 0;
const tmpFwd = new THREE.Vector3();
const tmpRight = new THREE.Vector3();
const tmpFocus = new THREE.Vector3();

function updateDynamicCameraClipAndLOD() {
  // Altitude-adaptive near plane + Render-Distance-linked far plane (Minecraft style!)
  const alt = Math.max(4, camera.position.y);
  const desiredNear = THREE.MathUtils.clamp(alt * 0.016, 1.5, 42.0);
  const desiredFar = THREE.MathUtils.clamp(renderDistanceMeters * 1.35 + alt * 2.5, 4800, 62000);
  if (Math.abs(camera.near - desiredNear) > 0.35 || Math.abs(camera.far - desiredFar) > 250) {
    camera.near = desiredNear;
    camera.far = desiredFar;
    camera.updateProjectionMatrix();
  }

  // Update 1km-stepped Minecraft static world chunks (refresh shadow cache if visibility changed)
  if (chunkManager.update(camera.position, renderChunks)) {
    sky.markShadowsDirty();
  }

  // Update spatial LOD tiers (trees, expansion blocks, vehicles, trains)
  for (let i = 0; i < lodControllers.length; i++) {
    lodControllers[i].updateLOD(camera.position, renderDistanceMeters);
  }
}

function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(clock.getDelta(), 0.1);
  const elapsed = clock.elapsedTime;

  // Smooth Camera + Lighting Fly-To Animation
  if (camAnim) {
    camAnim.elapsed += dt;
    const rawT = Math.min(1, camAnim.elapsed / camAnim.duration);
    const ease = rawT < 0.5 ? 4 * rawT * rawT * rawT : 1 - Math.pow(-2 * rawT + 2, 3) / 2;

    camera.position.lerpVectors(camAnim.startPos, camAnim.endPos, ease);
    controls.target.lerpVectors(camAnim.startTgt, camAnim.endTgt, ease);
    const nf = THREE.MathUtils.lerp(camAnim.startNight, camAnim.endNight, ease);
    if (Math.abs(nf - currentNightFactor) > 0.0005) {
      applyNightFactor(nf, true);
    }
    if (rawT >= 1) {
      camAnim = null;
      sky.markShadowsDirty();
    }
  }

  // Auto-Tour gentle cinematic drift
  if (tourActive && !camAnim && sceneManifest) {
    tourTimer += dt;
    const offset = camera.position.clone().sub(controls.target);
    offset.applyAxisAngle(new THREE.Vector3(0, 1, 0), dt * 0.085);
    camera.position.copy(controls.target).add(offset);

    if (tourTimer > 6.5) {
      tourTimer = 0;
      tourIndex = (tourIndex + 1) % TOUR_IDS.length;
      const nextVp = sceneManifest.viewpoints.find((v) => v.id === TOUR_IDS[tourIndex]);
      if (nextVp) flyToViewpoint(nextVp, 2.6);
    }
  }

  // Controls Update
  if (navMode === "fly") {
    const boost = pressedKeys.has("shift") ? 3.2 : 1.0;
    const dist = flySpeed * boost * dt;
    camera.getWorldDirection(tmpFwd);
    tmpRight.crossVectors(tmpFwd, camera.up).normalize();

    if (pressedKeys.has("w") || pressedKeys.has("arrowup")) camera.position.addScaledVector(tmpFwd, dist);
    if (pressedKeys.has("s") || pressedKeys.has("arrowdown")) camera.position.addScaledVector(tmpFwd, -dist);
    if (pressedKeys.has("d") || pressedKeys.has("arrowright")) camera.position.addScaledVector(tmpRight, dist);
    if (pressedKeys.has("a") || pressedKeys.has("arrowleft")) camera.position.addScaledVector(tmpRight, -dist);
    if (pressedKeys.has("e") || pressedKeys.has(" ")) camera.position.y += dist * 0.75;
    if (pressedKeys.has("q") || pressedKeys.has("control")) camera.position.y = Math.max(4, camera.position.y - dist * 0.75);
    tmpFocus.copy(camera.position).addScaledVector(tmpFwd, 420);
  } else {
    controls.update();
    tmpFocus.copy(controls.target);
  }

  // Throttle LOD grid update to every 4 frames (~15 Hz, <0.02ms)
  if ((lodFrameCounter++ & 3) === 0) {
    updateDynamicCameraClipAndLOD();
  }

  // Update Shaders, Sky Scattering, Horizon Fog & Camera-Tracked Shadow Frustum
  if (shaderEngine) shaderEngine.update(elapsed);
  sky.update(elapsed, camera, tmpFocus, renderDistanceMeters);

  // Render Frame (direct native render in bright daylight; composer+bloom only when dusk/night glow is active!)
  renderer.info.reset();
  if (bloomEnabled && bloomPass.strength > 0.015) {
    composer.render();
  } else {
    renderer.render(scene, camera);
  }
  const frameCalls = renderer.info.render.calls;
  const frameTris = renderer.info.render.triangles;

  // Telemetry & FPS Counter (throttled to ~4 Hz)
  fpsFrames++;
  fpsAccum += dt;
  if (fpsAccum >= 0.35) {
    const fps = Math.round(fpsFrames / fpsAccum);
    teleFps.textContent = `${fps} FPS`;
    // Display coordinates in Blender city-map meters (X, North Y = -Z, Altitude H = Y)
    const bx = Math.round(camera.position.x);
    const by = Math.round(-camera.position.z);
    const bh = Math.round(camera.position.y);
    teleCoords.textContent = `X ${bx}m · Y ${by}m · H ${bh}m`;
    perfDetail.textContent = `区块: ${chunkManager.activeChunkCount}/${chunkManager.totalChunkCount} · Calls: ${frameCalls} · Tris: ${(frameTris / 1000).toFixed(0)}k`;
    fpsFrames = 0;
    fpsAccum = 0;
  }
}

window.addEventListener("resize", () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloomPass.setSize(Math.floor(w * 0.35), Math.floor(h * 0.35));
});

// Expose debug handle for quick inspection
window.__CITY67__ = {
  scene,
  camera,
  controls,
  chunkManager,
  setRenderChunks: (c) => applyRenderChunks(c, true),
  flyTo: (id) => {
    const vp = sceneManifest?.viewpoints?.find((v) => v.id === id);
    if (vp) flyToViewpoint(vp, 0.2);
  },
  setNight: (v) => applyNightFactor(v, true),
  setMode: (m) => setRenderMode(m),
};

animate();
bootCity();
