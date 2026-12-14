# Native Canopy escrow

This Go module contains the demo’s Canopy plugin and transaction signer. It derives from the [upstream Go plugin scaffold](https://github.com/canopy-network/canopy/tree/1c37b13eb4658cd6f6857740ac9d069ed48fcbbe/plugin/go) and includes its [MIT license](./LICENSE).

The [escrow transitions](./contract/auction.go) open a round, lock a stake, settle an authorized result and refund deposits at expiry. The [message definitions](./proto/auction.proto) specify what the [transaction signer](./cmd/auction-sign/main.go) signs. The [read endpoint](./contract/rpc.go) exposes the round to the relayer.

From this directory, run `go test ./...`. From the repository root, `npm run setup` builds this module and places the plugin binary beside the stock node’s plugin launcher. [Run the demo](../README.md)
