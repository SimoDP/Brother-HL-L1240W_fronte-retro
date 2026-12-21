"use strict";

const $ = (sel) => document.querySelector(sel);
const STATES = ["login", "drop", "loading", "error", "result"];
let config = { reinsert_face: "down", reinsert_top: "printer", even_order: "reverse", max_upload_mb: 100 };

function show(id) {
  for (const s of STATES) $("#" + s).hidden = s !== id;
}

// ---------- avvio ----------

async function boot() {
  try {
    const res = await fetch("/api/config", { credentials: "same-origin" });
    config = await res.json();
  } catch { /* restano i valori di default */ }
  $("#max-mb").textContent = config.max_upload_mb;
  $("#ttl").textContent = config.file_ttl_min ?? 15;
  show(config.auth_required && !config.authenticated ? "login" : "drop");
  if (!$("#login").hidden) $("#password").focus();
}

$("#login").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#login-error");
  err.hidden = true;
  const res = await fetch("/api/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ password: $("#password").value }),
  });
  if (res.ok) { config.authenticated = true; show("drop"); return; }
  err.textContent = (await res.json().catch(() => ({}))).detail || "Qualcosa è andato storto.";
  err.hidden = false;
});

// ---------- caricamento ----------

const drop = $("#drop");
const input = $("#file");

input.addEventListener("change", () => input.files[0] && upload(input.files[0]));

["dragenter", "dragover"].forEach((type) =>
  document.addEventListener(type, (e) => {
    if ($("#drop").hidden) return;
    e.preventDefault();
    drop.classList.add("over");
  })
);
["dragleave", "drop"].forEach((type) =>
  document.addEventListener(type, (e) => {
    if (type === "dragleave" && e.relatedTarget) return;
    drop.classList.remove("over");
  })
);
document.addEventListener("drop", (e) => {
  if ($("#drop").hidden) return;
  e.preventDefault();
  const file = e.dataTransfer.files[0];
  if (file) upload(file);
});

function fail(message) {
  $("#error-msg").textContent = message;
  show("error");
}

async function upload(file) {
  input.value = "";
  if (file.size > config.max_upload_mb * 1024 * 1024) {
    return fail(`Il file è troppo grande: il limite è ${config.max_upload_mb} MB.`);
  }
  $("#loading-name").textContent = `${file.name} · sto separando pagine dispari e pari`;
  show("loading");
  const started = performance.now();
  const body = new FormData();
  body.append("file", file);
  let res, data;
  try {
    res = await fetch("/api/split", { method: "POST", body, credentials: "same-origin" });
    data = await res.json();
  } catch {
    return fail("Non riesco a raggiungere il server. Controlla la connessione e riprova.");
  }
  if (res.status === 401) { show("login"); return; }
  if (!res.ok) return fail(data.detail || "Qualcosa è andato storto, riprova.");
  // Il foglio "passa nella stampante" almeno un attimo, così il cambio di stato non sfarfalla.
  const wait = 600 - (performance.now() - started);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  render(data);
}

// ---------- risultato ----------

let current = null;

function render(data) {
  current = data;
  $("#r-name").textContent = data.name;
  $("#r-pages").textContent = `${data.pages} ${data.pages === 1 ? "pagina" : "pagine"} (${data.pages % 2 ? "dispari" : "pari"})`;
  $("#r-sheets").innerHTML = `<b>${data.sheets} ${data.sheets === 1 ? "foglio" : "fogli"}</b> da usare`;
  $("#r-blank").hidden = !data.blank_added;
  $("#r-single").hidden = !data.single_page;

  const dl1 = $("#dl-1"), dl2 = $("#dl-2");
  dl1.href = data.files.front.url;
  dl1.download = data.files.front.filename;
  $("#dl-1-name").textContent = data.files.front.filename;
  if (!data.single_page) {
    dl2.href = data.files.back.url;
    dl2.download = data.files.back.filename;
    $("#dl-2-name").textContent = data.files.back.filename;
  }
  $("#tab-2").hidden = data.single_page;
  $(".phase-tabs").style.gridTemplateColumns = data.single_page ? "1fr" : "";
  $("#printed").hidden = data.single_page;
  $("#tab-2").disabled = true;
  anim.configure({ blank: data.blank_added });
  showPhase(1);
  show("result");
}

