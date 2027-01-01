import { SigningKey, Wallet } from 'ethers'
import {
    generatePrivateKey,
    privateToPublic,
    toAddress
} from './index.js'

export function generateAccount(privKey = generatePrivateKey()) {
    const pubKey = privateToPublic(privKey)
    const address = toAddress(pubKey)
    return { privKey, pubKey, address }
}

// Signer to send transactions from generated account
export function getSigner(account, provider) {
    return new Wallet(new SigningKey(account.privKey), provider)
}
