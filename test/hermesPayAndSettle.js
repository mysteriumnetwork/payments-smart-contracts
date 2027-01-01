import { expect } from 'chai'
import { network } from 'hardhat'
import {
    calcFee,
    topUpTokens,
    setupDEX,
    generateChannelId,
    genCreate2Address
} from './utils/index.js'
import {
    singPayAndSettleBeneficiary,
    signConsumerChannelOpening,
    generatePromise
} from './utils/client.js'
import * as wallet from './utils/wallet.js'

const { ethers } = await network.create()
const [txMaker, ...accounts] = await ethers.getSigners()
const otherAccounts = accounts.map(account => account.address)

const OneToken = 100000000n
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const ChainID = 1
const hermesURL = Buffer.from('http://test.hermes')

const provider = wallet.generateAccount()
const operatorPrivKey = Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex')
const hermesOperator = wallet.generateAccount(operatorPrivKey)
const hermesFee = 1000n // hermes takes 10%

const minStake = 0n
const maxStake = 1000000n


describe('Pay and settle', () => {
    let token, hermes, registry, channelImplementation
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        const dex = await setupDEX(token, txMaker)
        channelImplementation = await ethers.deployContract('ChannelImplementation')
        const hermesImplementation = await ethers.deployContract('HermesImplementation')
        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, OneToken, channelImplementation, hermesImplementation, ZeroAddress)

        // Topup some tokens into txMaker address so it could register hermes
        await topUpTokens(token, txMaker, OneToken)
        await token.approve(registry, OneToken + OneToken)   // approve enough so it would enough for any case
    })

    it("should register and initialize hermes", async () => {
        await registry.registerHermes(hermesOperator.address, OneToken, hermesFee, minStake, maxStake, hermesURL)
        const hermesId = await registry.getHermesAddress(hermesOperator.address)
        expect(await registry.isHermes(hermesId)).to.be.true

        // Initialise hermes object
        hermes = await ethers.getContractAt('HermesImplementation', hermesId)

        // Topup some balance for hermes
        await topUpTokens(token, hermes, OneToken)
    })

    it("should register provider and settle first tokens into his consumer channel", async () => {
        // Create consumer channel
        const signature = signConsumerChannelOpening(registry.target, hermes.target, Zero, provider)
        await registry['openConsumerChannel(address,uint256,bytes)'](hermes.target, Zero, signature)
        expect(await registry.isRegistered(provider.address)).to.be.true

        const expectedBeneficiary = await genCreate2Address(provider.address, hermes.target, registry, channelImplementation)
        const beneficiary = await registry.getBeneficiary(provider.address)
        expect(beneficiary).to.be.equal(expectedBeneficiary)

        // Earn some token and settle them
        const amountToPay = 500n
        const channelId = generateChannelId(provider.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())

        const promise = generatePromise(amountToPay, Zero, channelState, hermesOperator, provider.address)
        await hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)

        const fee = calcFee(amountToPay, hermesFee)
        expect(await token.balanceOf(beneficiary)).to.be.equal(amountToPay - fee)
    })

    it("should not take fee during payAndSettle request", async () => {
        const amountToPay = 500n
        const beneficiary = otherAccounts[0]
        const channelId = generateChannelId(provider.address, hermes.target, 'withdrawal')
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())

        const promise = generatePromise(amountToPay, Zero, channelState, hermesOperator, provider.address)
        const beneficiarySignature = singPayAndSettleBeneficiary(ChainID, channelId, amountToPay, promise.lock, beneficiary, provider)
        await hermes.payAndSettle(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, beneficiary, beneficiarySignature)

        expect(await token.balanceOf(beneficiary)).to.be.equal(amountToPay)

        // should fail settling same promise second time
        await expect(
            hermes.payAndSettle(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, beneficiary, beneficiarySignature)
        ).to.be.revertedWith('Hermes: amount to settle should cover transactor fee')
    })

    it("should reject payAndSettle when payout address is not signed by provider", async () => {
        const amountToPay = 500n
        const beneficiary = otherAccounts[1]
        const channelId = generateChannelId(provider.address, hermes.target, 'withdrawal')
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const promise = generatePromise(amountToPay, Zero, channelState, hermesOperator, provider.address)

        // Payout address signed by someone else
        const stranger = wallet.generateAccount()
        const strangerSignature = singPayAndSettleBeneficiary(ChainID, channelId, promise.amount, promise.lock, beneficiary, stranger)
        await expect(
            hermes.payAndSettle(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, beneficiary, strangerSignature)
        ).to.be.revertedWith('Hermes: payAndSettle request should be properly signed')

        // Provider signed different payout address
        const providerSignature = singPayAndSettleBeneficiary(ChainID, channelId, promise.amount, promise.lock, otherAccounts[2], provider)
        await expect(
            hermes.payAndSettle(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, beneficiary, providerSignature)
        ).to.be.revertedWith('Hermes: payAndSettle request should be properly signed')
    })

    it("should reject settling promise signed for `withdrawal` channel", async () => {
        const amountToPay = 500n
        const channelId = generateChannelId(provider.address, hermes.target, 'withdrawal')
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())

        const promise = generatePromise(amountToPay, Zero, channelState, hermesOperator, provider.address)
        await expect(
            hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.be.revertedWith('Hermes: have to be properly signed payment promise')
    })
})
