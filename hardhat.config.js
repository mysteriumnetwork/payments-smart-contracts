import { defineConfig } from 'hardhat/config'
import hardhatEthers from '@nomicfoundation/hardhat-ethers'
import hardhatEthersChaiMatchers from '@nomicfoundation/hardhat-ethers-chai-matchers'
import hardhatMocha from '@nomicfoundation/hardhat-mocha'
import hardhatNetworkHelpers from '@nomicfoundation/hardhat-network-helpers'

// Compiler version and settings affect bytecode, keep them the same as for already deployed contracts.
const compiler = {
    version: '0.8.9',
    settings: {
        evmVersion: 'london',
        optimizer: {
            enabled: true,
            runs: 200
        }
    }
}

export default defineConfig({
    plugins: [
        hardhatEthers,
        hardhatEthersChaiMatchers,
        hardhatMocha,
        hardhatNetworkHelpers
    ],
    // Without explicit `production` profile Hardhat would use its own defaults there.
    solidity: {
        profiles: {
            default: compiler,
            production: compiler
        }
    },
    networks: {
        // In-memory network used by tests. They sign messages for chain ID 1.
        default: {
            type: 'edr-simulated',
            chainId: 1
        }
    }
})
