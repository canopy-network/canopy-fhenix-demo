const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { concat, getBytes, toBeHex, toQuantity, ZeroAddress } = require('ethers');
const { artifact: sharedArtifact, readProgress } = require('./rounds.cjs');
const { publishWinner } = require('./client.cjs');
const artifact = require('./artifacts/contracts/SealedBid.sol/SealedBid.json');
const signer = path.join(__dirname, 'auction-sign');
const payoutConfirmations = 5;
const payoutMemo = 'Demo payout after ' + payoutConfirmations + ' EVM confirmations';
const base64 = hex => Buffer.from(getBytes(hex)).toString('base64');

function sourceKey(chain, address) {
  return concat([toBeHex(chain, 8), address]);
}

function canopy(config, source, keyFile) {
  const env = { ...process.env, CANOPY_KEY_FILE: keyFile };
  async function post(route, body) {
    const r = await fetch(new URL(route, config.canopyRpc), {
      method: 'POST', headers: { 'content-type': 'application/json' }, body,
      signal: AbortSignal.timeout(15000),
    });
    if (!r.ok) throw new Error('Canopy RPC ' + r.status + ' ' + await r.text());
    return r.json();
  }
  async function height() { return BigInt((await post('/v1/query/height', '{}')).height); }
  async function state() {
    const r = await fetch(new URL('/auction/' + source.slice(2), config.pluginRpc), { signal: AbortSignal.timeout(15000) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('Auction RPC ' + r.status);
    return r.json();
  }
  async function send(type, fields, memo = '') {
    const input = JSON.stringify({ type, memo, msg: { source: base64(source), ...fields }, height: String(await height()),
      network: String(config.canopyNetwork), chain: String(config.canopyChain), fee: String(config.fee) });
    // Forward the exact signed JSON. Parsing it in JavaScript would round large uint64 fields.
    const wire = execFileSync(signer, [], { input, env, encoding: 'utf8' });
    if (memo && JSON.parse(wire).memo !== memo) throw Error('Rebuild the demo signer with npm run setup to record the payout policy.');
    return post('/v1/tx', wire);
  }
  function address() { return execFileSync(signer, ['address'], { env, encoding: 'utf8' }).trim(); }
  return { height, state, send, address };
}

// Pin every code and state read to the same canonical block.
async function readRound(contract, provider, roundId, blockTag) {
  const block = await provider.getBlock(blockTag);
  if (!block?.hash) throw new Error('EVM RPC must support ' + blockTag + ' blocks');
  const address = await contract.getAddress();
  const tag = { blockHash: block.hash, requireCanonical: true };
  const code = await provider.send('eth_getCode', [address, tag]);
  if (code === '0x') return null;
  const expected = roundId ? sharedArtifact : artifact;
  if (code.toLowerCase() !== expected.deployedBytecode.toLowerCase()) throw new Error('Unexpected auction bytecode');
  async function read(method, args = []) {
    const data = contract.interface.encodeFunctionData(method, args);
    const result = await provider.send('eth_call', [{ to: address, data }, tag]);
    return contract.interface.decodeFunctionResult(method, result)[0];
  }
  if (roundId) {
    const r = await read('getRound', [roundId]);
    if (r.operator === ZeroAddress) return null;
    return { first: base64(r.recipients[0]), second: base64(r.recipients[1]), stake: String(r.stake),
      expiry: String(r.expiry), network: r.canopyNetwork, chain: r.canopyChain, winner: r.winner, blockNumber: block.number, blockHash: block.hash };
  }
  const [first, second, stake, expiry, network, chain, winner] = await Promise.all([
    read('recipients', [0]), read('recipients', [1]), read('stake'), read('expiry'),
    read('canopyNetwork'), read('canopyChain'), read('winner'),
  ]);
  return { first: base64(first), second: base64(second), stake: String(stake), expiry: String(expiry),
    network, chain, winner, blockNumber: block.number, blockHash: block.hash };
}

function confirmedRound(contract, provider, roundId) {
  return readRound(contract, provider, roundId, 'latest');
}

function finalizedRound(contract, provider, roundId) {
  return readRound(contract, provider, roundId, 'finalized');
}

function verifyTerms(config, source, round, state) {
  if (round.network !== BigInt(config.canopyNetwork) || round.chain !== BigInt(config.canopyChain)) {
    throw new Error('Wrong Canopy destination');
  }
  if (!state) return;
  const terms = state.terms;
  if (terms.source !== base64(source) || ['first', 'second', 'stake', 'expiry'].some(k => terms[k] !== round[k])) {
    throw new Error('Canopy escrow differs from EVM contract terms');
  }
}

async function relayStep({ config, source, contract, provider, ledger, roundId, getClient, onWinnerPublished }) {
  const state = await ledger.state();
  if (state && state.status !== 'OPEN') return state.status;
  const height = await ledger.height();
  if (state && height >= BigInt(state.terms.expiry)) return 'waiting for refund commit';
  const round = await confirmedRound(contract, provider, roundId);
  if (!round) return 'waiting for round confirmation';
  verifyTerms(config, source, round, state);
  if (!state) {
    if (height >= BigInt(round.expiry)) return 'EXPIRED';
    const { first, second, stake, expiry } = round;
    await ledger.send('openAuction', { first, second, stake, expiry });
    return 'opening escrow';
  }
  if (state.deposits !== 3) return 'waiting for deposits';
  if (round.winner !== ZeroAddress) {
    // The publication block counts as one. Only a winner already present at head - 4 qualifies.
    const checkpoint = round.blockNumber - payoutConfirmations + 1;
    if (checkpoint < 0) return 'waiting for winner confirmations';
    const result = await readRound(contract, provider, roundId, checkpoint);
    if (!result || result.winner !== round.winner) return 'waiting for winner confirmations';
    verifyTerms(config, source, result, state);
    // Discard this observation if a reorg replaced the head during the checkpoint reads.
    const head = await provider.send('eth_getBlockByNumber', [toQuantity(round.blockNumber), false]);
    if (head?.hash !== round.blockHash) return 'waiting for winner confirmations';
    await ledger.send('settleAuction', { winner: base64(result.winner), finalizedBlock: base64(result.blockHash) }, payoutMemo);
    return 'submitting winner';
  }
  const progress = await readProgress(contract, roundId);
  if (!progress.active) {
    await (await contract.activate(...(roundId ? [roundId] : []))).wait();
    return 'bidding enabled';
  }
  if (progress.winner !== ZeroAddress) return 'waiting for winner confirmations';
  if (progress.submitted.every(Boolean)) {
    const receipt = await publishWinner(contract, await getClient(), roundId);
    onWinnerPublished?.(receipt);
    return 'winner published';
  }
  return 'waiting for bids';
}

async function relay(ctx) {
  let previous;
  for (;;) {
    try {
      const status = await relayStep(ctx);
      if (status !== previous) console.log(status);
      previous = status;
      if (['SETTLED', 'REFUNDED', 'EXPIRED'].includes(status)) return;
      // Wait for a commit before rebroadcasting after an RPC or process interruption.
      if (status === 'opening escrow' || status === 'submitting winner') {
        for (let i = 0; i < 15; i++) {
          await sleep(2000);
          const state = await ctx.ledger.state();
          if (state && (status === 'opening escrow' || state.status !== 'OPEN')) break;
        }
      } else {
        await sleep(5000);
      }
    } catch (err) {
      console.error('Relay retry:', err.shortMessage || err.message);
      await sleep(10000);
    }
  }
}

module.exports = { payoutConfirmations, payoutMemo, canopy, confirmedRound, finalizedRound, verifyTerms, relayStep, relay, sourceKey, base64 };
