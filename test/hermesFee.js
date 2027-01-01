import { expect } from 'chai'
import { randomBytes } from 'crypto'
import { network } from 'hardhat'
import { topUpTokens, topUpEthers, generateChannelId, keccak, setupDEX } from './utils/index.js'
import {
    signIdentityRegistration,
    signChannelBeneficiaryChange,
    createPromise,
    generatePromise
} from './utils/client.js'
import * as wallet from './utils/wallet.js'

const { ethers, networkHelpers: { time } } = await network.create()
const [txMaker, ...accounts] = await ethers.getSigners()
const beneficiaries = accounts.map(account => account.address)

const OneToken = 100000000n
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const ChainID = 1
const hermesURL = Buffer.from('http://test.hermes')

const provider = wallet.generateAccount()
const operatorPrivKey = Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex')
const hermesOperator = wallet.generateAccount(operatorPrivKey)
const operatorSigner = wallet.getSigner(hermesOperator, ethers.provider)

describe('Hermes fee', () => {
    let token, channelImplementation, hermes, dex, registry
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, txMaker)
        const hermesImplementation = await ethers.deployContract('TestHermesImplementation')
        channelImplementation = await ethers.deployContract('ChannelImplementation')
        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, 0, channelImplementation, hermesImplementation, ZeroAddress)

        // Topup some tokens into txMaker address so it could register hermes
        await topUpTokens(token, txMaker, 1000)
        await token.approve(registry, 1000)

        // Give some ethers for gas for operator
        await topUpEthers(txMaker, hermesOperator.address, ethers.parseEther('1'))
    })

    it('should calculate proper fee righ after hermes registration', async () => {
        // Register hermes
        const hermesFee = 250 // 2.50%
        await registry.registerHermes(hermesOperator.address, 100, hermesFee, 25, OneToken, hermesURL)
        const hermesId = await registry.getHermesAddress(hermesOperator.address)
        hermes = await ethers.getContractAt('TestHermesImplementation', hermesId)

        // Ensure hermes available balance for first settlements
        await topUpTokens(token, hermes, OneToken)

        // Fee of settling one token should be 0.025 token
        const oneTokenSettleFee = await hermes.calculateHermesFee(OneToken)
        expect(oneTokenSettleFee).to.be.equal(OneToken * 25n / 1000n)

        // When settling sumer small values, we'll round fee to avoid calculation errors or value overflow
        const smallValueToSettle = 100n  // 0.000000000000000100 token
        const fee = await hermes.calculateHermesFee(smallValueToSettle)
        expect(fee).to.be.equal(3n)
    })

    it('should open provider channel', async () => {
        const expectedChannelId = generateChannelId(provider.address, hermes.target)
        const initialHermesBalance = await token.balanceOf(hermes)

        // Guaranteed incomming channel size
        const channelStake = 1000n

        // Topup some tokens into paying channel
        const channelAddress = await registry.getChannelAddress(provider.address, hermes.target)
        await topUpTokens(token, channelAddress, channelStake)

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, channelStake, Zero, beneficiaries[1], provider)
        await registry.registerIdentity(hermes.target, channelStake, Zero, beneficiaries[1], signature)
        expect(await registry.isRegistered(provider.address)).to.be.true
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.true

        // Channel stake have to be transfered to hermes
        const hermesTokenBalance = await token.balanceOf(hermes)
        expect(hermesTokenBalance).to.be.equal(initialHermesBalance + channelStake)

        const channel = await hermes.channels(expectedChannelId)
        expect(channel.stake).to.be.equal(channelStake)
    })

    it('should properly charge hermes fee', async () => {
        const channelId = generateChannelId(provider.address, hermes.target)
        const amount = 250n
        const R = randomBytes(32)
        const hashlock = keccak(R)

        // Create hermes promise
        const promise = createPromise(ChainID, channelId, amount, Zero, hashlock, hermesOperator)

        // Calculate expected hermes fee
        const fee = await hermes.calculateHermesFee(amount)

        // Settle promise
        const initialHermesBalance = await token.balanceOf(hermes)
        const expectedHermesBalance = initialHermesBalance - amount + fee

        await hermes.settlePromise(provider.address, promise.amount, promise.fee, R, promise.signature)

        const hermesBalance = await token.balanceOf(hermes)
        expect(hermesBalance).to.be.equal(expectedHermesBalance)
    })

    it('should charge hermes fee when settling with new beneficiary', async () => {
        const channelId = generateChannelId(provider.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amount = 1000n
        const fee = 25n // 2.50%
        const newBeneficiary = beneficiaries[2]
        const initialHermesBalance = await token.balanceOf(hermes)

        const nonce = await registry.lastNonce() + 1n
        const beneficiaryChangeSignature = signChannelBeneficiaryChange(ChainID, registry.target, newBeneficiary, nonce, provider)
        const promise = generatePromise(amount, Zero, channelState, hermesOperator, provider.address)
        await expect(
            hermes.settleWithBeneficiary(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature, newBeneficiary, beneficiaryChangeSignature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(provider.address, channelId, newBeneficiary, amount - fee, fee, promise.lock)

        expect(await token.balanceOf(newBeneficiary)).to.be.equal(amount - fee)
        expect(await token.balanceOf(hermes)).to.be.equal(initialHermesBalance - amount + fee)
    })

    it('should update hermes fee', async () => {
        const initialFee = await hermes.lastFee()
        const newFee = 175n // 1.75%

        await hermes.connect(operatorSigner).setHermesFee(newFee)
        const lastFee = await hermes.lastFee()
        const delayTime = BigInt(await time.latest()) + 2n
        expect(lastFee.value).to.be.equal(newFee)
        expect(lastFee.validFrom).to.be.equal(delayTime)

        const previousFee = await hermes.previousFee()
        expect(previousFee.value).to.be.equal(initialFee.value)
        expect(previousFee.validFrom).to.be.equal(initialFee.validFrom)
    })

    it('should still calculate previous fee value untill validFrom block not arrived', async () => {
        const oneTokenSettleFee = await hermes.calculateHermesFee(OneToken)
        expect(oneTokenSettleFee).to.be.equal(OneToken * 25n / 1000n)
    })

    it('should not allow to update not active last fee', async () => {
        const newFee = 500n // 5%
        const { validFrom } = await hermes.lastFee()

        // Last second when previous fee is still used
        await time.setNextBlockTimestamp(validFrom - 1n)
        await expect(
            hermes.connect(operatorSigner).setHermesFee(newFee)
        ).to.be.revertedWith("Hermes: can't update inactive fee")
    })

    it('should calculate new fee after validFrom block is arrived', async () => {
        // Jump over time
        const { validFrom } = await hermes.lastFee()
        await time.increaseTo(validFrom)

        const oneTokenSettleFee = await hermes.calculateHermesFee(OneToken)
        expect(oneTokenSettleFee).to.be.equal(OneToken * 175n / 10000n)
    })

    it('should fail updating hermes fee from not operator account', async () => {
        const newFee = 175n // 1.75%
        await expect(hermes.setHermesFee(newFee)).to.be.revertedWith('Ownable: caller is not the owner')
    })

    it('fee can not be bigger that 50%', async () => {
        const newFee = 5001n // 50.01%
        await expect(
            hermes.connect(operatorSigner).setHermesFee(newFee)
        ).to.be.revertedWith("Hermes: fee can't be bigger than 50%")
    })

})
