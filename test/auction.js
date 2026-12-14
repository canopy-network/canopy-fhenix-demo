const assert = require('node:assert/strict');
const hre = require('hardhat');
const { prepareRound } = require('../rounds.cjs');
const { payoutReceipt } = require('../receipt.cjs');
const { submitBid, publishWinner } = require('../client.cjs');
const { finalizedRound, sourceKey, relayStep, canopy, base64 } = require('../bridge.cjs');
const { setTimeout: sleep } = require('node:timers/promises');

async function deploy() {
  const [operator, first, second] = await hre.ethers.getSigners();
  const wallets = [first.address, second.address];
  const auction = await hre.ethers.deployContract('SealedBid', [wallets, wallets, 1, 1, 50000, 500], operator);
  await auction.waitForDeployment();
  return { auction, first, second };
}
const client = signer => hre.cofhe.createClientWithBatteries(signer);

describe('sealed comparison', function () {
  for (const [a, b, winner] of [[0n, 0n, 0], [4n, 9n, 1], [(1n << 64n) - 1n, 3n, 0]]) {
    it('reveals the correct recipient for ' + a + ' vs ' + b, async function () {
      const { auction, first, second } = await deploy();
      const firstClient = await client(first);
      const secondClient = await client(second);
      await assert.rejects(auction.connect(first).activate());
      await assert.rejects(auction.publish(false, '0x'));
      await (await auction.activate()).wait();
      const receipt = await submitBid(auction.connect(second), secondClient, b);
      const tx = await hre.ethers.provider.getTransaction(receipt.hash);
      const [input] = auction.interface.decodeFunctionData("bid", tx.data);
      const acl = await hre.cofhe.mocks.getMockACL();
      assert.equal(await acl.globalAllowed(input), false);
      await assert.rejects(submitBid(auction.connect(second), secondClient, b));
      assert.equal(await auction.secondWins(), hre.ethers.ZeroHash);
      await submitBid(auction.connect(first), firstClient, a);
      assert.equal(await acl.globalAllowed(await auction.secondWins()), true);
      assert.equal(await acl.globalAllowed(input), false);
      const proof = await firstClient.decryptForTx(await auction.secondWins()).withoutACP().execute();
      await assert.rejects(auction.publish(proof.decryptedValue === 0n, proof.signature));
      await publishWinner(auction, firstClient);
      assert.equal(await auction.winner(), [first.address, second.address][winner].toLowerCase());
      await assert.rejects(auction.publish(Boolean(winner), proof.signature));
      const round = await finalizedRound(auction, hre.ethers.provider);
      assert.equal(round.winner, await auction.winner());
    });
  }
});

