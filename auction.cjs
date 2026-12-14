const fs = require('node:fs');
const { JsonRpcProvider, Wallet, Contract, ContractFactory, getAddress, isHexString } = require('ethers');
const { sepolia, baseSepolia, arbSepolia } = require('@cofhe/sdk/chains');
const { createCofheClient, createCofheConfig } = require('@cofhe/sdk/node');
const { Ethers6Adapter } = require('@cofhe/sdk/adapters');
const { submitBid } = require('./client.cjs');
const { canopy, relay, sourceKey, base64, finalizedRound, verifyTerms } = require('./bridge.cjs');
const { artifact: sharedArtifact, prepareRound, confirmsRound, readProgress } = require('./rounds.cjs');
const artifact = require('./artifacts/contracts/SealedBid.sol/SealedBid.json');

async function main() {
  const [command, file] = process.argv.slice(2);
  if (!file || !['create', 'deploy', 'join', 'bid', 'relay', 'status'].includes(command)) {
    throw new Error('Usage: npm run auction -- create|join|bid|relay|status|deploy round.json');
  }
  const cfg = JSON.parse(fs.readFileSync(file));
  const provider = new JsonRpcProvider(cfg.evmRpc);
  const { chainId } = await provider.getNetwork();
  const chain = [sepolia, baseSepolia, arbSepolia].find(c => BigInt(c.id) === chainId);
  if (!chain || chainId !== BigInt(cfg.evmChain)) throw new Error('Expected configured CoFHE testnet');
  const needsWallet = ['create', 'deploy', 'bid', 'relay'].includes(command);
  const wallet = needsWallet ? new Wallet(fs.readFileSync(process.env.EVM_KEY_FILE, 'utf8').trim(), provider) : null;
  if (command === 'deploy') {
    const factory = new ContractFactory(artifact.abi, artifact.bytecode, wallet);
    const contract = await factory.deploy(cfg.bidders, cfg.recipients, cfg.canopyNetwork, cfg.canopyChain, cfg.stake, cfg.expiry);
    await contract.waitForDeployment();
    console.log(await contract.getAddress());
    return;
  }
  const address = getAddress(cfg.contract);
  const shared = command === 'create' || Object.hasOwn(cfg, 'roundId');
  const contract = new Contract(address, shared ? sharedArtifact.abi : artifact.abi, wallet || provider);
  const roundId = cfg.roundId;
  if (command === 'create') {
    const expected = await provider.getCode(address);
    if (expected.toLowerCase() !== sharedArtifact.deployedBytecode.toLowerCase()) throw Error('Unexpected shared auction bytecode');
    const opening = await prepareRound(contract, wallet.address, [
      cfg.bidders, cfg.recipients, cfg.canopyNetwork, cfg.canopyChain, cfg.stake, cfg.expiry,
    ]);
    const receipt = await (await wallet.sendTransaction(opening.tx)).wait();
    if (!confirmsRound(contract, opening.roundId, receipt)) throw Error('Round opening was not confirmed');
    console.log(JSON.stringify({ contract: address, roundId: opening.roundId, creationHash: receipt.hash }));
    return;
  }
  if (shared && !isHexString(roundId, 20)) throw Error('Set roundId to the ID printed by create.');
  const source = sourceKey(chainId, roundId || address);
  const ledger = canopy(cfg, source, process.env.CANOPY_KEY_FILE);
  if (command === 'status') { console.log(JSON.stringify(await ledger.state(), null, 2)); return; }
  let client;
  async function getClient() {
    if (!client) {
      const connected = createCofheClient(createCofheConfig({ supportedChains: [chain] }));
      const { publicClient, walletClient } = await Ethers6Adapter(provider, wallet);
      await connected.connect(publicClient, walletClient);
      client = connected;
    }
    return client;
  }
  if (command === 'relay') {
    const operator = shared ? (await contract.getRound(roundId)).operator : await contract.operator();
    if (getAddress(operator) !== wallet.address) throw new Error('Wrong EVM operator key');
    return relay({ config: cfg, source, contract, provider, ledger, roundId, getClient });
  }
  const round = await finalizedRound(contract, provider, roundId);
  const state = await ledger.state();
  if (!round || state?.status !== 'OPEN' || await ledger.height() >= BigInt(state.terms.expiry)) throw new Error('No open escrow');
  verifyTerms(cfg, source, round, state);
  if (command === 'join') {
    const player = base64(ledger.address());
    if (![round.first, round.second].includes(player) || round.stake !== String(cfg.stake) || round.expiry !== String(cfg.expiry)) {
      throw new Error('Check the configured stake, expiry and participant');
    }
    const slot = player === round.first ? 0 : 1;
    const bidders = shared ? (await contract.getRound(roundId)).bidders : await Promise.all([contract.bidders(0), contract.bidders(1)]);
    for (let i = 0; i < 2; i++) {
      if (getAddress(bidders[i]) !== getAddress(cfg.bidders[i]) ||
          base64(cfg.recipients[i]) !== [round.first, round.second][i]) throw new Error('Player mapping differs from round file');
    }
    if (state.deposits & (1 << slot)) throw new Error('Already joined');
    console.log(await ledger.send('joinAuction', { player, stake: round.stake }));
    return;
  }
  if (state.deposits !== 3 || !(await readProgress(contract, roundId)).active) throw new Error('Awaiting funded escrow and activation');
  const input = fs.readFileSync(0, 'utf8').trim();
  if (!/^\d{1,20}$/.test(input)) throw new Error('Pass one unsigned decimal bid on stdin');
  const receipt = await submitBid(contract, await getClient(), BigInt(input), roundId);
  console.log(receipt.hash);
}

main().catch(err => { console.error(err.shortMessage || err.message); process.exitCode = 1; });
