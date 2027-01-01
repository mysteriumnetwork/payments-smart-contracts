/*
    This test is testing fast withdrawal from uni-directional channels with hermes hub.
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
import { generatePromise, signFastWithdrawal } from './utils/client.js'

const { ethers, networkHelpers: { time } } = await network.create()
const [txMaker, ...otherAccounts] = await ethers.getSigners()

const OneToken = 100000000n
const OneEther = ethers.parseEther('1')
const Zero = 0n
const ChainID = 1 // the same as in hardhat.config.js

describe('Fast withdrawal from consumer channel', () => {
    const identity = wallet.generateAccount()     // Generate identity
    const identityHash = identity.address         // identity hash = keccak(publicKey)[:20]
    const hermes = wallet.generateAccount()   // Generate hermes operator wallet
    let token, dex, hermesImplementation, channel, withdrawalRequest
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, txMaker)
        hermesImplementation = await ethers.deployContract('TestHermesImplementation')
        await hermesImplementation.initialize(token, hermes.address, 0, 0, OneToken, dex)
        channel = await ethers.deployContract('TestChannelImplementation', [token, dex, identityHash, hermesImplementation, Zero])

        // Give some ethers for gas for hermes and some tokens for channel
        await topUpEthers(txMaker, hermes.address, OneEther)
        await topUpTokens(token, channel, OneToken * 100n) // topup 100 full tokens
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

    it("should allow fast withdrawal of remaining balance", async () => {
        const beneficiary = otherAccounts[1].address
        const validUntil = await time.latest() + 60
        const nonce = 0

        const remainingBalance = await token.balanceOf(channel)
        expect(remainingBalance).to.be.greaterThan(0n)

        const request = signFastWithdrawal(ChainID, channel.target, OneToken, Zero, beneficiary, validUntil, nonce, identity, hermes)
        await channel.fastExit(request.amount, request.fee, request.beneficiary, request.validUntil, request.identitySignature, request.hermesSignature)

        const beneficiaryBalance = await token.balanceOf(beneficiary)
        expect(beneficiaryBalance).to.be.equal(OneToken)
    })

    it("should reject fast withdrawal with wrong hermes signature", async () => {
        const randomSigner = wallet.generateAccount()
        const beneficiary = otherAccounts[1].address
        const validUntil = await time.latest() + 60
        const nonce = 1

        const remainingBalance = await token.balanceOf(channel)
        expect(remainingBalance).to.be.greaterThan(0n)

        const request = signFastWithdrawal(ChainID, channel.target, OneToken, Zero, beneficiary, validUntil, nonce, identity, randomSigner)
        await expect(
            channel.fastExit(request.amount, request.fee, request.beneficiary, request.validUntil, request.identitySignature, request.hermesSignature)
        ).to.be.revertedWith('Channel: have to be signed by hermes')
    })

    it("should send proper fee for transactor", async () => {
        const beneficiary = otherAccounts[1].address
        const initialBeneficiaryBalance = await token.balanceOf(beneficiary)
        const validUntil = await time.latest() + 60
        const nonce = 1
        const amount = OneToken
        const fee = 200000n // transactor fee

        const remainingBalance = await token.balanceOf(channel)
        expect(remainingBalance).to.be.greaterThan(0n)

        const request = signFastWithdrawal(ChainID, channel.target, amount, fee, beneficiary, validUntil, nonce, identity, hermes)
        await channel.fastExit(request.amount, request.fee, request.beneficiary, request.validUntil, request.identitySignature, request.hermesSignature)

        const channelBalance = await token.balanceOf(channel)
        expect(channelBalance).to.be.equal(remainingBalance - amount)

        const beneficiaryBalanceAfter = await token.balanceOf(beneficiary)
        expect(beneficiaryBalanceAfter).to.be.equal(initialBeneficiaryBalance + amount - fee)

        const transactorBalance = await token.balanceOf(txMaker)
        expect(transactorBalance).to.be.equal(fee)

        // Copy into public var to be used in next test
        withdrawalRequest = request
    })

    it("should be not possible to send same transaction twice", async () => {
        // Channel's nonce is already increased, so other signer is recovered from the same signature
        await expect(channel.fastExit(
            withdrawalRequest.amount,
            withdrawalRequest.fee,
            withdrawalRequest.beneficiary,
            withdrawalRequest.validUntil,
            withdrawalRequest.identitySignature,
            withdrawalRequest.hermesSignature
        )).to.be.revertedWith('Channel: have to be signed by operator')
    })

    it("should be not possible to send transaction after validUntil block is passed", async () => {
        const beneficiary = otherAccounts[1].address
        const validUntil = await time.latest() // next block will be at least one second later
        const nonce = 2
        const amount = 1n

        const remainingBalance = await token.balanceOf(channel)
        expect(remainingBalance).to.be.greaterThan(amount)

        const request = signFastWithdrawal(ChainID, channel.target, amount, Zero, beneficiary, validUntil, nonce, identity, hermes)
        await expect(channel.fastExit(
            request.amount,
            request.fee,
            request.beneficiary,
            request.validUntil,
            request.identitySignature,
            request.hermesSignature
        )).to.be.revertedWith('Channel: _validUntil have to be greater than or equal to current block timestamp')
    })

    it("should require signature of new operator after hermes operator is changed", async () => {
        const newOperator = wallet.generateAccount()
        expect((await channel.hermes()).toObject()).to.be.deep.equal({
            hermesOperator: hermes.address,
            contractAddress: hermesImplementation.target,
            settled: OneToken * 2n
        })
        await hermesImplementation.connect(wallet.getSigner(hermes, ethers.provider)).setOperator(newOperator.address)

        // Channel always returns current operator, in the same order as channels deployed before
        expect((await channel.hermes()).toObject()).to.be.deep.equal({
            hermesOperator: newOperator.address,
            contractAddress: hermesImplementation.target,
            settled: OneToken * 2n
        })

        const beneficiary = otherAccounts[2].address
        const validUntil = await time.latest() + 60
        const nonce = 2

        const oldRequest = signFastWithdrawal(ChainID, channel.target, OneToken, Zero, beneficiary, validUntil, nonce, identity, hermes)
        await expect(channel.fastExit(
            oldRequest.amount,
            oldRequest.fee,
            oldRequest.beneficiary,
            oldRequest.validUntil,
            oldRequest.identitySignature,
            oldRequest.hermesSignature
        )).to.be.revertedWith('Channel: have to be signed by hermes')

        const request = signFastWithdrawal(ChainID, channel.target, OneToken, Zero, beneficiary, validUntil, nonce, identity, newOperator)
        await channel.fastExit(request.amount, request.fee, request.beneficiary, request.validUntil, request.identitySignature, request.hermesSignature)
        expect(await token.balanceOf(beneficiary)).to.be.equal(OneToken)
    })
})
