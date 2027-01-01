/*
    This test checks that contracts from this repo work with contracts already deployed on Polygon.
    It runs on a local copy (fork) of Polygon, nothing is sent into the real network.
*/

import { expect } from 'chai'
import { randomBytes } from 'crypto'
import { network } from 'hardhat'
import { generateChannelId, topUpEthers, keccak } from '../utils/index.js'
import * as wallet from '../utils/wallet.js'
import { deployImplementation, getReleaseTx } from '../../scripts/deployImplementation.js'
import {
    signIdentityRegistration,
    singPayAndSettleBeneficiary,
    createPromise
} from '../utils/client.js'

const { ethers, networkHelpers } = await network.create('polygonFork')
const [txMaker, stranger, ...accounts] = await ethers.getSigners()
const [beneficiaryA, beneficiaryB, beneficiaryC, beneficiaryD] = accounts.map(account => account.address)

const ChainID = 137
const Zero = 0n
const OneToken = ethers.parseEther('1')
const hermesURL = Buffer.from('http://test.hermes')

// Live contracts
const registryAddress = '0x87F0F4b7e0FAb14A565C87BAbbA6c40c92281b51'
const liveHermesAddress = '0x80Ed28d84792d8b153bf2F25F0C4B7a1381dE4ab'
const liveImplVer = 2n

const hermesFee = 2000n // 20%, same as in live hermes
const maxStake = 100n * OneToken

