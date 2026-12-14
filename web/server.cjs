const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const {
  Wallet,
  Contract,
  JsonRpcProvider,
  parseEther,
  formatEther,
  getAddress,
  ZeroAddress,
  keccak256,
  isHexString,
} = require('ethers');
const { arbSepolia } = require('@cofhe/sdk/chains');
const { createCofheClient, createCofheConfig } = require('@cofhe/sdk/node');
const { Ethers6Adapter } = require('@cofhe/sdk/adapters');
const { payoutReceipt } = require('../receipt.cjs');
const { relayStep, canopy, sourceKey, base64, confirmedRound, verifyTerms } = require('../bridge.cjs');
const artifact = require('../artifacts/contracts/SealedBid.sol/SealedBid.json');

const { artifact: sharedArtifact, prepareRound, confirmsRound, readProgress, verifySharedCode } = require('../rounds.cjs');
const deployment = require('../deployments/arbitrum-sepolia.json');
const sharedAddress = getAddress(process.env.SHARED_AUCTION_ADDRESS || deployment.address);

const root = path.resolve(__dirname, '..');
const canopyDir = path.resolve(process.env.CANOPY_DEMO_DIR || path.join(root, '.cache/web-canopy'));
const cfg = JSON.parse(fs.readFileSync(path.join(canopyDir, 'network.json')));
const dir = path.resolve(process.env.WEB_DEMO_DIR || path.join(root, '.cache/testnet'));
fs.mkdirSync(dir, { mode: 0o700, recursive: true });
const walletFile = path.join(dir, 'wallets.json');
if (!fs.existsSync(walletFile)) {
  fs.writeFileSync(
    walletFile,
    JSON.stringify(Array.from({ length: 3 }, () => Wallet.createRandom().privateKey)),
    { mode: 0o600, flag: 'wx' },
  );
}
const provider = new JsonRpcProvider('https://sepolia-rollup.arbitrum.io/rpc');
const [operator, ...players] = JSON.parse(fs.readFileSync(walletFile)).map(
  (key) => new Wallet(key, provider),
);
const roles = ['Alice', 'Bob'];
const recipients = roles.map((role) => cfg.players[role]);
const stake = '1000000';
const budget = parseEther('0.003');
const key = (role) => path.join(canopyDir, role + '.key');
const file = path.join(dir, 'round.json');
let round = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : null;
function save() {
  fs.writeFileSync(file + '.next', JSON.stringify(round), { mode: 0o600 });
  fs.renameSync(file + '.next', file);
}
let client;
async function getClient() {
  if (!client) {
    const next = createCofheClient(createCofheConfig({ supportedChains: [arbSepolia] }));
    const { publicClient, walletClient } = await Ethers6Adapter(provider, operator);
    await next.connect(publicClient, walletClient);
    client = next;
  }
  return client;
}
const recordId = record => record.roundId || record.address;
function context(record = round) {
  if (record.canopyRelay !== cfg.players.relay || record.recipients?.join() !== recipients.join()) {
    throw Error('Select the Canopy data directory used when this round was opened.');
  }
  const source = sourceKey(arbSepolia.id, recordId(record));
  return {
    config: cfg,
    source,
    confirmedPayout: record.confirmedPayout === true,
    provider,
    roundId: record.roundId,
    contract: new Contract(record.address, record.roundId ? sharedArtifact.abi : artifact.abi, operator),
    ledger: canopy(cfg, source, key('relay')),
    getClient,
  };
}

