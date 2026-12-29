// Windows doesn't draw flag emoji: there, a flag-only font (fonts/TwemojiCountryFlags.woff2) takes over
// the regional-indicator characters. Port of country-flag-emoji-polyfill 0.1.10 (MIT, see vendor/README.md),
// with the font served from here instead of jsDelivr.
const EMOJI_FONTS = '"Twemoji Mozilla","Apple Color Emoji","Segoe UI Emoji","Segoe UI Symbol","Noto Color Emoji","EmojiOne Color","Android Emoji",sans-serif';

// True when the browser draws the emoji in colour (white and black text give the same coloured pixel).
function drawsInColour(emoji) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.textBaseline = "top";
  ctx.font = `100px ${EMOJI_FONTS}`;
  ctx.scale(0.01, 0.01);
  const pixel = colour => {
    ctx.clearRect(0, 0, 100, 100);
    ctx.fillStyle = colour;
    ctx.fillText(emoji, 0, 0);
    return ctx.getImageData(0, 0, 1, 1).data.join(",");
  };
  const white = pixel("#fff");
  const black = pixel("#000");
  return black === white && !black.startsWith("0,0,0,");
}

export function polyfillCountryFlags() {
  if (!drawsInColour("\u{1F60A}") || drawsInColour("\u{1F1E8}\u{1F1ED}")) return;
  const style = document.createElement("style");
  style.textContent = `@font-face{font-family:"Twemoji Country Flags";
    unicode-range:U+1F1E6-1F1FF,U+1F3F4,U+E0062-E0063,U+E0065,U+E0067,U+E006C,U+E006E,U+E0073-E0074,U+E0077,U+E007F;
    src:url("fonts/TwemojiCountryFlags.woff2") format("woff2");font-display:swap;}`;
  document.head.append(style);
}
