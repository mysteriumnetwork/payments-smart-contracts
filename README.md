# Mysterium Network payments

Set of smart contracts needed for mysterium identity registration and working with payment channels (using payment hubs).

## Documentation

* [Payments solution white paper](docs/paper/accountant-pattern.pdf)
* [Smart contracts API description](docs/smart-contracts.md)
* [Requirements/prerequisites of payment solution](docs/prerequisites.md)
* [Registration flow (technical)](docs/registration-flow.md)

## Setup and test

We're using [Hardhat](https://hardhat.org) for smart contract compilation and running tests.

1. Install dependencies

```bash
npm ci
```

2. Run tests

```bash
npm test
```

3. Run tests on local copy of Polygon. RPC provider has to support historical blocks.

```bash
echo "POLYGON_RPC_URL=https://..." >> .env
npm run test:fork
```

## Release

1. Try deployment on local copy of Polygon

```bash
npm run deploy:dry-run
```

2. Deploy implementations into Polygon.

```bash
npm run deploy:polygon
```

3. Update flattened files

```bash
npm run flatten
```

4. Send transaction printed by the script from Safe which owns Registry.
5. Add new addresses into this file.

### Registering new Hermes

Registry remembers the first operator of Hermes forever: Hermes address depends on it and only its key can change Hermes URL. So use separate key for registration and keep it offline later. It can be Trezor account, but then URL can't be changed, because Trezor doesn't sign raw hashes needed for `updateHermesURL`.

1. Check that `getHermesImplementation` of Registry returns address of the new implementation. New Hermes always uses the latest one and it can't be changed later.
2. Approve MYST for Registry and call `registerHermes` with address of the registration key as operator. After that check fee, stake limits and URL of the new Hermes, because anyone can register Hermes for any operator.
3. Using registration key call `transferOwnership` of new Hermes with address of Safe. Check that `owner` returns address of Safe.
4. Using Safe call `setOperator` with address of the key used by Hermes server.
5. Only then send funds into Hermes.

If the key of operator has to be replaced, Safe can call `pauseSettlements`, `setOperator` and, when Hermes server is ready to use the new key, `resumeSettlements`. Promises signed by previous operator have to be signed again.

## MainNet deployment

MYST token:

- Polygon [0x1379E8886A944d2D9d440b3d88DF536Aea08d9F3](https://polygonscan.com/address/0x1379E8886A944d2D9d440b3d88DF536Aea08d9F3)
- Ethereum [0x4Cf89ca06ad997bC732Dc876ed2A7F26a9E7f361](https://etherscan.io/address/0x4Cf89ca06ad997bC732Dc876ed2A7F26a9E7f361)

QuickSwap router (Polygon): [0xa5E0829CaCEd8fFDD4De3c43696c57F7D7A678ff](https://polygonscan.com/address/0xa5E0829CaCEd8fFDD4De3c43696c57F7D7A678ff)

Registry smart contract:

- Polygon [0x87F0F4b7e0FAb14A565C87BAbbA6c40c92281b51](https://polygonscan.com/address/0x87F0F4b7e0FAb14A565C87BAbbA6c40c92281b51)
- Ethereum [0x87F0F4b7e0FAb14A565C87BAbbA6c40c92281b51](https://etherscan.io/address/0x87f0f4b7e0fab14a565c87babba6c40c92281b51)

Hermes smart contract

- V1 on Polygon [0xa62a2A75949d25e17C6F08a7818e7bE97c18a8d2](https://polygonscan.com/address/0xa62a2a75949d25e17c6f08a7818e7be97c18a8d2)
- V1 on Ethereum [0xa62a2A75949d25e17C6F08a7818e7bE97c18a8d2](https://etherscan.io/address/0xa62a2A75949d25e17C6F08a7818e7bE97c18a8d2)
- V2 on Polygon [0xDe82990405aCc36B4Fd53c94A24D1010fcc1F83d](https://polygonscan.com/address/0xDe82990405aCc36B4Fd53c94A24D1010fcc1F83d)
- V3 on Polygon [0x80ed28d84792d8b153bf2f25f0c4b7a1381de4ab](https://polygonscan.com/address/0x80ed28d84792d8b153bf2f25f0c4b7a1381de4ab)
- V4 on Polygon [0xa912f5230d1c551A0F89a9cA4c4faEF574CeBdA9](https://polygonscan.com/address/0xa912f5230d1c551A0F89a9cA4c4faEF574CeBdA9)

Implementation addresses:

- Hermes implementation address (same on both networks): `0x213a1B1d08F2715aE054ade98DEEd8a8F1cc937E`
- Hermes implementation v3 address (Polygon only): `0x4f7265afc1373317975a306023574BE5Ec87157A`
- Hermes implementation v4 address (Polygon only): `0xac53f85b45471207754063E01B6fdD33131002EE`
- Channel implementation address (Polygon): `0x25882f4966065ca13b7bac15cc48391d9a4124f6`
- Channel implementation v2 address (Polygon): `0x813d3A0ef42FD4F25F2854811A64D5842EF3F8D1`
- Channel implementation v3 address (Polygon): `0x6b423D3885B4877b5760E149364f85f185f477aD`
- Channel implementation v4 address (Polygon): `0x7d23Db286A69CeD4a079F45e16b8d24C7E86574E`
- Channel implementation address (Ethereum): `0xBd20839B331A7A8d10e34CDf7219edf334814c4f`

## Building golang bindings

To be able easily call these smart contract out of any software writen in Go you need to generate golang bindings and import [`payments`](https://github.com/mysteriumnetwork/payments) package into your software.

1. Tag newest version of smart contracts on GitHub
2. CI will build artifacts and attach them to the release. The same files can be built locally into `build/contracts` using `npm run build:release`.
3. Go to [`payments`](https://github.com/mysteriumnetwork/payments) repo and in `gen.go` set tag and which artifacts to build.
4. Run `make generate`.
