const assert = require('node:assert/strict');
const hre = require('hardhat');
const { Encryptable } = require('@cofhe/sdk');
const { submitBid, publishWinner } = require('../client.cjs');
const { finalizedRound, sourceKey } = require('../bridge.cjs');
const { confirmsRound } = require('../rounds.cjs');

describe('shared sealed rounds', function () {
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
