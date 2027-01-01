/*
    In this file we'll have a few end-to-end workflows which emulates all necesary
    on-chain and off-chain interactions from registering identity, to settlement of received funds
*/

import { expect } from 'chai'
import { network } from 'hardhat'
import {
    topUpTokens,
    topUpEthers,
    setupDEX,
    generateChannelId
} from './utils/index.js'
import {
    createHermesService,
    createConsumer,
    createProvider,
    signIdentityRegistration
} from './utils/client.js'
import * as wallet from './utils/wallet.js'

const { ethers } = await network.create()
const [txMaker, ...otherAccounts] = await ethers.getSigners()
const beneficiaries = otherAccounts.map(account => account.address)

const OneToken = 100000000n
const OneEther = ethers.parseEther('1')
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const hermesURL = Buffer.from('http://test.hermes')
const hermes2URL = Buffer.from('https://test.hermes2')

let token, hermes, hermes2, registry
const identities = generateIdentities(6)   // Generates array of identities
const operator = wallet.generateAccount()  // Generate hermes operator wallet
const operator2 = wallet.generateAccount() // Generate operator for second hermes

function generateIdentities(amount) {
    return (amount <= 0) ? [wallet.generateAccount()] : [wallet.generateAccount(), ...generateIdentities(amount - 1)]
}

async function pay(consumer, provider, hermesService, amount, repetitions = 1) {
    const agreementId = provider.generateInvoice(0n).agreementId
    for (let i = 0; i < repetitions; i++) {
        const invoice = provider.generateInvoice(amount, agreementId)
        const exchangeMsg = consumer.createExchangeMsg(invoice, provider.identity.address)
        const promise = await hermesService.exchangePromise(exchangeMsg, consumer.identity.pubKey, provider.identity.address)
        provider.savePromise(promise)
    }
}

