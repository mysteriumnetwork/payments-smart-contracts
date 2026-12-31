/*
    This test is testing uni-directional, promise based herms hub payment multi channel implementation.
    Smart-contract code can be found in `contracts/HermesImplementation.sol`.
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
    signChannelLoanReturnRequest,
    signIdentityRegistration,
    generatePromise
} from './utils/client.js'

const { ethers, networkHelpers: { time } } = await network.create()
const [txMaker, hermesOwner, ...accounts] = await ethers.getSigners()
const [beneficiaryA, beneficiaryB, beneficiaryC, beneficiaryD, ...otherAccounts] = accounts.map(account => account.address)

const OneToken = 1000000000000000000n
const OneEther = ethers.parseEther('1')
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const One = 1n
const hermesURL = Buffer.from('http://test.hermes')
const ChainID = 1

const operatorPrivKey = Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex')

const minStake = 0n
const maxStake = 100000n

describe('Hermes Contract Implementation tests', () => {
    const operator = wallet.generateAccount(operatorPrivKey)
    const operatorSigner = wallet.getSigner(operator, ethers.provider)
    const identityA = wallet.generateAccount()
    const identityB = wallet.generateAccount()
    const identityC = wallet.generateAccount()
    const identityD = wallet.generateAccount()

    let token, dex, hermes, registry, promise
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, txMaker)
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

    it("should register and initialize hermes", async () => {
        await registry.registerHermes(operator.address, 10, 0, minStake, maxStake, hermesURL)
        const hermesId = await registry.getHermesAddress(operator.address)
        expect(await registry.isHermes(hermesId)).to.be.true

        // Initialise hermes object
        hermes = await ethers.getContractAt('TestHermesImplementation', hermesId)

        // Topup some balance for hermes
        await topUpTokens(token, hermes, 100000n)
    })

    it("already initialized hermes should reject initialization request", async () => {
        expect(await hermes.isInitialized()).to.be.true
        await expect(
            hermes.initialize(token, operator.address, 0, minStake, maxStake, dex)
        ).to.be.revertedWith('Hermes: have to be not initialized')
    })

    /**
     * Testing channel opening functionality
     */

    it('should use proper channelId format', async () => {
        const expectedChannelId = generateChannelId(identityA.address, hermes.target)
        const channelId = await hermes.getChannelId(identityA.address)
        expect(channelId).to.be.equal(expectedChannelId)
    })

    it("registered identity with zero stake should not have hermes channel", async () => {
        const regSignature = signIdentityRegistration(registry.target, hermes.target, Zero, Zero, beneficiaryA, identityA)
        await registry.registerIdentity(hermes.target, Zero, Zero, beneficiaryA, regSignature)
        expect(await registry.isRegistered(identityA.address)).to.be.true

        const expectedChannelId = generateChannelId(identityA.address, hermes.target)
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.false
    })

    it("should still be possible to settle promise even when there is zero stake", async () => {
        const channelId = generateChannelId(identityA.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 25n
        const balanceBefore = await token.balanceOf(beneficiaryA)

        promise = generatePromise(amountToPay, Zero, channelState, operator, identityA.address)
        await expect(
            hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(identityA.address, channelId, beneficiaryA, amountToPay, Zero, promise.lock)

        const balanceAfter = await token.balanceOf(beneficiaryA)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)
    })

    it("only registry should be able to open channel", async () => {
        await expect(
            hermes.openChannel(identityA.address, 777n)
        ).to.be.revertedWith('Hermes: only registry can open channels')

        await expect(
            hermes.connect(operatorSigner).openChannel(identityA.address, 777n)
        ).to.be.revertedWith('Hermes: only registry can open channels')
    })

    it("should be possible to open channel during registering identity into registry", async () => {
        const initialHermesBalance = await token.balanceOf(hermes)
        const expectedChannelId = generateChannelId(identityB.address, hermes.target)
        const stakeAmount = 777n

        // TopUp channel -> send or mint tokens into channel address
        const channelAddress = await registry.getChannelAddress(identityB.address, hermes.target)
        await token.mint(channelAddress, stakeAmount)
        expect(await token.balanceOf(channelAddress)).to.be.equal(stakeAmount)

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, stakeAmount, Zero, beneficiaryB, identityB)
        await registry.registerIdentity(hermes.target, stakeAmount, Zero, beneficiaryB, signature)
        expect(await registry.isRegistered(identityB.address)).to.be.true
        expect(await hermes.isChannelOpened(expectedChannelId)).to.be.true

        // Stake should be transfered from channel address to hermes contract
        const channelBalance = await token.balanceOf(channelAddress)
        expect(channelBalance).to.be.equal(Zero)

        const hermesTokenBalance = await token.balanceOf(hermes)
        expect(hermesTokenBalance).to.be.equal(initialHermesBalance + stakeAmount)

        // Channel have to be opened with proper state
        const channel = await hermes.channels(expectedChannelId)
        expect(channel.settled).to.be.equal(0n)
        expect(channel.stake).to.be.equal(stakeAmount)
        expect(channel.lastUsedNonce).to.be.equal(0n)

        // Hermes available (not locked in any channel) funds should be not incresed
        const availableBalance = await hermes.availableBalance()
        expect(availableBalance).to.be.equal(99975n) // Equal to initial balance
    })

    /**
     * Testing promise settlement functionality
     */

    it("should be possible to settle promise issued by hermes", async () => {
        const channelId = generateChannelId(identityB.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const balanceBefore = await token.balanceOf(beneficiaryB)

        promise = generatePromise(amountToPay, 0n, channelState, operator)
        await expect(
            hermes.settlePromise(identityB.address, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(identityB.address, channelId, beneficiaryB, amountToPay, Zero, promise.lock)

        const balanceAfter = await token.balanceOf(beneficiaryB)
        expect(balanceAfter).to.be.equal(balanceBefore + amountToPay)
    })

    it("should fail while settling same promise second time", async () => {
        await expect(
            hermes.settlePromise(identityB.address, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.be.revertedWith('Hermes: amount to settle should cover transactor fee')
    })

    it("should fail settling promise signed by wrong operator", async () => {
        const channelId = generateChannelId(identityB.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n

        const promise = generatePromise(amountToPay, 0n, channelState, identityB)
        await expect(
            hermes.settlePromise(identityB.address, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.be.revertedWith('Hermes: have to be properly signed payment promise')
    })

    it("should send fee for transaction maker", async () => {
        // TopUp channel -> send or mint tokens into channel address
        const channelId = generateChannelId(identityC.address, hermes.target)
        const topupChannelAddress = await registry.getChannelAddress(identityC.address, hermes.target)
        const amountToLend = 888n
        await token.mint(topupChannelAddress, amountToLend)
        expect(await token.balanceOf(topupChannelAddress)).to.be.equal(amountToLend)

        // Register identity and open channel with hermes
        const signature = signIdentityRegistration(registry.target, hermes.target, amountToLend, Zero, beneficiaryC, identityC)
        await registry.registerIdentity(hermes.target, amountToLend, Zero, beneficiaryC, signature)
        expect(await registry.isRegistered(identityC.address)).to.be.true
        expect(await hermes.isChannelOpened(channelId)).to.be.true

        // Send transaction
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const fee = 7n

        const beneficiaryBalanceBefore = await token.balanceOf(beneficiaryC)
        const txMakerBalanceBefore = await token.balanceOf(txMaker)

        const promise = generatePromise(amountToPay, fee, channelState, operator)
        await expect(
            hermes.settlePromise(identityC.address, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(identityC.address, channelId, beneficiaryC, amountToPay, fee, promise.lock)

        const beneficiaryBalanceAfter = await token.balanceOf(beneficiaryC)
        expect(beneficiaryBalanceAfter).to.be.equal(beneficiaryBalanceBefore + amountToPay)

        const txMakerBalanceAfter = await token.balanceOf(txMaker)
        expect(txMakerBalanceAfter).to.be.equal(txMakerBalanceBefore + fee)
    })

    it("should settle as much as it can when promise is bigger than channel balance", async () => {
        // Ensure that hermes would have enough available balance
        await topUpTokens(token, hermes, maxStake)

        const initialBeneficiaryBalance = await token.balanceOf(beneficiaryC)
        const channelId = generateChannelId(identityC.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = maxStake + 1000n  // `OneToken` is a maxStake. This is 1000 wei more than max stake
        const fee = Zero

        promise = generatePromise(amountToPay, fee, channelState, operator, identityC.address)
        await expect(
            hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(identityC.address, channelId, beneficiaryC, maxStake, Zero, promise.lock)

        const beneficiaryBalance = await token.balanceOf(beneficiaryC)
        expect(beneficiaryBalance).to.be.equal(initialBeneficiaryBalance + maxStake) // there is not possible to settle more than maxStake in one tx
    })

    it("should settle rest of promise amount after channel rebalance", async () => {
        const initialBeneficiaryBalance = await token.balanceOf(beneficiaryC)

        // Settle previous promise to get rest of promised coins
        await expect(
            hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(identityC.address, generateChannelId(identityC.address, hermes.target), beneficiaryC, 1000n, Zero, promise.lock)

        const beneficiaryBalance = await token.balanceOf(beneficiaryC)
        expect(beneficiaryBalance).to.be.equal(initialBeneficiaryBalance + 1000n)  // 1000 should be left after previous promise
    })

    it("should be reject underflowing amount", async () => {
        const channelId = generateChannelId(identityB.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 0n
        const balanceBefore = await token.balanceOf(beneficiaryB)
        channelState.settled = 0n
        promise = generatePromise(amountToPay, 0n, channelState, operator)
        await expect(
            hermes.settlePromise(identityB.address, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.be.revertedWithPanic(0x11) // arithmetic underflow
    })

    /**
     * Testing promise settlement via uniswap
     */

    it("should settle into ETH", async () => {
        const channelId = generateChannelId(identityC.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const amountToPay = 100n
        const expectedETHAmount = 49n // 100 MYST --> 49 ETH given 10000000/5000000 liquidity pool.
        const balanceBefore = await ethers.provider.getBalance(beneficiaryC)

        promise = generatePromise(amountToPay, 0n, channelState, operator, identityC.address)
        await expect(
            hermes.settleWithDEX(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(identityC.address, channelId, beneficiaryC, amountToPay, Zero, promise.lock)

        const balanceAfter = await ethers.provider.getBalance(beneficiaryC)
        expect(balanceAfter).to.be.equal(balanceBefore + expectedETHAmount)
    })

    /**
     * Testing channel stake management functionality
     */

    it("party should be able to increase stake", async () => {
        const channelId = generateChannelId(identityB.address, hermes.target)
        const channelInitialState = await hermes.channels(channelId)
        const hermesInitialBalance = await token.balanceOf(hermes)
        const hermesInitialAvailableBalace = await hermes.availableBalance()
        const amountToLend = 1500n

        // Increase stake
        await token.approve(hermes, amountToLend)
        await hermes.increaseStake(channelId, amountToLend)

        const channelState = await hermes.channels(channelId)
        expect(channelState.stake).to.be.equal(channelInitialState.stake + amountToLend)

        // Tokens should be properly transfered into hermes smart contract address
        const hermesBalance = await token.balanceOf(hermes)
        expect(hermesBalance).to.be.equal(hermesInitialBalance + amountToLend)

        // hermes abailable balance should be calculated properly
        const hermesAvailableBalance = await hermes.availableBalance()
        expect(hermesAvailableBalance).to.be.equal(hermesInitialAvailableBalace)
    })

    it("party should be able to change beneficiary", async () => {
        const newBeneficiary = otherAccounts[0]
        const nonce = await registry.lastNonce() + One
        const signature = signChannelBeneficiaryChange(ChainID, registry.target, newBeneficiary, nonce, identityB)

        await registry.setBeneficiary(identityB.address, newBeneficiary, signature)

        expect(await registry.getBeneficiary(identityB.address)).to.be.equal(newBeneficiary)
    })

    it("should be possible to get stake back", async () => {
        const channelId = generateChannelId(identityB.address, hermes.target)
        const initialChannelState = await hermes.channels(channelId)
        const hermesInitialAvailableBalace = await hermes.availableBalance()

        const nonce = initialChannelState.lastUsedNonce + One
        const amount = initialChannelState.stake
        const signature = signChannelLoanReturnRequest(channelId, amount, Zero, nonce, identityB)

        await hermes.decreaseStake(identityB.address, amount, Zero, signature)
        const beneficiaryBalance = await token.balanceOf(otherAccounts[0])
        expect(beneficiaryBalance).to.be.equal(initialChannelState.stake)

        const channel = await hermes.channels(channelId)
        expect(channel.stake).to.be.equal(0n)

        // Available balance should be not changed because of getting channel's balance back available
        const availableBalance = await hermes.availableBalance()
        expect(availableBalance).to.be.equal(hermesInitialAvailableBalace)
    })

    it("should reject using same stake return request twice", async () => {
        const channelId = generateChannelId(identityB.address, hermes.target)
        const amount = 50n

        // Stake enough for two returns
        await token.approve(hermes, amount * 2n)
        await hermes.increaseStake(channelId, amount * 2n)

        const nonce = (await hermes.channels(channelId)).lastUsedNonce + One
        const signature = signChannelLoanReturnRequest(channelId, amount, Zero, nonce, identityB)
        await hermes.decreaseStake(identityB.address, amount, Zero, signature)

        await expect(
            hermes.decreaseStake(identityB.address, amount, Zero, signature)
        ).to.be.revertedWith('Hermes: have to be signed by channel party')
        expect((await hermes.channels(channelId)).stake).to.be.equal(amount)
    })

    it("should handle huge channel stakes", async () => {
        const channelId = generateChannelId(identityD.address, hermes.target)
        const amountToLend = maxStake

        // TopUp channel -> send or mint tokens into channel address
        const channelAddress = await registry.getChannelAddress(identityD.address, hermes.target)
        await topUpTokens(token, channelAddress, amountToLend)

        // Register identity and open channel with hermes
        let signature = signIdentityRegistration(registry.target, hermes.target, amountToLend, Zero, beneficiaryD, identityD)
        await registry.registerIdentity(hermes.target, amountToLend, Zero, beneficiaryD, signature)
        expect(await registry.isRegistered(identityD.address)).to.be.true
        expect(await hermes.isChannelOpened(channelId)).to.be.true

        // Settle all you can. Hermes has less available funds than promised amount.
        const availableBalance = await hermes.availableBalance()
        expect(availableBalance).to.be.below(amountToLend)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const promise = generatePromise(amountToLend, Zero, channelState, operator, identityD.address)
        await expect(
            hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(identityD.address, channelId, beneficiaryD, availableBalance, Zero, promise.lock)

        // Ensure that amountToLend is bigger than stake + locked in channels funds
        let minimalExpectedBalance = await hermes.minimalExpectedBalance()
        expect(minimalExpectedBalance).to.be.above(amountToLend)

        // Try getting stake back
        const nonce = channelState.lastUsedNonce + One

        signature = signChannelLoanReturnRequest(channelId, amountToLend, Zero, nonce, identityD)
        await hermes.decreaseStake(identityD.address, amountToLend, Zero, signature)

        const channel = await hermes.channels(channelId)
        expect(channel.stake).to.be.equal(Zero)

        // Hermes should become not active
        expect(await hermes.isHermesActive()).to.be.false
    })

    it("should resolve emergency", async () => {
        await topUpTokens(token, hermes, OneToken)

        // Punishment is calculated per time unit, so some time have to pass
        await time.increase(2)

        await hermes.resolveEmergency()
        expect(await hermes.isHermesActive()).to.be.true
    })

    /**
     * Testing hermes's funds withdrawal functionality
     */

    it("should be possible to set owner and operator as separate actors", async () => {
        await hermes.connect(operatorSigner).transferOwnership(hermesOwner)

        expect(await hermes.owner()).to.be.equal(hermesOwner.address)
        expect(await hermes.getOperator()).to.be.equal(operator.address)
        expect(operator.address).to.be.not.equal(hermesOwner.address)
    })

    it("operator should not be able to set himself as owner", async () => {
        await expect(
            hermes.connect(operatorSigner).transferOwnership(hermesOwner)
        ).to.be.revertedWith('Ownable: caller is not the owner')
    })

    it("hermes operator should not be able to request funds withdrawal", async () => {
        const amount = 500n
        const beneficiary = otherAccounts[1]
        await expect(
            hermes.connect(operatorSigner).withdraw(beneficiary, amount)
        ).to.be.revertedWith('Ownable: caller is not the owner')
    })

    it("hermes owner should be able to request funds withdrawal", async () => {
        const initialBalance = await token.balanceOf(hermes)

        const amount = 500n
        const beneficiary = otherAccounts[1]
        await hermes.connect(hermesOwner).withdraw(beneficiary, amount)

        const hermesBalance = await token.balanceOf(hermes)
        expect(hermesBalance).to.be.equal(initialBalance - amount)

        const beneficiaryBalance = await token.balanceOf(beneficiary)
        expect(beneficiaryBalance).to.be.equal(amount)
    })

    it("should be not possible to withdraw not own funds", async () => {
        // Settle some funds, to make stake > balance
        const channelId = generateChannelId(identityC.address, hermes.target)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const promise = generatePromise(700n, Zero, channelState, operator)
        await expect(
            hermes.settlePromise(identityC.address, promise.amount, promise.fee, promise.lock, promise.signature)
        ).to.emit(hermes, 'PromiseSettled').withArgs(identityC.address, channelId, beneficiaryC, 700n, Zero, promise.lock)

        // Withdraw request should be rejected and no funds moved
        const initialBalance = await token.balanceOf(hermes)
        const amount = await hermes.availableBalance() + One
        const beneficiary = otherAccounts[2]
        await expect(
            hermes.connect(hermesOwner).withdraw(beneficiary, amount)
        ).to.be.revertedWith('Hermes: should be enough funds available to withdraw')

        expect(await token.balanceOf(hermes)).to.be.equal(initialBalance)
    })

    it("hermes owner should be able to set new minStake", async () => {
        const stakeBefore = (await hermes.getStakeThresholds())[0]
        const newMinStake = 321
        await hermes.connect(hermesOwner).setMinStake(newMinStake)

        const stakeAfter = (await hermes.getStakeThresholds())[0]
        expect(stakeBefore).to.be.equal(0n)
        expect(stakeAfter).to.be.equal(321n)
    })

    it("not hermes owner should be not able to set new minStake", async () => {
        const newMinStake = 1
        await expect(hermes.setMinStake(newMinStake)).to.be.revertedWith('Ownable: caller is not the owner')
    })

    it("hermes owner should be able to set new maxStake", async () => {
        const stakeBefore = (await hermes.getStakeThresholds())[1]
        const newMaxStake = 333
        await hermes.connect(hermesOwner).setMaxStake(newMaxStake)

        const stakeAfter = (await hermes.getStakeThresholds())[1]
        expect(stakeBefore).to.be.equal(100000n)
        expect(stakeAfter).to.be.equal(333n)
    })

    it("not hermes owner should be not able to set new maxStake", async () => {
        const newMaxStake = 1000
        await expect(hermes.setMaxStake(newMaxStake)).to.be.revertedWith('Ownable: caller is not the owner')
    })

    it("not hermes owner should be not able to increase hermes stake", async () => {
        await expect(hermes.increaseHermesStake(100)).to.be.revertedWith('Ownable: caller is not the owner')
    })

    it("only hermes owner should be able to pause and activate channel opening", async () => {
        await expect(hermes.pauseChannelOpening()).to.be.revertedWith('Ownable: caller is not the owner')
        await hermes.connect(hermesOwner).pauseChannelOpening()
        expect(await hermes.getStatus()).to.be.equal(1n)  // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed

        await expect(hermes.activateChannelOpening()).to.be.revertedWith('Ownable: caller is not the owner')
        await hermes.connect(hermesOwner).activateChannelOpening()
        expect(await hermes.getStatus()).to.be.equal(0n)
    })

    it("should still be possible to settle more than maxStake if channel has a stake already", async () => {
        const channelId = generateChannelId(identityC.address, hermes.target)
        const channel = await hermes.channels(channelId)
        const channelState = Object.assign({}, { channelId }, (await hermes.channels(channelId)).toObject())
        const balanceBefore = await token.balanceOf(beneficiaryC)

        // Ensure that channel stake is higher than maxStake
        const channelStake = channel.stake
        const maxStake = (await hermes.getStakeThresholds())[1]
        expect(channelStake).to.be.above(maxStake)

        // Issue promise for max amount to settle in one tx
        promise = generatePromise(channelStake, 0n, channelState, operator)
        await hermes.settlePromise(identityC.address, promise.amount, promise.fee, promise.lock, promise.signature)

        // It should settle more than max stake
        const balanceAfter = await token.balanceOf(beneficiaryC)
        expect(balanceAfter).to.be.equal(balanceBefore + channelStake)
    })
})
