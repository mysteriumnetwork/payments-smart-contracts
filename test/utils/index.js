import { expect } from 'chai'
import { randomBytes } from 'crypto'
import { artifacts } from 'hardhat'
import {
    Contract,
    SigningKey,
    computeAddress,
    concat,
    getAddress,
    getBytes,
    getCreate2Address,
    getCreateAddress,
    hexlify,
    keccak256,
    toBeHex
} from 'ethers'

import { deployWETH } from '../../scripts/deployWETH.js'
import { deployUniswap } from '../../scripts/deployUniswap.js'
import deployRouter02Tx from '../../scripts/UniswapV2Router02.json' with { type: 'json' }

const OneToken = 1000000000000000000n
const HalfETH = 500000000000000000n

// CREATE2 address is calculated this way:
// keccak("0xff++msg.sender++salt++keccak(byteCode)")
export async function genCreate2Address(identityHash, hermesId, registry, implementationAddress) {
    const byteCode = await registry.getProxyCode(implementationAddress)
    const salt = keccak256(concat([identityHash, hermesId]))
    return getCreate2Address(await registry.getAddress(), salt, keccak256(byteCode))
}

// Generates provider's channelId in hermes smart contract
export function generateChannelId(party, hermesId, type = '') {
    return keccak256(concat([party, hermesId, Buffer.from(type)]))
}

export function generatePrivateKey() {
    return randomBytes(32)
}

export function privateToPublic(privKey) {
    return SigningKey.computePublicKey(privKey)
}

export function toAddress(pubKey) {
    return computeAddress(pubKey)
}

export function keccak(message) {
    return Buffer.from(getBytes(keccak256(message)))
}

// Returns signature as 65 bytes Buffer in format of `r` (32 bytes), `s` (32 bytes), `v` (1 byte)
export function signMessage(message, privKey) {
    const signature = new SigningKey(privKey).sign(keccak256(message))
    return Buffer.from(getBytes(signature.serialized))
}

export function verifySignature(message, signature, pubKey) {
    return SigningKey.recoverPublicKey(keccak256(message), hexlify(signature)) === pubKey
}

// Derive address of smart contract created by creator.
export function deriveContractAddress(creator, nonce = 0) {
    return getCreateAddress({ from: creator, nonce })
}

// Topup given amount of ethers into give to address
export async function topUpEthers(from, to, value) {
    const initialBalance = await from.provider.getBalance(to)
    await from.sendTransaction({ to, value })

    expect(await from.provider.getBalance(to)).to.be.equal(initialBalance + value)
}

// Mint some tokens
export async function topUpTokens(token, to, amount) {
    const initialBalance = await token.balanceOf(to)
    await token.mint(to, amount)

    expect(await token.balanceOf(to)).to.be.equal(initialBalance + BigInt(amount))
}

// Setup WETH-Token trading pair liquidity on uniswap compatible dex
export async function setupDEX(token, txMaker) {
    await deployWETH(txMaker)
    await deployUniswap(txMaker)

    // Map with abi
    const { abi } = await artifacts.readArtifact('IUniswapV2Router')
    const dex = new Contract(getAddress(deployRouter02Tx.contractAddr), abi, txMaker)

    // Setup traiding pair and provide liquidity
    const farFuture = 2147483646 // year 2038, end of unix time epoch
    await topUpTokens(token, txMaker, OneToken)
    await token.connect(txMaker).approve(dex, OneToken)
    await dex.addLiquidityETH(token, OneToken, OneToken, HalfETH, txMaker, farFuture, { value: HalfETH })

    return dex
}

export function toBytes32Buffer(item) {
    if (Buffer.isBuffer(item)) {
        return item
    }

    return Buffer.from(getBytes(toBeHex(item, 32)))
}

export function calcFee(amount, fee = 0n) {
    return amount * fee / 10000n
}
