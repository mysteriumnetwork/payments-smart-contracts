import { artifacts } from 'hardhat'
import { Interface } from 'ethers'

// Deploys implementation used by minimal proxies. It has no owner and holds no funds, so any account can deploy it.
export async function deployImplementation(ethers, contractName, confirmations = 1) {
    const contract = await ethers.deployContract(contractName)
    await contract.deploymentTransaction().wait(confirmations)
    await checkCode(ethers, contractName, contract.target)
    return contract.target
}

export async function checkCode(ethers, contractName, address) {
    const { deployedBytecode } = await artifacts.readArtifact(contractName)
    if (await ethers.provider.getCode(address) !== deployedBytecode) {
        throw new Error(`Code of ${contractName} deployed into ${address} is different than expected`)
    }
}

// Transaction which releases new implementations. Only owner of Registry (Safe) can send it.
export function getReleaseTx(registryAddress, channelImplementation, hermesImplementation) {
    const registry = new Interface(['function setImplementations(address _newChannelImplAddress, address _newHermesImplAddress)'])
    const data = registry.encodeFunctionData('setImplementations', [channelImplementation, hermesImplementation])
    return { to: registryAddress, value: 0n, data }
}
