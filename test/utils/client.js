/*
    Reference/Minimal client implementation to work with uni-directional payment channels
*/

import { expect } from 'chai'
import { randomBytes } from 'crypto'
import { artifacts } from 'hardhat'
import { Contract } from 'ethers'
import {
    signMessage,
    verifySignature,
    toBytes32Buffer,
    keccak
} from './index.js'

const defaultChannelState = () => ({
    settled: 0n,
    balance: 0n,
    promised: 0n,
    agreements: {
        // 'agreementID': 0
    }
})

export async function createConsumer(registry, identity, hermesId) {
    const channelId = await registry.getChannelAddress(identity.address, hermesId)
    const state = { channels: {} }

    return {
        identity,
        state,
        channelId,
        createExchangeMsg: createExchangeMsg.bind(null, state, identity, channelId)
    }
}

export function createProvider(identity, hermes) {
    const state = {
        invoices: {
            // "invoiceId": {
            //     agreementID: 1,
            //     agreementTotal: 0,
            //     r: 'abc',
            //     // paid: false,
            //     exchangeMessage: {}
            // }
        },
        agreements: {
            // 'agreementID': 0 // total amount of this agreement
        },
        lastAgreementId: 0,
        promises: []
    }
    return {
        identity,
        state,
        generateInvoice: generateInvoice.bind(null, state),
        validateExchangeMessage: validateExchangeMessage.bind(null, state, identity.address),
        savePromise: promise => state.promises.push(promise),
        settlePromise: settlePromise.bind(null, state, hermes),
        getBiggestPromise: () => state.promises.reduce((biggest, promise) => promise.amount > biggest.amount ? promise : biggest)
    }
}

export async function createHermesService(hermes, operator, token) {
    const { abi } = await artifacts.readArtifact('ChannelImplementation')
    const state = { channels: {} }
    const getChannelState = async (channelId, agreementId) => {
        if (!state.channels[channelId]) {
            const channel = new Contract(channelId, abi, token.runner)
            state.channels[channelId] = Object.assign({}, (await channel.hermes()).toObject(), {
                balance: await token.balanceOf(channelId),
                promised: 0n,
                agreements: { [agreementId]: 0n }
            })
        }

        if (!state.channels[channelId].agreements[agreementId]) {
            state.channels[channelId].agreements[agreementId] = 0n
        }

        return state.channels[channelId]
    }
    const getOutgoingChannel = async (receiver) => {
        const channelId = await hermes.getChannelId(receiver)

        if (!state.channels[channelId]) {
            state.channels[channelId] = Object.assign(defaultChannelState(), (await hermes.channels(channelId)).toObject())
        }

        return { outgoingChannelId: channelId, outgoingChannelState: state.channels[channelId] }
    }

    return {
        state,
        exchangePromise: exchangePromise.bind(null, state, operator, getChannelState, getOutgoingChannel)
    }
}

function generateInvoice(state, amount, agreementId, fee = 0n, R = randomBytes(32)) {
    const hashlock = keccak(R)

    // amount have to be bigint
    amount = BigInt(amount)

    // If no agreement id is given, then it's new one
    if (!agreementId) {
        state.lastAgreementId++
        agreementId = state.lastAgreementId
        state.agreements[agreementId] = 0n
    }

    if (!state.agreements[agreementId]) {
        state.agreements[agreementId] = amount
    } else {
        state.agreements[agreementId] = state.agreements[agreementId] + amount
    }

    // save invoice
    state.invoices[hashlock] = { R, agreementId, agreementTotal: state.agreements[agreementId], fee }
    return state.invoices[hashlock]
}

function validateInvoice(invoices, hashlock, agreementId, agreementTotal) {
    const invoice = invoices[hashlock]
    expect(agreementId).to.be.equal(invoice.agreementId)
    expect(agreementTotal).to.be.equal(invoice.agreementTotal)
}

function createExchangeMsg(state, operator, channelId, invoice, party) {
    const { agreementId, agreementTotal, fee, R } = invoice
    const channelState = state.channels[channelId] || defaultChannelState()

    const diff = agreementTotal - (channelState.agreements[agreementId] || 0n)
    const amount = channelState.promised + diff + fee // we're signing always increasing amount to settle
    const hashlock = keccak(R)
    const chainId = 1
    const promise = createPromise(chainId, channelId, amount, fee, hashlock, operator)

    // Create and sign exchange message
    const message = Buffer.concat([
        promise.hash,
        toBytes32Buffer(agreementId),
        toBytes32Buffer(agreementTotal),
        Buffer.from(party.slice(2), 'hex')
    ])
    const signature = signMessage(message, operator.privKey)

    // Write state
    channelState.agreements[agreementId] = agreementTotal
    channelState.promised = amount
    state.channels[channelId] = channelState

    return { promise, agreementId, agreementTotal, party, hash: keccak(message), signature }
}

