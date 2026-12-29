// Press ripple, like Compose's ripple on the elements that have one in the app (clickable rows,
// Surface(onClick), Button, TextButton, IconButton, DropdownMenuItem). material-ripple's timings:
// fades in over 75 ms while it grows for 225 ms from 30 % of the larger side to half the diagonal
// + 10 dp, its centre drifting from the touch point to the middle; after the release (and once
// grown) it fades out over 150 ms. Colour: the element's content colour at 10 % (pressed state).

const SELECTOR = [
  ".grid tbody tr", ".chip", ".guess-tile", ".grad-btn", ".dlg-btn", ".danger-btn",
  ".icon-btn", ".map-opt", ".cap-menu button", ".member-list button",
].join(",");

export function initRipple() {
  document.addEventListener("pointerdown", e => {
    if (e.button !== 0) return;
    const el = e.target.closest(SELECTOR);
    if (!el || el.disabled || el.matches(".map-opt.selected")) return;
    start(el, e);
  }, true);
}

function start(el, e) {
  const row = el.matches("tr");
  // A table row can't hold the layer: it goes into the scrolling box, over the row, under the sticky header.
  const host = row ? el.closest(".table-wrap") : el;
  if (getComputedStyle(host).position === "static") host.style.position = "relative";
  const hb = host.getBoundingClientRect(), eb = el.getBoundingClientRect();
  const clip = document.createElement("span");
  clip.className = "rpl-clip";
  let w = eb.width, h = eb.height, x = e.clientX - eb.left, y = e.clientY - eb.top;
  if (el.matches(".icon-btn")) {
    // IconButton: an unbounded circle of 20 dp radius from the middle.
    clip.style.cssText = `left:${eb.width / 2 - 20}px;top:${eb.height / 2 - 20}px;width:40px;height:40px;border-radius:50%;`;
    w = h = 40; x = y = 20;
  } else if (row) {
    clip.style.cssText = `left:${host.scrollLeft}px;top:${eb.top - hb.top + host.scrollTop}px;width:${host.clientWidth}px;height:${eb.height}px;z-index:1;`;
    w = host.clientWidth; x = e.clientX - hb.left;
  } else {
    clip.style.cssText = "inset:0;border-radius:inherit;";
  }
  const color = getComputedStyle(el).color;
  const r0 = Math.max(w, h) * 0.3, r1 = Math.hypot(w, h) / 2 + 10;
  const dot = document.createElement("i");
  dot.style.cssText = `width:${r1 * 2}px;height:${r1 * 2}px;left:${w / 2 - r1}px;top:${h / 2 - r1}px;background:${color};`;
  clip.append(dot);
  host.append(clip);
  const grow = dot.animate([
    { transform: `translate(${x - w / 2}px,${y - h / 2}px) scale(${r0 / r1})` },
    { transform: "none" },
  ], { duration: 225, easing: "linear", fill: "forwards" });
  dot.animate([{ opacity: 0 }, { opacity: 0.1 }], { duration: 75, easing: "linear", fill: "forwards" });
  const release = () => {
    removeEventListener("pointerup", release, true);
    removeEventListener("pointercancel", release, true);
    grow.finished.catch(() => {}).then(() =>
      clip.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 150, easing: "linear", fill: "forwards" }).finished)
      .catch(() => {}).then(() => clip.remove());
  };
  addEventListener("pointerup", release, true);
  addEventListener("pointercancel", release, true);
}
