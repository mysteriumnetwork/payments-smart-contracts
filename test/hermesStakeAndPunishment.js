import { expect } from 'chai'
import { randomBytes } from 'crypto'
import { network } from 'hardhat'
import { topUpTokens, topUpEthers, setupDEX, generateChannelId, keccak } from './utils/index.js'
import {
    signIdentityRegistration,
    signChannelLoanReturnRequest,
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
const Thousand = 1000n
const ChainID = 1
const hermesURL = Buffer.from('http://test.hermes')

const provider = wallet.generateAccount()
const operatorPrivKey = Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex')
const hermesOperator = wallet.generateAccount(operatorPrivKey)
const operatorSigner = wallet.getSigner(hermesOperator, ethers.provider)

describe('Hermes stake and punishment management', () => {
    let token, hermes, registry, stake
    before(async () => {
        stake = OneToken

        token = await ethers.deployContract('TestMystToken')
        const dex = await setupDEX(token, txMaker)
        const hermesImplementation = await ethers.deployContract('TestHermesImplementation')
        const channelImplementation = await ethers.deployContract('ChannelImplementation')
        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, stake, channelImplementation, hermesImplementation, ZeroAddress)

        // Topup some tokens into txMaker address so it could register hermes
        await topUpTokens(token, txMaker, OneToken)
        await token.approve(registry, OneToken)   // approve a lot so it would enough for any case

        // Give some ethers for gas for operator
        await topUpEthers(txMaker, hermesOperator.address, ethers.parseEther('1'))
    })

    it('should reject hermes registration if he do not pay enough stake', async () => {
        const stateAmount = stake - 1n
        await expect(
            registry.registerHermes(hermesOperator.address, stateAmount, Zero, 25, OneToken, hermesURL)
        ).to.be.revertedWith('Registry: hermes have to stake at least minimal stake amount')
    })

    it('should register hermes when stake is ok', async () => {
        await registry.registerHermes(hermesOperator.address, stake, Zero, 25, OneToken, hermesURL)
        const hermesId = await registry.getHermesAddress(hermesOperator.address)
        hermes = await ethers.getContractAt('TestHermesImplementation', hermesId)
        expect(await registry.isHermes(hermes)).to.be.true
    })

    it('hermes should have available balance after sending some tokens into him', async () => {
        let availableBalance = await hermes.availableBalance()
        expect(availableBalance).to.be.equal(Zero)

        const amount = 1000n
        await topUpTokens(token, hermes, amount)

        availableBalance = await hermes.availableBalance()
        expect(availableBalance).to.be.equal(amount)
    })

    it('should open provider channel and calculate zero available balance', async () => {
        const expectedChannelId = generateChannelId(provider.address, hermes.target)
        const initialHermesBalance = await token.balanceOf(hermes)
        const initialAvailableBalance = await hermes.availableBalance()

        // Guaranteed incomming channel size
        const channelStake = 1000n

        // Topup some tokens into paying channel
        const channelAddress = await registry.getChannelAddress(provider.address, hermes.target)
        await topUpTokens(token, channelAddress, channelStake)

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, channelStake, Zero, beneficiaries[0], provider)
        await registry.registerIdentity(hermes.target, channelStake, Zero, beneficiaries[0], signature)
        expect(await registry.isRegistered(provider.address)).to.be.true
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.true

        // Channel stake have to be transfered to hermes
        const hermesTokenBalance = await token.balanceOf(hermes)
        expect(hermesTokenBalance).to.be.equal(initialHermesBalance + channelStake)

        const channel = await hermes.channels(expectedChannelId)
        expect(channel.stake).to.be.equal(channelStake)

        // Hermes available balance should stay unchanged
        const availableBalance = await hermes.availableBalance()
        expect(availableBalance).to.be.equal(initialAvailableBalance)
    })

    it('should settle promise', async () => {
        const channelId = generateChannelId(provider.address, hermes.target)
        const amount = 250n
        const R = randomBytes(32)
        const hashlock = keccak(R)

        // Create hermes promise and settle it
        const promise = createPromise(ChainID, channelId, amount, Zero, hashlock, hermesOperator)
        await hermes.settlePromise(provider.address, promise.amount, promise.fee, R, promise.signature)

        const beneficiaryBalance = await token.balanceOf(beneficiaries[0])
        expect(beneficiaryBalance).to.be.equal(amount)
    })

    it('settle more than hermes available balance and enable punishment mode', async () => {
        const initialAvailableBalance = await hermes.availableBalance()
        expect(initialAvailableBalance).to.be.above(Zero)

        const channelId = generateChannelId(provider.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = initialAvailableBalance + Thousand // promise amount should be bigger that available hermes balance

        // Settle promise
        const promise = generatePromise(amountToPay, Zero, channelState, hermesOperator, provider.address)
        await hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)

        // There should be zoro available hermes balance
        const availableBalance = await hermes.availableBalance()
        expect(availableBalance).to.be.equal(Zero)

        // Because of not getting all expected balance, there should be enabled punishment mode
        const hermesStatus = await hermes.getStatus() // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed
        expect(hermesStatus).to.be.equal(2n)
        expect(await hermes.isHermesActive()).to.be.false
    })

    it('hermes stake should remain untouched', async () => {
        const hermesStake = await hermes.getHermesStake()
        expect(hermesStake).to.be.equal(stake)

        const hermesBalance = await token.balanceOf(hermes)
        expect(hermesBalance).to.be.equal(await hermes.minimalExpectedBalance())
    })


    // -------------- Testing punishment mode --------------

    it('should not allow to register new identity with hermes in punishment mode', async () => {
        const newProvider = wallet.generateAccount()
        const channelStake = 1000n

        // Ensure that hermes is in punishment mode
        const hermesStatus = await hermes.getStatus() // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed
        expect(hermesStatus).to.be.equal(2n)

        // Topup some tokens into paying channel
        const channelAddress = await registry.getChannelAddress(newProvider.address, hermes.target)
        await topUpTokens(token, channelAddress, channelStake)

        // Registering any kind of identity with hermes should fail
        let signature = signIdentityRegistration(registry.target, hermes.target, channelStake, Zero, beneficiaries[1], newProvider)
        await expect(
            registry.registerIdentity(hermes.target, channelStake, Zero, beneficiaries[1], signature)
        ).to.be.revertedWith('Registry: provided hermes have to be active')

        signature = signIdentityRegistration(registry.target, hermes.target, Zero, Zero, beneficiaries[1], newProvider)
        await expect(
            registry.registerIdentity(hermes.target, Zero, Zero, beneficiaries[1], signature)
        ).to.be.revertedWith('Registry: provided hermes have to be active')
    })

    it('should still allow to increase channel stake', async () => {
        const amountToStake = 1500n
        const channelId = generateChannelId(provider.address, hermes.target)
        const initialChannelStake = (await hermes.channels(channelId)).stake

        // txMaker should have enough tokens
        await topUpTokens(token, txMaker, amountToStake)
        await token.approve(hermes, amountToStake)

        // Should increase channel stake
        await hermes.increaseStake(channelId, amountToStake)

        const channel = await hermes.channels(channelId)
        expect(channel.stake).to.be.equal(initialChannelStake + amountToStake)
    })

    it('provider should be able to get his stake back (at least part of it)', async () => {
        const channelId = generateChannelId(provider.address, hermes.target)
        const channelStakeAmount = (await hermes.channels(channelId)).stake
        const initialBeneficiaryBalance = await token.balanceOf(beneficiaries[0])

        const nonce = 1n
        const signature = signChannelLoanReturnRequest(channelId, channelStakeAmount, Zero, nonce, provider)
        await hermes.decreaseStake(provider.address, channelStakeAmount, Zero, signature)

        const channel = await hermes.channels(channelId)
        const beneficiaryBalance = await token.balanceOf(beneficiaries[0])
        expect(initialBeneficiaryBalance).to.be.below(beneficiaryBalance)
        expect(channel.stake).to.be.below(channelStakeAmount)
    })

    it('should fail resolving emergency when txMaker balance is not enough', async () => {
        expect(await hermes.isHermesActive()).to.be.false
        await token.approve(hermes, OneToken)
        await expect(hermes.resolveEmergency()).to.be.revertedWith('ERC20: transfer amount exceeds balance')
    })

    it('should successfully resolve emergency', async () => {
        expect(await hermes.isHermesActive()).to.be.false

        const initialPunishmentAmount = (await hermes.punishment()).amount

        // Ensure txMaker to have enough tokens to resolve emergency
        await topUpTokens(token, txMaker, OneToken)
        await token.approve(hermes, OneToken)

        await hermes.resolveEmergency()

        const hermesStatus = await hermes.getStatus() // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed
        expect(hermesStatus).to.be.equal(0n)
        expect(await hermes.isHermesActive()).to.be.true

        // There is no stake left in channels, so punishment amount should be not increased
        const punishmentAmount = (await hermes.punishment()).amount
        expect(punishmentAmount).to.be.equal(initialPunishmentAmount)
    })

    it('should fail calling resolveEmergency() when not in punishment mode', async () => {
        expect(await hermes.isHermesActive()).to.be.true
        await expect(hermes.resolveEmergency()).to.be.revertedWith('Hermes: should be in punishment status')
    })

    it('should all back to normal', async () => {
        // Should allow to register new identity
        const newProvider = wallet.generateAccount()
        const channelStake = 1000n

        const channelAddress = await registry.getChannelAddress(newProvider.address, hermes.target)
        await topUpTokens(token, channelAddress, channelStake)

        let signature = signIdentityRegistration(registry.target, hermes.target, channelStake, Zero, beneficiaries[1], newProvider)
        await registry.registerIdentity(hermes.target, channelStake, Zero, beneficiaries[1], signature)

        // Ensure that hermes has enough funds
        await topUpTokens(token, hermes, OneToken)

        // Should be able to settle promise
        const channelId = generateChannelId(newProvider.address, hermes.target)
        const R = randomBytes(32)
        const hashlock = keccak(R)
        const promiseAmount = channelStake

        const promise = createPromise(ChainID, channelId, promiseAmount, Zero, hashlock, hermesOperator)
        await hermes.settlePromise(newProvider.address, promise.amount, promise.fee, R, promise.signature)

        expect(await hermes.isHermesActive()).to.be.true
    })

    it('should enable punishment mode again', async () => {
        const channelId = generateChannelId(provider.address, hermes.target)

        // Withdraw available balance
        const availableBalance = await hermes.availableBalance()
        await hermes.connect(operatorSigner).withdraw(beneficiaries[3], availableBalance)

        // Ensure channel's stake
        const amount = 1000n
        const stakeIncrease = 999000n
        await topUpTokens(token, txMaker, stakeIncrease)
        await token.approve(hermes, stakeIncrease)
        await hermes.increaseStake(channelId, stakeIncrease)

        // Create and settle promise
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const promise = generatePromise(amount, Zero, channelState, hermesOperator, provider.address)
        await hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)

        // Status should be in punishment mode
        const hermesStatus = await hermes.getStatus() // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed
        expect(hermesStatus).to.be.equal(2n)
        expect(await hermes.isHermesActive()).to.be.false
    })

    it('should be not possible to close hermes while in punishment mode', async () => {
        expect(await hermes.getStatus()).to.be.equal(2n)  // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed
        await expect(
            hermes.connect(operatorSigner).closeHermes()
        ).to.be.revertedWith('Hermes: should be active')
    })

    it('hermes should be punished for not resolving emergency on time', async () => {
        const totalStake = await hermes.getTotalStake()
        expect(totalStake).to.be.equal(1000000n)
        const { activationBlockTime } = await hermes.punishment()

        // Topup tokens into txMaker and approve hermes to use them during resolveEmergency call.
        // Time of each block is set, so test would not depend on machine speed.
        await time.setNextBlockTimestamp(activationBlockTime + 1n)
        await topUpTokens(token, txMaker, OneToken)
        await time.setNextBlockTimestamp(activationBlockTime + 2n)
        await token.approve(hermes, OneToken)

        // Resolve emergency a little more than 2 units of time after it started (1 unit is 2 seconds in TestHermesImplementation)
        await time.setNextBlockTimestamp(activationBlockTime + 5n)
        await hermes.resolveEmergency()

        const hermesStatus = await hermes.getStatus() // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed
        expect(hermesStatus).to.be.equal(0n)

        // First unit of time is free, for next 2 started units
        // punishment amount should be 0.08% of locked in channels funds (0.04% per unit).
        const expectedPunishment = totalStake * 4n * 2n / 10000n
        const punishmentAmount = (await hermes.punishment()).amount
        expect(punishmentAmount).to.be.equal(expectedPunishment)

        expect(await hermes.isHermesActive()).to.be.true
    })

})
