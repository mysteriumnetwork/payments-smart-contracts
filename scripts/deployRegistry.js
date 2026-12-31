import { artifacts } from 'hardhat'
import { Transaction, getCreateAddress } from 'ethers'

const GAS_PRICE = 100000000000n // 100 Gwei

function generateDeployTx(byteCode, gasLimit) {
    const tx = Transaction.from({
        type: 0,
        nonce: 0,
        gasPrice: GAS_PRICE,
        gasLimit,
        value: 0,
        data: byteCode,
        signature: {
            v: 27,
            r: '0x4d797374657269756d204e6574776f726b207061796d656e742073797374656d', // Buffer.from('Mysterium Network payment system').toString('hex')
            s: '0x4d797374657269756d204e6574776f726b207061796d656e742073797374656d'
        }
    })

    return {
        sender: tx.from,
        rawTx: tx.serialized,
        cost: tx.gasLimit * tx.gasPrice,
        contractAddress: getCreateAddress({ from: tx.from, nonce: 0 })
    }
}

async function deploy(account, contractName, gasLimit) {
    const { bytecode } = await artifacts.readArtifact(contractName)
    const txMetadata = generateDeployTx(bytecode, gasLimit)

    const deployedCode = await account.provider.getCode(txMetadata.contractAddress)
    if (deployedCode === '0x') {
        await account.sendTransaction({ to: txMetadata.sender, value: txMetadata.cost })
        await account.provider.broadcastTransaction(txMetadata.rawTx)
    }

    return txMetadata.contractAddress
}

// Deploys Registry and HermesImplementation into deterministic addresses.
// Gas limit is part of the signed transaction, so changing it changes the address too.
export async function deployRegistry(account, { registryGasLimit = 3123766, hermesGasLimit = 3608745 } = {}) {
    return [
        await deploy(account, 'Registry', registryGasLimit),
        await deploy(account, 'HermesImplementation', hermesGasLimit)
    ]
}
