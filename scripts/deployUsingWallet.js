import { spawn } from 'child_process'
import { artifacts } from 'hardhat'
import { checkCode } from './deployImplementation.js'

// Deploys implementation using `cast` (https://getfoundry.sh), which can sign using hardware wallet
export async function deployUsingWallet(ethers, contractName, { rpcUrl, walletOptions, confirmations }) {
    const { bytecode } = await artifacts.readArtifact(contractName)
    const output = await runCast(['send', ...walletOptions, '--async', '--create', bytecode], rpcUrl)

    const [txHash] = output.match(/0x[0-9a-fA-F]{64}\b/) ?? []
    if (!txHash) {
        throw new Error(`Transaction hash of ${contractName} deployment is not found`)
    }

    const { status, contractAddress } = await ethers.provider.waitForTransaction(txHash, confirmations)
    if (status !== 1) {
        throw new Error(`Deployment of ${contractName} failed`)
    }
    await checkCode(ethers, contractName, contractAddress)
    return contractAddress
}

// RPC url can contain secret key, so it is given via environment instead of arguments visible to other programs
function runCast(args, rpcUrl) {
    return new Promise((resolve, reject) => {
        const cast = spawn('cast', args, { stdio: ['inherit', 'pipe', 'inherit'], env: { ...process.env, ETH_RPC_URL: rpcUrl } })
        let output = ''
        cast.stdout.on('data', data => {
            output += data
            process.stdout.write(data)
        })
        cast.on('error', error => reject(new Error(`Can't run cast, is Foundry installed? ${error.message}`)))
        cast.on('close', code => code === 0 ? resolve(output) : reject(new Error('Transaction was not sent')))
    })
}