describe('Green path tests', () => {
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        const dex = await setupDEX(token, txMaker)
        const hermesImplementation = await ethers.deployContract('TestHermesImplementation')
        const channelImplementation = await ethers.deployContract('ChannelImplementation')
        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, 1, channelImplementation, hermesImplementation, ZeroAddress)

        // Give some ethers for gas for operator
        await topUpEthers(txMaker, operator.address, OneEther)

        // Give tokens for txMaker so it could use them registration and lending stuff
        await topUpTokens(token, txMaker, OneToken)
        await token.approve(registry, OneToken)
    })

    // Ask tx-maker to make tx +  sign cheque for him for that. Works even with registration fee stuff.
    it("register and initialize hermes", async () => {
        await registry.registerHermes(operator.address, 10, 0, 25, OneToken, hermesURL)
        const hermesId = await registry.getHermesAddress(operator.address)
        expect(await registry.isHermes(hermesId)).to.be.true

        // Initialise hermes object and give initial available balance
        hermes = await ethers.getContractAt('TestHermesImplementation', hermesId)
        await topUpTokens(token, hermesId, OneToken)
    })

    it("register consumer identities", async () => {
        // First four identities are consumer identities
        for (let i = 0; i < 4; i++) {
            const signature = signIdentityRegistration(registry.target, hermes.target, Zero, Zero, beneficiaries[i], identities[i])
            await registry.registerIdentity(hermes.target, Zero, Zero, beneficiaries[i], signature)
            expect(await registry.isRegistered(identities[i].address)).to.be.true
        }
    })

    it("register provider identity and open incoming channel with hermes", async () => {
        const providerIdentity = identities[4].address
        const expectedChannelId = generateChannelId(providerIdentity, hermes.target)
        const initialHermesBalance = await token.balanceOf(hermes)

        // Guaranteed incomming channel size
        const channelStake = 2000n

        // Topup some tokens into paying channel
        const channelAddress = await registry.getChannelAddress(providerIdentity, hermes.target)
        await topUpTokens(token, channelAddress, OneToken)

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, channelStake, Zero, beneficiaries[4], identities[4])
        await registry.registerIdentity(hermes.target, channelStake, Zero, beneficiaries[4], signature)
        expect(await registry.isRegistered(providerIdentity)).to.be.true
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.true

        // Channel stake have to be transfered to hermes
        const hermesTokenBalance = await token.balanceOf(hermes)
        expect(hermesTokenBalance).to.be.equal(initialHermesBalance + channelStake)
    })

    it("register provider identity and transfer fee to transactor", async () => {
        const providerIdentity = identities[5].address
        const expectedChannelId = generateChannelId(providerIdentity, hermes.target)
        const initialHermesBalance = await token.balanceOf(hermes)

        // Guaranteed incomming channel size
        const channelStake = 2000n

        // Topup some tokens into paying channel
        const channelAddress = await registry.getChannelAddress(providerIdentity, hermes.target)
        await topUpTokens(token, channelAddress, OneToken)

        // Save current token balance
        const txMakerTokenBalance = await token.balanceOf(txMaker)
        const fee = 100n

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, channelStake, fee, beneficiaries[5], identities[5])
        await registry.registerIdentity(hermes.target, channelStake, fee, beneficiaries[5], signature)
        expect(await registry.isRegistered(providerIdentity)).to.be.true
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.true

        // Channel stake have to be transfered to hermes
        const hermesTokenBalance = await token.balanceOf(hermes)
        expect(hermesTokenBalance).to.be.equal(initialHermesBalance + channelStake)

        const newTxMakerTokenBalance = await token.balanceOf(txMaker)
        expect(newTxMakerTokenBalance).to.be.equal(txMakerTokenBalance + fee)
    })

    it("topup consumer channels", async () => {
        for (let i = 0; i < 4; i++) {
            const channelId = await registry.getChannelAddress(identities[i].address, hermes.target)
            const amount = 10000n
            await token.transfer(channelId, amount)

            const channelTotalBalance = await token.balanceOf(channelId)
            expect(channelTotalBalance).to.be.equal(amount)
        }
    })

    it("shoud successfylly pay through hermes", async () => {
        const consumer = await createConsumer(registry, identities[0], hermes.target)
        const provider = await createProvider(identities[4], hermes)
        const hermesService = await createHermesService(hermes, operator, token)
        const amount = 10n

        // Provider generates invoice
        const invoice = provider.generateInvoice(amount)

        // Consumer generates payment promise and exchange message
        const exchangeMsg = consumer.createExchangeMsg(invoice, provider.identity.address)

        // Provider validates exchange message
        provider.validateExchangeMessage(exchangeMsg, consumer.identity.pubKey)

        // Exchange given message into payment promise from hermes
        const promise = await hermesService.exchangePromise(exchangeMsg, consumer.identity.pubKey, provider.identity.address)

        // settle promise on-chain
        await provider.settlePromise(promise)

        const beneficiaryBalance = await token.balanceOf(beneficiaries[4])
        expect(beneficiaryBalance).to.be.equal(amount)
    })

    it("should properly aggregate payments for provider", async () => {
        const consumer1 = await createConsumer(registry, identities[0], hermes.target)
        const consumer2 = await createConsumer(registry, identities[1], hermes.target)
        const consumer3 = await createConsumer(registry, identities[2], hermes.target)
        const provider = await createProvider(identities[4], hermes)
        const hermesService = await createHermesService(hermes, operator, token)

        // Let's do a few payments by different consumers
        await pay(consumer1, provider, hermesService, 77n, 3)
        await pay(consumer2, provider, hermesService, 900n, 1)
        await pay(consumer3, provider, hermesService, 1n, 20)
        await pay(consumer1, provider, hermesService, 10n, 1)

        // check aggregated promise amount
        expect(provider.getBiggestPromise().amount).to.be.equal(1161n)

        // settle biggest promise
        await provider.settlePromise()

        const beneficiaryBalance = await token.balanceOf(beneficiaries[4])
        expect(beneficiaryBalance).to.be.equal(1161n)
    })

    it('should register second hermes', async () => {
        await registry.registerHermes(operator2.address, 10, 0, 0, OneToken, hermes2URL)
        const hermesId = await registry.getHermesAddress(operator2.address)
        expect(await registry.isHermes(hermesId)).to.be.true

        // Initialise hermes object
        hermes2 = await ethers.getContractAt('TestHermesImplementation', hermesId)

        // Topup some tokens into hermes2
        await topUpTokens(token, hermes2, OneToken)
    })

    it("should allow for any registered identity to settle promise even when there is zero stake in hermes2", async () => {
        const hermesService = await createHermesService(hermes2, operator2, token)
        const provider = await createProvider(identities[1], hermes2)
        const amountToPay = 25n

        // Register and topup consumer channel
        const signature = signIdentityRegistration(registry.target, hermes2.target, Zero, Zero, beneficiaries[0], identities[0])
        await registry.registerIdentity(hermes2.target, Zero, Zero, beneficiaries[0], signature)
        expect(await registry.isRegistered(identities[0].address)).to.be.true
        const consumer = await createConsumer(registry, identities[0], hermes2.target)
        const channelChannelId = await registry.getChannelAddress(identities[0].address, hermes2.target)
        await token.transfer(channelChannelId, amountToPay) // Topup consumer channel

        // Provider generates invoice
        const invoice = provider.generateInvoice(amountToPay)

        // Consumer generates payment promise and exchange message
        const exchangeMsg = consumer.createExchangeMsg(invoice, provider.identity.address)

        // Provider validates exchange message
        provider.validateExchangeMessage(exchangeMsg, consumer.identity.pubKey)


        // Exchange given message into payment promise from hermes
        const promise = await hermesService.exchangePromise(exchangeMsg, consumer.identity.pubKey, provider.identity.address)

        // settle promise on-chain
        await provider.settlePromise(promise)

        const providerBeneficiary = await registry.getBeneficiary(identities[1].address)
        const beneficiaryBalance = await token.balanceOf(providerBeneficiary)
        expect(beneficiaryBalance).to.be.equal(amountToPay)
    })

})