// Opt-in integration against a disposable, separately running Canopy node.
// Use three dedicated funded BLS keys; see README for environment variables.
(process.env.CANOPY_E2E === '1' ? describe : describe.skip)('Canopy settlement', function () {
  this.timeout(240000);
  const cfg = { canopyNetwork: 1, canopyChain: 1, fee: '10000',
    canopyRpc: process.env.CANOPY_RPC, pluginRpc: process.env.PLUGIN_RPC };
  const keys = [process.env.RELAYER_KEY, process.env.FIRST_KEY, process.env.SECOND_KEY];
  const recipients = () => keys.slice(1).map(key => canopy(cfg, '0x', key).address());
  async function balance(address) {
    const r = await fetch(new URL('/v1/query/account', cfg.canopyRpc), { method: 'POST',
      body: JSON.stringify({ address: address.slice(2) }) });
    assert.ok(r.ok); return BigInt((await r.json()).amount);
  }
  async function until(fn) {
    for (let i = 0; i < 200; i++) { if (await fn()) return; await sleep(500); }
    throw new Error('Timed out waiting for committed Canopy state');
  }
  let auction;
  before(async () => {
    auction = await hre.ethers.deployContract('SealedRounds');
    await auction.waitForDeployment();
  });
  async function setup(blocks, expiry) {
    const players = recipients();
    const height = await canopy(cfg, '0x', keys[0]).height();
    const [operator, first, second] = await hre.ethers.getSigners();
    const { roundId, tx } = await prepareRound(auction, operator.address, [
      [first.address, second.address], players, 1, 1, 50000, expiry ?? height + blocks,
    ]);
    const creation = await (await operator.sendTransaction(tx)).wait();
    const provider = hre.ethers.provider;
    const source = sourceKey((await provider.getNetwork()).chainId, roundId);
    const ledgers = keys.map(key => canopy(cfg, source, key));
    const [ledger] = ledgers;
    const ctx = { config: cfg, source, provider, roundId, contract: auction, ledger, getClient: () => client(first) };
    assert.equal(await relayStep(ctx), 'opening escrow');
    await until(() => ledger.state());
    async function join(slot) {
      await ledgers[slot + 1].send('joinAuction', { player: base64(players[slot]), stake: '50000' });
      await until(async () => (await ledger.state()).deposits & (1 << slot));
    }
    return { ctx, ledger, players, auction, first, second, join, creation };
  }
  for (const policy of ['finalized', 'confirmed']) {
    it('pays the verified winner once and records ' + policy + ' settlement', async function () {
      const { ctx, ledger, players, auction, first, second, join, creation } = await setup(150n);
      const before = await Promise.all(players.map(balance));
      await join(0); await join(1);
      assert.deepEqual(await Promise.all(players.map(balance)), before.map(n => n - 60000n));
      assert.equal(await relayStep(ctx), 'bidding enabled');
      await submitBid(auction.connect(first), await client(first), 19n, ctx.roundId);
      await submitBid(auction.connect(second), await client(second), 27n, ctx.roundId);
      assert.equal(await relayStep(ctx), 'winner published');
      ctx.confirmedPayout = policy === 'confirmed';
      assert.equal(await relayStep(ctx), 'submitting winner');
      await until(async () => (await ledger.state()).status === 'SETTLED');
      assert.equal(await relayStep(ctx), 'SETTLED');
      assert.deepEqual(await Promise.all(players.map(balance)), [before[0] - 60000n, before[1] + 40000n]);
      const config = { ...cfg, players: { relay: ledger.address() } };
      let proof;
      await until(async () => {
        const settlement = await ledger.state();
        if (!settlement?.finalizedBlock) return false;
        try { proof = await payoutReceipt({ ...ctx, config }, creation.hash); }
        catch (err) {
          if (/Awaiting (indexed|the post-settlement)/.test(err.message)) return false;
          throw err;
        }
        return true;
      });
      assert.equal(proof.settlementPolicy, policy);
      assert.equal(proof.resultBlock, hre.ethers.hexlify(Buffer.from((await ledger.state()).finalizedBlock, 'base64')));
      assert.equal(proof.finalizedBlock, policy === 'confirmed' ? undefined : proof.resultBlock);
      assert.equal(proof.roundId, ctx.roundId);
      assert.equal(proof.creationHash, creation.hash);
      assert.equal(proof.canopy.before.microCNPY, String(before[1] - 60000n));
      assert.equal(proof.canopy.after.microCNPY, String(before[1] + 40000n));
      assert.equal(proof.canopy.relayerFeeMicroCNPY, cfg.fee);
      assert.match(proof.canopy.transactionHash, /^[0-9a-f]{64}$/);
      const published = await ctx.provider.getTransactionReceipt(proof.winnerPublicationHash);
      assert.equal(published.to, await auction.getAddress());
    });
  }
  it('refunds partial and fully funded auctions sharing an expiry with the relay stopped', async function () {
    const partial = await setup(18n);
    const expiry = (await partial.auction.getRound(partial.ctx.roundId)).expiry;
    const full = await setup(0n, expiry);
    const before = await Promise.all(full.players.map(balance));
    await partial.join(0);
    await full.join(0);
    await full.join(1);
    assert.deepEqual(await Promise.all(full.players.map(balance)), [before[0] - 120000n, before[1] - 60000n]);
    for (const { ledger } of [partial, full]) {
      await until(async () => (await ledger.state()).status === 'REFUNDED');
    }
    assert.deepEqual(await Promise.all(full.players.map(balance)), [before[0] - 20000n, before[1] - 10000n]);
  });
});
