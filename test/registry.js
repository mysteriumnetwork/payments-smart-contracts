import { expect } from 'chai'
import { network } from 'hardhat'
import { genCreate2Address, topUpTokens, setupDEX } from './utils/index.js'
import { signIdentityRegistration, signUrlUpdate } from './utils/client.js'
import { generateAccount } from './utils/wallet.js'
import { deployRegistry } from '../scripts/deployRegistry.js'

const { ethers } = await network.create()
const [txMaker, minter, fundsDestination, ...otherAccounts] = await ethers.getSigners()

const OneEther = ethers.parseEther('1')
const OneToken = 100000000n
const Zero = 0n
const ZeroAddress = ethers.ZeroAddress
function generateIdentities(amount) {
    return (amount <= 0) ? [generateAccount()] : [generateAccount(), ...generateIdentities(amount - 1)]
}

const identities = generateIdentities(5)   // Generates array of identities
const operator = generateAccount()
const hermesOperator = operator.address
const hermesOperator2 = generateAccount().address

describe('Deterministic registry', () => {
    let token, channelImplementation, hermesImplementation, dex, registry
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, txMaker)
        channelImplementation = await ethers.deployContract('ChannelImplementation')

        const [registryAddress, hermesImplementationAddress] = await deployRegistry(txMaker, { registryGasLimit: 3300000, hermesGasLimit: 3700000 })
        registry = await ethers.getContractAt('Registry', registryAddress)
        hermesImplementation = await ethers.getContractAt('HermesImplementation', hermesImplementationAddress)

        // Topup some tokens into txMaker address so it could register hermes
        await topUpTokens(token, txMaker, 10000)
        await token.approve(registry, 10000)
    })

    it('should allow to initialize not initialized registry', async () => {
        expect(await registry.isInitialized()).to.be.false
        expect(await registry.token()).to.be.equal(ZeroAddress)
        await registry.initialize(token, dex, 0, channelImplementation, hermesImplementation, ZeroAddress)

        expect(await registry.token()).to.be.equal(token.target)
        expect(await registry.dex()).to.be.equal(dex.target)
        expect(await registry.getChannelImplementation()).to.be.equal(channelImplementation.target)
        expect(await registry.getHermesImplementation()).to.be.equal(hermesImplementation.target)
        expect(await registry.token()).to.be.equal(token.target)
        expect(await registry.owner()).to.be.equal(txMaker.address)

        expect(await registry.isInitialized()).to.be.true
    })

    it('should reject attempt to initialize already initialized registry', async () => {
        expect(await registry.isInitialized()).to.be.true
        await expect(
            registry.initialize(token, dex, 10, channelImplementation, hermesImplementation, ZeroAddress)
        ).to.be.revertedWith('Registry: is already initialized')
    })

    it('should have hermes implementation deployed into deterministic address', async () => {
        // Address depends on `hermesGasLimit` above and on exact bytecode, so it have to be updated after any change
        // in HermesImplementation, contracts it imports (even in comments) or compiler settings.
        const expectedAddress = '0xba6a49e5E7affE85A35b5BE158589f96284222c1'
        expect(await registry.getHermesImplementation()).to.be.equal(expectedAddress)
    })
})

