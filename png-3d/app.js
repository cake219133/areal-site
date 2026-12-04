/* Объём из обтравленного PNG.
   Геометрия — как buildRockGeometry в артефакте коллеги (three.js r128):
   сетка только по ячейкам внутри контура, distance transform от кромки,
   толщина T = .12 * min(1, ar) + .03, профиль T * sqrt(1 - (1 - v) ^ 2.2).
   Лицевая и тыльная стороны сходятся в точках кромки (z = 0).
   Текстура — фото с обеих сторон (smoothTexture: цвет кромки растекается,
   альфа фото остаётся), MeshStandardMaterial roughness .42, metalness .18.
   smooth = true: сетка чуть шире силуэта, объём только у плотной альфы,
   гладкий край режет альфа-канал текстуры.
   Вращение — непрерывный полный оборот, по умолчанию 15 с, без покачивания ±5°. */

(function () {
  const WHITE = 240;
  const GRID = 260;
  const $ = (id) => document.getElementById(id);

  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const state = {
    seconds: 15,
    tiltX: 12,
    tiltZ: 0,
    thick: 1,
    axis: "y",
    paused: reduce,
    bg: "#f0f0eb",
    angle: 0.62,
    name: "",
    knockedOut: false
  };

  const canvas = $("view");
  const empty = $("empty");
  const dock = $("dock");
  const notice = $("notice");
  const status = $("status");
  const fileInput = $("file");

  if (!window.THREE) {
    status.hidden = false;
    status.textContent = "Не удалось загрузить three.js";
    return;
  }

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true
    });
  } catch (err) {
    status.hidden = false;
    status.textContent = "WebGL недоступен";
    return;
  }
  if (!renderer.getContext()) {
    status.hidden = false;
    status.textContent = "WebGL недоступен";
    return;
  }
  renderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  renderer.outputEncoding = THREE.sRGBEncoding;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(28, 1, 0.1, 100);
  camera.position.set(0, 0, 22);

  scene.add(new THREE.AmbientLight(0xffffff, 0.95));
  const key = new THREE.DirectionalLight(0xffffff, 0.75);
  key.position.set(-3, 4, 6);
  scene.add(key);
  const rim = new THREE.DirectionalLight(0xfff3e0, 0.45);
  rim.position.set(5, -2, -4);
  scene.add(rim);

  const fitGroup = new THREE.Group();
  const tiltGroup = new THREE.Group();
  const spinGroup = new THREE.Group();
  tiltGroup.rotation.order = "YXZ";
  spinGroup.rotation.order = "YXZ";
  fitGroup.add(tiltGroup);
  tiltGroup.add(spinGroup);
  scene.add(fitGroup);

  let mesh = null;
  let shell = null;
  let job = 0;
  let recording = false;

  function setBg(hex) {
    state.bg = hex;
    scene.background = new THREE.Color(hex);
    document.body.style.background = hex;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = hex;
    const lum = luminance(hex);
    document.body.classList.toggle("is-dark", lum < 0.45);
    const picker = $("bg");
    if (picker.value.toLowerCase() !== hex.toLowerCase()) picker.value = hex;
    document.querySelectorAll(".swatch[data-color]").forEach((btn) => {
      btn.classList.toggle("is-on", btn.dataset.color.toLowerCase() === hex.toLowerCase());
    });
  }

  function luminance(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    const lin = (c) => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
  }

  function paintRange(input) {
    const min = Number(input.min), max = Number(input.max), v = Number(input.value);
    const p = max === min ? 0 : (v - min) / (max - min);
    input.style.background =
      "linear-gradient(#262626,#262626) 0 50% / " + (p * 100).toFixed(2) + "% 1px no-repeat, " +
      "linear-gradient(rgba(38,38,38,.16),rgba(38,38,38,.16)) 0 50% / 100% 1px no-repeat";
  }

  /* ---- геометрия: замкнутая оболочка из альфы ---- */
  function analyze(img) {
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    const ar = w0 / h0;
    const gw = ar >= 1 ? GRID : Math.max(16, Math.round(GRID * ar));
    const gh = ar >= 1 ? Math.max(16, Math.round(GRID / ar)) : GRID;
    const c = document.createElement("canvas");
    c.width = gw;
    c.height = gh;
    const cx = c.getContext("2d", { willReadFrequently: true });
    cx.drawImage(img, 0, 0, gw, gh);
    const a = cx.getImageData(0, 0, gw, gh).data;
    const N = gw * gh;
    const smooth = true;
    const core = new Uint8Array(N);
    const solid = new Uint8Array(N);
    let cores = 0;
    for (let i = 0; i < N; i++) {
      const al = a[i * 4 + 3];
      core[i] = al > (smooth ? 8 : 127) ? 1 : 0;
      solid[i] = al > (smooth ? 235 : 127) ? 1 : 0;
      cores += core[i];
    }
    if (!cores) return null;
    let inside = core;
    for (let r = 0; r < (smooth ? 2 : 0); r++) {
      const grown = inside.slice();
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          if (inside[y * gw + x]) continue;
          if ((x > 0 && inside[y * gw + x - 1]) || (x < gw - 1 && inside[y * gw + x + 1]) ||
              (y > 0 && inside[(y - 1) * gw + x]) || (y < gh - 1 && inside[(y + 1) * gw + x])) {
            grown[y * gw + x] = 1;
          }
        }
      }
      inside = grown;
    }
    const solidAt = (i2, j2) => i2 >= 0 && j2 >= 0 && i2 < gw && j2 < gh && solid[j2 * gw + i2];

    let d = new Float32Array(N);
    for (let i = 0; i < N; i++) d[i] = solid[i] ? 1e6 : 0;
    const at = (x, y) => (x < 0 || y < 0 || x >= gw || y >= gh) ? 0 : d[y * gw + x];
    for (let y = 0; y < gh; y++) {
      for (let x = 0; x < gw; x++) {
        const i = y * gw + x;
        if (!d[i]) continue;
        d[i] = Math.min(d[i], at(x - 1, y) + 1, at(x, y - 1) + 1, at(x - 1, y - 1) + 1.414, at(x + 1, y - 1) + 1.414);
      }
    }
    for (let y = gh - 1; y >= 0; y--) {
      for (let x = gw - 1; x >= 0; x--) {
        const i = y * gw + x;
        if (!d[i]) continue;
        d[i] = Math.min(d[i], at(x + 1, y) + 1, at(x, y + 1) + 1, at(x + 1, y + 1) + 1.414, at(x - 1, y + 1) + 1.414);
      }
    }
    for (let pass = 0; pass < 4; pass++) {
      const o = new Float32Array(N);
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          if (!solid[y * gw + x]) continue;
          let sum = 0, n = 0;
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const xx = x + dx, yy = y + dy;
              if (xx < 0 || yy < 0 || xx >= gw || yy >= gh) continue;
              sum += d[yy * gw + xx];
              n++;
            }
          }
          o[y * gw + x] = sum / n;
        }
      }
      d = o;
    }
    let dmax = 0;
    for (let i = 0; i < N; i++) if (d[i] > dmax) dmax = d[i];
    if (dmax < 1e-4) dmax = 1;

    const W = ar, H = 1;
    const vx = gw + 1, vy = gh + 1;
    const cellIn = (i, j) => i >= 0 && j >= 0 && i < gw && j < gh && inside[j * gw + i];
    const vIdx = new Int32Array(vx * vy).fill(-1);
    const pos = [];
    const uv = [];
    const profile = [];
    for (let j = 0; j < vy; j++) {
      for (let i = 0; i < vx; i++) {
        const nIn = cellIn(i - 1, j - 1) + cellIn(i, j - 1) + cellIn(i - 1, j) + cellIn(i, j);
        if (!nIn) continue;
        let p = 0;
        if (nIn === 4 && solidAt(i - 1, j - 1) && solidAt(i, j - 1) && solidAt(i - 1, j) && solidAt(i, j)) {
          let s2 = 0;
          for (const [ii, jj] of [[i - 1, j - 1], [i, j - 1], [i - 1, j], [i, j]]) s2 += d[jj * gw + ii];
          const v = Math.min(1, s2 / 4 / dmax);
          p = Math.sqrt(1 - Math.pow(1 - v, 2.2));
        }
        vIdx[j * vx + i] = profile.length;
        profile.push(p);
        pos.push((i / gw - 0.5) * W, (0.5 - j / gh) * H);
        uv.push(i / gw, 1 - j / gh);
      }
    }
    const V = profile.length;
    if (!V) return null;
    let sx = 0, sy = 0;
    for (let k = 0; k < V; k++) { sx += pos[k * 2]; sy += pos[k * 2 + 1]; }
    sx /= V; sy /= V;

    const idx = [];
    for (let j = 0; j < gh; j++) {
      for (let i = 0; i < gw; i++) {
        if (!inside[j * gw + i]) continue;
        const p = vIdx[j * vx + i];
        const q2 = vIdx[j * vx + i + 1];
        const r = vIdx[(j + 1) * vx + i];
        const s3 = vIdx[(j + 1) * vx + i + 1];
        if (p < 0 || q2 < 0 || r < 0 || s3 < 0) continue;
        idx.push(p, r, q2, q2, r, s3, p + V, q2 + V, r + V, q2 + V, s3 + V, r + V);
      }
    }
    if (!idx.length) return null;

    const xy = new Float32Array(V * 2);
    const uva = new Float32Array(V * 2);
    for (let k = 0; k < V; k++) {
      xy[k * 2] = pos[k * 2] - sx;
      xy[k * 2 + 1] = pos[k * 2 + 1] - sy;
      uva[k * 2] = uv[k * 2];
      uva[k * 2 + 1] = uv[k * 2 + 1];
    }
    return {
      xy,
      uv: uva,
      profile: new Float32Array(profile),
      index: new Uint32Array(idx),
      ar,
      count: V
    };
  }

  function geometryFromShell(shell, mul) {
    const T = (0.12 * Math.min(1, shell.ar) + 0.03) * mul;
    const V = shell.count;
    const P = new Float32Array(V * 6);
    const U = new Float32Array(V * 4);
    for (let k = 0; k < V; k++) {
      const x = shell.xy[k * 2];
      const y = shell.xy[k * 2 + 1];
      const h = T * shell.profile[k];
      P[k * 3] = x;
      P[k * 3 + 1] = y;
      P[k * 3 + 2] = h;
      P[(k + V) * 3] = x;
      P[(k + V) * 3 + 1] = y;
      P[(k + V) * 3 + 2] = -h;
      U[k * 2] = shell.uv[k * 2];
      U[k * 2 + 1] = shell.uv[k * 2 + 1];
      U[(k + V) * 2] = shell.uv[k * 2];
      U[(k + V) * 2 + 1] = shell.uv[k * 2 + 1];
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(P, 3));
    g.setAttribute("uv", new THREE.BufferAttribute(U, 2));
    g.setIndex(new THREE.BufferAttribute(shell.index, 1));
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  /* smoothTexture: альфа — из фото (плотнее на кромке), цвет под краем растекается размытием */
  function smoothTexture(img) {
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    const w = Math.min(1024, w0);
    const h = Math.max(1, Math.round(w * h0 / w0));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const x = c.getContext("2d", { willReadFrequently: true });
    x.drawImage(img, 0, 0, w, h);
    const A0 = x.getImageData(0, 0, w, h).data;
    x.globalCompositeOperation = "destination-over";
    for (const k of [1, 2, 3, 5, 8, 12, 18, 26]) {
      for (let r = 0; r < 2; r++) {
        x.filter = "blur(" + k + "px)";
        x.drawImage(img, 0, 0, w, h);
      }
    }
    x.filter = "none";
    const d = x.getImageData(0, 0, w, h).data;
    const out = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      const sy = (h - 1 - y) * w * 4;
      const dy = y * w * 4;
      for (let i = 0; i < w * 4; i += 4) {
        out[dy + i] = d[sy + i];
        out[dy + i + 1] = d[sy + i + 1];
        out[dy + i + 2] = d[sy + i + 2];
        out[dy + i + 3] = Math.min(255, A0[sy + i + 3] * 8);
      }
    }
    const t = new THREE.DataTexture(out, w, h, THREE.RGBAFormat);
    t.encoding = THREE.sRGBEncoding;
    t.anisotropy = 4;
    t.flipY = false;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  }

  function prepareSource(img) {
    const w0 = img.naturalWidth || img.width;
    const h0 = img.naturalHeight || img.height;
    const scale = Math.min(1, 1400 / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * scale));
    const h = Math.max(1, Math.round(h0 * scale));
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const ctx = c.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(img, 0, 0, w, h);
    const im = ctx.getImageData(0, 0, w, h);
    const d = im.data;
    const n = w * h;
    let clear = 0;
    for (let i = 0; i < n; i++) if (d[i * 4 + 3] < 250) clear++;
    const hasAlpha = clear > n * 0.002;
    let knockedOut = false;
    if (!hasAlpha) {
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        if (d[o] >= WHITE && d[o + 1] >= WHITE && d[o + 2] >= WHITE) d[o + 3] = 0;
      }
      knockedOut = true;
      ctx.putImageData(im, 0, 0);
      const soft = document.createElement("canvas");
      soft.width = w;
      soft.height = h;
      const sx = soft.getContext("2d");
      sx.filter = "blur(1.1px)";
      sx.drawImage(c, 0, 0);
      const blurred = sx.getImageData(0, 0, w, h);
      const bd = blurred.data;
      for (let i = 0; i < n; i++) {
        const o = i * 4;
        if (d[o + 3] > 0) {
          bd[o] = d[o];
          bd[o + 1] = d[o + 1];
          bd[o + 2] = d[o + 2];
        }
      }
      ctx.putImageData(blurred, 0, 0);
    }
    let kept = 0;
    const data = hasAlpha ? d : ctx.getImageData(0, 0, w, h).data;
    for (let i = 0; i < n; i++) if (data[i * 4 + 3] > 16) kept++;
    return { canvas: c, knockedOut, kept, pixels: n };
  }

  function clearMesh() {
    if (!mesh) return;
    spinGroup.remove(mesh);
    mesh.geometry.dispose();
    if (mesh.material.map) mesh.material.map.dispose();
    mesh.material.dispose();
    mesh = null;
    shell = null;
  }

  let thickFrame = 0;
  function applyThickness() {
    if (!shell || !mesh) return;
    cancelAnimationFrame(thickFrame);
    thickFrame = requestAnimationFrame(() => {
      if (!shell || !mesh) return;
      const next = geometryFromShell(shell, state.thick);
      mesh.geometry.dispose();
      mesh.geometry = next;
      shell.radius = next.boundingSphere.radius;
      layout();
    });
  }

  function showModel(name) {
    document.body.classList.add("has-model");
    dock.hidden = false;
    $("fileName").textContent = name;
    canvas.setAttribute("aria-label", "Объёмная модель, " + name);
    layout();
  }

  function showNotice(text, bad) {
    if (!text) {
      notice.hidden = true;
      notice.textContent = "";
      notice.classList.remove("is-bad");
      return;
    }
    notice.hidden = false;
    notice.textContent = text;
    notice.classList.toggle("is-bad", !!bad);
  }

  async function buildFromImage(img, name, id) {
    status.hidden = false;
    status.textContent = "Собираем объём…";
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    if (id !== job) return;
    let prepared;
    try {
      prepared = prepareSource(img);
    } catch (err) {
      status.hidden = true;
      showNotice("Не удалось прочитать пиксели файла.", true);
      return;
    }
    if (id !== job) return;
    if (prepared.kept < prepared.pixels * 0.004) {
      status.hidden = true;
      showNotice(prepared.knockedOut
        ? "После удаления почти белого фона объект не найден. Нужен PNG с прозрачностью или предмет на белом фоне."
        : "В файле слишком мало непрозрачных пикселей.", true);
      return;
    }
    const nextShell = analyze(prepared.canvas);
    if (!nextShell) {
      status.hidden = true;
      showNotice("Не получилось собрать контур.", true);
      return;
    }
    const tex = smoothTexture(prepared.canvas);
    const geo = geometryFromShell(nextShell, state.thick);
    nextShell.radius = geo.boundingSphere.radius;
    if (id !== job) {
      geo.dispose();
      tex.dispose();
      return;
    }
    clearMesh();
    shell = nextShell;
    mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({
      map: tex,
      side: THREE.DoubleSide,
      roughness: 0.42,
      metalness: 0.18,
      alphaTest: 0.15
    }));
    mesh.name = "png-volume";
    spinGroup.add(mesh);
    state.name = name;
    state.knockedOut = prepared.knockedOut;
    showNotice(prepared.knockedOut
      ? "В этом файле не было прозрачности. Почти белый фон убран по порогу " + WHITE + " из 255."
      : "");
    status.hidden = true;
    showModel(name);
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("load"));
      img.src = src;
    });
  }

  async function loadFile(file) {
    if (!file) return;
    const type = (file.type || "").toLowerCase();
    const name = file.name || "image.png";
    if (type && !type.startsWith("image/")) {
      showNotice("Нужен файл PNG.", true);
      return;
    }
    const id = ++job;
    const url = URL.createObjectURL(file);
    try {
      const img = await loadImage(url);
      if (!img.naturalWidth) throw new Error("empty");
      await buildFromImage(img, name, id);
    } catch (err) {
      if (id === job) {
        status.hidden = true;
        showNotice("Не удалось прочитать файл. Нужен PNG.", true);
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  async function loadSample() {
    const id = ++job;
    status.hidden = false;
    status.textContent = "Собираем объём…";
    try {
      const res = await fetch("sample.png");
      if (!res.ok) throw new Error("sample");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      try {
        const img = await loadImage(url);
        await buildFromImage(img, "sample.png", id);
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (err) {
      if (id === job) {
        status.hidden = true;
        showNotice("Не удалось открыть пример.", true);
      }
    }
  }

  function layout() {
    const w = canvas.clientWidth || window.innerWidth;
    const h = canvas.clientHeight || window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    const visH = 2 * camera.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const visW = visH * camera.aspect;
    const topEl = document.querySelector(".top");
    const insetTop = topEl ? topEl.getBoundingClientRect().bottom + 8 : 24;
    const insetBottom = dock.hidden ? 24 : Math.max(24, window.innerHeight - dock.getBoundingClientRect().top + 8);
    const freeH = Math.max(80, window.innerHeight - insetTop - insetBottom);
    const freeW = Math.max(80, window.innerWidth - 32);
    const freeCenter = insetTop + freeH / 2;
    const ndcY = (window.innerHeight / 2 - freeCenter) / (window.innerHeight / 2);
    fitGroup.position.y = ndcY * (visH / 2);
    fitGroup.position.x = 0;
    if (shell && shell.radius > 0) {
      const fitH = visH * (freeH / window.innerHeight);
      const fitW = visW * (freeW / window.innerWidth);
      const scale = Math.min(fitW, fitH) * 0.86 / (2 * shell.radius);
      fitGroup.scale.setScalar(scale);
    }
  }

  function applySpin() {
    const x = THREE.MathUtils.degToRad(state.tiltX);
    const z = THREE.MathUtils.degToRad(state.tiltZ);
    tiltGroup.rotation.x = x;
    tiltGroup.rotation.y = 0;
    tiltGroup.rotation.z = z;
    spinGroup.rotation.x = 0;
    spinGroup.rotation.y = 0;
    spinGroup.rotation.z = 0;
    spinGroup.rotation[state.axis] = state.angle;
  }

  function syncPlay() {
    const btn = $("play");
    btn.textContent = state.paused ? "Вращать" : "Пауза";
    btn.setAttribute("aria-pressed", state.paused ? "true" : "false");
    btn.classList.toggle("is-on", state.paused);
  }

  function setAxis(axis) {
    state.axis = axis;
    document.querySelectorAll(".seg button").forEach((btn) => {
      const on = btn.dataset.axis === axis;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-checked", on ? "true" : "false");
    });
    applySpin();
  }

  function downloadBlob(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }

  function baseName(name) {
    const cut = (name || "obyom").replace(/\.[^.]+$/, "");
    return cut || "obyom";
  }

  function exportGlb() {
    if (!mesh || !THREE.GLTFExporter) return;
    const btn = $("glb");
    btn.disabled = true;
    try {
      const holder = new THREE.Scene();
      const node = new THREE.Mesh(mesh.geometry, mesh.material);
      node.name = "png-volume";
      node.rotation.order = "YXZ";
      node.rotation.x = THREE.MathUtils.degToRad(state.tiltX);
      node.rotation.z = THREE.MathUtils.degToRad(state.tiltZ);
      holder.add(node);
      const exporter = new THREE.GLTFExporter();
      exporter.parse(holder, (result) => {
        btn.disabled = false;
        if (!result) {
          showNotice("Не удалось собрать GLB.", true);
          return;
        }
        const blob = result instanceof ArrayBuffer
          ? new Blob([result], { type: "model/gltf-binary" })
          : new Blob([JSON.stringify(result)], { type: "model/gltf+json" });
        const ext = result instanceof ArrayBuffer ? ".glb" : ".gltf";
        downloadBlob(blob, baseName(state.name) + ext);
      }, { binary: true });
    } catch (err) {
      btn.disabled = false;
      showNotice("Не удалось собрать GLB.", true);
    }
  }

  function pickMime() {
    if (typeof MediaRecorder === "undefined") return "";
    const types = ["video/webm;codecs=vp9", "video/webm;codecs=vp8", "video/webm"];
    return types.find((t) => MediaRecorder.isTypeSupported(t)) || "";
  }

  async function recordTurn() {
    if (!mesh || recording) return;
    const mime = pickMime();
    const btn = $("video");
    if (!mime || !canvas.captureStream) {
      showNotice("Этот браузер не записывает webm с холста.", true);
      return;
    }
    recording = true;
    const wasPaused = state.paused;
    state.paused = false;
    syncPlay();
    btn.disabled = true;
    btn.textContent = "Запись…";
    const start = state.angle;
    let rec;
    const chunks = [];
    try {
      const stream = canvas.captureStream(30);
      rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.start();
      await new Promise((resolve) => {
        const limit = performance.now() + Math.max(4000, state.seconds * 1000 + 2500);
        function tick() {
          const turned = state.angle - start >= Math.PI * 2 - 0.002;
          if (turned || performance.now() > limit) resolve();
          else requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      });
      await new Promise((resolve) => {
        rec.onstop = resolve;
        rec.stop();
      });
      stream.getTracks().forEach((t) => t.stop());
      if (chunks.length) downloadBlob(new Blob(chunks, { type: "video/webm" }), baseName(state.name) + ".webm");
    } catch (err) {
      showNotice("Не удалось записать видео.", true);
    } finally {
      recording = false;
      state.paused = wasPaused;
      syncPlay();
      btn.disabled = false;
      btn.textContent = "Видео";
    }
  }

  function bindSlider(id, read, write) {
    const input = $(id);
    const apply = () => {
      write(Number(input.value));
      paintRange(input);
    };
    input.addEventListener("input", apply);
    apply();
  }

  bindSlider("speed", null, (v) => {
    state.seconds = v;
    $("speedVal").textContent = v + " с";
    $("speed").setAttribute("aria-valuenow", String(v));
  });
  bindSlider("tiltX", null, (v) => {
    state.tiltX = v;
    $("tiltXVal").textContent = v + "°";
    applySpin();
  });
  bindSlider("tiltZ", null, (v) => {
    state.tiltZ = v;
    $("tiltZVal").textContent = v + "°";
    applySpin();
  });
  bindSlider("thick", null, (v) => {
    state.thick = v / 100;
    $("thickVal").textContent = v + "%";
    applyThickness();
  });

  $("play").addEventListener("click", () => {
    state.paused = !state.paused;
    syncPlay();
  });
  $("resetTilt").addEventListener("click", () => {
    state.tiltX = 0;
    state.tiltZ = 0;
    $("tiltX").value = "0";
    $("tiltZ").value = "0";
    $("tiltXVal").textContent = "0°";
    $("tiltZVal").textContent = "0°";
    paintRange($("tiltX"));
    paintRange($("tiltZ"));
    applySpin();
  });
  document.querySelectorAll(".seg button").forEach((btn) => {
    btn.addEventListener("click", () => setAxis(btn.dataset.axis));
  });
  document.querySelectorAll(".swatch[data-color]").forEach((btn) => {
    btn.addEventListener("click", () => setBg(btn.dataset.color));
  });
  $("bg").addEventListener("input", () => setBg($("bg").value));
  $("glb").addEventListener("click", exportGlb);
  $("video").addEventListener("click", recordTurn);
  $("pick").addEventListener("click", () => fileInput.click());
  $("replace").addEventListener("click", () => fileInput.click());
  $("sample").addEventListener("click", loadSample);
  $("sampleDock").addEventListener("click", loadSample);
  fileInput.addEventListener("change", () => {
    const file = fileInput.files && fileInput.files[0];
    if (file) loadFile(file);
    fileInput.value = "";
  });

  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    dragDepth++;
    document.body.classList.add("is-drag");
  });
  window.addEventListener("dragover", (e) => {
    if (!e.dataTransfer) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });
  window.addEventListener("dragleave", () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) document.body.classList.remove("is-drag");
  });
  window.addEventListener("drop", (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove("is-drag");
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (file) loadFile(file);
  });

  window.addEventListener("keydown", (e) => {
    if (e.code !== "Space") return;
    if (e.target.closest("input, textarea, button, select, a")) return;
    if (!mesh) return;
    e.preventDefault();
    state.paused = !state.paused;
    syncPlay();
  });

  window.addEventListener("resize", layout);
  if (window.ResizeObserver) new ResizeObserver(() => layout()).observe(dock);

  setBg(state.bg);
  syncPlay();
  applySpin();
  layout();
  if (new URLSearchParams(location.search).get("sample") === "1") loadSample();

  let last = 0;
  function frame(t) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, last ? (t - last) / 1000 : 0);
    last = t;
    if (mesh && !state.paused && state.seconds > 0) {
      state.angle += (Math.PI * 2) / state.seconds * dt;
      spinGroup.rotation[state.axis] = state.angle;
    }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(frame);
})();
