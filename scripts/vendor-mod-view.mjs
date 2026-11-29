// Vendors Anubee's shared mod run view into the renderer.
// Run: node scripts/vendor-mod-view.mjs [anubeeDir=../Anubee]
//
// Copies tools/mod-view/{model.js,render.js,templates.json,tlds.txt,view.css,never-hide.json} to
// src/renderer/mod-view/ and tools/mod-view/testdata/* to tests/fixtures/mod-view/,
// byte for byte, and writes VENDORED.json (Anubee commit + sha256 of every file).
// tests/mod-view-drift.test.ts checks the copies against that manifest.
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const anubee = resolve(root, process.argv[2] ?? '../Anubee')
const srcDir = resolve(anubee, 'tools/mod-view')
const viewDst = resolve(root, 'src/renderer/mod-view')
const fixDst = resolve(root, 'tests/fixtures/mod-view')
const VIEW_FILES = ['model.js', 'render.js', 'templates.json', 'tlds.txt', 'view.css', 'never-hide.json']

const sha = (p) => createHash('sha256').update(readFileSync(p)).digest('hex')
const commit = execFileSync('git', ['-C', anubee, 'rev-parse', 'HEAD'], { encoding: 'utf-8' }).trim()

mkdirSync(viewDst, { recursive: true })
// Fixtures are replaced wholesale so a file removed upstream disappears here too.
rmSync(fixDst, { recursive: true, force: true })
mkdirSync(fixDst, { recursive: true })

const files = {}
for (const f of VIEW_FILES) {
  copyFileSync(resolve(srcDir, f), resolve(viewDst, f))
  files[f] = sha(resolve(viewDst, f))
}
const fixtures = {}
for (const f of readdirSync(resolve(srcDir, 'testdata')).sort()) {
  copyFileSync(resolve(srcDir, 'testdata', f), resolve(fixDst, f))
  fixtures[f] = sha(resolve(fixDst, f))
}
writeFileSync(resolve(viewDst, 'VENDORED.json'), JSON.stringify({ anubeeCommit: commit, files, fixtures }, null, 2) + '\n')
console.log(`vendored mod-view from Anubee ${commit.slice(0, 7)}: ${VIEW_FILES.length} files, ${Object.keys(fixtures).length} fixtures`)
