/*
    This test is testing seting new beneficiary in provider channel.
    Tested functions can be found in smart-contract code at `contracts/HermesImplementation.sol`.
*/

import { expect } from 'chai'
import { network } from 'hardhat'
import {
    generateChannelId,
    topUpTokens,
    topUpEthers,
    setupDEX
} from './utils/index.js'
import * as wallet from './utils/wallet.js'
import {
    signChannelBeneficiaryChange,
    signIdentityRegistration,
    generatePromise
} from './utils/client.js'

const { ethers } = await network.create()
const [txMaker, ...otherAccounts] = await ethers.getSigners()
const [beneficiaryA, beneficiaryB, beneficiaryC] = otherAccounts.map(account => account.address)

const ZeroAddress = ethers.ZeroAddress
const OneToken = 1000000000000000000n
const OneEther = ethers.parseEther('1')
const Zero = 0n
const One = 1n
const ChainId = 1
const hermesURL = Buffer.from('http://test.hermes')


// const operatorPrivKey = Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex')
const operator = wallet.generateAccount(Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex'))  // Generate hermes operator wallet
const provider = wallet.generateAccount()

describe("Setting beneficiary tests", () => {
    let token, hermes, registry, beneficiaryChangeSignature
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        const dex = await setupDEX(token, txMaker)
        const hermesImplementation = await ethers.deployContract('TestHermesImplementation')
        await hermesImplementation.initialize(token, operator.address, 0, 0, OneToken, dex)
        const channelImplementation = await ethers.deployContract('ChannelImplementation')

        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, 1, channelImplementation, hermesImplementation, ZeroAddress)

        // Give some ethers for gas for operator
        await topUpEthers(txMaker, operator.address, OneEther)

        // Give tokens for txMaker so it could use them registration and lending stuff
        await topUpTokens(token, txMaker, OneToken)
        await token.approve(registry, OneToken)
    })

    it("should register and initialize hermes hub", async () => {
        await registry.registerHermes(operator.address, 10, 0, Zero, OneToken, hermesURL)
        const hermesId = await registry.getHermesAddress(operator.address)
        expect(await registry.isHermes(hermesId)).to.be.true

        // Initialise hermes object
        hermes = await ethers.getContractAt('TestHermesImplementation', hermesId)

        // Topup some balance for hermes
        await topUpTokens(token, hermes, 100000n)
    })

    it("should register new provider and open hermes channel", async () => {
        const stakeAmount = 888n
        const expectedChannelId = generateChannelId(provider.address, hermes.target)

        // TopUp payment channel
        const channelAddress = await registry.getChannelAddress(provider.address, hermes.target)
        await topUpTokens(token, channelAddress, stakeAmount)

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, stakeAmount, Zero, beneficiaryA, provider)
        await registry.registerIdentity(hermes.target, stakeAmount, Zero, beneficiaryA, signature)
        expect(await registry.isRegistered(provider.address)).to.be.true
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.true
    })

    it("should settle into proper beneficiary", async () => {
        const channelId = generateChannelId(provider.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const balanceBefore = await token.balanceOf(beneficiaryA)

        const promise = generatePromise(amountToPay, Zero, channelState, operator)
        await hermes.settlePromise(provider.address, promise.amount, promise.fee, promise.lock, promise.signature)

        const balanceAfter = await token.balanceOf(beneficiaryA)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)
    })

    it("should allow setting new beneficiary and use it in next settlement", async () => {
        const channelId = generateChannelId(provider.address, hermes.target)
        const nonce = 1n
        const signature = signChannelBeneficiaryChange(ChainId, registry.target, beneficiaryB, nonce, provider)

        // Set new beneficiary
        await registry.setBeneficiary(provider.address, beneficiaryB, signature)
        expect(await registry.getBeneficiary(provider.address)).to.be.equal(beneficiaryB)

        // Settle into proper beneficiary address
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const balanceBefore = await token.balanceOf(beneficiaryB)

        const promise = generatePromise(amountToPay, Zero, channelState, operator)
        await hermes.settlePromise(provider.address, promise.amount, promise.fee, promise.lock, promise.signature)

        const balanceAfter = await token.balanceOf(beneficiaryB)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)
    })

    it("expect settleWithBeneficiary to set new beneficiary", async () => {
        const balanceBefore = await token.balanceOf(beneficiaryC)
        const channelId = generateChannelId(provider.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const nonce = 2n

        beneficiaryChangeSignature = signChannelBeneficiaryChange(ChainId, registry.target, beneficiaryC, nonce, provider) // remember signature for the future
        const promise = generatePromise(amountToPay, Zero, channelState, operator, provider.address)
        await hermes.settleWithBeneficiary(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, beneficiaryC, beneficiaryChangeSignature)

        expect(await registry.getBeneficiary(provider.address)).to.be.equal(beneficiaryC)

        const balanceAfter = await token.balanceOf(beneficiaryC)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)
    })

    it("should send proper transactorFee into txMaker address", async () => {
        const beneficiaryBalanceBefore = await token.balanceOf(beneficiaryA)
        const txMakerBalanceBefore = await token.balanceOf(txMaker)
        const channelId = generateChannelId(provider.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 88n
        const transactorFee = 8n
        const nonce = 3n

        const signature = signChannelBeneficiaryChange(ChainId, registry.target, beneficiaryA, nonce, provider)
        const promise = generatePromise(amountToPay, transactorFee, channelState, operator, provider.address)
        await hermes.settleWithBeneficiary(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, beneficiaryA, signature)

        expect(await registry.getBeneficiary(provider.address)).to.be.equal(beneficiaryA)

        const txMakerBalanceAfter = await token.balanceOf(txMaker)
        expect(txMakerBalanceAfter).to.be.equal(txMakerBalanceBefore + transactorFee)

        const beneficiaryBalanceAfter = await token.balanceOf(beneficiaryA)
        expect(beneficiaryBalanceAfter).to.be.equal(beneficiaryBalanceBefore + amountToPay)
    })

    it("should not allow using same beneficiaryChange signature twice", async () => {
        await expect(
            registry.setBeneficiary(provider.address, beneficiaryC, beneficiaryChangeSignature)
        ).to.be.revertedWith('Registry: have to be signed by identity owner')
        expect(await registry.getBeneficiary(provider.address)).to.be.equal(beneficiaryA)
    })

    it("should settle promise into proper beneficiary for provider with zero stake", async () => {
        const identity = wallet.generateAccount()
        const channelId = generateChannelId(identity.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const initialBalance = await token.balanceOf(beneficiaryB)
        const amountToPay = 20n
        const nonce = await registry.lastNonce() + One

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, Zero, Zero, beneficiaryB, identity)
        await registry.registerIdentity(hermes.target, Zero, Zero, beneficiaryB, signature)
        expect(await registry.isRegistered(identity.address)).to.be.true
        expect(await hermes.isChannelOpened(channelId)).to.be.false

        // Settle promise and open provider's channel
        const promise = generatePromise(amountToPay, Zero, channelState, operator, identity.address)
        const beneficiaryChangeSignature = signChannelBeneficiaryChange(ChainId, registry.target, beneficiaryB, nonce, identity) // remember signature for the future
        await hermes.settleWithBeneficiary(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, beneficiaryB, beneficiaryChangeSignature)

        expect(await hermes.isChannelOpened(channelId)).to.be.true
        expect(await registry.getBeneficiary(identity.address)).to.be.equal(beneficiaryB)

        const balanceAfter = await token.balanceOf(beneficiaryB)
        expect(balanceAfter).to.be.equal(initialBalance + amountToPay)
    })
})
