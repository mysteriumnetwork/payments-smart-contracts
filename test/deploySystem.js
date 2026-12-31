/*
    This test checks that `scripts/deploySystem.js` creates system which is ready to be used by Hermes server.
*/

import { expect } from 'chai'
import { network } from 'hardhat'
import { deploySystem } from '../scripts/deploySystem.js'
import { generateChannelId } from './utils/index.js'
import { generatePromise, signIdentityRegistration } from './utils/client.js'
import * as wallet from './utils/wallet.js'

const { ethers } = await network.create()
const [deployer, hermesOwner, otherAccount] = await ethers.getSigners()

const OneToken = ethers.parseEther('1')
const Zero = 0n
const url = 'http://test.hermes'

describe('Deployment of whole system', () => {
    it('should register hermes with separate operator and owner', async () => {
        const operator = wallet.generateAccount()
        const system = await deploySystem(ethers, { url, operator: operator.address, owner: hermesOwner.address })

        const registry = await ethers.getContractAt('Registry', system.registry)
        expect(await registry.owner()).to.be.equal(deployer.address)
        expect(await registry.token()).to.be.equal(system.token)
        expect(await registry['getChannelImplementation()']()).to.be.equal(system.channelImplementation)
        expect(await registry['getHermesImplementation()']()).to.be.equal(system.hermesImplementation)
        expect(await registry['getHermesAddress(address)'](deployer.address)).to.be.equal(system.hermes)
        expect(await registry.isHermes(system.hermes)).to.be.true
        expect(await registry.getHermesURL(system.hermes)).to.be.equal(ethers.hexlify(Buffer.from(url)))

        const hermes = await ethers.getContractAt('HermesImplementation', system.hermes)
        expect(await hermes.getOperator()).to.be.equal(operator.address)
        expect(await hermes.owner()).to.be.equal(hermesOwner.address)

        // Provider should be able to settle promise signed by operator
        const token = await ethers.getContractAt('TestMystToken', system.token)
        const provider = wallet.generateAccount()
        const beneficiary = otherAccount.address
        const signature = signIdentityRegistration(system.registry, system.hermes, Zero, Zero, beneficiary, provider)
        await registry.registerIdentity(system.hermes, Zero, Zero, beneficiary, signature)

        const channelId = generateChannelId(provider.address, system.hermes)
        const promise = generatePromise(10n * OneToken, Zero, { channelId, settled: Zero }, operator, provider.address)
        await hermes.settlePromise(promise.identity, promise.amount, promise.fee, promise.lock, promise.signature)
        expect(await token.balanceOf(beneficiary)).to.be.equal(8n * OneToken) // hermes fee is 20%
    })

    it('deployer should be operator and owner when they are not given', async () => {
        const system = await deploySystem(ethers, { url })
        const hermes = await ethers.getContractAt('HermesImplementation', system.hermes)
        expect(await hermes.getOperator()).to.be.equal(deployer.address)
        expect(await hermes.owner()).to.be.equal(deployer.address)
    })
})
