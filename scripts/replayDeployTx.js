import { Transaction, parseEther } from 'ethers'

// Saved WETH and Uniswap deployment transactions are signed for Goerli (chain ID 5), so other chains reject them.
// Uniswap ones also have too low gas limits for current network rules. Contract address depends only on sender and
// nonce, so on simulated network we send the same bytecode from the same sender without signature.
export async function replayDeployTx(account, { sender, contractAddr, rawTx }) {
    const provider = account.provider

    const deployedCode = await provider.getCode(contractAddr)
    if (deployedCode !== '0x') {
        return
    }

    // Lets give sender some ethers for gas
    await account.sendTransaction({ to: sender, value: parseEther('1') })

    const { nonce, data } = Transaction.from(rawTx)
    await provider.send('hardhat_impersonateAccount', [sender])
    const senderAccount = await provider.getSigner(sender)
    await senderAccount.sendTransaction({ nonce, data })
    await provider.send('hardhat_stopImpersonatingAccount', [sender])
}
