# blockchain

EVM read tools and an explicit, opt-in signing flow built on [`viem`](https://viem.sh).

## Tools

Read-only:

- `blockchain.list_chains`
- `blockchain.get_balance` `(chain?, address)`
- `blockchain.gas_price` `(chain?)`
- `blockchain.get_transaction` `(chain?, hash)`
- `blockchain.get_block` `(chain?, block?)`
- `blockchain.call_contract` `(chain?, address, abi, functionName, args?)`

Write — requires confirm + per-call key:

- `blockchain.send_transaction` `(chain?, privateKey, to, valueEther, confirm, gasLimit?)`

## Security model

**Private keys are never read from config or env**. Every signing call must pass the `privateKey` directly. The key lives only for the duration of that single call and is never logged (the rate limiter / tool registrar redacts the `params` object before logging).

In practice this is meant to be paired with an external signer or a vault — the agent fetches the key, calls `blockchain.send_transaction` with it, and the key is discarded afterwards.

## Config

```yaml
defaultChain: mainnet
chains:
  - name: mainnet
    chainId: 1
    rpcUrl: ${EVM_RPC_MAINNET}
  - name: base
    chainId: 8453
    rpcUrl: ${EVM_RPC_BASE}
```

`get_block` accepts `latest` (default) or a numeric block. All bigints are serialized to strings in the response.
