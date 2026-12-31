/*
    This test is testing uni-directional, promise based payment channel implementation.
    Smart-contract code can be found in `contracts/ChannelImplementation.sol`.
*/

import { expect } from 'chai'
import { network } from 'hardhat'
import {
    topUpTokens,
    topUpEthers,
    setupDEX
} from './utils/index.js'
import * as wallet from './utils/wallet.js'
import { generatePromise } from './utils/client.js'

const { ethers } = await network.create()
const [txMaker, ...otherAccounts] = await ethers.getSigners()

const OneToken = 100000000n
const OneEther = ethers.parseEther('1')

describe('Channel Contract Implementation tests', () => {
    const identity = wallet.generateAccount()     // Generate identity
    const identityHash = identity.address         // identity hash = keccak(publicKey)[:20]
    const hermes = wallet.generateAccount()   // Generate hermes operator wallet
    let token, dex, hermesImplementation, channel
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, txMaker)
        hermesImplementation = await ethers.deployContract('TestHermesImplementation')
        await hermesImplementation.initialize(token, hermes.address, 0, 0, OneToken, dex)
        channel = await ethers.deployContract('TestChannelImplementation', [token, dex, identityHash, hermesImplementation, 0])

        // Give some ethers for gas for hermes
        await topUpEthers(txMaker, hermes.address, OneEther)
    })

    it("already initialized channel should reject initialization request", async () => {
        expect(await channel.isInitialized()).to.be.true
        await expect(
            channel.initialize(token, dex, identityHash, hermesImplementation, 0)
        ).to.be.revertedWith('Is already initialized')
    })

    /**
     * Testing promise settlement functionality
     */

    it("should be able to topup channel", async () => {
        const userAccount = otherAccounts[0]
        const amount = OneToken * 8n // 8 full tokens
        await topUpTokens(token, userAccount, amount)

        await token.connect(userAccount).transfer(channel, amount)
        const channelTotalBalance = await token.balanceOf(channel)
        expect(channelTotalBalance).to.be.equal(amount)
    })

    it("should settle promise and send funds into beneficiary address", async () => {
        const channelState = Object.assign({}, (await channel.hermes()).toObject(), { channelId: channel.target })
        const amount = OneToken * 2n // 2 full tokens
        const channelBalanceBefore = await token.balanceOf(channel)

        const promise = generatePromise(amount, 0n, channelState, identity)
        await channel.settlePromise(promise.amount, promise.fee, promise.lock, promise.signature)

        const channelBalanceAfter = await token.balanceOf(channel)
        expect(channelBalanceAfter).to.be.equal(channelBalanceBefore - amount)

        const hermesTotalBalance = await token.balanceOf(channelState.contractAddress)
        expect(hermesTotalBalance).to.be.equal(promise.amount)
    })

    it("should send given fee for transaction maker", async () => {
        const channelState = Object.assign({}, (await channel.hermes()).toObject(), { channelId: channel.target })
        const amount = OneToken * 2n // 2 full tokens
        const fee = OneToken / 10n // 0.1 tokens
        const channelBalanceBefore = await token.balanceOf(channel)
        const hermesBalanceBefore = await token.balanceOf(channelState.contractAddress)

        const promise = generatePromise(amount, fee, channelState, identity)
        await channel.settlePromise(promise.amount, promise.fee, promise.lock, promise.signature)

        const channelBalanceAfter = await token.balanceOf(channel)
        expect(channelBalanceAfter).to.be.equal(channelBalanceBefore - amount - fee)

        const hermesBalanceAfter = await token.balanceOf(channelState.contractAddress)
        expect(hermesBalanceAfter).to.be.equal(hermesBalanceBefore + amount)

        const txMakerBalance = await token.balanceOf(txMaker)
        expect(txMakerBalance).to.be.equal(fee)
    })

    it("should not settle promise signed by wrong identity", async () => {
        const fakeIdentity = wallet.generateAccount()
        const channelState = Object.assign({}, (await channel.hermes()).toObject(), { channelId: channel.target })
        const amount = OneToken * 2n // 2 full tokens
        const channelBalanceBefore = await token.balanceOf(channel)

        const promise = generatePromise(amount, 0n, channelState, fakeIdentity)

        // Promise signed by wrong identity have to be rejected
        await expect(
            channel.settlePromise(promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.be.revertedWith('have to be signed by channel operator')

        // Channel's balance should stay unchanged
        const channelBalanceAfter = await token.balanceOf(channel)
        expect(channelBalanceAfter).to.be.equal(channelBalanceBefore)
    })

    it("self signed promise should be rejected", async () => {
        const channelState = Object.assign({}, (await channel.hermes()).toObject(), { channelId: channel.target })

        const promise = generatePromise(OneToken, 0n, channelState, hermes)

        const hermesSigner = wallet.getSigner(hermes, ethers.provider)
        await expect(
            channel.connect(hermesSigner).settlePromise(promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.be.revertedWith('have to be signed by channel operator')
    })

    /**
     * Testing topup with ETH via DEX
     */
    it('should exchange ethers into tokens', async () => {
        const userAccount = otherAccounts[0]
        const initialChannelBalance = await token.balanceOf(channel)
        const ethersAmount = 2000n
        const expectedTokens = 3987n

        // Send some ethers into payment channel
        await userAccount.sendTransaction({
            to: channel,
            value: ethersAmount,
            gasLimit: 200000
        })

        const channelBalance = await token.balanceOf(channel)
        expect(channelBalance).to.be.equal(initialChannelBalance + expectedTokens)
    })
})
