/*
    Copies built contracts into `build/contracts`, one json file per contract. These files are attached to GitHub releases.
    `payments` repo generates golang bindings from them. Run it using `npm run build:release`.
*/

import { copyFileSync, mkdirSync, readdirSync, rmSync } from 'fs'
import { basename, join } from 'path'

const source = 'artifacts/contracts'
const destination = 'build/contracts'

rmSync(destination, { recursive: true, force: true })
mkdirSync(destination, { recursive: true })

const files = readdirSync(source, { recursive: true }).filter(file => file.endsWith('.json'))
for (const file of files) {
    copyFileSync(join(source, file), join(destination, basename(file)))
}

console.log(`${files.length} files are saved into ${destination}`)
