// Dev tool: draws the product illustrations (public/products/*.svg) and the spice background patterns.
// Run: node scripts/gen-art.mjs     (output is committed, so deployments don't need to run it)
import fs from 'node:fs'
import path from 'node:path'

const out = path.resolve('public')
fs.mkdirSync(path.join(out, 'products'), { recursive: true })

const mulberry = (a) => () => {
  a |= 0; a = (a + 0x6d2b79f5) | 0
  let t = Math.imul(a ^ (a >>> 15), 1 | a)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const hex2rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
const mix = (a, b, t) => '#' + hex2rgb(a).map((v, i) => Math.round(v + (hex2rgb(b)[i] - v) * t).toString(16).padStart(2, '0')).join('')
const lighten = (c, t) => mix(c, '#ffffff', t)
const darken = (c, t) => mix(c, '#000000', t)

// code -> how the spice looks. (Art direction only; names/prices live in the CSV/DB.)
const LOOK = {
  '001': ['powder', '#c0281c'], '002': ['flakes', '#d2391d'], '003': ['powder', '#8f5d2c'],
  '004': ['powder', '#e6a50a'], '005': ['flakes', '#8a2417'], '006': ['powder', '#5e3a1a'],
  '007': ['flour', '#7d4d35'], '008': ['flour', '#d9ceb6'], '009': ['seeds', '#6c9a3c', 'oval'],
  '010': ['powder', '#b07a3a'], '011': ['seeds', '#d9a441', 'angular'], '012': ['powder', '#c99a2e'],
  '013': ['seeds', '#4a3524', 'round'], '014': ['pods', '#8fae5a'], '015': ['sticks', '#a85c2a'],
  '016': ['seeds', '#a08440', 'long'], '017': ['powder', '#d3a620'], '018': ['powder', '#3b3531'],
  '019': ['chunks', '#b0804f'], '020': ['chunks', '#3d2c24'],
}

function productSvg(code, [type, color, shape]) {
  const R = mulberry(Number(code) * 7919 + 13)
  const rnd = (a, b) => a + R() * (b - a)
  const top = (x) => 196 - 100 * Math.max(0, 1 - ((x - 200) / 118) ** 2) // mound profile
  const bg1 = lighten(color, 0.86), bg2 = lighten(color, 0.7)
  let body = ''

  const particles = (n, draw) => {
    for (let i = 0; i < n; i++) {
      const x = rnd(86, 314), t = top(x)
      const y = t + (205 - t) * Math.sqrt(R()) * 0.96 + 2
      body += draw(x, y, i)
    }
  }

  if (type === 'powder' || type === 'flour') {
    const pts = []
    for (let x = 84; x <= 316; x += 4) pts.push(`${x},${top(x).toFixed(1)}`)
    body += `<polygon points="84,206 ${pts.join(' ')} 316,206" fill="url(#mound)"/>`
    body += `<path d="M110,${top(110) + 6} Q150,${top(150) - 4} 196,${top(196) + 1}" stroke="${lighten(color, 0.45)}" stroke-width="5" fill="none" stroke-linecap="round" opacity=".55"/>`
    particles(type === 'flour' ? 70 : 110, (x, y) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${rnd(0.8, 2.2).toFixed(1)}" fill="${R() > 0.5 ? lighten(color, 0.35) : darken(color, 0.2)}" opacity=".55"/>`)
  } else if (type === 'flakes') {
    body += `<polygon points="88,206 ${[...Array(30)].map((_, i) => `${88 + i * 8},${top(88 + i * 8).toFixed(1) + 4}`).join(' ')} 316,206" fill="${darken(color, 0.25)}"/>`
    particles(190, (x, y) => `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${rnd(7, 14).toFixed(1)}" height="${rnd(3, 6).toFixed(1)}" rx="1.6" transform="rotate(${rnd(0, 180).toFixed(0)} ${x.toFixed(1)} ${y.toFixed(1)})" fill="${R() > 0.35 ? color : lighten(color, 0.25)}"/>`)
  } else if (type === 'seeds') {
    body += `<polygon points="88,206 ${[...Array(30)].map((_, i) => `${88 + i * 8},${top(88 + i * 8).toFixed(1) + 5}`).join(' ')} 316,206" fill="${darken(color, 0.3)}"/>`
    const sz = { round: [2.6, 2.6], oval: [6.5, 4.2], angular: [5, 4], long: [7, 2.4] }[shape]
    particles(shape === 'round' ? 520 : 240, (x, y) => {
      const c = R() > 0.5 ? color : R() > 0.5 ? lighten(color, 0.2) : darken(color, 0.15)
      return `<ellipse cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" rx="${sz[0]}" ry="${sz[1]}" transform="rotate(${rnd(0, 180).toFixed(0)} ${x.toFixed(1)} ${y.toFixed(1)})" fill="${c}"/>`
    })
  } else if (type === 'sticks') {
    for (const [a, dx] of [[-24, -48], [-9, -18], [6, 14], [20, 44], [2, -2]]) {
      const x = 200 + dx
      body += `<g transform="rotate(${a} ${x} 205)"><rect x="${x - 12}" y="78" width="24" height="140" rx="12" fill="url(#stick)"/>
        <ellipse cx="${x}" cy="84" rx="12" ry="6" fill="${darken(color, 0.25)}"/><path d="M${x - 5},84 a5,3 0 1 1 8,2" stroke="${lighten(color, 0.35)}" stroke-width="1.6" fill="none"/>
        <path d="M${x - 4},96 V210 M${x + 5},96 V210" stroke="${darken(color, 0.2)}" stroke-width="1.4" opacity=".55"/></g>`
    }
  } else if (type === 'pods') {
    body += `<polygon points="88,206 ${[...Array(30)].map((_, i) => `${88 + i * 8},${top(88 + i * 8).toFixed(1) + 5}`).join(' ')} 316,206" fill="${darken(color, 0.35)}"/>`
    particles(120, (x, y) => `<path d="M${x - 9},${y} Q${x},${y - 6.5} ${x + 9},${y} Q${x},${y + 6.5} ${x - 9},${y} Z" transform="rotate(${rnd(0, 180).toFixed(0)} ${x.toFixed(1)} ${y.toFixed(1)})" fill="${R() > 0.4 ? color : darken(color, 0.15)}" stroke="${darken(color, 0.3)}" stroke-width=".8"/>`)
  } else if (type === 'chunks') {
    body += `<polygon points="88,206 ${[...Array(30)].map((_, i) => `${88 + i * 8},${top(88 + i * 8).toFixed(1) + 5}`).join(' ')} 316,206" fill="${darken(color, 0.4)}"/>`
    particles(140, (x, y) => {
      const s = rnd(5, 10), pts = [...Array(5)].map((_, k) => { const a = (k / 5) * 6.283 + rnd(-0.4, 0.4); return `${(x + Math.cos(a) * s * rnd(0.7, 1.1)).toFixed(1)},${(y + Math.sin(a) * s * rnd(0.6, 1)).toFixed(1)}` }).join(' ')
      return `<polygon points="${pts}" fill="${R() > 0.5 ? color : darken(color, 0.22)}" stroke="${lighten(color, 0.25)}" stroke-width=".6"/>`
    })
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" width="400" height="300">
<defs>
  <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${bg1}"/><stop offset="1" stop-color="${bg2}"/></linearGradient>
  <radialGradient id="mound" cx=".4" cy=".25" r=".9"><stop offset="0" stop-color="${lighten(color, 0.3)}"/><stop offset=".55" stop-color="${color}"/><stop offset="1" stop-color="${darken(color, 0.28)}"/></radialGradient>
  <linearGradient id="stick" x1="0" x2="1"><stop offset="0" stop-color="${darken(color, 0.2)}"/><stop offset=".45" stop-color="${lighten(color, 0.18)}"/><stop offset="1" stop-color="${darken(color, 0.3)}"/></linearGradient>
  <linearGradient id="bowl" x1="0" x2="1"><stop offset="0" stop-color="#d9cbb3"/><stop offset=".4" stop-color="#f7f0e3"/><stop offset="1" stop-color="#cdbd9f"/></linearGradient>
</defs>
<rect width="400" height="300" fill="url(#bg)"/>
<circle cx="338" cy="52" r="70" fill="#fff" opacity=".35"/><circle cx="48" cy="262" r="58" fill="#fff" opacity=".25"/>
<ellipse cx="200" cy="268" rx="140" ry="14" fill="#000" opacity=".12"/>
<ellipse cx="200" cy="196" rx="132" ry="27" fill="#bfae8f"/>
${body}
<path d="M68,196 Q68,266 200,266 Q332,266 332,196 Q200,224 68,196 Z" fill="url(#bowl)"/>
<ellipse cx="200" cy="196" rx="132" ry="27" fill="none" stroke="#fff" stroke-width="2.5" opacity=".7"/>
<path d="M92,222 Q120,250 168,256" stroke="#fff" stroke-width="5" fill="none" opacity=".45" stroke-linecap="round"/>
</svg>
`
}

for (const [code, look] of Object.entries(LOOK)) fs.writeFileSync(path.join(out, 'products', `${code}.svg`), productSvg(code, look))

// Generic fallback for products without a picture (jar of spice).
fs.writeFileSync(path.join(out, 'products', 'default.svg'), productSvg('777', ['powder', '#b9824a']))

// ---- background patterns: line icons of spices on a transparent tile ----
function pattern(stroke, opacity, size = 260) {
  const R = mulberry(42)
  const star = (x, y, r) => {
    const pts = [...Array(16)].map((_, i) => { const a = (i / 16) * 6.283 - 1.57, rr = i % 2 ? r * 0.45 : r; return `${(x + Math.cos(a) * rr).toFixed(1)},${(y + Math.sin(a) * rr).toFixed(1)}` })
    return `<polygon points="${pts.join(' ')}"/><circle cx="${x}" cy="${y}" r="${r * 0.18}"/>`
  }
  const chilli = (x, y, s, rot) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})"><path d="M0,0 C18,-6 34,6 40,26 C28,20 14,14 0,12 C-4,8 -4,4 0,0 Z"/><path d="M0,2 C-6,-4 -8,-8 -4,-12"/></g>`
  const cardamom = (x, y, s, rot) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})"><path d="M-16,0 Q0,-12 16,0 Q0,12 -16,0 Z"/><path d="M-12,0 Q0,-6 12,0 M-12,0 Q0,6 12,0"/></g>`
  const cinnamon = (x, y, s, rot) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})"><rect x="-26" y="-7" width="52" height="14" rx="7"/><circle cx="26" cy="0" r="7"/><path d="M23,0 a3,3 0 1 1 3,3"/></g>`
  const leaf = (x, y, s, rot) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})"><path d="M0,0 Q14,-22 0,-40 Q-14,-22 0,0 Z"/><path d="M0,0 V-34"/></g>`
  const pepper = (x, y) => `<circle cx="${x}" cy="${y}" r="5"/><circle cx="${x + 10}" cy="${y + 6}" r="5"/><circle cx="${x - 4}" cy="${y + 11}" r="5"/>`
  const clove = (x, y, s, rot) => `<g transform="translate(${x} ${y}) rotate(${rot}) scale(${s})"><path d="M0,-14 V10"/><circle cx="0" cy="-16" r="5"/><path d="M-5,-12 Q0,-4 5,-12"/></g>`
  const g = [
    star(48, 52, 20), chilli(150, 40, 0.9, 20), pepper(220, 70), cardamom(40, 140, 1, -30), cinnamon(130, 130, 0.9, 25),
    leaf(215, 170, 0.8, 30), clove(60, 215, 1, 40), star(150, 215, 13), chilli(205, 240, 0.7, -25), pepper(100, 175), leaf(12, 100, 0.55, -50),
  ].join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><g fill="none" stroke="${stroke}" stroke-opacity="${opacity}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${g}</g></svg>\n`
}
fs.writeFileSync(path.join(out, 'spice-pattern.svg'), pattern('#7a5a2e', 0.16))
fs.writeFileSync(path.join(out, 'spice-pattern-light.svg'), pattern('#ffffff', 0.16))
console.log('Generated', Object.keys(LOOK).length + 1, 'product images and 2 patterns in public/')
