import { expect } from 'chai'
import { network } from 'hardhat'
import { topUpTokens, topUpEthers, setupDEX } from './utils/index.js'
import * as wallet from './utils/wallet.js'

const { ethers, networkHelpers: { time } } = await network.create()
const [txMaker, ...accounts] = await ethers.getSigners()
const beneficiaries = accounts.map(account => account.address)

const OneToken = 100000000n
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const hermesURL = Buffer.from('http://test.hermes')

const operatorPrivKey = Buffer.from('d6dd47ec61ae1e85224cec41885eec757aa77d518f8c26933e5d9f0cda92f3c3', 'hex')
const hermesOperator = wallet.generateAccount(operatorPrivKey)
const operatorSigner = wallet.getSigner(hermesOperator, ethers.provider)

describe('Hermes closing', () => {
    let token, hermes, registry, stake, closingTime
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
        await token.approve(registry, OneToken)

        // Give some ethers for gas for operator
        await topUpEthers(txMaker, hermesOperator.address, ethers.parseEther('1'))
    })

    it('should register hermes', async () => {
        await registry.registerHermes(hermesOperator.address, stake, Zero, 25, OneToken, hermesURL)
        const hermesId = await registry.getHermesAddress(hermesOperator.address)
        hermes = await ethers.getContractAt('TestHermesImplementation', hermesId)
        expect(await registry.isHermes(hermes)).to.be.true
    })

    it('should not allow to close hermes for not owner', async () => {
        await expect(hermes.closeHermes()).to.be.revertedWith('Ownable: caller is not the owner')
    })

    it('should be able to close hermes', async () => {
        const initialBalance = await token.balanceOf(hermes)
        expect(await hermes.getStatus()).to.be.equal(0n)  // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed
        await hermes.connect(operatorSigner).closeHermes()
        closingTime = await time.latest()
        expect(await hermes.getStatus()).to.be.equal(3n)  // 0 - Active, 1 - Paused, 2 - Punishment, 3 - Closed
        const currentBalance = await token.balanceOf(hermes)
        expect(initialBalance).to.be.equal(currentBalance)
    })

    it('should fail getting stake back until timelock passes', async () => {
        // Last second of timelock (it is 2 seconds in TestHermesImplementation)
        await time.setNextBlockTimestamp(closingTime + 2)
        await expect(
            hermes.connect(operatorSigner).getStakeBack(beneficiaries[0])
        ).to.be.revertedWith('Hermes: timelock period should be already passed')
    })

    it('should not allow to get stake back for not owner even after timelock passes', async () => {
        await time.setNextBlockTimestamp(closingTime + 3)
        await expect(hermes.getStakeBack(beneficiaries[0])).to.be.revertedWith('Ownable: caller is not the owner')
    })

    it('should allow to get stake back after timelock passes', async () => {
        const initialHermesBalance = await token.balanceOf(hermes)

        // First second after timelock
        await time.setNextBlockTimestamp(closingTime + 3)
        await hermes.connect(operatorSigner).getStakeBack(beneficiaries[0])

        const currentHermesBalance = await token.balanceOf(hermes)
        const beneficiaryBalance = await token.balanceOf(beneficiaries[0])
        expect(beneficiaryBalance).to.be.equal(initialHermesBalance)
        expect(currentHermesBalance).to.be.equal(Zero)
    })

})
