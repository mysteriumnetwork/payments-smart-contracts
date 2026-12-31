/*
    Deploys new channel and hermes implementations into Polygon and prints transaction which have to be sent by Safe.
    Run it using `npm run deploy:polygon`, or `npm run deploy:dry-run` to try it on local copy of Polygon.
*/

import { network } from 'hardhat'
import { Contract } from 'ethers'
import { deployImplementation, getReleaseTx } from './deployImplementation.js'

const registryAddress = '0x87F0F4b7e0FAb14A565C87BAbbA6c40c92281b51'

const { ethers, networkName, networkConfig, networkHelpers } = await network.create()
const isLocal = networkConfig.type === 'edr-simulated'
if (isLocal) {
    // Hardhat doesn't know hardforks of Polygon, so it can read state only from blocks mined locally
    await networkHelpers.mine()
}

const { chainId } = await ethers.provider.getNetwork()
if (chainId !== 137n) {
    throw new Error(`Expected Polygon (chain ID 137), but connected to chain ID ${chainId}`)
}

const [deployer] = await ethers.getSigners()
const registry = new Contract(registryAddress, [
    'function getLastImplVer() view returns (uint256)',
    'function owner() view returns (address)'
], ethers.provider)
console.log(`Network:                 ${networkName}${isLocal ? ' (local copy, nothing is sent into the real network)' : ''}`)
console.log(`Deployer:                ${deployer.address}, ${ethers.formatEther(await ethers.provider.getBalance(deployer))} POL`)
console.log(`Current version:         ${await registry.getLastImplVer()}`)

const confirmations = isLocal ? 1 : 5
const channelImplementation = await deployImplementation(ethers, 'ChannelImplementation', confirmations)
console.log(`Channel implementation:  ${channelImplementation}`)
const hermesImplementation = await deployImplementation(ethers, 'HermesImplementation', confirmations)
console.log(`Hermes implementation:   ${hermesImplementation}`)

const { to, value, data } = getReleaseTx(registryAddress, channelImplementation, hermesImplementation)
console.log(`\nNew version will be used after Safe ${await registry.owner()} sends this transaction:`)
console.log(`To:     ${to}`)
console.log(`Value:  ${value}`)
console.log(`Data:   ${data}`)
