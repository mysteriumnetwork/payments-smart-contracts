import { configVariable, defineConfig } from 'hardhat/config'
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
        },
        // Used by `npm run deploy:polygon`. Deployer needs only some POL for gas, it gets no rights in deployed contracts.
        polygon: {
            type: 'http',
            chainId: 137,
            url: configVariable('POLYGON_RPC_URL'),
            accounts: [configVariable('DEPLOYER_PRIVATE_KEY')]
        },
        // Used by `npm run deploy:testnet`
        testnet: {
            type: 'http',
            url: configVariable('TESTNET_RPC_URL'),
            accounts: [configVariable('DEPLOYER_PRIVATE_KEY')]
        },
        // Local copy of live Polygon, used by `npm run test:fork` and `npm run deploy:dry-run`. RPC provider have to support historical blocks.
        polygonFork: {
            type: 'edr-simulated',
            chainId: 137,
            forking: {
                url: configVariable('POLYGON_RPC_URL'),
                blockNumber: 99984255  // 2026-12-31 01:51 UTC
            }
        }
    }
})
