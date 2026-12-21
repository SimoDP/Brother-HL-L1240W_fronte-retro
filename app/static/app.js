"use strict";

// Tutta l'interfaccia dipende da questo oggetto: gli eventi lo cambiano con
// setState() e render() ridisegna la pagina. Nessun altro punto tocca la UI.
const state = {
  screen: "upload",     // login | upload | working | error | result
  job: null,            // risposta di /api/split
  step: 1,              // passo mostrato nel risultato: 1 o 2
  step2Unlocked: false, // diventa true con "Ho stampato il primo giro"
  error: "",
  workingName: "",
  progress: null,       // 0–100 durante l'upload, null mentre il server divide
  uploaded: 0,
  total: 0,
};

let config = { reinsert_face: "down", reinsert_top: "printer", max_upload_mb: 100, file_ttl_min: 15 };

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

function setState(patch) {
  Object.assign(state, patch);
  render();
}

// ---------- render ----------

function render() {
  for (const el of $$("[data-screen]")) el.hidden = el.dataset.screen !== state.screen;

  $("#error-text").textContent = state.error;
  $("#working-name").textContent = state.workingName;
  const uploading = state.progress !== null;
  $("#working-title").textContent = uploading ? `Caricamento ${state.progress}%` : "Divido le pagine…";
  $("#working-detail").textContent = uploading ? `${mb(state.uploaded)} di ${mb(state.total)}` : "";
  $("#bar").classList.toggle("is-busy", !uploading);
  $("#bar-fill").style.width = uploading ? state.progress + "%" : "";
  if (uploading) $("#bar").setAttribute("aria-valuenow", state.progress);
  else $("#bar").removeAttribute("aria-valuenow");

  const job = state.job;
  if (state.screen === "result" && job) {
    $("#sum-name").textContent = job.name;
    $("#sum-pages").textContent = `${job.pages} ${job.pages === 1 ? "pagina" : "pagine"} (${job.pages % 2 ? "dispari" : "pari"})`;
    $("#sum-sheets").textContent = `${job.sheets} ${job.sheets === 1 ? "foglio" : "fogli"} da usare`;
    $("#sum-blank").hidden = !job.blank_added;

    setLink($("#download-1"), job.files.front);
    $("#download-1-name").textContent = job.files.front.filename;
    if (job.files.back) {
      setLink($("#download-2"), job.files.back);
      $("#download-2-name").textContent = job.files.back.filename;
    }

    const single = job.single_page;
    $("#stepper").hidden = single;
    $("#to-step-2").hidden = single;
    $("#single-note").hidden = !single;

    const step = single ? 1 : state.step;
    for (const el of $$("[data-step]")) el.hidden = Number(el.dataset.step) !== step;
    for (const tab of $$("[data-step-tab]")) {
      const n = Number(tab.dataset.stepTab);
      tab.disabled = n === 2 && !state.step2Unlocked;
      tab.classList.toggle("is-done", n === 1 && state.step2Unlocked && step !== 1);
      if (n === step) tab.setAttribute("aria-current", "step");
      else tab.removeAttribute("aria-current");
    }
  }

  const animVisible = state.screen === "result" && job && !job.single_page && state.step === 2;
  if (animVisible) anim.start({ blank: job.blank_added });
  else anim.stop();
}

function setLink(a, file) {
  a.href = file.url;
  a.download = file.filename;
}

// ---------- eventi ----------

document.addEventListener("click", (e) => {
  const go = e.target.closest("[data-go]");
  if (go) setState({ screen: go.dataset.go, job: null, step: 1, step2Unlocked: false });

  const tab = e.target.closest("[data-step-tab]");
  if (tab && !tab.disabled) setState({ step: Number(tab.dataset.stepTab) });

  const back = e.target.closest("[data-step-go]");
  if (back) setState({ step: Number(back.dataset.stepGo) });

  const ctl = e.target.closest("[data-anim]");
  if (ctl) anim.control(ctl.dataset.anim);
});

$("#to-step-2").addEventListener("click", () => {
  setState({ step: 2, step2Unlocked: true });
  $("#stepper").scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
});

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#login-error");
  err.hidden = true;
  const res = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: $("#password").value }),
  });
  if (res.ok) return setState({ screen: "upload" });
  err.textContent = (await res.json().catch(() => ({}))).detail || "Qualcosa è andato storto.";
  err.hidden = false;
});