const archive = path.join(dir, 'rounds');
fs.mkdirSync(archive, { recursive: true, mode: 0o700 });
function archivePath(address, suffix) {
  return path.join(archive, address.toLowerCase() + suffix + '.json');
}
function writeArchive(file, value) {
  fs.writeFileSync(file + '.next', JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(file + '.next', file);
}
function remember(record) {
  const { address, roundId, canopyRelay, recipients } = record;
  writeArchive(archivePath(recordId(record), ''), { address, roundId, canopyRelay, recipients,
    openingHash: record.receipts.creation || record.receipts.deployment });
}
if (round) remember(round);

const pendingReceipts = new Map();
async function readReceipt(address) {
  const file = archivePath(address, '-receipt');
  if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file));
  const metadata = archivePath(address, '');
  if (!fs.existsSync(metadata)) throw Error('Unknown demo round.');
  if (!pendingReceipts.has(file)) {
    const record = JSON.parse(fs.readFileSync(metadata));
    const work = payoutReceipt(context(record), record.openingHash || record.deployment).then(receipt => {
      writeArchive(file, receipt);
      return receipt;
    }).finally(() => pendingReceipts.delete(file));
    pendingReceipts.set(file, work);
  }
  return pendingReceipts.get(file);
}

let relayMessage = '',
  relayError = '',
  chainChecked = 0;
let pendingOperations = 0,
  operations = Promise.resolve();
