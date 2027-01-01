import deployTx from './WETH.json' with { type: 'json' }
import { replayDeployTx } from './replayDeployTx.js'

export async function deployWETH(account) {
    await replayDeployTx(account, deployTx)
}