describe('Live Polygon contracts', function () {
    this.timeout(120000) // state is downloaded from RPC provider during first run

    let registry, token, safe, liveHermes
    before(async () => {
        // Hardhat doesn't know hardforks of Polygon, so it can read state only from blocks mined locally
        await networkHelpers.mine()

        registry = await ethers.getContractAt('Registry', registryAddress)
        token = await ethers.getContractAt('TestMystToken', await registry.token())
        liveHermes = await ethers.getContractAt('HermesImplementation', liveHermesAddress)

        // Safe is owner of Registry
        safe = await ethers.getImpersonatedSigner(await registry.owner())
        await networkHelpers.setBalance(safe.address, OneToken)

        // Give tokens for txMaker so it could use them for hermes registration and topups
        await token.connect(safe).transfer(txMaker, 1000n * OneToken)
    })

    describe('New hermes using implementations which are already live', () => {
        testNewHermes('live', liveImplVer)
    })

    describe('Release of new implementations', () => {
        it('should accept new implementations only from Safe', async () => {
            expect(await registry.getLastImplVer()).to.be.equal(liveImplVer)

            const channelImplementation = await deployImplementation(ethers, 'ChannelImplementation')
            const hermesImplementation = await deployImplementation(ethers, 'HermesImplementation')
            const releaseTx = getReleaseTx(registryAddress, channelImplementation, hermesImplementation)
            await expect(stranger.sendTransaction(releaseTx)).to.be.revertedWith('Ownable: caller is not the owner')
            await safe.sendTransaction(releaseTx)

            expect(await registry.getLastImplVer()).to.be.equal(liveImplVer + 1n)
            expect(await registry['getChannelImplementation()']()).to.be.equal(channelImplementation)
            expect(await registry['getHermesImplementation()']()).to.be.equal(hermesImplementation)
        })
    })

    describe('New hermes using implementations from this repo', () => {
        testNewHermes('released', liveImplVer + 1n)
    })

    describe('Change of operator in new hermes', () => {
        const operator = generateFixedAccount('previous operator')
        const newOperator = generateFixedAccount('new operator')
        const providerA = generateFixedAccount('provider A')
        const providerB = generateFixedAccount('provider B')
        const payoutAddress = generateFixedAccount('payout address').address

        let hermes, oldPromise
        const payAndSettle = (identity, promise, beneficiary) => {
            const signature = singPayAndSettleBeneficiary(ChainID, promise.channelId, promise.amount, promise.lock, beneficiary, identity)
            return hermes.payAndSettle(identity.address, promise.amount, promise.fee, promise.lock, promise.signature, beneficiary, signature)
        }
        const issuePromise = (identity, amount, signer) => {
            const channelId = generateChannelId(identity.address, hermes.target, 'withdrawal')
            const lock = randomBytes(32)
            return Object.assign({ lock }, createPromise(ChainID, channelId, amount, Zero, keccak(lock), signer))
        }

        it('should settle promise signed by first operator', async () => {
            const hermesStake = await registry.minimalHermesStake()
            await token.approve(registry, hermesStake)
            await registry.registerHermes(operator.address, hermesStake, hermesFee, Zero, maxStake, hermesURL)
            hermes = await ethers.getContractAt('HermesImplementation', await registry['getHermesAddress(address)'](operator.address))

            await topUpEthers(txMaker, operator.address, OneToken)
            await hermes.connect(wallet.getSigner(operator, ethers.provider)).transferOwnership(safe)
            await token.transfer(hermes, 300n * OneToken)

            await payAndSettle(providerA, issuePromise(providerA, 50n * OneToken, operator), payoutAddress)
            expect(await token.balanceOf(payoutAddress)).to.be.equal(50n * OneToken)
        })

        it('Safe should pause settlements', async () => {
            await hermes.connect(safe).pauseSettlements()

            oldPromise = issuePromise(providerA, 100n * OneToken, operator)
            await expect(payAndSettle(providerA, oldPromise, payoutAddress)).to.be.revertedWith('Hermes: settlements are paused')
        })

        it('paused hermes should still accept new identities', async () => {
            const signature = signIdentityRegistration(registryAddress, hermes.target, Zero, Zero, beneficiaryB, providerB, ChainID)
            await registry.registerIdentity(hermes, Zero, Zero, beneficiaryB, signature)
            expect(await registry.isRegistered(providerB.address)).to.be.true
        })

        it('Safe should change operator and resume settlements', async () => {
            await hermes.connect(safe).setOperator(newOperator.address)
            await hermes.connect(safe).resumeSettlements()

            // Channel was opened before the change, but returns new operator
            const channel = await ethers.getContractAt('ChannelImplementation', await registry.getChannelAddress(providerB.address, hermes))
            expect((await channel.hermes()).hermesOperator).to.be.equal(newOperator.address)

            await expect(
                payAndSettle(providerA, oldPromise, payoutAddress)
            ).to.be.revertedWith('Hermes: have to be properly signed payment promise')

            const balanceBefore = await token.balanceOf(beneficiaryC)
            await payAndSettle(providerB, issuePromise(providerB, 10n * OneToken, newOperator), beneficiaryC)
            expect(await token.balanceOf(beneficiaryC)).to.be.equal(balanceBefore + 10n * OneToken)
            expect(await token.balanceOf(payoutAddress)).to.be.equal(50n * OneToken)
        })

        it('hermes should stay registered after change of operator', async () => {
            expect(await registry.isHermes(hermes)).to.be.true
        })
    })

    describe('Current live hermes after release', () => {
        it('live hermes should stay unchanged', async () => {
            expect(await registry.getLastImplVer()).to.be.equal(liveImplVer + 1n)
            expect(await registry.isHermes(liveHermes)).to.be.true
            expect(await liveHermes.isHermesActive()).to.be.true

            const liveOperator = await liveHermes.getOperator()
            const liveImplementation = await registry['getHermesImplementation(uint256)'](liveImplVer)
            expect(await registry['getHermesAddress(address,uint256)'](liveOperator, liveImplVer)).to.be.equal(liveHermesAddress)
            expect(await ethers.provider.getCode(liveHermes)).to.be.equal(minimalProxyCode(liveImplementation))
        })

        it('live hermes should settle promise of existing provider', async () => {
            // Real transaction from block 99984261 (6 blocks after the fork block)
            // 0x2de438dae90009f7c594ded052e2a3f985ae151b10acaa29bf0346f869801f36
            const identity = '0x588D8c20Ba20d84958A6695341a99fc57116D761'
            const beneficiary = '0x21A17C4254Ec5Fb18a46349bA752597800695a41'
            const amount = 1994850692724799177865n
            const transactorFee = 17755924039040000n
            const preimage = '0x8866c4e92122d0a7185a53700d5c394d2724c11941dd3b9e5647bd14334debd6'
            const signature = '0x442f33f85bad1badaa40a646d8760f27f6837cc6510a51ce90891712913e4a315d4ad659f823e0298e7f7a4d57c6a45314c0590fe183c2ee63fa8a185471bb5c1b'

            const channelId = generateChannelId(identity, liveHermesAddress)
            const balanceBefore = await token.balanceOf(beneficiary)
            await expect(
                liveHermes.settlePromise(identity, amount, transactorFee, preimage, signature)
            ).to.emit(liveHermes, 'PromiseSettled').withArgs(identity, channelId, beneficiary, 3982937110920182339n, 1017929182778845585n, preimage)
            expect(await token.balanceOf(beneficiary)).to.be.equal(balanceBefore + 3982937110920182339n)
        })

        it('live hermes should still accept new identities', async () => {
            const identity = generateFixedAccount('new identity')
            const signature = signIdentityRegistration(registryAddress, liveHermesAddress, Zero, Zero, beneficiaryA, identity, ChainID)
            await registry.registerIdentity(liveHermes, Zero, Zero, beneficiaryA, signature)

            // Channel should use implementation of live hermes version, not the new one
            const channelAddress = await registry.getChannelAddress(identity.address, liveHermes)
            const liveImplementation = await registry['getChannelImplementation(uint256)'](liveImplVer)
            expect(await ethers.provider.getCode(channelAddress)).to.be.equal(minimalProxyCode(liveImplementation))
        })
    })

    // Whole life of new hermes: registration, payment, settlement, withdrawal, change of owner
    function testNewHermes(name, implVer) {
        const operator = generateFixedAccount(`${name} operator`)
        const operatorSigner = wallet.getSigner(operator, ethers.provider)
        const consumer = generateFixedAccount(`${name} consumer`)
        const provider = generateFixedAccount(`${name} provider`)

        let hermes
        it('should register new hermes with new operator', async () => {
            expect(await registry.getLastImplVer()).to.be.equal(implVer)

            const hermesStake = await registry.minimalHermesStake()
            await token.approve(registry, hermesStake)
            await registry.registerHermes(operator.address, hermesStake, hermesFee, Zero, maxStake, hermesURL)

            const hermesId = await registry['getHermesAddress(address)'](operator.address)
            expect(await registry.isHermes(hermesId)).to.be.true

            hermes = await ethers.getContractAt('HermesImplementation', hermesId)
            const implementation = await registry['getHermesImplementation(uint256)'](implVer)
            expect(await ethers.provider.getCode(hermes)).to.be.equal(minimalProxyCode(implementation))
            expect(await hermes.getOperator()).to.be.equal(operator.address)
            expect(await hermes.owner()).to.be.equal(operator.address)
            expect(await hermes.getHermesStake()).to.be.equal(hermesStake)
            expect(await hermes.getActiveFee()).to.be.equal(hermesFee)
            expect(await hermes.isHermesActive()).to.be.true
        })

        it('consumer should pay to new hermes', async () => {
            const signature = signIdentityRegistration(registryAddress, hermes.target, Zero, Zero, beneficiaryA, consumer, ChainID)
            await registry.registerIdentity(hermes, Zero, Zero, beneficiaryA, signature)

            const channel = await ethers.getContractAt('ChannelImplementation', await registry.getChannelAddress(consumer.address, hermes))
            const implementation = await registry['getChannelImplementation(uint256)'](implVer)
            expect(await ethers.provider.getCode(channel)).to.be.equal(minimalProxyCode(implementation))
            await token.transfer(channel, 100n * OneToken)

            const amount = 60n * OneToken
            const R = randomBytes(32)
            const promise = createPromise(ChainID, channel.target, amount, Zero, keccak(R), consumer)
            const balanceBefore = await token.balanceOf(hermes)
            await channel.settlePromise(promise.amount, promise.fee, R, promise.signature)

            expect(await token.balanceOf(hermes)).to.be.equal(balanceBefore + amount)
            expect(await hermes.availableBalance()).to.be.equal(amount)
        })

        it('provider should settle promise from new hermes', async () => {
            const signature = signIdentityRegistration(registryAddress, hermes.target, Zero, Zero, beneficiaryB, provider, ChainID)
            await registry.registerIdentity(hermes, Zero, Zero, beneficiaryB, signature)

            const channelId = generateChannelId(provider.address, hermes.target)
            const amount = 10n * OneToken
            const fee = 2n * OneToken  // 20%
            const R = randomBytes(32)
            const promise = createPromise(ChainID, channelId, amount, Zero, keccak(R), operator)

            const balanceBefore = await token.balanceOf(beneficiaryB)
            await expect(
                hermes.settlePromise(provider.address, promise.amount, promise.fee, R, promise.signature)
            ).to.emit(hermes, 'PromiseSettled').withArgs(provider.address, channelId, beneficiaryB, amount - fee, fee, R)
            expect(await token.balanceOf(beneficiaryB)).to.be.equal(balanceBefore + amount - fee)
        })

        it('provider should withdraw from new hermes using payAndSettle', async () => {
            const channelId = generateChannelId(provider.address, hermes.target, 'withdrawal')
            const amount = 10n * OneToken
            const R = randomBytes(32)
            const promise = createPromise(ChainID, channelId, amount, Zero, keccak(R), operator)
            const beneficiarySignature = singPayAndSettleBeneficiary(ChainID, channelId, amount, R, beneficiaryC, provider)

            const balanceBefore = await token.balanceOf(beneficiaryC)
            await hermes.payAndSettle(provider.address, promise.amount, promise.fee, R, promise.signature, beneficiaryC, beneficiarySignature)
            expect(await token.balanceOf(beneficiaryC)).to.be.equal(balanceBefore + amount)
        })

        it('operator should not be able to withdraw after ownership is moved to Safe', async () => {
            await topUpEthers(txMaker, operator.address, OneToken)
            await hermes.connect(operatorSigner).transferOwnership(safe)
            expect(await hermes.owner()).to.be.equal(safe.address)

            const amount = await hermes.availableBalance()
            await expect(
                hermes.connect(operatorSigner).withdraw(beneficiaryD, amount)
            ).to.be.revertedWith('Ownable: caller is not the owner')

            const balanceBefore = await token.balanceOf(beneficiaryD)
            await hermes.connect(safe).withdraw(beneficiaryD, amount)
            expect(await token.balanceOf(beneficiaryD)).to.be.equal(balanceBefore + amount)
            expect(await hermes.availableBalance()).to.be.equal(Zero)
        })
    }
})

// The same accounts in every run, so their (empty) state is downloaded only once and later taken from Hardhat's cache.
// Everyone can calculate these keys, never use them in real network.
function generateFixedAccount(name) {
    return wallet.generateAccount(Buffer.from(ethers.getBytes(ethers.id(`fork test ${name}`))))
}

// Runtime code of EIP-1167 minimal proxy
function minimalProxyCode(implementation) {
    return `0x363d3d373d3d3d363d73${implementation.slice(2).toLowerCase()}5af43d82803e903d91602b57fd5bf3`
}
