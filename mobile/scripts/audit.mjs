// npm audit at moderate level, with a short list of advisories that have no fix yet and cannot
// reach Ortayol's code. Every other advisory fails, and each exception names why it is safe.
import { execFileSync } from 'node:child_process'

const ACCEPTED = {
  // css-what (via react-native-svg's css-select): only reached by SvgCss/SvgXml parsing of CSS.
  // Ortayol draws lucide icon components and never parses CSS or SVG markup. Fixed in 8.1, which needs css-select 7 too.
  'GHSA-4x64-245j-54h4': 'css-what',
  'GHSA-2xp8-p559-r942': 'css-what',
  'GHSA-9j36-46c5-8qff': 'css-what',
  // domutils: the same way in (css-select). Checked in an unminified export on 2026-12-24: neither is in the app's bundle.
  // The fixed release needs css-select 7, which react-native-svg does not use yet.
  'GHSA-42h4-gpjh-8xhf': 'domutils',
  'GHSA-qx47-vpjg-465w': 'domutils',
  'GHSA-f3vc-4w2g-4762': 'domutils',
  'GHSA-5pwf-qwq7-cwxj': 'domutils',
  'GHSA-pvqx-4ghw-x6gp': 'domutils',
  'GHSA-67qx-9g9r-35qr': 'domutils',
}
const LEVELS = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 }

let report
try {
  report = execFileSync('npm', ['audit', '--json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
} catch (error) {
  report = error.stdout // npm audit exits non-zero when it finds anything
}
const advisories = new Map()
for (const item of Object.values(JSON.parse(report).vulnerabilities || {})) {
  for (const via of item.via) {
    if (typeof via === 'object') advisories.set(via.url.split('/').pop(), { name: via.name, severity: via.severity, title: via.title })
  }
}
const failing = [...advisories].filter(([id, a]) => LEVELS[a.severity] >= LEVELS.moderate && ACCEPTED[id] !== a.name)
for (const [id, a] of advisories) console.log(`${failing.some(([f]) => f === id) ? 'FAIL' : 'ok  '} ${a.severity.padEnd(8)} ${a.name} ${id} ${a.title}`)
if (failing.length) {
  console.error(`${failing.length} advisory(ies) at moderate or above need attention.`)
  process.exit(1)
}
console.log(`npm audit: no unaccepted advisories (${advisories.size} known, ${Object.keys(ACCEPTED).length} accepted with reasons).`)
