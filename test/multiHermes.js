import { expect } from 'chai'
import { network } from 'hardhat'
import { topUpTokens, setupDEX } from './utils/index.js'
import { signIdentityRegistration } from './utils/client.js'
import * as wallet from './utils/wallet.js'

const { ethers } = await network.create()
const [txMaker, ...beneficiaries] = await ethers.getSigners()

const ZeroAddress = ethers.ZeroAddress
const Zero = 0n
const OneToken = 100000000n
const hermesURL = Buffer.from('http://test.hermes')

// Generate private keys for hermes operators
const operators = [
    wallet.generateAccount(),
    wallet.generateAccount(),
    wallet.generateAccount()
]

const identity = wallet.generateAccount()

describe('Multi hermeses', () => {
    let token, channelImplementation, hermeses, dex, registry
    before(async () => {
        token = await ethers.deployContract('TestMystToken')
        dex = await setupDEX(token, txMaker)
        const hermesImplementation = await ethers.deployContract('HermesImplementation')
        channelImplementation = await ethers.deployContract('ChannelImplementation')
        registry = await ethers.deployContract('Registry')
        await registry.initialize(token, dex, 0, channelImplementation, hermesImplementation, ZeroAddress)

        // Topup some tokens into txMaker address so it could register hermeses
        await topUpTokens(token, txMaker, 1000)
        await token.approve(registry, 1000)
    })

    it('should register hermeses', async () => {
        hermeses = []
        for (const operator of operators) {
            await registry.registerHermes(operator.address, 10, 0, 25, OneToken, hermesURL)
            const id = await registry.getHermesAddress(operator.address)
            hermeses.push({ id, operator })
            expect(await registry.isHermes(id)).to.be.true
        }
    })

    it('should register consumer identity', async () => {
        const hermesId = hermeses[0].id
        const signature = signIdentityRegistration(registry.target, hermesId, Zero, Zero, beneficiaries[0].address, identity)
        await registry.registerIdentity(hermesId, Zero, Zero, beneficiaries[0], signature)
        expect(await registry.isRegistered(identity.address)).to.be.true

        const channel = await ethers.getContractAt('ChannelImplementation', await registry.getChannelAddress(identity.address, hermesId))
        expect((await channel.hermes()).contractAddress).to.be.equal(hermesId)
    })


    it('should register consumer channel with second hermes', async () => {
        const hermesId = hermeses[1].id
        expect(await registry.isRegistered(identity.address)).to.be.true

        const signature = signIdentityRegistration(registry.target, hermesId, Zero, Zero, beneficiaries[0].address, identity)
        await registry.registerIdentity(hermesId, Zero, Zero, beneficiaries[0], signature)

        const channel = await ethers.getContractAt('ChannelImplementation', await registry.getChannelAddress(identity.address, hermesId))
        expect((await channel.hermes()).contractAddress).to.be.equal(hermesId)
    })

    it('should fail registering consumer channel with same hermes twice', async () => {
        const hermesId = hermeses[1].id
        expect(await registry.isRegistered(identity.address)).to.be.true

        const signature = signIdentityRegistration(registry.target, hermesId, Zero, Zero, beneficiaries[0].address, identity)
        await expect(
            registry.registerIdentity(hermesId, Zero, Zero, beneficiaries[0], signature)
        ).to.be.revertedWithoutReason(ethers)
    })
})