const fileInput = $("#file");
fileInput.addEventListener("change", () => {
  if (fileInput.files[0]) upload(fileInput.files[0]);
  fileInput.value = "";
});

const drop = $("#drop");
document.addEventListener("dragover", (e) => {
  if (state.screen !== "upload") return;
  e.preventDefault();
  drop.classList.add("is-over");
});
document.addEventListener("dragleave", (e) => {
  if (!e.relatedTarget) drop.classList.remove("is-over");
});
document.addEventListener("drop", (e) => {
  drop.classList.remove("is-over");
  if (state.screen !== "upload") return;
  e.preventDefault();
  if (e.dataTransfer.files[0]) upload(e.dataTransfer.files[0]);
});

// ---------- caricamento ----------

const mb = (bytes) => (bytes / 1048576).toFixed(bytes < 10485760 ? 1 : 0).replace(".", ",") + " MB";

// XMLHttpRequest al posto di fetch: è l'unico modo per sapere quanto del file è già salito.
function send(file) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/split");
    xhr.responseType = "json";
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      const progress = Math.min(100, Math.round((e.loaded / e.total) * 100));
      // A upload finito il server sta ancora dividendo: la barra passa a "Divido le pagine…"
      setState(progress >= 100 ? { progress: null } : { progress, uploaded: e.loaded, total: e.total });
    };
    xhr.upload.onload = () => setState({ progress: null });
    xhr.onload = () => resolve({ status: xhr.status, data: xhr.response || {} });
    xhr.onerror = () => reject(new Error("rete"));
    const body = new FormData();
    body.append("file", file);
    xhr.send(body);
  });
}

async function upload(file) {
  if (file.size > config.max_upload_mb * 1024 * 1024) {
    return setState({ screen: "error", error: `Il file è troppo grande: il limite è ${config.max_upload_mb} MB.` });
  }
  setState({ screen: "working", workingName: file.name, progress: 0, uploaded: 0, total: file.size });

  let res;
  try {
    res = await send(file);
  } catch {
    return setState({ screen: "error", error: "Non riesco a raggiungere il server. Controlla la connessione e riprova." });
  }
  if (res.status === 401) return setState({ screen: "login" });
  if (res.status !== 200) return setState({ screen: "error", error: res.data.detail || "Qualcosa è andato storto, riprova." });
  setState({ screen: "result", job: res.data, step: 1, step2Unlocked: false });
}

// ---------- animazione ----------
// Una pila vista dall'alto: lato verde FRONTE, lato arancio RETRO.
// La posizione di ogni istante è calcolata dal tempo t (secondi).

