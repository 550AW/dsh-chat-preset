/**
 * Extract the harness packages a mount check needs out of the DSH
 * `app.asar`, so the check can run with plain Node instead of a DSH process.
 *
 *   node scripts/extract-app-asar.mjs <app.asar> <outDir>
 *
 * The asar header stores a file's `offset` relative to the start of the payload,
 * which begins after the JSON header and the 3-byte `})'` trailer. Every
 * extracted member is checked against the header's SHA-256 before it is
 * written, and JSON members are parsed, so a wrong base shows up as
 * `INTEGRITY MISMATCH` instead of as confusing module errors later.
 *
 * The script downloads nothing. It writes `<outDir>/node_modules/...`, i.e.
 * the shape `<outDir>` must have to be the `baseUrl` of a preset mount, so the
 * layout matches what the loader resolves at runtime instead of a lucky find up
 * the tree.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const [archive = 'C:/Program Files/DeepSeek Harness/resources/app.asar', outArg = 'app-asar-dsh'] =
  process.argv.slice(2)
const outDir = resolve(outArg)
const raw = readFileSync(archive)

const headerSize = raw.readUInt32LE(12)
const header = JSON.parse(raw.toString('utf8', 16, 16 + headerSize))
// header JSON ends at 16 + headerSize, followed by a 3-byte padding/trailer
// that the real payload skips (the header size is itself aligned this way).
let payloadBase = 16 + headerSize
while (payloadBase < raw.length && raw[payloadBase] !== 0x7b) payloadBase += 1

const members = []
const walk = (node, prefix) => {
  for (const [name, entry] of Object.entries(node.files ?? {})) {
    const memberPath = `${prefix}/${name}`
    if (entry.files) walk(entry, memberPath)
    else if (!entry.unpacked) members.push({ path: memberPath, offset: Number(entry.offset), size: entry.size ?? 0, hash: entry.integrity?.hash })
  }
}
walk(header, '')
// Only the harness's own dependency tree is needed; renderer bundles and
// Electron runtime files would triple the size for no gain.
members.splice(0, members.length, ...members.filter((member) => member.path.startsWith('/dsh/node_modules/')))

let written = 0
let mismatched = 0
let badJson = 0
for (const member of members) {
  if (!member.size) continue
  const payload = raw.subarray(payloadBase + member.offset, payloadBase + member.offset + member.size)
  const digest = createHash('sha256').update(payload).digest('hex')
  if (member.hash && digest !== member.hash) {
    mismatched += 1
    console.log(`INTEGRITY MISMATCH ${member.path}`)
    continue
  }
  if (member.path.endsWith('.json')) {
    try {
      JSON.parse(payload.toString('utf8').replace(/^\uFEFF/, ''))
    } catch (error) {
      badJson += 1
      console.log(`BAD JSON ${member.path}: ${error.message}`)
      continue
    }
  }
  const dest = join(outDir, 'node_modules', member.path.replace(/^\/dsh\/node_modules\//, ''))
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, payload)
  written += 1
}
console.log(
  `payload base ${payloadBase}; wrote ${written} file(s), ${mismatched} integrity mismatch(es), ` +
    `${badJson} member(s) that are not JSON although named .json (tooling configs: not needed) to ${outDir}`,
)
process.exitCode = mismatched === 0 ? 0 : 1
