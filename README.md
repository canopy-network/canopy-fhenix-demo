# Canopy × Fhenix sealed-bid demo

Run a two-player contest on your own computer. Alice and Bob each lock **1 test CNPY** on a local Canopy chain. Their secret bids are whole-number scores. Fhenix CoFHE compares them on encrypted data, using a shared application contract on public Arbitrum Sepolia. Each installation generates its own gas wallet and signs for its own rounds. The higher score wins the **2 test CNPY** pot. Alice wins a tie.

## Run it locally

Use macOS or Linux with Bash, Git, Make, Go 1.26+, Python 3 and Node.js 22.12+ or 24 with npm. On minimal Linux images, install procps so the upstream plugin launcher can check its child process with `ps -p`. Allow the first setup to download and build Canopy and its bundled wallet and explorer. Canopy uses a single plugin socket per host. Start this on a machine with that socket available.

```sh
git clone https://github.com/canopy-network/canopy-fhenix-demo.git
cd canopy-fhenix-demo
npm ci
npm run setup
npm run canopy
```

Leave the node running. In another terminal in the same directory, run:

```sh
npm run web
```

Open **http://127.0.0.1:4173**. Both services run on your machine. Setup fetches the official Canopy node at a pinned revision and builds the escrow plugin and transaction signer from this repository. [Bundled plugin and signer](./canopy-plugin) · [Pinned upstream Canopy node](https://github.com/canopy-network/canopy/tree/1c37b13eb4658cd6f6857740ac9d069ed48fcbbe)

## Try a round

1. **Preview encryption for free.** Enter a score under **Preview bid encryption**. The browser downloads Fhenix’s public key and proof parameters, encrypts your score and obtains a verifier-signed handle. A preview sends no transaction. Follow the link back to **Round Control**. After both stakes lock, use **Encrypt & submit** there for each player.
2. **Fund your instance.** Copy the gas wallet shown in your interface and send it 0.003 **Arbitrum Sepolia test ETH** (chain ID 421614). This starting budget covers round creation and sponsors the two test bidders. The Canopy genesis already funds the demo players with local test CNPY. [Testnet faucet](https://www.alchemy.com/faucets/arbitrum-sepolia)
3. **Create and lock.** Select **Create round**. Your wallet calls the existing contract and receives a unique round ID. When Arbitrum includes that transaction, the relayer checks the contract and round terms and opens the Canopy escrow. Once the button unlocks, lock 1 test CNPY as Alice and then as Bob.
4. **Bid and compare.** Try Alice at 19 and Bob at 27. The EVM receives a ciphertext handle and proof for each bid. Only the comparison bit receives permission for public decryption. Wallet addresses, escrow terms and transaction timing are public.
5. **Verify the payout.** Once the winner is published, leave the services running. Round Control tracks five Arbitrum Sepolia confirmations and the relayer submits the payout automatically. After Canopy pays, inspect the winner-publication transaction on Arbiscan and open the local settlement receipt. It includes the round ID, the EVM creation and winner-publication hashes, the Canopy transaction hash and height, the relayer fee, and the winner’s account balances immediately before and after settlement. Save that JSON to accompany a recording. The public EVM links work for other people; local Canopy evidence belongs to this instance. If the deadline passes, Canopy refunds each actual depositor at expiry, with transaction fees already paid.

## When does Canopy pay?

The web and CLI relayers use **five EVM block confirmations** for every open round. The block that publishes the winner counts as confirmation one. For example, if the winner appears in Arbitrum Sepolia block 100, the relayer can submit the payout when it observes block 104. Block production, polling and the Canopy commit determine when the receipt appears.

The relayer reads the winner and terms at the current head and again four blocks behind it. It checks the contract bytecode, matches the Canopy escrow terms, and verifies the observed head is still canonical before signing. This works after a restart, including when another account published the result. If Arbitrum removes the publication before settlement, a replacement winner must reach the same depth. If Canopy reaches the escrow’s expiry without a payout, it refunds the deposits.

**Trust assumption.** The demo trusts the configured EVM RPC and the local relayer. Five L2 confirmations can precede parent-chain finality. If Arbitrum later reorganizes the result, the completed Canopy payout stands. [Arbitrum’s explanation of sequencer confirmations and parent-chain finality](https://docs.arbitrum.io/how-arbitrum-works/deep-dives/sequencer#5-posting-to-the-parent-chain)

The signed Canopy memo records `Demo payout after 5 EVM confirmations`. The downloadable receipt records `settlementPolicy: "five-confirmations"`, `requiredConfirmations: 5`, the publication block, and the block hash used to verify the winner. The plugin’s existing wire field `finalizedBlock` carries that verification block hash. Earlier receipts retain the policy used when they settled. After upgrading from an older installation, rerun `npm run setup` to rebuild the signer, then resume with the same data directories.

## Who controls the wallets?

One presenter plays both roles. The browser encrypts each bid; the local server signs transactions using its dedicated test accounts. The local relayer reads the EVM result at the five-confirmation threshold and signs its report to Canopy. Canopy accepts that signer's choice of either funded participant, checks the deadline and pays the pot. Running separate copies gives each presenter their own wallets, escrow and gas budget.

Wallets and round data are stored under the ignored `.cache/` directory. Preserve it to reuse funds and receipts. `CANOPY_DEMO_DIR` selects the Canopy data directory for both services and `WEB_DEMO_DIR` selects the testnet wallets and receipt archive. Bindings and browser origin checks assume loopback access.

## Shared testnet contract

The default contract is `0x6244ab99bFE18b74bd4a5f0044a972245431f885` on Arbitrum Sepolia (421614). The demo checks its runtime bytecode against the local build. Creation binds a new ID to the contract address, creating wallet and a random salt. That ID selects the operator, eligible bidders, encrypted result and Canopy recipients. Canopy uses the EVM chain ID and round ID together as the escrow key. [Contract on Arbiscan](https://sepolia.arbiscan.io/address/0x6244ab99bFE18b74bd4a5f0044a972245431f885) · [Deployment receipt](./deployments/arbitrum-sepolia.json)

Developers building a different version can run `npm run deploy:shared` once with a funded Arbitrum Sepolia test wallet. Set `EVM_KEY_FILE` to a local hex private key file, or use the installation’s existing demo gas wallet. Start the web app with `SHARED_AUCTION_ADDRESS` set to the deployed address. Existing installations keep their wallet files, and earlier single-contract rounds can still finish and serve their receipts.

## Build and test

- `npm run compile` builds the live application contract. `npm run web` uses that build and the real CoFHE browser SDK.
- `npm test` also builds a separate Hardhat test environment with mock CoFHE contracts. It checks comparison, ties, input permissions, publication signatures and isolation between simultaneous rounds.
- `python3 demo.py` starts a disposable Canopy chain for local payout and refund integration tests after setup. Stop the persistent Canopy node first to free its plugin socket.
- `(cd canopy-plugin && go test ./...)` tests the Go escrow plugin.

The contract, relay and browser code are in this repository. The CLI in `auction.cjs` supports separate signer files and the public terms in `round.example.json`. With configured terms, use `npm run auction -- create round.local.json` and copy the returned `roundId` into that file for join, bid, relay and status commands. The Canopy database holds the custom escrow records; its JSON genesis export omits them.

The header uses the upstream [Canopy wordmark](https://github.com/canopy-network/canopy/blob/1c37b13eb4658cd6f6857740ac9d069ed48fcbbe/canopy-logo-white-bg.svg) and the wordmark from the [Fhenix website](https://www.fhenix.io/).
