import { expect } from 'chai'
import { network } from 'hardhat'
import {
    deriveContractAddress,
    topUpEthers,
    topUpTokens,
    setupDEX
} from './utils/index.js'

const { ethers } = await network.create()
const accounts = await ethers.getSigners()

const OneToken = 100000000n
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress

async function getExpectedSmartContractAddress(deployer) {
    const nonce = await ethers.provider.getTransactionCount(deployer)
    return deriveContractAddress(deployer.address, nonce)
}

describe('General tests for funds recovery', () => {
    const [txMaker, owner, fundsDestination, ...otherAccounts] = accounts
    let token, nativeToken, contract, expectedAddress, topupAmount
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        nativeToken = await ethers.deployContract('TestMystToken') // This special token which usually shoudn't be recoverable

        // Toup some tokens and ethers into expected address
        expectedAddress = await getExpectedSmartContractAddress(owner)
        topupAmount = ethers.parseEther('0.7')
        await topUpEthers(otherAccounts[3], expectedAddress, topupAmount)
        await topUpTokens(token, expectedAddress, topupAmount)
    })

    it('should deploy funds recovery contract into expected address', async () => {
        contract = await ethers.deployContract('TestFundsRecovery', [nativeToken], owner)
        expect(contract.target).to.be.equal(expectedAddress)
    })

    it('only owner should successfully set funds destination', async () => {
        // Not contract owner can't set funds destination
        await expect(
            contract.connect(txMaker).setFundsDestination(fundsDestination)
        ).to.be.revertedWith('Ownable: caller is not the owner')
        expect(await contract.getFundsDestination()).to.be.equal(ZeroAddress)

        // Tx make from owner account should suceed
        await contract.connect(owner).setFundsDestination(fundsDestination)
        expect(await contract.getFundsDestination()).to.be.equal(fundsDestination.address)
    })

    it('anyone should successfully claim ethers', async () => {
        const initialBalance = await ethers.provider.getBalance(fundsDestination)

        await contract.connect(txMaker).claimNativeCoin()

        const expectedBalance = initialBalance + topupAmount
        expect(await ethers.provider.getBalance(fundsDestination)).to.be.equal(expectedBalance)
    })

    it('anyone should successfully claim tokens', async () => {
        const initialBalance = await token.balanceOf(fundsDestination)

        await contract.connect(txMaker).claimTokens(token)

        const expectedBalance = initialBalance + topupAmount
        expect(await token.balanceOf(fundsDestination)).to.be.equal(expectedBalance)
    })

    it('native tokens should be not possible to claim', async () => {
        await topUpTokens(nativeToken, contract, OneToken)
        await expect(contract.connect(txMaker).claimTokens(nativeToken)).to.be.revertedWith("native token funds can't be recovered")
    })
})

describe('Registry funds recovery', () => {
    const [_, txMaker, identity, account, fundsDestination, ...otherAccounts] = accounts
    let token, channelImplementation, hermesImplementation, dex, registry, topupAmount, tokensAmount
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, _)
        hermesImplementation = await ethers.deployContract('HermesImplementation')
        channelImplementation = await ethers.deployContract('TestChannelImplementation', [token, dex, identity, hermesImplementation, Zero])
    })

    it('should topup some ethers and tokens into future registry address', async () => {
        const registryAddress = await getExpectedSmartContractAddress(txMaker)

        // Topup some ethers into expected registry address
        topupAmount = ethers.parseEther('0.4')
        await topUpEthers(otherAccounts[3], registryAddress, topupAmount)

        tokensAmount = ethers.parseEther('8')
        await topUpTokens(token, registryAddress, tokensAmount)

        const balance = await token.balanceOf(registryAddress)
        expect(balance).to.be.equal(tokensAmount)

        // Deploy registry smart contract
        const nativeToken = await ethers.deployContract('TestMystToken') // Native token is used as main unit of value in channels. We're recovering any other tokens but not this.
        dex = await setupDEX(nativeToken, _)
        registry = await ethers.deployContract('Registry', txMaker)
        await registry.connect(txMaker).initialize(nativeToken, dex, 0, channelImplementation, hermesImplementation, ZeroAddress)
        expect(registry.target).to.be.equal(registryAddress)

        // Set funds destination
        await registry.connect(txMaker).setFundsDestination(fundsDestination)
    })

    it('should recover ethers sent to registry before its deployment', async () => {
        const initialBalance = await ethers.provider.getBalance(fundsDestination)
        await registry.connect(_).claimNativeCoin()
        const expectedBalance = initialBalance + topupAmount
        expect(await ethers.provider.getBalance(fundsDestination)).to.be.equal(expectedBalance)
    })

    it('should recover any tokens send to registry', async () => {
        const initialBalance = await token.balanceOf(fundsDestination)

        await registry.connect(_).claimTokens(token)

        const expectedBalance = initialBalance + tokensAmount
        expect(await token.balanceOf(fundsDestination)).to.be.equal(expectedBalance)
    })
})

