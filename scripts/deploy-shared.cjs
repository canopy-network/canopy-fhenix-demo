// Explicit maintainer/developer operation. The browser only calls createRound.
const fs = require('node:fs');
const path = require('node:path');
const { Wallet, JsonRpcProvider, ContractFactory, parseEther } = require('ethers');
const { artifact, verifySharedCode } = require('../rounds.cjs');

async function main() {
  const provider = new JsonRpcProvider('https://sepolia-rollup.arbitrum.io/rpc');
  try {
    const network = await provider.getNetwork();
    if (network.chainId !== 421614n) throw Error('Expected Arbitrum Sepolia.');
    const dir = process.env.WEB_DEMO_DIR || path.join(__dirname, '../.cache/testnet');
    const key = process.env.EVM_KEY_FILE ? fs.readFileSync(process.env.EVM_KEY_FILE, 'utf8').trim()
      : JSON.parse(fs.readFileSync(path.join(dir, 'wallets.json')))[0];
    const wallet = new Wallet(key, provider);
    const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallet);
    const tx = await wallet.populateTransaction(await factory.getDeployTransaction());
    if (tx.gasLimit * (tx.maxFeePerGas ?? tx.gasPrice) > parseEther('0.001')) throw Error('Deployment exceeds 0.001 test ETH gas budget.');
    const response = await wallet.sendTransaction(tx);
    console.error('Deployment transaction:', response.hash);
    const receipt = await response.wait(2);
    await verifySharedCode(provider, receipt.contractAddress);
    console.log(JSON.stringify({ chainId: Number(network.chainId), address: receipt.contractAddress,
      deploymentHash: response.hash, blockNumber: receipt.blockNumber }, null, 2));
  } finally { provider.destroy(); }
}
main().catch(err => { console.error(err.shortMessage || 'Deployment failed. Check Arbitrum Sepolia and the test wallet.'); process.exitCode = 1; });