// Cambiare fase non scarica niente: i PDF si scaricano solo dai loro pulsanti.
function showPhase(n) {
  for (const i of [1, 2]) {
    $("#tab-" + i).setAttribute("aria-selected", String(i === n));
    $("#tab-" + i).tabIndex = i === n ? 0 : -1;
    $("#phase-" + i).hidden = i !== n;
  }
  if (n === 2) anim.restart(); else anim.stop();
}

$("#tab-1").addEventListener("click", () => showPhase(1));
$("#tab-2").addEventListener("click", () => showPhase(2));
$(".phase-tabs").addEventListener("keydown", (e) => {
  if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
  const target = e.key === "ArrowRight" ? 2 : 1;
  if ($("#tab-" + target).disabled || $("#tab-" + target).hidden) return;
  showPhase(target);
  $("#tab-" + target).focus();
});

$("#printed").addEventListener("click", () => {
  if (!current || current.single_page) return;
  $("#tab-2").disabled = false;
  showPhase(2);
  $(".phase-tabs").scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
});

document.addEventListener("click", (e) => {
  const action = e.target.closest("[data-action]")?.dataset.action;
  if (action === "reset") { anim.stop(); current = null; show("drop"); }
  if (action === "play") anim.toggle();
  if (action === "restart") anim.restart();
  if (action === "prev") anim.go((anim.phase() + 2) % 3);
  if (action === "next") anim.go((anim.phase() + 1) % 3);
  const dot = e.target.closest(".dot");
  if (dot) anim.go(Number(dot.dataset.phase));
});

// ---------- animazione ----------

const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
const reducedMotion = () => motionQuery.matches;