function validateExchangeMessage(state, receiver, exchangeMsg, payerPubKey) {
    const { promise, agreementId, agreementTotal, party, signature } = exchangeMsg

    // Signature have to be valid
    const message = Buffer.concat([
        promise.hash,
        toBytes32Buffer(agreementId),
        toBytes32Buffer(agreementTotal),
        Buffer.from(party.slice(2), 'hex')
    ])
    expect(verifySignature(message, signature, payerPubKey)).to.be.true
    expect(receiver).to.be.equal(party)

    validatePromise(promise, payerPubKey)
    if (state.invoices) validateInvoice(state.invoices, promise.hashlock, agreementId, agreementTotal)
}

async function exchangePromise(state, operator, getChannelState, getOutgoingChannel, exchangeMessage, payerPubKey, receiver) {
    validateExchangeMessage(state, receiver, exchangeMessage, payerPubKey)

    const { promise, agreementId, agreementTotal } = exchangeMessage
    const channelState = await getChannelState(promise.channelId, agreementId)

    // amount not covered by previous payment promises should be bigger than balance
    const amount = agreementTotal - channelState.agreements[agreementId]
    expect(channelState.balance).to.be.gte(amount)

    // Amount in promise should be set properly
    expect(promise.amount).to.be.equal(channelState.promised + amount)

    // Save updated channel state
    channelState.balance = channelState.balance - amount
    channelState.agreements[agreementId] = channelState.agreements[agreementId] + amount
    channelState.promised = channelState.promised + amount

    // Update outgoing channel state
    const { outgoingChannelId, outgoingChannelState } = await getOutgoingChannel(receiver)
    const promiseAmount = outgoingChannelState.promised + amount
    outgoingChannelState.promised = promiseAmount

    // Issue new payment promise for `amount` value
    return createPromise(promise.chainId, outgoingChannelId, promiseAmount, 0n, promise.hashlock, operator, receiver)
}

export function generatePromise(amountToPay, fee, channelState, operator, receiver) {
    const amount = channelState.settled + amountToPay + fee // we're signing always increasing amount to settle
    const R = randomBytes(32)
    const hashlock = keccak(R)
    const chainId = 1  // 1 - mainnet or ganache, 5 - goerli
    return Object.assign({},
        createPromise(chainId, channelState.channelId, amount, fee, hashlock, operator, receiver),
        { lock: R }
    )
}

export function createPromise(chainId, channelId, amount, fee, hashlock, operator, receiver) {
    const message = Buffer.concat([
        toBytes32Buffer(chainId),  // chainId, 1 - mainnet or ganache, 5 - goerli
        toBytes32Buffer(channelId),  // channelId = channel address
        toBytes32Buffer(amount),   // total promised amount in this channel
        toBytes32Buffer(fee),      // fee to transfer for msg.sender
        hashlock                   // hashlock needed for HTLC scheme
    ])

    // sign and verify the signature
    const signature = signMessage(message, operator.privKey)
    expect(verifySignature(message, signature, operator.pubKey)).to.be.true

    return { chainId, channelId, amount, fee, hashlock, hash: keccak(message), signature, identity: receiver }
}

export function validatePromise(promise, pubKey) {
    const message = Buffer.concat([
        toBytes32Buffer(promise.chainId),  // network specific chainId
        toBytes32Buffer(promise.channelId), // channelId = channel address
        toBytes32Buffer(promise.amount),   // total promised amount in this channel
        toBytes32Buffer(promise.fee),      // fee to transfer for msg.sender
        promise.hashlock     // hashlock needed for HTLC scheme
    ])

    expect(verifySignature(message, promise.signature, pubKey)).to.be.true
}

async function settlePromise(state, hermes, promise) {
    // If promise is not given, we're going to use biggest of them
    if (!promise) {
        promise = state.promises.sort((a, b) => Number(b.amount - a.amount))[0]
    }

    const invoice = state.invoices[promise.hashlock]
    await hermes.settlePromise(promise.identity, promise.amount, promise.fee, invoice.R, promise.signature)
}

