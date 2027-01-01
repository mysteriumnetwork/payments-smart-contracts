import { Contract, parseEther, toUtf8Bytes } from 'ethers'
import { deployImplementation } from './deployImplementation.js'

const minimalHermesStake = parseEther('100')
const hermesFee = 2000                    // 20.00%
const hermesBalance = parseEther('1000')  // tokens for settlements
const minChannelStake = 0n
const maxChannelStake = parseEther('100')

// Deploys everything needed for payments: test token, registry, implementations and one registered hermes.
// Only for test networks. Anyone can mint test token.
export async function deploySystem(ethers, { url, operator, owner, confirmations = 1, log = () => {} }) {
    const [deployer] = await ethers.getSigners()
    const deploy = async (contractName) => {
        const address = await deployImplementation(ethers, contractName, confirmations)
        log(`${contractName}: ${address}`)
        return address
    }
    const send = async (txPromise) => (await txPromise).wait(confirmations)

    const token = await deploy('TestMystToken')
    const channelImplementation = await deploy('ChannelImplementation')
    const hermesImplementation = await deploy('HermesImplementation')
    const registry = await deploy('Registry')

    // There is no DEX, so channels will reject native coins instead of swapping them into MYST
    const dex = deployer.address
    const parentRegistry = ethers.ZeroAddress
    const registryContract = new Contract(registry, [
        'function initialize(address, address, uint256, address, address, address)',
        'function registerHermes(address, uint256, uint16, uint256, uint256, bytes)',
        'function getHermesAddress(address) view returns (address)'
    ], deployer)
    await send(registryContract.initialize(token, dex, minimalHermesStake, channelImplementation, hermesImplementation, parentRegistry))

    // Deployer registers hermes, so it is the first operator and owner
    const tokenContract = await ethers.getContractAt('TestMystToken', token)
    await send(tokenContract.mint(deployer, minimalHermesStake))
    await send(tokenContract.approve(registry, minimalHermesStake))
    await send(registryContract.registerHermes(deployer, minimalHermesStake, hermesFee, minChannelStake, maxChannelStake, toUtf8Bytes(url)))
    const hermes = await registryContract.getHermesAddress(deployer)
    log(`Hermes: ${hermes}`)
    await send(tokenContract.mint(hermes, hermesBalance))

    const hermesContract = await ethers.getContractAt('HermesImplementation', hermes)
    if (operator) {
        await send(hermesContract.setOperator(operator))
    }
    if (owner) {
        await send(hermesContract.transferOwnership(owner))
    }
    log(`Hermes operator: ${await hermesContract.getOperator()}`)
    log(`Hermes owner: ${await hermesContract.owner()}`)

    return { token, registry, channelImplementation, hermesImplementation, hermes }
}
