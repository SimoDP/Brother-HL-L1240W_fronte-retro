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
  dl1.className = "dl dl-on";
  dl2.hidden = data.single_page;
  $("#printed").hidden = data.single_page;
  if (!data.single_page) {
    dl2.href = data.files.back.url;
    dl2.download = data.files.back.filename;
    $("#dl-2-name").textContent = data.files.back.filename;
  }
  lockSecond(true);
  $("#howto").hidden = true;
  anim.stop();
  show("result");
}

function lockSecond(locked) {
  const dl2 = $("#dl-2");
  dl2.className = "dl " + (locked ? "dl-off" : "dl-on");
  dl2.setAttribute("aria-disabled", String(locked));
  dl2.tabIndex = locked ? -1 : 0;
}

function firstRoundDone() {
  if (!current || current.single_page) return;
  $("#dl-1").className = "dl done";
  $("#printed").hidden = true;
  lockSecond(false);
  const howto = $("#howto");
  if (howto.hidden) {
    howto.hidden = false;
    anim.configure({ blank: current.blank_added });
    anim.restart();
    howto.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  }
}

$("#dl-1").addEventListener("click", () => setTimeout(firstRoundDone, 300));
$("#printed").addEventListener("click", firstRoundDone);
$("#dl-2").addEventListener("click", (e) => {
  if ($("#dl-2").getAttribute("aria-disabled") === "true") e.preventDefault();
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
  // Una timeline continua di 10 s in 3 passaggi. Ogni foglio ha posizione,
  // scala e opacità calcolate dal tempo t: niente librerie, solo matematica.
  const LOOP = 10;
  const PHASES = [0, 3.2, 6.0];         // inizio di ogni passaggio
  const STILLS = [2.9, 5.8, 9.6];       // fotogrammi fermi per reduced-motion
  const SLOT = [288, 100], OUT = [288, 80], TRAY = [250, 246], FEED = [250, 205];

  const sheets = [...document.querySelectorAll("#sheets .s-sheet")];
  const inks = sheets.map((g) => g.querySelector(".s-ink"));
  const arrow = $("#arrow"), counter = $("#counter"), caption = $("#caption");
  const dots = [...document.querySelectorAll(".dot")];
  const playBtn = document.querySelector('[data-action="play"]');

  let t = 0, playing = false, raf = 0, last = 0, blank = false, shownPhase = -1;

  const clamp = (x) => Math.max(0, Math.min(1, x));
  const ease = (x) => { x = clamp(x); return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2; };
  const prog = (start, dur) => ease((t - start) / dur);
  const lerp = (a, b, p) => a + (b - a) * p;

  const faceUp = () => config.reinsert_face === "up";
  const toPrinter = () => config.reinsert_top !== "me";

  function captions() {
    const face = faceUp() ? "girala (lato stampato in su)" : "senza girarla (lato stampato in giù)";
    const top = toPrinter() ? "cima verso la stampante" : "cima verso di te";
    return [
      "Stampa il file ①: i fogli escono a faccia in giù.",
      `Prendi la pila e rimettila nel vassoio ${face}, ${top}.`,
      blank ? "Stampa il file ②: il primo foglio esce bianco, è previsto." : "Stampa il file ②: escono i retro.",
    ];
  }

  const phaseAt = () => (t < PHASES[1] ? 0 : t < PHASES[2] ? 1 : 2);

  function draw() {
    const up = faceUp();
    const sY = Math.cos(Math.PI * (up ? prog(3.8, 0.8) : 0)); // capovolgimento: 1 → -1
    // Se la pila si capovolge, il foglio in cima cambia: cambia anche l'ordine di prelievo.
    const feedRank = (i) => (up ? i : 2 - i);

    sheets.forEach((g, i) => {
      let x = SLOT[0], y = SLOT[1], sc = 1, op = 0, flip = 1, ink = 0;
      const a = 0.3 + 0.9 * i;
      if (t >= a) {
        const p = prog(a, 0.7);
        x = OUT[0]; y = lerp(SLOT[1], OUT[1] - 6 * i, p); op = clamp(p * 3); sc = lerp(0.92, 1, p);
      }
      if (t >= 3.2) {
        const mv = prog(4.6, 1.0);
        x = lerp(OUT[0], TRAY[0], mv);
        y = lerp(OUT[1] - prog(3.2, 0.6) * 50, TRAY[1], mv) - 6 * i * sY;
        sc = lerp(1, 1.15, mv); flip = sY; ink = up && sY < 0 ? 1 : 0;
      }
      const c = 6.0 + 1.1 * feedRank(i);
      if (t >= c) {
        const pin = prog(c, 0.35);
        x = lerp(TRAY[0], FEED[0], pin); y = lerp(y, FEED[1], pin); op = 1 - pin; sc = 1.15;
        if (t >= c + 0.5) {
          const k = feedRank(i), p = prog(c + 0.5, 0.6);
          x = OUT[0]; y = lerp(SLOT[1], OUT[1] - 6 * k, p); op = clamp(p * 3); sc = lerp(0.92, 1, p); flip = 1; ink = 0;
        }
      }
      g.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${sc.toFixed(3)} ${(sc * flip).toFixed(3)})`);
      g.setAttribute("opacity", op.toFixed(2));
      inks[i].setAttribute("opacity", ink);
    });

    const arrowOp = t >= 3.8 && t < 6.0 ? Math.min(prog(3.8, 0.3), 1 - prog(5.7, 0.3)) : 0;
    const mv = prog(4.6, 1.0);
    const spin = toPrinter() ? 0 : 180 * prog(3.8, 0.8);
    arrow.setAttribute("transform", `translate(${lerp(OUT[0], TRAY[0], mv).toFixed(1)} ${(lerp(OUT[1] - 50, TRAY[1], mv) - 14).toFixed(1)}) rotate(${spin.toFixed(1)})`);
    arrow.setAttribute("opacity", arrowOp.toFixed(2));

    const first = ["1", "3", "5"], second = blank ? ["bianca ✓", "4", "2"] : ["6", "4", "2"];
    let text = "";
    if (t < 3.2) { const s = first.filter((_, i) => t >= 0.8 + 0.9 * i); if (s.length) text = "fronte: " + s.join(" · "); }
    else if (t >= 6.5) { const s = second.filter((_, k) => t >= 7.0 + 1.1 * k); if (s.length) text = "retro: " + s.join(" · "); }
    counter.textContent = text;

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
    if ($("#howto").hidden) return;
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