const anim = (() => {
  // Una sola pila di fogli, vista dall'alto: un lato verde (FRONTE) e uno
  // arancio (RETRO). Timeline continua in 3 passaggi, calcolata dal tempo t.
  const LOOP = 10;
  const PHASES = [0, 3.0, 6.4];       // inizio di ogni passaggio
  const STILLS = [2.6, 6.0, 9.6];     // fotogrammi fermi per reduced-motion
  const SLOT = [50, 8], OUT = [50, 25], TRAY = [50, 72], FEED = [50, 50];

  const card = $("#card"), flipper = $("#flipper"), backSub = $("#back-sub"), done = $("#done");
  const caption = $("#caption");
  const dots = [...document.querySelectorAll(".dot")];
  const playBtn = document.querySelector('[data-action="play"]');

  let t = 0, playing = false, raf = 0, last = 0, blank = false, shownPhase = -1;

  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  const prog = (start, dur) => ease((t - start) / dur);
  const lerp = (a, b, p) => a + (b - a) * p;

  const faceUp = () => config.reinsert_face === "up";
  const topToMe = () => config.reinsert_top === "me";

  function captions() {
    const side = faceUp() ? "girala: deve vedersi il FRONTE verde" : "senza girarla: deve vedersi il RETRO bianco";
    const dir = topToMe() ? "con la cima verso di te" : "con la cima verso la stampante";
    return [
      "Stampa il file ①. I fogli escono a faccia in giù: sopra vedi il RETRO, ancora bianco.",
      `Prendi la pila e mettila nel vassoio, ${side}, ${dir}.`,
      blank
        ? "Stampa il file ②: il retro viene stampato. Il primo foglio resta bianco dietro, è previsto."
        : "Stampa il file ②: il retro viene stampato. Fatto!",
    ];
  }

  const phaseAt = () => (t < PHASES[1] ? 0 : t < PHASES[2] ? 1 : 2);

  function draw() {
    // flipY: 180 = si vede il RETRO (faccia in giù), 0 = si vede il FRONTE.
    let x = SLOT[0], y = SLOT[1], scale = 0.9, op = 0, flipY = 180, spin = 0, lift = 0, printed = false, badge = 0;

    // 1) esce dalla stampante e si posa nell'uscita
    const pOut = prog(0.3, 0.9);
    y = lerp(SLOT[1], OUT[1], pOut); scale = lerp(0.9, 1, pOut); op = clamp(pOut * 2);

    // 2) si solleva, eventualmente si gira, scende nel vassoio
    if (t >= PHASES[1]) {
      const up = prog(3.1, 0.5), turn = prog(3.7, 1.0), move = prog(4.8, 1.1), down = prog(5.9, 0.4);
      lift = up - down;
      if (faceUp()) flipY = 180 - 180 * turn;
      if (topToMe()) spin = 180 * turn;
      y = lerp(OUT[1], TRAY[1], move);
    }

    // 3) entra nella stampante, riesce stampata anche dietro
    if (t >= PHASES[2]) {
      const pin = prog(6.6, 0.7);
      y = lerp(TRAY[1], FEED[1], pin); op = 1 - pin; scale = lerp(1, 0.92, pin);
      if (t >= 7.4) {
        const pout = prog(7.4, 0.8);
        y = lerp(SLOT[1], OUT[1], pout); op = clamp(pout * 2); scale = lerp(0.9, 1, pout);
        spin = 0; printed = true;
        // esce a faccia in giù (FRONTE sopra), poi la giriamo per mostrare il RETRO stampato
        flipY = 0 + 180 * prog(8.4, 0.7);
        badge = prog(8.9, 0.4);
      }
    }

    const s = scale * (1 + 0.08 * lift);
    card.style.left = x + "%";
    card.style.top = y + "%";
    card.style.opacity = op.toFixed(2);
    card.style.transform = `translate(-50%, -50%) rotateZ(${spin.toFixed(1)}deg) scale(${s.toFixed(3)})`;
    flipper.style.transform = `rotateY(${flipY.toFixed(1)}deg)`;
    card.style.filter = lift > 0.01 ? `drop-shadow(0 ${(14 * lift).toFixed(1)}px ${(12 * lift).toFixed(1)}px rgba(31,29,26,.25))` : "none";
    card.classList.toggle("printed", printed);
    backSub.textContent = printed ? "file ②" : "ancora bianco";
    done.style.opacity = badge.toFixed(2);

    const phase = phaseAt();
    if (phase !== shownPhase) {
      shownPhase = phase;
      caption.textContent = captions()[phase];
      $("#step-num").textContent = `Passo ${phase + 1} di 3`;
      dots.forEach((d, i) => (i === phase ? d.setAttribute("aria-current", "step") : d.removeAttribute("aria-current")));
    }
  }

  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    t = (t + dt) % LOOP;
    draw();
    raf = requestAnimationFrame(frame);
  }

  function setPlaying(on) {
    playing = on && !reducedMotion();
    cancelAnimationFrame(raf);
    if (playing) { last = performance.now(); raf = requestAnimationFrame(frame); }
    playBtn.classList.toggle("paused", !playing);
    playBtn.setAttribute("aria-label", playing ? "Pausa" : "Riproduci");
    playBtn.hidden = reducedMotion();
  }

  function go(phase) {
    t = playing ? PHASES[phase] : STILLS[phase];
    shownPhase = -1;
    draw();
  }

  motionQuery.addEventListener("change", () => {
    if ($("#phase-2").hidden) return;
    setPlaying(!reducedMotion());
    if (reducedMotion()) go(phaseAt());
  });

  return {
    configure(opts) { blank = !!opts.blank; shownPhase = -1; },
    restart() { setPlaying(true); go(0); },
    stop() { playing = false; cancelAnimationFrame(raf); },
    toggle() { setPlaying(!playing); if (!playing) { shownPhase = -1; draw(); } },
    go,
    phase: phaseAt,
  };
})();

boot();