describe('Channel implementation funds recovery', () => {
    const [_, txMaker, identity, identity2, fundsDestination, ...otherAccounts] = accounts
    let token, nativeToken, channelImplementation, topupAmount, tokensToMint
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        nativeToken = await ethers.deployContract('TestMystToken')
    })

    it('should topup some ethers and tokens into future identity implementation smart contract address', async () => {
        const implementationAddress = await getExpectedSmartContractAddress(txMaker)

        // Topup some ethers into expected proxyAddress
        topupAmount = ethers.parseEther('0.4')
        await topUpEthers(otherAccounts[3], implementationAddress, topupAmount)

        tokensToMint = ethers.parseEther('5')
        await topUpTokens(token, implementationAddress, tokensToMint)

        const balance = await token.balanceOf(implementationAddress)
        expect(balance).to.be.equal(tokensToMint)

        // Deploy IdentityImplementation smart contract
        const hermesImplementation = await ethers.deployContract('HermesImplementation')
        const dex = await setupDEX(nativeToken, _)
        channelImplementation = await ethers.deployContract('TestChannelImplementation', [nativeToken, dex, txMaker, hermesImplementation, Zero], txMaker)
        expect(channelImplementation.target).to.be.equal(implementationAddress)

        // Set funds destination
        await channelImplementation.connect(txMaker).setFundsDestination(fundsDestination)
    })

    it('should recover ethers sent to identity implementation before its deployment', async () => {
        const initialBalance = await ethers.provider.getBalance(fundsDestination)
        await channelImplementation.connect(_).claimNativeCoin()

        const expectedBalance = initialBalance + topupAmount
        expect(await ethers.provider.getBalance(fundsDestination)).to.be.equal(expectedBalance)
    })

    it('should recover any tokens send to identity implementation smart contract', async () => {
        const initialBalance = await token.balanceOf(fundsDestination)

        await channelImplementation.connect(_).claimTokens(token)

        const expectedBalance = initialBalance + tokensToMint
        expect(await token.balanceOf(fundsDestination)).to.be.equal(expectedBalance)
    })

    it('native tokens should be not possible to claim', async () => {
        await topUpTokens(nativeToken, channelImplementation, OneToken)
        await expect(channelImplementation.connect(_).claimTokens(nativeToken)).to.be.revertedWith("native token funds can't be recovered")
    })
})

describe('Hermes funds recovery', () => {
    const [_, txMaker, account, fundsDestination, ...otherAccounts] = accounts
    let token, nativeToken, hermesImplementation, topupAmount, tokensToMint, dex
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        nativeToken = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, _)
    })

    it('should topup some ethers and tokens into future hermes smart contract address', async () => {
        const implementationAddress = await getExpectedSmartContractAddress(txMaker)

        // Topup some ethers into expected proxyAddress
        topupAmount = ethers.parseEther('0.4')
        await topUpEthers(otherAccounts[3], implementationAddress, topupAmount)

        tokensToMint = ethers.parseEther('5')
        await topUpTokens(token, implementationAddress, tokensToMint)

        // Deploy Hermes smart contract
        hermesImplementation = await ethers.deployContract('TestHermesImplementation', txMaker)
        await hermesImplementation.connect(_).initialize(nativeToken, account, 0, 25, OneToken, dex)
        expect(hermesImplementation.target).to.be.equal(implementationAddress)

        // Set funds destination
        await hermesImplementation.connect(account).setFundsDestination(fundsDestination)
    })

    it('should recover ethers sent to hermes contract before its deployment', async () => {
        const initialBalance = await ethers.provider.getBalance(fundsDestination)

        await hermesImplementation.connect(_).claimNativeCoin()

        const expectedBalance = initialBalance + topupAmount
        expect(await ethers.provider.getBalance(fundsDestination)).to.be.equal(expectedBalance)
    })

    it('should recover any tokens send to hermes smart contract', async () => {
        const initialBalance = await token.balanceOf(fundsDestination)

        await hermesImplementation.connect(_).claimTokens(token)

        const expectedBalance = initialBalance + tokensToMint
        expect(await token.balanceOf(fundsDestination)).to.be.equal(expectedBalance)
    })

    it('native tokens should be not possible to claim', async () => {
        await topUpTokens(nativeToken, hermesImplementation, OneToken)
        await expect(hermesImplementation.connect(_).claimTokens(nativeToken)).to.be.revertedWith("native token funds can't be recovered")
    })
})
