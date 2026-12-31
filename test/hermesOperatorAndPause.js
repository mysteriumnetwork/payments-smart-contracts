/*
    This test is checking change of hermes operator and pausing of settlements.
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
    signConsumerChannelOpening,
    signChannelBeneficiaryChange,
    signChannelLoanReturnRequest,
    singPayAndSettleBeneficiary,
    generatePromise
} from './utils/client.js'

const { ethers } = await network.create()
const [txMaker, hermesOwner, stranger, ...accounts] = await ethers.getSigners()
const [beneficiary, otherBeneficiary, withdrawalBeneficiary] = accounts.map(account => account.address)

const ChainID = 1
const OneToken = 100000000n
const OneEther = ethers.parseEther('1')
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const hermesURL = Buffer.from('http://test.hermes')

const minStake = 0n
const maxStake = 50000n
const hermesStake = 100000n
const providerStake = 1000n

const NotOwner = 'Ownable: caller is not the owner'
const WrongSignature = 'Hermes: have to be properly signed payment promise'
const SettlementsPaused = 'Hermes: settlements are paused'

describe('Hermes operator and settlements pause', () => {
    const operator = wallet.generateAccount()
    const newOperator = wallet.generateAccount()
    const operatorSigner = wallet.getSigner(operator, ethers.provider)
    const newOperatorSigner = wallet.getSigner(newOperator, ethers.provider)

    // Every group of tests gets its own hermes with one registered provider
    async function setupHermes() {
        const token = await ethers.deployContract('TestMystToken')
        const dex = await setupDEX(token, txMaker)
        const hermesImplementation = await ethers.deployContract('HermesImplementation')
        const channelImplementation = await ethers.deployContract('ChannelImplementation')
        const registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, hermesStake, channelImplementation, hermesImplementation, ZeroAddress)

        await topUpEthers(txMaker, operator.address, OneEther)
        await topUpEthers(txMaker, newOperator.address, OneEther)
        await topUpTokens(token, txMaker, OneToken)
        await token.approve(registry, OneToken)

        await registry.registerHermes(operator.address, hermesStake, Zero, minStake, maxStake, hermesURL)
        const hermes = await ethers.getContractAt('HermesImplementation', await registry.getHermesAddress(operator.address))
        await hermes.connect(operatorSigner).transferOwnership(hermesOwner)
        await topUpTokens(token, hermes, OneToken)

        const provider = wallet.generateAccount()
        await token.mint(await registry.getChannelAddress(provider.address, hermes), providerStake)
        const signature = signIdentityRegistration(registry.target, hermes.target, providerStake, Zero, beneficiary, provider)
        await registry.registerIdentity(hermes, providerStake, Zero, beneficiary, signature)

        return { token, registry, hermes, provider }
    }

    async function issuePromise(hermes, provider, amount, signer, type) {
        const channelId = generateChannelId(provider.address, hermes.target, type)
        const { settled } = await hermes.channels(channelId)
        return generatePromise(amount, Zero, { channelId, settled }, signer, provider.address)
    }

    const settle = (hermes, promise) =>
        hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)

    const payAndSettle = (hermes, provider, promise) => {
        const beneficiarySignature = singPayAndSettleBeneficiary(ChainID, promise.channelId, promise.amount, promise.lock, withdrawalBeneficiary, provider)
        return hermes.payAndSettle(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, withdrawalBeneficiary, beneficiarySignature)
    }

    describe('Change of operator', () => {
        let token, registry, hermes, provider, oldPromise
        before(async () => {
            ({ token, registry, hermes, provider } = await setupHermes())
        })

        it('only hermes owner should be able to change operator', async () => {
            for (const account of [operatorSigner, stranger]) {
                await expect(hermes.connect(account).setOperator(newOperator.address)).to.be.revertedWith(NotOwner)
            }
            expect(await hermes.getOperator()).to.be.equal(operator.address)
        })

        it('should reject zero address as operator', async () => {
            // Hermes without operator would look like not initialized, so its owner could initialize it again
            await expect(
                hermes.connect(hermesOwner).setOperator(ZeroAddress)
            ).to.be.revertedWith('Hermes: operator have to be set')
        })

        it('hermes owner should be able to change operator', async () => {
            // Provider already settled 700 tokens and has not settled promise for 500 more
            await settle(hermes, await issuePromise(hermes, provider, 700n, operator))
            oldPromise = await issuePromise(hermes, provider, 500n, operator)

            await expect(
                hermes.connect(hermesOwner).setOperator(newOperator.address)
            ).to.emit(hermes, 'OperatorChanged').withArgs(operator.address, newOperator.address)

            expect(await hermes.getOperator()).to.be.equal(newOperator.address)
            expect(await hermes.owner()).to.be.equal(hermesOwner.address)
            expect(await hermes.isInitialized()).to.be.true
        })

        it('should reject promises signed by previous operator', async () => {
            const { identity, amount, fee, lock, signature } = oldPromise
            await expect(settle(hermes, oldPromise)).to.be.revertedWith(WrongSignature)
            await expect(hermes.settleIntoStake(identity, amount, fee, lock, signature)).to.be.revertedWith(WrongSignature)

            const withdrawal = await issuePromise(hermes, provider, 500n, operator, 'withdrawal')
            await expect(payAndSettle(hermes, provider, withdrawal)).to.be.revertedWith(WrongSignature)
        })

        it('should settle only unpaid part of promise signed again by new operator', async () => {
            const channelId = generateChannelId(provider.address, hermes.target)
            const promise = await issuePromise(hermes, provider, 500n, newOperator)
            expect(promise.amount).to.be.equal(oldPromise.amount)

            const balanceBefore = await token.balanceOf(beneficiary)
            await expect(settle(hermes, promise))
                .to.emit(hermes, 'PromiseSettled').withArgs(provider.address, channelId, beneficiary, 500n, Zero, promise.lock)
            expect(await token.balanceOf(beneficiary)).to.be.equal(balanceBefore + 500n)

            await expect(settle(hermes, promise)).to.be.revertedWith('Hermes: amount to settle should cover transactor fee')
        })

        it('new operator should not get rights of owner', async () => {
            const connected = hermes.connect(newOperatorSigner)
            await expect(connected.setOperator(operator.address)).to.be.revertedWith(NotOwner)
            await expect(connected.withdraw(beneficiary, 1n)).to.be.revertedWith(NotOwner)
        })

        it('hermes should stay registered with the same address', async () => {
            expect(await registry.getHermesAddress(operator.address)).to.be.equal(hermes.target)
            expect(await registry.isHermes(hermes)).to.be.true
        })
    })

    describe('Pause of settlements', () => {
        let token, registry, hermes, provider
        before(async () => {
            ({ token, registry, hermes, provider } = await setupHermes())
        })

        it('only hermes owner should be able to pause settlements', async () => {
            for (const account of [operatorSigner, stranger]) {
                await expect(hermes.connect(account).pauseSettlements()).to.be.revertedWith(NotOwner)
            }
            expect(await hermes.areSettlementsPaused()).to.be.false

            await expect(hermes.connect(hermesOwner).pauseSettlements()).to.emit(hermes, 'SettlementsPaused')
            expect(await hermes.areSettlementsPaused()).to.be.true
        })

        it('should reject pausing already paused settlements', async () => {
            await expect(
                hermes.connect(hermesOwner).pauseSettlements()
            ).to.be.revertedWith('Hermes: settlements are already paused')
        })

        it('should reject all kinds of settlements while they are paused', async () => {
            const promise = await issuePromise(hermes, provider, 500n, operator)
            const { identity, amount, fee, lock, signature } = promise
            const balanceBefore = await token.balanceOf(hermes)

            await expect(settle(hermes, promise)).to.be.revertedWith(SettlementsPaused)
            await expect(hermes.settleIntoStake(identity, amount, fee, lock, signature)).to.be.revertedWith(SettlementsPaused)

            const nonce = await registry.lastNonce() + 1n
            const beneficiaryChange = signChannelBeneficiaryChange(ChainID, registry.target, otherBeneficiary, nonce, provider)
            await expect(
                hermes.settleWithBeneficiary(identity, amount, fee, lock, signature, otherBeneficiary, beneficiaryChange)
            ).to.be.revertedWith(SettlementsPaused)
            expect(await registry.getBeneficiary(identity)).to.be.equal(beneficiary)

            const withdrawal = await issuePromise(hermes, provider, 500n, operator, 'withdrawal')
            await expect(payAndSettle(hermes, provider, withdrawal)).to.be.revertedWith(SettlementsPaused)

            expect(await token.balanceOf(hermes)).to.be.equal(balanceBefore)
        })

        it('provider should be able to take his stake back while settlements are paused', async () => {
            const amount = 400n
            const channelId = generateChannelId(provider.address, hermes.target)
            const { lastUsedNonce } = await hermes.channels(channelId)
            const signature = signChannelLoanReturnRequest(channelId, amount, Zero, lastUsedNonce + 1n, provider)

            const balanceBefore = await token.balanceOf(beneficiary)
            await hermes.decreaseStake(provider.address, amount, Zero, signature)
            expect(await token.balanceOf(beneficiary)).to.be.equal(balanceBefore + amount)
        })

        it('provider should be able to register and increase stake while settlements are paused', async () => {
            const newProvider = wallet.generateAccount()
            const channelId = generateChannelId(newProvider.address, hermes.target)
            await token.mint(await registry.getChannelAddress(newProvider.address, hermes), providerStake)
            const signature = signIdentityRegistration(registry.target, hermes.target, providerStake, Zero, otherBeneficiary, newProvider)
            await registry.registerIdentity(hermes, providerStake, Zero, otherBeneficiary, signature)
            expect((await hermes.channels(channelId)).stake).to.be.equal(providerStake)

            await token.approve(hermes, 200n)
            await hermes.increaseStake(channelId, 200n)
            expect((await hermes.channels(channelId)).stake).to.be.equal(providerStake + 200n)
        })

        it('consumer should be able to register and pay into hermes while settlements are paused', async () => {
            const consumer = wallet.generateAccount()
            const signature = signConsumerChannelOpening(registry.target, hermes.target, Zero, consumer)
            await registry['openConsumerChannel(address,uint256,bytes)'](hermes, Zero, signature)

            const channel = await ethers.getContractAt('ChannelImplementation', await registry.getChannelAddress(consumer.address, hermes))
            await token.mint(channel, 300n)
            const promise = generatePromise(300n, Zero, { channelId: channel.target, settled: Zero }, consumer)

            const balanceBefore = await token.balanceOf(hermes)
            await channel.settlePromise(promise.amount, promise.fee, promise.lock, promise.signature)
            expect(await token.balanceOf(hermes)).to.be.equal(balanceBefore + 300n)
        })

        it('hermes owner should be able to withdraw funds while settlements are paused', async () => {
            const balanceBefore = await token.balanceOf(otherBeneficiary)
            await hermes.connect(hermesOwner).withdraw(otherBeneficiary, 600n)
            expect(await token.balanceOf(otherBeneficiary)).to.be.equal(balanceBefore + 600n)
        })

        it('hermes owner should be able to change operator while settlements are paused', async () => {
            await hermes.connect(hermesOwner).setOperator(newOperator.address)
            expect(await hermes.getOperator()).to.be.equal(newOperator.address)
            expect(await hermes.areSettlementsPaused()).to.be.true
        })

        it('only hermes owner should be able to resume settlements', async () => {
            for (const account of [operatorSigner, newOperatorSigner, stranger]) {
                await expect(hermes.connect(account).resumeSettlements()).to.be.revertedWith(NotOwner)
            }

            await expect(hermes.connect(hermesOwner).resumeSettlements()).to.emit(hermes, 'SettlementsResumed')
            expect(await hermes.areSettlementsPaused()).to.be.false

            await expect(
                hermes.connect(hermesOwner).resumeSettlements()
            ).to.be.revertedWith('Hermes: settlements are not paused')
        })

        it('should settle promises after settlements are resumed', async () => {
            const balanceBefore = await token.balanceOf(beneficiary)
            await settle(hermes, await issuePromise(hermes, provider, 500n, newOperator))
            expect(await token.balanceOf(beneficiary)).to.be.equal(balanceBefore + 500n)
        })
    })
})
