/*
    Deploys new channel and hermes implementations into Polygon and prints transaction which have to be sent by Safe.
    Run it using `npm run deploy:polygon`, or `npm run deploy:dry-run` to try it on local copy of Polygon.
    Transactions are signed using Trezor. Other wallet can be chosen by setting `CAST_WALLET` to options of `cast send`,
    e.g. `--browser` or `--trezor --mnemonic-derivation-path m/44'/60'/0'/0/1`.
*/

import { network } from 'hardhat'
import { Contract } from 'ethers'
import { deployImplementation, getReleaseTx } from './deployImplementation.js'
import { deployUsingWallet } from './deployUsingWallet.js'

const registryAddress = '0x87F0F4b7e0FAb14A565C87BAbbA6c40c92281b51'
const walletOptions = (process.env.CAST_WALLET || '--trezor').trim().split(/\s+/)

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

const registry = new Contract(registryAddress, [
    'function getLastImplVer() view returns (uint256)',
    'function owner() view returns (address)'
], ethers.provider)
console.log(`Network: ${networkName}${isLocal ? ' (local copy, nothing is sent into the real network)' : ''}`)
console.log(`Current version: ${await registry.getLastImplVer()}`)

const deploy = async (contractName) => {
    console.log(`\nDeploying ${contractName}${isLocal ? '' : ', confirm it in your wallet'}`)
    const address = isLocal
        ? await deployImplementation(ethers, contractName)
        : await deployUsingWallet(ethers, contractName, { rpcUrl: await networkConfig.url.getUrl(), walletOptions, confirmations: 5 })
    console.log(`${contractName}: ${address}`)
    return address
}
const channelImplementation = await deploy('ChannelImplementation')
const hermesImplementation = await deploy('HermesImplementation')

const { to, value, data } = getReleaseTx(registryAddress, channelImplementation, hermesImplementation)
console.log(`\nNew version will be used after Safe ${await registry.owner()} sends this transaction:`)
console.log(`To:     ${to}`)
console.log(`Value:  ${value}`)
console.log(`Data:   ${data}`)
