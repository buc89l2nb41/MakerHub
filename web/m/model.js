// 3D 모델 보기 (GLB·GLTF·FBX·OBJ). PC 파일 보기 칸과 휴대폰에서 같이 씁니다.
// 주소: model.html?src=<파일 주소>&name=<파일 이름>. 파일은 허브가 내주는 주소에서만 읽습니다.
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

const $ = (s) => document.querySelector(s);
const q = new URLSearchParams(location.search);
const src = q.get("src") || "";
const inner = (() => {
  try {
    const u = new URL(src, location.href);
    return u.searchParams.get("path") || u.searchParams.get("name") || "";
  } catch {
    return "";
  }
})();
const name = q.get("name") || inner.split(/[\\/]/).pop() || "model.glb";
const ext = (name.match(/\.([a-z0-9]+)$/i)?.[1] || "glb").toLowerCase();
$("#mv-name").textContent = window.top === window ? name : ""; // PC 파일 칸 안에서는 위에 이름이 이미 있음
document.title = `${name} · 3D 모델 보기`;
const say = (t, bad) => {
  $("#mv-msg").textContent = t || "";
  $("#mv-msg").classList.toggle("bad", Boolean(bad));
};

// 같은 출처의 /api/ 주소만 읽습니다 (다른 사이트로 가는 주소를 넣어 열지 못하게).
let srcUrl;
try {
  srcUrl = new URL(src, location.href);
} catch {}
if (!srcUrl || srcUrl.origin !== location.origin || !srcUrl.pathname.startsWith("/api/")) {
  say("열 수 없는 주소입니다.", true);
  throw new Error("bad src");
}

const stage = $("#mv-stage");
const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
stage.append(renderer.domElement);
const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1b1e24);
const camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x3a3f48, 1.6));
const sun = new THREE.DirectionalLight(0xffffff, 2.2);
sun.position.set(3, 5, 4);
scene.add(sun);
const back = new THREE.DirectionalLight(0xbcd2ff, 0.8);
back.position.set(-4, 2, -3);
scene.add(back);
let grid = null;

function resize() {
  const w = stage.clientWidth || 1,
    h = stage.clientHeight || 1;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);
resize();

// 상대 경로(.gltf의 .bin·텍스처)는 모델 파일과 같은 폴더에서 찾습니다.
const manager = new THREE.LoadingManager();
manager.setURLModifier((u) => {
  if (/^(data:|blob:|https?:|\/)/i.test(u)) return u;
  const s = new URL(srcUrl);
  for (const key of ["path", "name"]) {
    const v = s.searchParams.get(key);
    if (v == null) continue;
    const dir = v.replace(/[^\\/]*$/, "");
    s.searchParams.set(key, dir + decodeURIComponent(u));
    return s.pathname + s.search;
  }
  return u;
});

async function load() {
  if (ext === "glb" || ext === "gltf") {
    const draco = new DRACOLoader(manager).setDecoderPath("/vendor/three/examples/jsm/libs/draco/gltf/");
    const g = await new GLTFLoader(manager).setDRACOLoader(draco).setMeshoptDecoder(MeshoptDecoder).loadAsync(srcUrl.href);
    return { root: g.scene, clips: g.animations };
  }
  if (ext === "fbx") {
    const { FBXLoader } = await import("three/addons/loaders/FBXLoader.js");
    const root = await new FBXLoader(manager).loadAsync(srcUrl.href);
    return { root, clips: root.animations ?? [] };
  }
  if (ext === "obj") {
    const { OBJLoader } = await import("three/addons/loaders/OBJLoader.js");
    return { root: await new OBJLoader(manager).loadAsync(srcUrl.href), clips: [] };
  }
  throw new Error(`볼 수 없는 형식입니다: .${ext}`);
}

let root, mixer, action, helper, home;
const clock = new THREE.Clock();

