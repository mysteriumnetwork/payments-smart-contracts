import { expect } from 'chai'
import { network } from 'hardhat'
import {
    genCreate2Address,
    signMessage,
    setupDEX,
    verifySignature,
    topUpEthers,
    topUpTokens,
    toBytes32Buffer
} from './utils/index.js'
import * as wallet from './utils/wallet.js'
import { signIdentityRegistration } from './utils/client.js'

const { ethers } = await network.create()
const [txMaker, owner, fundsDestination, ...otherAccounts] = await ethers.getSigners()

const OneEther = ethers.parseEther('1')
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
const hermesURL = Buffer.from('http://test.hermes')

function createCheque(signer, channelId, destination, nonce) {
    const PREFIX = Buffer.from("Set funds destination:")
    const message = Buffer.concat([
        PREFIX,
        Buffer.from(channelId.slice(2), 'hex'),
        Buffer.from(destination.slice(2), 'hex'),
        toBytes32Buffer(nonce)
    ])
    const signature = signMessage(message, signer.privKey)

    // verify the signature
    expect(verifySignature(message, signature, signer.pubKey)).to.be.true

    return signature
}

describe('Full path (in channel using cheque) test for funds recovery', () => {
    const identity = wallet.generateAccount()     // Generate identity
    const identityHash = identity.address         // identity hash = keccak(publicKey)[:20]
    const hermes = wallet.generateAccount()   // Generate hub operator keys
    const hermesOperator = hermes.address
    let token, nativeToken, registry, channel, hermesId, expectedAddress, topupAmount, tokensToMint
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        nativeToken = await ethers.deployContract('TestMystToken')
        const dex = await setupDEX(nativeToken, txMaker)
        const channelImplementation = await ethers.deployContract('ChannelImplementation')
        const hermesImplementation = await ethers.deployContract('HermesImplementation')
        registry = await ethers.deployContract('Registry')
        await registry.initialize(nativeToken, dex, 0, channelImplementation, hermesImplementation, ZeroAddress)

        hermesId = await registry.getHermesAddress(hermesOperator)
        expectedAddress = await genCreate2Address(identityHash, hermesId, registry, channelImplementation)

        // Topup some tokens and ethers into expected address
        topupAmount = tokensToMint = ethers.parseEther('0.7')
        await topUpEthers(otherAccounts[3], expectedAddress, topupAmount)
        await topUpTokens(token, expectedAddress, tokensToMint)

        // Topup some tokens into txMaker address so it could register hermes
        await topUpTokens(nativeToken, txMaker, 10)
        await nativeToken.approve(registry, 10)
    })

    it('should register hermes', async () => {
        await registry.registerHermes(hermesOperator, 10, 0, 25, OneEther, hermesURL)
        expect(await registry.isHermes(hermesId)).to.be.true
    })

    it('should register identity', async () => {
        const signature = signIdentityRegistration(registry.target, hermesId, Zero, Zero, fundsDestination.address, identity)
        await registry.registerIdentity(hermesId, Zero, Zero, fundsDestination, signature)
        hermesId = await registry.getHermesAddress(hermesOperator)
        expect(await registry.isRegistered(identityHash)).to.be.true
        expect(await registry.getChannelAddress(identityHash, hermesId)).to.be.equal(expectedAddress)
    })

    it('should fail recovering funds when destination is not set', async () => {
        channel = await ethers.getContractAt('ChannelImplementation', expectedAddress)
        await expect(channel.claimNativeCoin()).to.be.revertedWithoutReason(ethers)
        expect(await channel.getFundsDestination()).to.be.equal(ZeroAddress)
    })

    it('should fail setting funds destination using standard function', async () => {
        await expect(channel.setFundsDestination(fundsDestination)).to.be.revertedWith('Ownable: caller is not the owner')
        expect(await channel.getFundsDestination()).to.be.equal(ZeroAddress)
    })

    it('should set funds destination using checque', async () => {
        const nonce = 0
        const signature = createCheque(identity, channel.target, fundsDestination.address, nonce)
        await channel.setFundsDestinationByCheque(fundsDestination, signature)
        expect(await channel.getFundsDestination()).to.be.equal(fundsDestination.address)
    })

    it('should fail setting funds destination using wrong identity', async () => {
        const secondIdentity = wallet.generateAccount()
        const nonce = 1
        const signature = createCheque(secondIdentity, channel.target, otherAccounts[1].address, nonce)
        await expect(
            channel.setFundsDestinationByCheque(otherAccounts[1], signature)
        ).to.be.revertedWith('Channel: have to be signed by proper identity')
        expect(await channel.getFundsDestination()).to.be.equal(fundsDestination.address)
    })

    it('should recover ethers', async () => {
        const initialBalance = await ethers.provider.getBalance(fundsDestination)

        await channel.connect(otherAccounts[1]).claimNativeCoin()

        const expectedBalance = initialBalance + topupAmount
        expect(await ethers.provider.getBalance(fundsDestination)).to.be.equal(expectedBalance)
    })

    it('should recover tokens', async () => {
        const initialBalance = await token.balanceOf(fundsDestination)

        await channel.claimTokens(token)

        const expectedBalance = initialBalance + tokensToMint
        expect(await token.balanceOf(fundsDestination)).to.be.equal(expectedBalance)
    })
})