const anim = (() => {
  const LOOP = 10;
  const STARTS = [0, 3.0, 6.4];   // inizio dei 3 passaggi
  const STILLS = [2.6, 6.35, 9.6]; // fotogrammi fermi (pausa o movimento ridotto)
  const SLOT = 8, OUT = 25, TRAY = 72, FEED = 50; // posizioni verticali in %

  const card = $("#card"), flipper = $("#flipper"), backSub = $("#back-sub"), badge = $("#done-badge");
  const caption = $("#caption"), count = $("#anim-count"), toggleBtn = $("#anim-toggle");

  let t = 0, playing = false, running = false, raf = 0, last = 0, blank = false;

  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  const prog = (start, dur) => ease((t - start) / dur);
  const lerp = (a, b, p) => a + (b - a) * p;
  const phase = () => (t < STARTS[1] ? 0 : t < STARTS[2] ? 1 : 2);

  function captions() {
    const up = config.reinsert_face === "up";
    const side = up ? "girala, così sopra vedi il FRONTE verde" : "senza girarla, così sopra resta il RETRO bianco";
    const dir = config.reinsert_top === "me" ? "con la cima verso di te" : "con la cima verso la stampante";
    return [
      "Primo giro: i fogli escono a faccia in giù. Sopra vedi il RETRO, ancora bianco.",
      `Prendi la pila e mettila nel vassoio: ${side}, ${dir}.`,
      blank
        ? "Stampa il PDF ②: il retro viene stampato. Il primo foglio resta bianco dietro, è previsto."
        : "Stampa il PDF ②: il retro viene stampato. Fatto!",
    ];
  }

  function draw() {
    const up = config.reinsert_face === "up";
    const toMe = config.reinsert_top === "me";
    // flipY 180 = sopra c'è il RETRO; 0 = sopra c'è il FRONTE
    let y, op, scale, flipY = 180, spin = 0, lift = 0, printed = false, done = 0;

    const pOut = prog(0.3, 0.9);
    y = lerp(SLOT, OUT, pOut); op = clamp(pOut * 2); scale = lerp(0.9, 1, pOut);

    if (t >= STARTS[1]) {
      const turn = prog(3.7, 1.0);
      lift = prog(3.1, 0.5) - prog(5.9, 0.4);
      if (up) flipY = 180 - 180 * turn;
      if (toMe) spin = 180 * turn;
      y = lerp(OUT, TRAY, prog(4.8, 1.1));
    }

    if (t >= STARTS[2]) {
      const pIn = prog(6.6, 0.7);
      y = lerp(TRAY, FEED, pIn); op = 1 - pIn; scale = lerp(1, 0.92, pIn);
      if (t >= 7.4) {
        const pBack = prog(7.4, 0.8);
        y = lerp(SLOT, OUT, pBack); op = clamp(pBack * 2); scale = lerp(0.9, 1, pBack);
        spin = 0; printed = true;
        flipY = 180 * prog(8.4, 0.7); // esce col FRONTE sopra, poi la giriamo: retro stampato
        done = prog(8.9, 0.4);
      }
    }

    card.style.top = y + "%";
    card.style.opacity = op.toFixed(2);
    card.style.transform = `translate(-50%, -50%) rotate(${spin.toFixed(1)}deg) scale(${(scale * (1 + 0.08 * lift)).toFixed(3)})`;
    card.style.filter = lift > 0.01 ? `drop-shadow(0 ${(14 * lift).toFixed(1)}px ${(12 * lift).toFixed(1)}px rgba(0,0,0,.25))` : "none";
    flipper.style.transform = `rotateY(${flipY.toFixed(1)}deg)`;
    card.classList.toggle("is-printed", printed);
    backSub.textContent = printed ? "file ②" : "ancora bianco";
    badge.style.opacity = done.toFixed(2);

    const p = phase();
    const text = captions()[p];
    if (caption.textContent !== text) caption.textContent = text;
    count.textContent = `${p + 1} / 3`;
  }

  function frame(now) {
    t = (t + Math.min(0.05, (now - last) / 1000)) % LOOP;
    last = now;
    draw();
    raf = requestAnimationFrame(frame);
  }

  function setPlaying(on) {
    playing = on && !reducedMotion();
    cancelAnimationFrame(raf);
    if (playing) { last = performance.now(); raf = requestAnimationFrame(frame); }
    toggleBtn.textContent = playing ? "❚❚" : "▶";
    toggleBtn.setAttribute("aria-label", playing ? "Pausa" : "Riproduci");
    toggleBtn.hidden = reducedMotion();
  }

  function jump(p) {
    t = playing ? STARTS[p] : STILLS[p];
    draw();
  }

  return {
    start(opts) {
      if (running) return;
      running = true;
      blank = opts.blank;
      setPlaying(true);
      jump(0);
    },
    stop() {
      running = false;
      playing = false;
      cancelAnimationFrame(raf);
    },
    control(action) {
      if (action === "toggle") { setPlaying(!playing); if (!playing) jump(phase()); }
      if (action === "next") jump((phase() + 1) % 3);
      if (action === "prev") jump((phase() + 2) % 3);
    },
  };
})();

// ---------- avvio ----------

(async function boot() {
  try {
    config = { ...config, ...(await (await fetch("/api/config", { credentials: "same-origin" })).json()) };
  } catch { /* restano i valori di default */ }
  $("#max-mb").textContent = config.max_upload_mb;
  $("#ttl").textContent = config.file_ttl_min;
  setState({ screen: config.auth_required && !config.authenticated ? "login" : "upload" });
})();