export function signFastWithdrawal(chainId, channelId, amount, fee, beneficiary, validUntil, nonce, identity, hermes) {
    const EXIT_PREFIX = "Exit request:"

    const message = Buffer.concat([
        Buffer.from(EXIT_PREFIX),
        toBytes32Buffer(chainId),                // chainId represents blockchain on which this channel is created
        toBytes32Buffer(channelId),              // channelId = channel address
        toBytes32Buffer(amount),                 // total promised amount in this channel
        toBytes32Buffer(fee),                    // fee to transfer for msg.sender
        toBytes32Buffer(beneficiary),            // address of funds beneficiary
        toBytes32Buffer(validUntil),             // block number
        toBytes32Buffer(nonce)                   // latest used nonce + 1 --> reply protection
    ])

    // sign and verify the signature
    const identitySignature = signMessage(message, identity.privKey)
    expect(verifySignature(message, identitySignature, identity.pubKey)).to.be.true

    const hermesSignature = signMessage(message, hermes.privKey)
    expect(verifySignature(message, hermesSignature, hermes.pubKey)).to.be.true

    return { channelId, amount, fee, beneficiary, validUntil, nonce, identitySignature, hermesSignature }
}

export function signChannelBeneficiaryChange(chainId, registry, newBeneficiary, registryNonce, identity) {
    const message = Buffer.concat([
        toBytes32Buffer(chainId),
        Buffer.from(registry.slice(2), 'hex'),
        Buffer.from(identity.address.slice(2), 'hex'),
        Buffer.from(newBeneficiary.slice(2), 'hex'),
        toBytes32Buffer(registryNonce),
    ])

    // sign and verify the signature
    const signature = signMessage(message, identity.privKey)
    expect(verifySignature(message, signature, identity.pubKey)).to.be.true

    return signature
}

export function singPayAndSettleBeneficiary(chainId, channelId, amount, preimage, beneficiary, identity) {
    const message = Buffer.concat([
        toBytes32Buffer(chainId),
        toBytes32Buffer(channelId),
        toBytes32Buffer(amount),
        toBytes32Buffer(preimage),
        Buffer.from(beneficiary.slice(2), 'hex')
    ])

    // sign and verify the signature
    const signature = signMessage(message, identity.privKey)
    expect(verifySignature(message, signature, identity.pubKey)).to.be.true

    return signature
}

export function signChannelLoanReturnRequest(channelId, amount, fee, channelNonce, identity, chainId = 1) {
    const LOAN_RETURN_PREFIX = "Stake return request"
    const message = Buffer.concat([
        Buffer.from(LOAN_RETURN_PREFIX),
        toBytes32Buffer(chainId),
        Buffer.from(channelId.slice(2), 'hex'),
        toBytes32Buffer(amount),
        toBytes32Buffer(fee),
        toBytes32Buffer(channelNonce)
    ])

    // sign and verify the signature
    const signature = signMessage(message, identity.privKey)
    expect(verifySignature(message, signature, identity.pubKey)).to.be.true

    return signature
}

export function signIdentityRegistration(registryAddress, hermesId, stake, fee, beneficiary, identity, chainId = 1) {
    const message = Buffer.concat([
        toBytes32Buffer(chainId),
        Buffer.from(registryAddress.slice(2), 'hex'),
        Buffer.from(hermesId.slice(2), 'hex'),
        toBytes32Buffer(stake),
        toBytes32Buffer(fee),
        Buffer.from(beneficiary.slice(2), 'hex')
    ])

    // sign and verify the signature
    const signature = signMessage(message, identity.privKey)
    expect(verifySignature(message, signature, identity.pubKey)).to.be.true

    return signature
}

export function signConsumerChannelOpening(registryAddress, hermesId, fee, identity) {
    const message = Buffer.concat([
        toBytes32Buffer(1), // ChainID = 1
        Buffer.from(registryAddress.slice(2), 'hex'),
        Buffer.from(hermesId.slice(2), 'hex'),
        toBytes32Buffer(fee)
    ])

    // sign and verify the signature
    const signature = signMessage(message, identity.privKey)
    expect(verifySignature(message, signature, identity.pubKey)).to.be.true

    return signature
}

export function signUrlUpdate(registryAddress, hermesId, url, nonce, identity) {
    const message = Buffer.concat([
        Buffer.from(registryAddress.slice(2), 'hex'),
        Buffer.from(hermesId.slice(2), 'hex'),
        Buffer.from(url),
        toBytes32Buffer(nonce)
    ])

    // sign and verify the signature
    const signature = signMessage(message, identity.privKey)
    expect(verifySignature(message, signature, identity.pubKey)).to.be.true

    return signature
}
