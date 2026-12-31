/*
    Joins every contract with all its imports into one file, such files are used for source verification in block explorers.
    `Mysttoken.sol.flattened` and `Registry.sol.flattened` are sources of already deployed contracts, so they should be
    not regenerated.
    Run it using `npm run flatten`.
*/

import { execFileSync } from 'child_process'
import { writeFileSync } from 'fs'

for (const name of ['ChannelImplementation', 'HermesImplementation']) {
    const code = execFileSync('npx', ['hardhat', 'flatten', `contracts/${name}.sol`], { encoding: 'utf8' })
    writeFileSync(`contracts/flattened/${name}.sol.flattened`, code)
}

console.log('Flattened files are saved into contracts/flattened')
