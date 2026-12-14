const assert = require('node:assert/strict');
const hre = require('hardhat');
const { Encryptable } = require('@cofhe/sdk');
const { submitBid, publishWinner } = require('../client.cjs');
const { finalizedRound, sourceKey, base64, relayStep, confirmedPayoutMemo } = require('../bridge.cjs');
const { confirmsRound } = require('../rounds.cjs');

describe('shared sealed rounds', function () {
  it('opens and accepts bids at inclusion, then pays only from a finalized result', async function () {
    const [operator, alice, bob] = await hre.ethers.getSigners();
    const shared = await hre.ethers.deployContract('SealedRounds');
    await shared.waitForDeployment();
    const rpc = hre.ethers.provider;
    let checkpoint = await rpc.getBlock('latest');
    const provider = {
      getBlock: tag => tag === 'finalized' ? checkpoint : rpc.getBlock(tag),
      send: (method, params) => rpc.send(method, params),
    };
    const salt = hre.ethers.id('early opening');
    const roundId = await shared.roundIdFor(operator.address, salt);
    const players = [alice.address, bob.address];
    const source = sourceKey(421614, roundId);
    let state = null;
    const messages = [];
    const ledger = {
      height: async () => 1n,
      state: async () => state,
      send: async (type, fields) => messages.push({ type, fields }),
    };
    const aliceClient = await hre.cofhe.createClientWithBatteries(alice);
    const ctx = { config: { canopyNetwork: 1, canopyChain: 1 }, source, contract: shared,
      provider, roundId, ledger, getClient: () => aliceClient };
    assert.equal(await relayStep(ctx), 'waiting for round confirmation');
    const creation = await (await shared.createRound(salt, players, players, 1, 1, 1000000, 1000)).wait();
    assert.equal(await relayStep(ctx), 'opening escrow');
    const terms = { first: base64(alice.address), second: base64(bob.address), stake: '1000000', expiry: '1000' };
    assert.deepEqual(messages, [{ type: 'openAuction', fields: terms }]);
    state = { status: 'OPEN', deposits: 3, terms: { ...terms, source: base64(source) } };
    assert.equal(await relayStep(ctx), 'bidding enabled');
    await submitBid(shared.connect(alice), aliceClient, 19n, roundId);
    await submitBid(shared.connect(bob), await hre.cofhe.createClientWithBatteries(bob), 27n, roundId);
    assert.equal(await relayStep(ctx), 'winner published');
    assert.equal(await relayStep(ctx), 'waiting for result finality');
    checkpoint = await rpc.getBlock(creation.blockNumber);
    assert.equal(await relayStep(ctx), 'waiting for result finality');
    assert.equal(messages.length, 1);
    const fastMessages = [];
    const fastLedger = { ...ledger, send: async (...args) => fastMessages.push(args) };
    assert.equal(await relayStep({ ...ctx, ledger: fastLedger, confirmedPayout: true }), 'submitting winner');
    assert.deepEqual(fastMessages, [['settleAuction', { winner: base64(bob.address),
      finalizedBlock: base64((await rpc.getBlock('latest')).hash) }, confirmedPayoutMemo]]);
    checkpoint = await rpc.getBlock('latest');
    await rpc.send('evm_mine', []);
    assert.equal(await relayStep(ctx), 'submitting winner');
    assert.deepEqual(messages[1], { type: 'settleAuction', fields: {
      winner: base64(bob.address), finalizedBlock: base64(checkpoint.hash),
    } });
  });

  it('isolates two concurrent operators, inputs, results and escrow identifiers', async function () {
    const [operator, other, alice, bob] = await hre.ethers.getSigners();
    const shared = await hre.ethers.deployContract('SealedRounds');
    const players = [alice.address, bob.address];
    const salt = hre.ethers.id('same salt from two operators');
    const terms = [salt, players, players, 1, 1, 1000000, 1000];
    const a = await shared.roundIdFor(operator.address, salt);
    const b = await shared.roundIdFor(other.address, salt);
    assert.notEqual(sourceKey(421614, a), sourceKey(421614, b));
    const opened = await (await shared.createRound(...terms)).wait();
    assert.ok(confirmsRound(shared, a, opened));
    assert.ok(!confirmsRound(shared, b, opened));
    await shared.connect(other).createRound(...terms);
    await assert.rejects(shared.createRound(...terms));
    await assert.rejects(shared.activate(b));
    await shared.activate(a);
    await shared.connect(other).activate(b);
    const ac = await hre.cofhe.createClientWithBatteries(alice);
    const bc = await hre.cofhe.createClientWithBatteries(bob);
    const [handle, proof] = await ac.encryptInputs([Encryptable.uint64(19n)])
      .setConsumingContract(await shared.getAddress()).execute();
    await shared.connect(alice).bid(a, handle, proof);
    await assert.rejects(shared.connect(alice).bid(b, handle, proof));
    await assert.rejects(shared.connect(other).bid(b, handle, proof));
    assert.deepEqual(Array.from((await shared.getRound(b)).submitted), [false, false]);
    await submitBid(shared.connect(bob), bc, 27n, a);
    await submitBid(shared.connect(alice), ac, 32n, b);
    await submitBid(shared.connect(bob), bc, 12n, b);
    const resultA = await ac.decryptForTx((await shared.getRound(a)).secondWins).withoutACP().execute();
    await assert.rejects(shared.publish(b, true, resultA.signature));
    await publishWinner(shared, ac, a);
    assert.equal((await shared.getRound(b)).winner, hre.ethers.ZeroAddress);
    await publishWinner(shared, bc, b);
    assert.equal((await finalizedRound(shared, hre.ethers.provider, a)).winner, bob.address.toLowerCase());
    assert.equal((await finalizedRound(shared, hre.ethers.provider, b)).winner, alice.address.toLowerCase());
    assert.equal((await shared.queryFilter(shared.filters.Result(a, bob.address))).length, 1);
    assert.equal((await shared.queryFilter(shared.filters.Result(b, bob.address))).length, 0);
  });
});