describe('Registry', () => {
    let token, channelImplementation, hermesImplementation, hermesId, hermes3Id, dex, registry
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, txMaker)
        hermesImplementation = await ethers.deployContract('HermesImplementation')
        channelImplementation = await ethers.deployContract('ChannelImplementation')

        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, 0, channelImplementation, hermesImplementation, ZeroAddress)

        // Topup some tokens into txMaker address so it could register hermes
        await topUpTokens(token, txMaker, 10000)
        await token.approve(registry, 10000)
    })

    it('should register hermes', async () => {
        const hermesURL = Buffer.from('http://test.hermes')
        await registry.registerHermes(hermesOperator, 10, 0, 25, OneToken, hermesURL)
        hermesId = await registry.getHermesAddress(hermesOperator)
        expect(await registry.isHermes(hermesId)).to.be.true
    })

    it('hermes should have proper URL', async () => {
        const expectedURL = 'http://test.hermes'
        expect(ethers.toUtf8String(await registry.getHermesURL(hermesId))).to.be.equal(expectedURL)
    })

    it('should be possible to change hermes URL', async () => {
        const newURL = 'https://test.hermes/api/v2'
        const nonce = 0n
        const signature = signUrlUpdate(registry.target, hermesId, newURL, nonce, operator)
        await registry.updateHermesURL(hermesId, Buffer.from(newURL), signature)

        expect(ethers.toUtf8String(await registry.getHermesURL(hermesId))).to.be.equal(newURL)
    })

    it('should register identity having 0 balance', async () => {
        const identity = identities[0]
        const identityHash = identity.address
        const signature = signIdentityRegistration(registry.target, hermesId, Zero, Zero, fundsDestination.address, identity)

        expect(await registry.isRegistered(identityHash)).to.be.false
        await registry.registerIdentity(hermesId, Zero, Zero, fundsDestination, signature)
        expect(await registry.isRegistered(identityHash)).to.be.true
    })

    it('should reject second attempt to create same channel', async () => {
        const identity = identities[0]
        const signature = signIdentityRegistration(registry.target, hermesId, Zero, Zero, fundsDestination.address, identity)
        await expect(
            registry.registerIdentity(hermesId, Zero, Zero, fundsDestination, signature)
        ).to.be.revertedWithoutReason(ethers)
    })

    it('should reject registration with different beneficiary for already registered identity', async () => {
        const identity = identities[0]
        const beneficiary = otherAccounts[0].address

        expect(await registry.isRegistered(identity.address)).to.be.true

        const signature = signIdentityRegistration(registry.target, hermesId, Zero, Zero, beneficiary, identity)
        await expect(
            registry.registerIdentity(hermesId, Zero, Zero, beneficiary, signature)
        ).to.be.revertedWithoutReason(ethers)
    })

    it('identity contract should be deployed into predefined address and be EIP1167 proxy', async () => {
        const identityHash = identities[0].address
        const channelAddress = await genCreate2Address(identityHash, hermesId, registry, channelImplementation)
        const byteCode = await ethers.provider.getCode(channelAddress)

        // We're expecting EIP1167 minimal proxy pointing into identity implementation address
        const expectedByteCode = [
            '0x363d3d373d3d3d363d73',
            channelImplementation.target.slice(2),
            '5af43d82803e903d91602b57fd5bf3'
        ].join('').toLocaleLowerCase()

        expect(byteCode).to.be.equal(expectedByteCode)
    })

    it("should fail registering identity with unregistered hermes", async () => {
        const unregisteredHermes = (await ethers.deployContract('HermesImplementation')).target
        const identity = identities[4]

        expect(await registry.isRegistered(identity.address)).to.be.false
        const signature = signIdentityRegistration(registry.target, unregisteredHermes, Zero, Zero, fundsDestination.address, identity)
        await expect(
            registry.registerIdentity(unregisteredHermes, Zero, Zero, fundsDestination, signature)
        ).to.be.revertedWith('Registry: hermes have to be registered')
        expect(await registry.isRegistered(identity.address)).to.be.false
    })

    // ==================== Paid registration ======================

    it('should fail registering identity having 0 balance', async () => {
        const txFee = 1
        const secondIdentity = identities[1]
        const secondIdentityHash = secondIdentity.address
        const channelAddress = await genCreate2Address(secondIdentityHash, hermesId, registry, channelImplementation)
        expect(await token.balanceOf(channelAddress)).to.be.equal(0n)

        const signature = signIdentityRegistration(registry.target, hermesId, Zero, txFee, fundsDestination.address, secondIdentity)
        await expect(
            registry.registerIdentity(hermesId, Zero, txFee, fundsDestination, signature)
        ).to.be.revertedWith('Registry: not enough funds in channel to cover fees')
        expect(await registry.isRegistered(secondIdentityHash)).to.be.false
    })

    it('should register identity which has coins', async () => {
        const txFee = 100
        const secondIdentity = identities[1]
        const secondIdentityHash = secondIdentity.address
        const channelAddress = await genCreate2Address(secondIdentityHash, hermesId, registry, channelImplementation)
        expect(await token.balanceOf(channelAddress)).to.be.equal(0n)

        // TopUp channel -> send or mint tokens into channel address
        const topUpAmount = 1000000n
        await token.mint(channelAddress, topUpAmount)
        expect(await token.balanceOf(channelAddress)).to.be.equal(topUpAmount)

        // Register identity
        const signature = signIdentityRegistration(registry.target, hermesId, Zero, txFee, fundsDestination.address, secondIdentity)
        await registry.registerIdentity(hermesId, Zero, txFee, fundsDestination, signature)
        expect(await registry.isRegistered(secondIdentityHash)).to.be.true
    })

    it("should send transaction fee for txMaker", async () => {
        const thirdIdentity = identities[2]
        const thirdIdentityHash = thirdIdentity.address
        const channelAddress = await genCreate2Address(thirdIdentityHash, hermesId, registry, channelImplementation)
        const transactionFee = 5n
        const balanceBefore = await token.balanceOf(txMaker)

        // TopUp channel -> send or mint tokens into channel address
        const topUpAmount = 1000000n
        await token.mint(channelAddress, topUpAmount)
        expect(await token.balanceOf(channelAddress)).to.be.equal(topUpAmount)

        // Register identity
        const signature = signIdentityRegistration(registry.target, hermesId, Zero, transactionFee, fundsDestination.address, thirdIdentity)
        await registry.registerIdentity(hermesId, Zero, transactionFee, fundsDestination, signature)
        expect(await registry.isRegistered(thirdIdentityHash)).to.be.true

        // txMaker should own some tokens
        expect(await token.balanceOf(txMaker)).to.be.equal(balanceBefore + transactionFee)
    })

    // ==================== Implementation versioning ======================

    it("should be possible to set second implementation version", async () => {
        const channelImplementation2 = await ethers.deployContract('ChannelImplementation')
        const hermesImplementation2 = await ethers.deployContract('HermesImplementation')

        await registry.setImplementations(channelImplementation2, hermesImplementation2)

        expect(await registry.getLastImplVer()).to.be.equal(1n)
        expect(await registry.getChannelImplementation()).to.be.equal(channelImplementation2.target)
        expect(await registry.getHermesImplementation()).to.be.equal(hermesImplementation2.target)
    })

    it("should be able to register hermes for previously unknown operator", async () => {
        const hermesURL = Buffer.from('http://test.hermes')
        await registry.registerHermes(hermesOperator2, 10, 0, 25, OneToken, hermesURL)
        const hermes2Id = await registry.getHermesAddress(hermesOperator2)
        expect(await registry.isHermes(hermes2Id)).to.be.true
    })

    it("same operator should be able to register second hermes with new implementations", async () => {
        const hermesURL = Buffer.from('http://test.hermes')
        await registry.registerHermes(hermesOperator, 10, 0, 25, OneToken, hermesURL)
        hermes3Id = await registry.getHermesAddress(hermesOperator)
        expect(await registry.isHermes(hermes3Id)).to.be.true
    })

    it("should fail to register one more hermes with same implementation", async () => {
        const hermesURL = Buffer.from('http://test2.hermes')
        await expect(
            registry.registerHermes(hermesOperator, 10, 0, 25, OneToken, hermesURL)
        ).to.be.revertedWith('Registry: hermes already registered')
    })

    it('should register identity with v2 channel', async () => {
        const identity = identities[3]
        const identityHash = identity.address
        const signature = signIdentityRegistration(registry.target, hermes3Id, Zero, Zero, fundsDestination.address, identity)

        expect(await registry.isRegistered(identityHash)).to.be.false
        await registry.registerIdentity(hermes3Id, Zero, Zero, fundsDestination, signature)
        expect(await registry.isRegistered(identityHash)).to.be.true
    })

    it('registered identity can have v2 channel as well', async () => {
        const identity = identities[0]
        const identityHash = identity.address
        expect(await registry.isRegistered(identityHash)).to.be.true

        const signature = signIdentityRegistration(registry.target, hermes3Id, Zero, Zero, fundsDestination.address, identity)
        await registry.registerIdentity(hermes3Id, Zero, Zero, fundsDestination, signature)

        // Recheck that both identities channels are still there
        const chOld = await ethers.getContractAt('ChannelImplementation', await registry.getChannelAddress(identityHash, hermesId))
        expect(await chOld.isInitialized()).to.be.true

        const chNew = await ethers.getContractAt('ChannelImplementation', await registry.getChannelAddress(identityHash, hermes3Id))
        expect(await chNew.isInitialized()).to.be.true

        expect(chOld.target).to.be.not.equal(chNew.target)
    })

    it("should fail setting wrong implementation address", async () => {
        const fakeChannelImplementation = generateAccount().address
        const fakeHermesImplementation = generateAccount().address
        await expect(
            registry.setImplementations(fakeChannelImplementation, fakeHermesImplementation)
        ).to.be.revertedWith('Registry: implementations have to be smart contracts')
    })

    it("only owner should be able to set new implementation", async () => {
        const channelImplementation3 = await ethers.deployContract('ChannelImplementation')
        const hermesImplementation3 = await ethers.deployContract('HermesImplementation')

        // Anyone else except owner should be rejected
        await expect(
            registry.connect(otherAccounts[0]).setImplementations(channelImplementation3, hermesImplementation3)
        ).to.be.revertedWith('Ownable: caller is not the owner')

        expect(await registry.owner()).to.be.equal(txMaker.address)
        await registry.connect(txMaker).setImplementations(channelImplementation3, hermesImplementation3)
        expect(await registry.getLastImplVer()).to.be.equal(2n)
    })

    // ==================== Other functionality ======================

    it("`isHermes` should return proper answer if given address is registered hermes", async () => {
        const hermes = {
            operator: generateAccount(),
            identity: '0x0', // will be set later
            url: Buffer.from('http://test.hermes'),
        }

        await registry.registerHermes(hermes.operator.address, 10, 0, 25, OneToken, hermes.url)
        hermes.identity = await registry.getHermesAddress(hermes.operator.address)
        expect(await registry.isHermes(hermes.identity)).to.be.true

        const unregisteredHermes = await ethers.deployContract('HermesImplementation')
        expect(await registry.isHermes(unregisteredHermes)).to.be.false
    })

    it('should revert when ethers are sent to registry', async () => {
        await expect(minter.sendTransaction({
            to: registry,
            value: OneEther,
            gasLimit: 200000
        })).to.be.revertedWith('Registry: Rejecting tx with ethers sent')
    })

    it('registry should have proper channel address calculations', async () => {
        const identityHash = identities[0].address
        expect(
            await genCreate2Address(identityHash, hermesId, registry, channelImplementation)
        ).to.be.equal(
            await registry.getChannelAddress(identityHash, hermesId)
        )
    })
})
