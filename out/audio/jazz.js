/* SAL Café — "spin the record" music player.
   Tap the vinyl in the opening scene: it spins up and the café track plays; tap again: it pauses and the record slows to a stop.
   Audio always starts from the tap itself, so it works within iPhone / iPad / Android autoplay rules. */
(function () {
  var me = document.currentScript, base = me ? me.src.replace(/jazz\.js[^/]*$/, "") : "audio/";
  var ar = document.documentElement.lang === "ar";
  var T = ar ? { hint: "أدِر الأسطوانة لتشغيل الأجواء 🎵", playing: "يعزف الآن · اضغط للإيقاف", play: "تشغيل موسيقى الجاز", pause: "إيقاف الموسيقى" }
             : { hint: "Spin to play the vibes 🎵", playing: "Now playing · tap to pause", play: "Play the jazz soundtrack", pause: "Pause the music" };
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  // One shared player. The track is chosen in the admin dashboard (Settings → Music) and handed over
  // by the menu as <html data-sal-music="/api/music/…">; with no track set, the record stays decorative.
  var a = new Audio(); a.preload = "none"; a.loop = true; a.volume = 0.45;
  var musicSrc = function () { return document.documentElement.getAttribute("data-sal-music") || ""; };
  var disc, btn, hint, angle = 0, speed = 0, target = 0, last = 0, raf = 0, hintTimer;
  var RPM = 150; // degrees per second at full speed

  function spin(now) {
    var dt = Math.min(0.05, (now - (last || now)) / 1000); last = now;
    speed += (target - speed) * Math.min(1, dt * (target ? 2.4 : 1.6));   // smooth spin-up / slow-down
    angle = (angle + speed * dt) % 360;
    disc.style.transform = "rotate(" + angle.toFixed(2) + "deg)";
    if (target || speed > 0.6) raf = requestAnimationFrame(spin); else { raf = 0; last = 0; speed = 0; }
  }
  function motor(on) {
    target = on && !reduce ? RPM : 0;
    if (!raf && !reduce) { last = 0; raf = requestAnimationFrame(spin); }
  }
  function state() {
    var on = !a.paused && !a.ended;
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.setAttribute("aria-label", on ? T.pause : T.play);
    document.documentElement.classList.toggle("sal-playing", on);
    hint.textContent = on ? T.playing : T.hint;
    clearTimeout(hintTimer);
    hint.classList.remove("gone");
    if (on) hintTimer = setTimeout(function () { hint.classList.add("gone"); }, 3200);
    motor(on);
  }
  function toggle() {
    if (!a.paused && !a.ended) { a.pause(); }
    else {
      var src = musicSrc(); if (!src) return;
      if (a.getAttribute("src") !== src) a.src = src;
      if (a.ended) a.currentTime = 0;
      ripple();
      var p = a.play(); if (p && p.catch) p.catch(function () { state(); });
    }
    state();
  }
  function ripple() {
    if (reduce) return;
    var r = document.createElement("span"); r.className = "sal-ripple";
    btn.appendChild(r); setTimeout(function () { r.remove(); }, 900);
  }

  function mount() {
    var vinyl = document.querySelector(".hero .vinyl"); disc = vinyl && vinyl.querySelector(".vinyl__disc");
    if (!vinyl || !disc) return;
    var css = document.createElement("style");
    css.textContent =
      ".hero .vinyl__disc{animation:none!important;will-change:transform}" +
      ".hero .stage{-webkit-tap-highlight-color:transparent}.hero .vinyl__disc,.hero .vinyl__label,.hero .vinyl__sheen{pointer-events:none}" +
      ".sal-disc-btn{position:absolute;inset:0;z-index:0;border:0;padding:0;margin:0;border-radius:50%;background:none;cursor:pointer;-webkit-tap-highlight-color:transparent;touch-action:manipulation}" +
      ".sal-disc-btn:focus-visible{outline:2px solid #B8955A;outline-offset:4px}" +
      ".hero .vinyl{transition:box-shadow .5s ease, filter .5s ease}" +
      "html.sal-playing .hero .vinyl{box-shadow:0 18px 46px rgba(0,0,0,.6),0 0 0 1px rgba(179,58,39,.35),0 0 38px rgba(179,58,39,.28)}" +
      ".sal-disc-btn:active~.vinyl__sheen,.sal-disc-btn:active{filter:brightness(1.12)}" +
      ".sal-ripple{position:absolute;inset:34%;border-radius:50%;border:1.5px solid rgba(236,224,202,.75);pointer-events:none;animation:salRipple .85s cubic-bezier(.22,1,.36,1) forwards}" +
      "@keyframes salRipple{from{transform:scale(.4);opacity:.9}to{transform:scale(2.1);opacity:0}}" +
      ".sal-hint{position:absolute;left:50%;top:calc(100% + 12px);transform:translateX(-50%);white-space:nowrap;z-index:2;pointer-events:none;" +
      "font:500 12px/1.2 Jost,system-ui,sans-serif;letter-spacing:.08em;color:rgba(236,224,202,.9);padding:6px 11px;border:1px solid rgba(236,224,202,.28);" +
      "background:rgba(27,10,11,.55);transition:opacity .6s ease,transform .6s ease;animation:salHint 2.6s ease-in-out 2.2s infinite}" +
      "html[lang=ar] .sal-hint{font-family:'IBM Plex Sans Arabic',Tahoma,sans-serif;letter-spacing:0;font-size:13px}" +
      ".sal-hint.gone{opacity:0;transform:translateX(-50%) translateY(-4px)}" +
      "html.sal-playing .sal-hint{animation:none}" +
      "@keyframes salHint{0%,100%{opacity:.75}50%{opacity:1}}" +
      "html.returning .sal-hint{top:calc(100% + 6px);font-size:11px;padding:4px 8px}" +
      "html.sal-nomusic .sal-hint{display:none}html.sal-nomusic .sal-disc-btn{cursor:default}" +
      "@media (prefers-reduced-motion:reduce){.sal-hint{animation:none}}";
    document.head.appendChild(css);
    btn = document.createElement("button"); btn.type = "button"; btn.className = "sal-disc-btn";
    vinyl.insertBefore(btn, vinyl.firstChild);
    hint = document.createElement("span"); hint.className = "sal-hint"; hint.setAttribute("aria-hidden", "true");
    vinyl.appendChild(hint);
    var stage = vinyl.closest(".stage"); if (stage) { stage.removeAttribute("aria-hidden"); var sl = stage.querySelector(".sleeve"); if (sl) sl.setAttribute("aria-hidden", "true"); }
    btn.addEventListener("click", toggle);
    var sync = function () {
      var src = musicSrc();
      document.documentElement.classList.toggle("sal-nomusic", !src);
      btn.disabled = !src;
      if (a.getAttribute("src") && a.getAttribute("src") !== src) { a.pause(); a.removeAttribute("src"); a.load(); }
    };
    addEventListener("sal:music", sync); sync();
    a.addEventListener("ended", state); a.addEventListener("pause", state); a.addEventListener("play", state);
    state();
  }
  // Attach only after React has finished hydrating the page, so the menu itself is never altered or re-rendered.
  function whenReady(tries) {
    var v = document.querySelector(".hero .vinyl");
    var hydrated = v && Object.keys(v).some(function (k) { return k.indexOf("__reactFiber") === 0; });
    if (hydrated || tries > 100) setTimeout(mount, 50); else setTimeout(function () { whenReady(tries + 1); }, 100);
  }
  if (document.readyState === "complete") whenReady(0); else addEventListener("load", function () { whenReady(0); });
})();