function serialize(operation) {
  pendingOperations++;
  const result = operations.then(operation).finally(() => {
    pendingOperations--;
  });
  operations = result.catch(() => {});
  return result;
}
async function checkChain() {
  const network = await provider.getNetwork();
  if (network.chainId !== BigInt(arbSepolia.id)) throw Error('Expected Arbitrum Sepolia.');
  if (Date.now() - chainChecked < 60000) return;
  const book = new Contract(
    '0xC0F4e00E531a2B086492Ae3DCC1515038307196b',
    ['function getTm(uint256) view returns(address)'],
    provider,
  );
  const manager = await book.getTm(1);
  if (manager === ZeroAddress || (await provider.getCode(manager)) === '0x')
    throw Error('CoFHE Task Manager unavailable.');
  await verifySharedCode(provider, sharedAddress);
  chainChecked = Date.now();
}
async function openingProgress(record) {
  const hash = record.receipts.creation || record.receipts.deployment;
  const receipt = await provider.getTransactionReceipt(hash);
  return { includedBlock: receipt?.blockNumber ?? null };
}
async function state() {
  const record = round;
  const ctx = record && context(record);
  const [balance, height, escrow, block, code] = await Promise.all([
    provider.getBalance(operator.address),
    canopy(cfg, '0x', key('relay')).height(),
    ctx?.ledger.state(),
    provider.getBlockNumber(),
    ctx ? provider.getCode(record.address) : Promise.resolve('0x'),
    checkChain(),
  ]);
  const live = code !== '0x';
  const expected = record?.roundId ? sharedArtifact : artifact;
  if (live && code.toLowerCase() !== expected.deployedBytecode.toLowerCase()) throw Error('Unexpected auction contract code.');
  const progress = live ? await readProgress(ctx.contract, ctx.roundId)
    : { exists: false, active: false, submitted: [false, false], winner: ZeroAddress };
  const status = record?.failed
    ? 'FAILED'
    : escrow?.status || (record && BigInt(height) >= BigInt(record.expiry) ? 'EXPIRED' : null);
  return {
    operator: operator.address,
    players: players.map((p) => p.address),
    balance: formatEther(balance),
    funded: balance >= budget,
    height: String(height),
    block,
    contract: record?.address || null,
    roundId: record?.roundId || null,
    sharedContract: sharedAddress,
    previewContract: record?.address || sharedAddress,
    expiry: record?.expiry || null,
    opening: record && !status ? await openingProgress(record) : null,
    status,
    deposits: escrow?.deposits || 0,
    bids: progress.submitted,
    roundPresent: progress.exists,
    active: progress.active,
    winner: escrow?.winner ? roles[recipients.map(base64).indexOf(escrow.winner)] : null,
    published: progress.winner !== ZeroAddress,
    publishedWinner: progress.winner === ZeroAddress ? null : roles[recipients.map(base64).indexOf(base64(progress.winner))],
    confirmedPayout: record?.confirmedPayout === true,
    receipts: record?.receipts || {},
    payout: record && fs.existsSync(archivePath(recordId(record), '-receipt'))
      ? JSON.parse(fs.readFileSync(archivePath(recordId(record), '-receipt'))) : null,
    relayMessage,
    relayError,
    finalizedBlock: !record?.confirmedPayout && escrow?.finalizedBlock ? '0x' + Buffer.from(escrow.finalizedBlock, 'base64').toString('hex') : null,
    resultBlock: escrow?.finalizedBlock
      ? '0x' + Buffer.from(escrow.finalizedBlock, 'base64').toString('hex')
      : null,
  };
}
async function createRound(s, previousRound) {
  if ((round ? recordId(round) : null) !== previousRound) throw Error('Refresh to select the current round.');
  if (round && !['SETTLED', 'REFUNDED', 'EXPIRED', 'FAILED'].includes(s.status))
    throw Error('A round is already in progress.');
  if (!s.funded) throw Error('Fund the demo gas wallet with 0.003 Arbitrum Sepolia ETH.');
  const expiry = String(BigInt(s.height) + 16000n);
  const shared = new Contract(sharedAddress, sharedArtifact.abi, operator);
  const { roundId, tx } = await prepareRound(shared, operator.address, [
    players.map(p => p.address), recipients, cfg.canopyNetwork, cfg.canopyChain, stake, expiry,
  ]);
  const populated = await operator.populateTransaction(tx);
  const raw = await operator.signTransaction(populated);
  round = {
    canopyRelay: cfg.players.relay,
    recipients,
    address: sharedAddress,
    roundId,
    expiry,
    raw,
    receipts: { creation: keccak256(raw) },
  };
  relayMessage = '';
  relayError = '';
  save(); // Persist the signed round creation before broadcast so an interrupted request can resume.
  remember(round);
  await provider.broadcastTransaction(raw);
}
async function act(action, data) {
  const s = await state();
  if (action === 'create') return createRound(s, data.previousRound);
  if (!round || data.contract !== round.address || (data.roundId || null) !== (round.roundId || null))
    throw Error('Refresh to select a current participant.');
  if (s.status !== 'OPEN' || BigInt(s.height) >= BigInt(round.expiry))
    throw Error('Wait for an open Canopy escrow.');
  if (action === 'confirm-payout') {
    if (!s.publishedWinner || !s.active || s.deposits !== 3 || !s.bids.every(Boolean))
      throw Error('Wait for the auction contract to publish the winner.');
    round.confirmedPayout = true;
    save();
    await tick();
    return;
  }
  const slot = data.slot;
  if (![0, 1].includes(slot)) throw Error('Select a current participant.');
  const { source, contract, ledger: escrowLedger } = context();
  const [confirmed, escrow] = await Promise.all([
    confirmedRound(contract, provider, round.roundId), escrowLedger.state(),
  ]);
  if (!confirmed || escrow?.status !== 'OPEN') throw Error('Waiting for the current EVM round and Canopy escrow.');
  verifyTerms(cfg, source, confirmed, escrow);
  if (action === 'join') {
    if (s.deposits & (1 << slot)) throw Error('This stake is already locked.');
    const ledger = canopy(cfg, source, key(roles[slot]));
    if (ledger.address().toLowerCase() !== recipients[slot].toLowerCase())
      throw Error('Unexpected Canopy signer.');
    await ledger.send('joinAuction', { player: base64(recipients[slot]), stake });
    for (let i = 0; i < 20; i++) {
      if ((await ledger.state())?.deposits & (1 << slot)) return;
      await sleep(500);
    }
    throw Error('Deposit broadcast. Waiting for Canopy confirmation.');
  }
  if (action !== 'bid' || !s.active || s.deposits !== 3 || s.bids[slot])
    throw Error('Bidding is unavailable for this participant.');
  if (!isHexString(data.handle, 32) || !isHexString(data.proof, 65))
    throw Error('Expected a ciphertext handle and verifier signature.');
  const wallet = players[slot],
    allowance = parseEther('0.0006');
  const balance = await provider.getBalance(wallet.address);
  if (balance < allowance)
    await (await operator.sendTransaction({ to: wallet.address, value: allowance - balance })).wait();
  const tx = await contract.connect(wallet).bid(...(round.roundId ? [round.roundId] : []), data.handle, data.proof);
  round.receipts['bid' + slot] = tx.hash;
  save();
  await tx.wait();
}
async function tick() {
  if (!round || round.finished) return;
  try {
    await checkChain();
    if (round.raw) {
      const hash = round.receipts.creation || round.receipts.deployment;
      const receipt = await provider.getTransactionReceipt(hash);
      if (!receipt) {
        if (!(await provider.getTransaction(hash)))
          await provider.broadcastTransaction(round.raw);
        return;
      }
      if (!receipt.status || (round.roundId && !confirmsRound(context().contract, round.roundId, receipt))) {
        round.finished = true;
        round.failed = true;
      }
      delete round.raw;
      save();
      if (round.failed) throw Error('Could not confirm the round opening.');
    }
    relayMessage = await relayStep({
      ...context(),
      onWinnerPublished(receipt) {
        round.receipts.publication = receipt.hash;
        save();
      },
    });
    relayError = '';
    if (relayMessage === 'SETTLED') await readReceipt(recordId(round));
    if (['SETTLED', 'REFUNDED', 'EXPIRED'].includes(relayMessage)) {
      round.finished = true;
      save();
    }
  } catch (err) {
    relayError = err.shortMessage || err.message;
  }
}