function fit() {
  const box = new THREE.Box3().setFromObject(root);
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const r = Math.max(size.length() / 2, 0.001);
  const dist = r / Math.sin(THREE.MathUtils.degToRad(camera.fov / 2));
  camera.near = dist / 200;
  camera.far = dist * 20;
  camera.updateProjectionMatrix();
  camera.position.copy(center).add(new THREE.Vector3(0.6, 0.45, 1).normalize().multiplyScalar(dist * 1.05));
  controls.target.copy(center);
  controls.update();
  home = { pos: camera.position.clone(), target: center.clone() };
  return { box, size };
}

function info(size) {
  let tris = 0,
    verts = 0,
    meshes = 0;
  const mats = new Set();
  const bones = new Set();
  root.traverse((o) => {
    if (o.isBone) bones.add(o);
    if (!o.isMesh) return;
    meshes++;
    const g = o.geometry;
    const n = g.attributes.position?.count ?? 0;
    verts += n;
    tris += g.index ? g.index.count / 3 : n / 3;
    for (const m of [].concat(o.material)) mats.add(m);
  });
  const f = (n) => Math.round(n).toLocaleString("ko-KR");
  const m = (v) => (v >= 10 ? v.toFixed(1) : v.toFixed(2));
  const lines = [`삼각형 ${f(tris)} · 꼭짓점 ${f(verts)} · 메시 ${meshes} · 재질 ${mats.size}`, `크기 ${m(size.x)} × ${m(size.y)} × ${m(size.z)} (가로 × 높이 × 깊이, 파일 단위)`];
  if (bones.size) lines.push(`뼈 ${bones.size}개`);
  return lines.join("\n");
}

function setupClips(clips) {
  if (!clips.length) return "";
  mixer = new THREE.AnimationMixer(root);
  const sel = $("#mv-clip");
  sel.hidden = false;
  $("#mv-play").hidden = false;
  clips.forEach((c, i) => sel.append(new Option(`${c.name || `동작 ${i + 1}`} (${c.duration.toFixed(1)}초)`, String(i))));
  const play = (i) => {
    action?.stop();
    action = mixer.clipAction(clips[i]);
    action.play();
    action.paused = false;
    $("#mv-play").textContent = "멈춤";
  };
  sel.onchange = () => play(Number(sel.value));
  $("#mv-play").onclick = () => {
    if (!action) return;
    action.paused = !action.paused;
    $("#mv-play").textContent = action.paused ? "재생" : "멈춤";
  };
  play(0);
  return `동작 ${clips.length}개: ${clips.map((c) => c.name || "이름 없음").join(", ")}`;
}

try {
  const r = await load();
  root = r.root;
  scene.add(root);
  const { box, size } = fit();
  const span = Math.max(size.x, size.z, 0.01);
  grid = new THREE.GridHelper(span * 2, 20, 0x5a6270, 0x343a44);
  grid.position.y = box.min.y;
  scene.add(grid);
  const clipText = setupClips(r.clips);
  $("#mv-info").textContent = [info(size), clipText].filter(Boolean).join("\n");
  let hasBones = false;
  root.traverse((o) => (hasBones ||= o.isBone));
  if (hasBones) $("#mv-bones").hidden = false;
  say("");
} catch (e) {
  say(`열지 못했습니다: ${e?.message || e}`, true);
}

const toggle = (b, on) => b.classList.toggle("on", on);
$("#mv-wire").onclick = (e) => {
  const on = !e.target.classList.contains("on");
  toggle(e.target, on);
  root?.traverse((o) => o.isMesh && [].concat(o.material).forEach((m) => (m.wireframe = on)));
};
$("#mv-bones").onclick = (e) => {
  const on = !helper;
  toggle(e.target, on);
  if (on) {
    helper = new THREE.SkeletonHelper(root);
    scene.add(helper);
  } else {
    scene.remove(helper);
    helper.dispose?.();
    helper = null;
  }
};
$("#mv-grid").onclick = (e) => {
  if (!grid) return;
  grid.visible = !grid.visible;
  toggle(e.target, grid.visible);
};
$("#mv-reset").onclick = () => {
  if (!home) return;
  camera.position.copy(home.pos);
  controls.target.copy(home.target);
  controls.update();
};

renderer.setAnimationLoop(() => {
  const dt = clock.getDelta();
  mixer?.update(dt);
  controls.update();
  renderer.render(scene, camera);
});
