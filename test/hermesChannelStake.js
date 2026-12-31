/*
    This test is checking correctness of operations with channel stake.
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
    signIdentityRegistration,
    signChannelLoanReturnRequest,
    generatePromise
} from './utils/client.js'

const { ethers } = await network.create()
const [txMaker, ...accounts] = await ethers.getSigners()
const [beneficiaryA, beneficiaryB, beneficiaryC] = accounts.map(account => account.address)

const OneToken = 100000000n
const OneEther = ethers.parseEther('1')
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const One = 1n
const hermesURL = Buffer.from('http://test.hermes')

const operatorPrivKey = Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex')

const minStake = 25n
const maxStake = 50000n
const hermesStake = 100000n

describe("Channel stake tests", () => {
    const operator = wallet.generateAccount(operatorPrivKey)
    const providerA = wallet.generateAccount()
    const providerB = wallet.generateAccount()
    const providerC = wallet.generateAccount()

    let token, hermes, registry, promise
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        const dex = await setupDEX(token, txMaker)
        const hermesImplementation = await ethers.deployContract('TestHermesImplementation')
        const channelImplementation = await ethers.deployContract('ChannelImplementation')
        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, hermesStake, channelImplementation, hermesImplementation, ZeroAddress)

        // Give some ethers for gas for operator
        await topUpEthers(txMaker, operator.address, OneEther)

        // Give tokens for txMaker so it could use them registration and staking
        await topUpTokens(token, txMaker, OneToken)
        await token.approve(registry, OneToken)
    })

    it("should register and initialize hermes", async () => {
        await registry.registerHermes(operator.address, hermesStake, Zero, minStake, maxStake, hermesURL)
        const hermesId = await registry.getHermesAddress(operator.address)
        expect(await registry.isHermes(hermesId)).to.be.true

        // Initialise hermes object
        hermes = await ethers.getContractAt('TestHermesImplementation', hermesId)

        // Topup some balance for hermes
        await topUpTokens(token, hermes, OneToken)
    })

    it("should reject opening provider channel with not enough stake", async () => {
        const expectedChannelId = generateChannelId(providerA.address, hermes.target)
        const stakeAmount = minStake - One  // one token less than min stake

        // TopUp channel -> send or mint tokens into channel address
        const channelAddress = await registry.getChannelAddress(providerA.address, hermes.target)
        await token.mint(channelAddress, stakeAmount)
        expect(await token.balanceOf(channelAddress)).to.be.equal(stakeAmount)

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, stakeAmount, Zero, beneficiaryA, providerA)
        await expect(
            registry.registerIdentity(hermes.target, stakeAmount, Zero, beneficiaryA, signature)
        ).to.be.revertedWith('Hermes: min stake amount not reached')

        expect(await registry.isRegistered(providerA.address)).to.be.false
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.false
    })

    it("should properly open channel with hermes", async () => {
        const expectedChannelId = generateChannelId(providerA.address, hermes.target)
        const stakeAmount = minStake

        // TopUp channel -> send or mint tokens into channel address
        const channelAddress = await registry.getChannelAddress(providerA.address, hermes.target)
        await token.mint(channelAddress, stakeAmount)

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, stakeAmount, Zero, beneficiaryA, providerA)
        await registry.registerIdentity(hermes.target, stakeAmount, Zero, beneficiaryA, signature)

        expect(await registry.isRegistered(providerA.address)).to.be.true
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.true
    })

    it("should be possible to settle promise", async () => {
        const channelId = generateChannelId(providerA.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const balanceBefore = await token.balanceOf(beneficiaryA)

        promise = generatePromise(amountToPay, Zero, channelState, operator)
        await hermes.settlePromise(providerA.address, promise.amount, promise.fee, promise.lock, promise.signature)

        const balanceAfter = await token.balanceOf(beneficiaryA)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)
    })

    it("should fail settling promise on channel with zero stake", async () => {
        // Register identity with zero stake
        const channelId = generateChannelId(providerB.address, hermes.target)

        const regSignature = signIdentityRegistration(registry.target, hermes.target, Zero, Zero, beneficiaryB, providerB)
        await registry.registerIdentity(hermes.target, Zero, Zero, beneficiaryB, regSignature)

        expect(await registry.isRegistered(providerB.address)).to.be.true
        expect(await hermes.isChannelOpened(channelId)).to.be.false

        // Try settling issued promise
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const balanceBefore = await token.balanceOf(beneficiaryB)

        promise = generatePromise(amountToPay, Zero, channelState, operator)
        await expect(
            hermes.settlePromise(providerB.address, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.be.revertedWith('Hermes: not enough stake')

        expect(await token.balanceOf(beneficiaryB)).to.be.equal(balanceBefore)
    })

    it("should fail adding not enough stake", async () => {
        const channelId = generateChannelId(providerB.address, hermes.target)
        const stakeAmount = minStake - One

        await token.approve(hermes, minStake)
        await expect(
            hermes.increaseStake(channelId, stakeAmount)
        ).to.be.revertedWith("Hermes: stake can't be less than required min stake")
    })

    it("should properly settle after increasing stake", async () => {
        // Increase channel stake
        const channelId = generateChannelId(providerB.address, hermes.target)
        const stakeAmount = minStake

        await token.approve(hermes, stakeAmount)
        await hermes.increaseStake(channelId, stakeAmount)

        const channel = await hermes.channels(channelId)
        expect(channel.stake).to.be.equal(stakeAmount)

        // Settle promise
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const balanceBefore = await token.balanceOf(beneficiaryB)

        promise = generatePromise(amountToPay, Zero, channelState, operator)
        await hermes.settlePromise(providerB.address, promise.amount, promise.fee, promise.lock, promise.signature)

        const balanceAfter = await token.balanceOf(beneficiaryB)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)

        const settledAmount = (await hermes.channels(channelId)).settled
        expect(settledAmount).to.be.equal(amountToPay)
    })

    it("should fail decreasing stake into lower than minStake", async () => {
        const channelId = generateChannelId(providerB.address, hermes.target)
        const channel = await hermes.channels(channelId)

        const nonce = channel.lastUsedNonce + One
        const signature = signChannelLoanReturnRequest(channelId, One, Zero, nonce, providerB)

        await expect(
            hermes.decreaseStake(providerB.address, One, Zero, signature)
        ).to.be.revertedWith("Hermes: stake can't be less than required min stake")

        const channelStake = (await hermes.channels(channelId)).stake
        expect(channelStake).to.be.equal(channel.stake)
    })

    it("should decrease stake into zero even when minStake is set", async () => {
        const channelId = generateChannelId(providerB.address, hermes.target)
        const channel = await hermes.channels(channelId)
        const initialChannelStake = channel.stake
        const initialBalance = await token.balanceOf(beneficiaryB)

        const nonce = channel.lastUsedNonce + One
        const signature = signChannelLoanReturnRequest(channelId, initialChannelStake, Zero, nonce, providerB)

        await hermes.decreaseStake(providerB.address, initialChannelStake, Zero, signature)

        const channelStake = (await hermes.channels(channelId)).stake
        expect(channelStake).to.be.equal(0n)

        const beneficiaryBalance = await token.balanceOf(beneficiaryB)
        expect(beneficiaryBalance).to.be.equal(initialBalance + initialChannelStake)
    })

    it("should fail decreasing stake when request is not signed by provider", async () => {
        const channelId = generateChannelId(providerA.address, hermes.target)
        const channel = await hermes.channels(channelId)
        expect(channel.stake).to.be.equal(minStake)

        const nonce = channel.lastUsedNonce + One
        const signature = signChannelLoanReturnRequest(channelId, channel.stake, Zero, nonce, providerB)

        await expect(
            hermes.decreaseStake(providerA.address, channel.stake, Zero, signature)
        ).to.be.revertedWith('Hermes: have to be signed by channel party')
    })

    it("should pay transactor fee from returned stake", async () => {
        const channelId = generateChannelId(providerA.address, hermes.target)
        const channel = await hermes.channels(channelId)
        const amount = channel.stake
        const transactorFee = 5n

        const hermesBalanceBefore = await token.balanceOf(hermes)
        const beneficiaryBalanceBefore = await token.balanceOf(beneficiaryA)
        const transactorBalanceBefore = await token.balanceOf(txMaker)

        const nonce = channel.lastUsedNonce + One
        const signature = signChannelLoanReturnRequest(channelId, amount, transactorFee, nonce, providerA)
        await hermes.decreaseStake(providerA.address, amount, transactorFee, signature)

        expect(await token.balanceOf(beneficiaryA)).to.be.equal(beneficiaryBalanceBefore + amount - transactorFee)
        expect(await token.balanceOf(txMaker)).to.be.equal(transactorBalanceBefore + transactorFee)
        expect(await token.balanceOf(hermes)).to.be.equal(hermesBalanceBefore - amount)
    })

    it("should allow settle into stake to increase channel stake", async () => {
        // Register identity with zero stake
        const channelId = generateChannelId(providerC.address, hermes.target)

        const regSignature = signIdentityRegistration(registry.target, hermes.target, Zero, Zero, beneficiaryC, providerC)
        await registry.registerIdentity(hermes.target, Zero, Zero, beneficiaryC, regSignature)

        expect(await registry.isRegistered(providerC.address)).to.be.true
        expect(await hermes.isChannelOpened(channelId)).to.be.false

        // Increase channel stake via promise settlement
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = minStake

        const promise = generatePromise(amountToPay, Zero, channelState, operator, providerC.address)
        await hermes.settleIntoStake(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)

        const channelStake = (await hermes.channels(channelId)).stake
        expect(channelStake).to.be.equal(amountToPay)
    })
})
