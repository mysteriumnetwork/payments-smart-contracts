import deployFactoryTx from './UniswapV2Factory.json' with { type: 'json' }
import deployRouter01Tx from './UniswapV2Router01.json' with { type: 'json' }
import deployMigratorTx from './UniswapV2Migrator.json' with { type: 'json' }
import deployRouter02Tx from './UniswapV2Router02.json' with { type: 'json' }
import { replayDeployTx } from './replayDeployTx.js'

// All transactions have the same sender, so they have to be sent in order of their nonces
export async function deployUniswap(account) {
    await replayDeployTx(account, deployFactoryTx)
    await replayDeployTx(account, deployRouter01Tx)
    await replayDeployTx(account, deployMigratorTx)
    await replayDeployTx(account, deployRouter02Tx)
}