const port = Number(process.env.PORT || 4173);
const origin = 'http://127.0.0.1:' + port;
const mime = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
};
function uiRevision() {
  const hash = createHash('sha256');
  for (const file of ['index.html', 'app.js', 'style.css']) {
    hash.update(fs.readFileSync(path.join(__dirname, file)));
  }
  return hash.digest('hex');
}

const json = (res, code, body) => {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};
http
  .createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers.host !== new URL(origin).host)
      return json(res, 403, { error: 'Use the local demo URL.' });
    const url = req.url;
    try {
      const receiptRoute = /^\/api\/receipts\/(0x[a-fA-F0-9]{40})$/.exec(url);
      if (req.method === 'GET' && receiptRoute) return json(res, 200, await readReceipt(receiptRoute[1]));
      if (req.method === 'GET' && url === '/api/state') return json(res, 200, { ...await state(), uiRevision: uiRevision() });
      if (req.method === 'POST' && ['/api/create', '/api/join', '/api/bid', '/api/confirm-payout'].includes(url)) {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json')
          return json(res, 403, { error: 'Use the demo interface.' });
        let body = '';
        for await (const part of req) {
          body += part;
          if (body.length > 2048) throw Error('Request too large.');
        }
        if (pendingOperations > 2)
          return json(res, 409, { error: 'A transaction is already queued. Wait for confirmation.' });
        await serialize(() => act(url.slice(5), JSON.parse(body)));
        return json(res, 200, { ok: true });
      }
      if (req.method !== 'GET') return json(res, 404, {});
      let target;
      if (['/', '/app.js', '/style.css', '/brand/canopy.svg', '/brand/fhenix.svg'].includes(url))
        target = path.join(__dirname, url === '/' ? 'index.html' : url.slice(1));
      if (/^\/crypto\/(?:[\w-]+\/)*[\w.-]+\.(js|wasm)$/.test(url))
        target = path.join(root, '.cache/web-assets', url.slice(8));
      if (!target || !fs.existsSync(target)) return json(res, 404, {});
      res.setHeader('Content-Type', mime[path.extname(target)]);
      if (url === '/') {
        const html = fs.readFileSync(target, 'utf8');
        return res.end(html.replace('__UI_REVISION__', uiRevision()));
      }
      fs.createReadStream(target).pipe(res);
    } catch (err) {
      json(res, 400, { error: err.shortMessage || err.message });
    }
  })
  .listen(port, '127.0.0.1', () => console.log('Sealed-bid auction at ' + origin));
setInterval(() => {
  if (round && !round.finished && !pendingOperations) serialize(tick);
}, 7000);
