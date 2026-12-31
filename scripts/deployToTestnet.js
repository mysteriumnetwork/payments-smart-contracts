/*
    Deploys whole payments system into test network, e.g. Polygon Amoy or local node started by `npx hardhat node`.
    Run it using `npm run deploy:testnet`. Settings are taken from environment variables or `.env` file:
      TESTNET_RPC_URL, DEPLOYER_PRIVATE_KEY - required
      HERMES_URL                            - required, address of hermes server
      HERMES_OPERATOR, HERMES_OWNER         - optional addresses, deployer is used when they are not set
*/

import { network } from 'hardhat'
import { getAddress } from 'ethers'
import { deploySystem } from './deploySystem.js'

const mainnets = [1n, 137n]
const localNode = 31337n

const { HERMES_URL: url, HERMES_OPERATOR, HERMES_OWNER } = process.env
if (!url) {
    throw new Error('HERMES_URL is not set')
}
const operator = HERMES_OPERATOR && getAddress(HERMES_OPERATOR)
const owner = HERMES_OWNER && getAddress(HERMES_OWNER)

const { ethers } = await network.create()
const { chainId } = await ethers.provider.getNetwork()
if (mainnets.includes(chainId)) {
    throw new Error(`This script is only for test networks, but connected to chain ID ${chainId}`)
}

const [deployer] = await ethers.getSigners()
console.log(`Chain ID: ${chainId}`)
console.log(`Deployer: ${deployer.address}, balance ${ethers.formatEther(await ethers.provider.getBalance(deployer))}\n`)

await deploySystem(ethers, { url, operator, owner, confirmations: chainId === localNode ? 1 : 5, log: console.log })
