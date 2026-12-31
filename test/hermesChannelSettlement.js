/*
    This test is testing channel creating via settlement. It also tests partial stake increase.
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
    signChannelBeneficiaryChange,
    generatePromise
} from './utils/client.js'

const { ethers } = await network.create()
const [txMaker, ...accounts] = await ethers.getSigners()
const [beneficiaryA] = accounts.map(account => account.address)

const OneToken = 100000000n
const OneEther = ethers.parseEther('1')
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const Five = 5n
const ChainID = 1
const hermesURL = Buffer.from('http://test.hermes')

const operator = wallet.generateAccount(Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex'))  // Generate hermes operator wallet
const providerA = wallet.generateAccount()

const minStake = 0n
const maxStake = 50000n
const hermesStake = 100000n

describe("Channel openinig via settlement tests", () => {
    let token, hermes, registry
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        const dex = await setupDEX(token, txMaker)
        const hermesImplementation = await ethers.deployContract('TestHermesImplementation')
        const channelImplementation = await ethers.deployContract('ChannelImplementation')
        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, hermesStake, channelImplementation, hermesImplementation, ZeroAddress)

        // Give some ethers for gas for operator
        await topUpEthers(txMaker, operator.address, OneEther)

        // Give tokens for txMaker so it could use them registration
        await topUpTokens(token, txMaker, OneToken)
        await token.approve(registry, OneToken)
    })

    it("should register and initialize hermes hub", async () => {
        await registry.registerHermes(operator.address, hermesStake, Zero, minStake, maxStake, hermesURL)
        const hermesId = await registry.getHermesAddress(operator.address)
        expect(await registry.isHermes(hermesId)).to.be.true

        // Initialise hermes object
        hermes = await ethers.getContractAt('TestHermesImplementation', hermesId)

        // Topup some balance for hermes
        await topUpTokens(token, hermes, OneToken)
    })

    it("register consumer identity", async () => {
        const regSignature = signIdentityRegistration(registry.target, hermes.target, Zero, Zero, beneficiaryA, providerA)
        await registry.registerIdentity(hermes.target, Zero, Zero, beneficiaryA, regSignature)
        expect(await registry.isRegistered(providerA.address)).to.be.true
    })

    it("should open provider channel while settling promise", async () => {
        const nonce = 1n
        const channelId = await hermes.getChannelId(providerA.address)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())

        const amountToPay = 15n
        const balanceBefore = await token.balanceOf(beneficiaryA)

        // To open channel during settlement we must call `settleWithBeneficiary` instead of `settlePromise`
        const beneficiaryChangeSignature = signChannelBeneficiaryChange(ChainID, registry.target, beneficiaryA, nonce, providerA)
        const promise = generatePromise(amountToPay, Zero, channelState, operator, providerA.address)
        await expect(
            hermes.settleWithBeneficiary(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, beneficiaryA, beneficiaryChangeSignature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(providerA.address, channelId, beneficiaryA, amountToPay, Zero, promise.lock)

        const balanceAfter = await token.balanceOf(beneficiaryA)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)

        const channelBeneficiary = await registry.getBeneficiary(providerA.address)
        expect(channelBeneficiary).to.be.equal(beneficiaryA)

        expect(await hermes.isChannelOpened(channelId)).to.be.true
    })

    it("settling promises bigger than stake should be handled correctly", async () => {
        const channelId = generateChannelId(providerA.address, hermes.target)
        const channel = await hermes.channels(channelId)
        const channelState = Object.assign({}, { channelId }, channel.toObject())
        const initialChannelStake = channel.stake
        const amountToPay = 275n

        const balanceBefore = await token.balanceOf(beneficiaryA)

        // Generate and settle promise
        const promise = generatePromise(amountToPay, Zero, channelState, operator, providerA.address)
        await expect(
            hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(providerA.address, channelId, beneficiaryA, amountToPay, Zero, promise.lock)

        // Promise can settle even more than its stake (up to maxStake)
        const balanceAfter = await token.balanceOf(beneficiaryA)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)

        expect(amountToPay).to.be.above(initialChannelStake)
    })

    it("should be possible use same huge promise multiple times untill whole amount is not settled", async () => {
        const channelId = generateChannelId(providerA.address, hermes.target)
        const channel = await hermes.channels(channelId)
        const channelState = Object.assign({}, { channelId }, channel.toObject())

        // Generate huge stake
        const amountToPay = maxStake * Five
        const promise = generatePromise(amountToPay, Zero, channelState, operator, providerA.address)

        // It should be possible to use promise couple of times
        for (let times = 0; times < 5; times++) {
            const balanceBefore = await token.balanceOf(beneficiaryA)

            await expect(
                hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
            ).to.emit(hermes, 'PromiseSettled').withArgs(providerA.address, channelId, beneficiaryA, maxStake, Zero, promise.lock)

            const balanceAfter = await token.balanceOf(beneficiaryA)
            expect(balanceAfter).to.be.equal(balanceBefore + maxStake)
        }

        // Promise settlement should fail when there is no unsettled tokens anymore
        await expect(
            hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.be.revertedWith('Hermes: amount to settle should cover transactor fee')
    })

    it("should be possible to settle into stake", async () => {
        const channelId = generateChannelId(providerA.address, hermes.target)
        const channel = await hermes.channels(channelId)
        const channelState = Object.assign({}, { channelId }, channel.toObject())
        const amountToPay = 50n
        const transactorFee = 5n
        const transactorBalanceBefore = await token.balanceOf(txMaker)

        // Generate promise and settle into stake
        const promise = generatePromise(amountToPay, transactorFee, channelState, operator, providerA.address)
        await expect(
            hermes.settleIntoStake(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(providerA.address, channelId, hermes, amountToPay, transactorFee, promise.lock)

        // It should have increased stake
        const channelStakeAfter = (await hermes.channels(channelId)).stake
        expect(channelStakeAfter).to.be.above(channel.stake)  // prove that stak was increased
        expect(channelStakeAfter).to.be.equal(channel.stake + amountToPay)

        // Transactor should get it's fee
        const transactorBalanceAfter = await token.balanceOf(txMaker)
        expect(transactorBalanceAfter).to.be.equal(transactorBalanceBefore + transactorFee)
    })
})
