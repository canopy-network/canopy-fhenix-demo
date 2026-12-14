const $ = (id) => document.getElementById(id);
const names = ['Alice', 'Bob'];
const explorer = 'https://sepolia.arbiscan.io';
let current,
  pending = false,
  viewKey = '',
  polling = false,
  previewing = false;
function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function button(text, fn, className) {
  const node = element('button', text, className);
  node.type = 'button';
  node.onclick = fn;
  return node;
}
function link(label, href, className) {
  const node = element('a', label, className);
  node.href = href;
  node.target = '_blank';
  node.rel = 'noopener noreferrer';
  return node;
}
async function api(action, body) {
  const options = body
    ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
    : {};
  const response = await fetch('/api/' + action, options);
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Request failed.');
  return result;
}
async function transaction(action, payload, progress) {
  if (pending) return;
  pending = true;
  $('message').textContent = progress;
  for (const b of $('controls').querySelectorAll('button,input')) b.disabled = true;
  try {
    await api(action, await payload());
    $('message').textContent =
      action === 'create'
        ? 'Round creation broadcast. Waiting for public testnet finality.'
        : 'Transaction confirmed.';
  } catch (err) {
    $('message').textContent = err.message;
  } finally {
    pending = false;
    viewKey = '';
    await refresh();
  }
}
function scoreForm(slot, s) {
  const form = element('form');
  const id = 'score' + slot;
  const label = element('label', names[slot] + '’s private score');
  label.htmlFor = id;
  const input = element('input');
  input.type = 'password';
  input.id = id;
  input.inputMode = 'numeric';
  input.autocomplete = 'off';
  input.required = true;
  input.maxLength = 20;
  input.placeholder = slot ? 'e.g. 27' : 'e.g. 19';
  const row = element('div', undefined, 'inputrow');
  row.append(input, element('button', 'Encrypt & submit'));
  form.append(label, row);
  form.onsubmit = (e) => {
    e.preventDefault();
    transaction(
      'bid',
      async () => {
        const { encryptBid } = await import('/crypto/encrypt.js');
        const encrypted = await encryptBid(input.value, s.players[slot], s.contract);
        input.value = '';
        $('message').textContent = 'Submitting ciphertext to Arbitrum Sepolia…';
        return { slot, contract: s.contract, roundId: s.roundId, ...encrypted };
      },
      'Encrypting in this browser and requesting a verifier signature…',
    );
  };
  return form;
}
function control(s) {
  const controls = $('controls');
  const done = ['SETTLED', 'REFUNDED', 'EXPIRED', 'FAILED'].includes(s.status);
  const key = [
    s.contract,
    s.roundId,
    s.funded,
    s.status,
    s.opening?.includedBlock,
    s.opening?.finalizedThrough,
    s.deposits,
    s.active,
    s.bids.join(),
    s.published,
    s.winner,
    !s.contract || done ? s.balance : '',
  ].join('/');
  if (key === viewKey || pending) return;
  viewKey = key;
  controls.replaceChildren();
  function describe(phase, title, text) {
    $('phase').textContent = phase;
    $('title').textContent = title;
    $('instruction').textContent = text;
  }
  if ((done || !s.contract) && (s.funded || done)) {
    if (s.status === 'SETTLED')
      describe(
        'Settled',
        s.winner + ' won 2 test CNPY',
        'Canopy committed the payout. Both bid values remain private.',
      );
    else if (s.status === 'FAILED')
      describe(
        'Reverted',
        'Round opening failed',
        'The EVM did not confirm the round opening. The receipt contains the transaction details.',
      );
    else if (done)
      describe(
        'Expired',
        s.status === 'REFUNDED' ? 'Canopy refunded the deposits' : 'The round expired',
        'The Canopy settlement deadline has passed.',
      );
    else
      describe(
        'Ready',
        'Create a live round',
        'Your local gas wallet opens a round on the shared Arbitrum Sepolia contract. Its unique round ID links both bids to your Canopy escrow.',
      );
    if (s.funded)
      controls.append(
        button(done ? 'Create another round' : 'Create round', () =>
          transaction('create', () => ({ previousRound: s.roundId || s.contract }), 'Signing the round creation…'),
        ),
      );
    if (s.funded) return;
  }
  if ((!s.contract || done) && !s.funded) {
    if (!done)
      describe(
        'Awaiting gas',
        'Fund the demo wallet',
        'Send 0.003 test ETH on Arbitrum Sepolia to cover round creation and both players’ gas. This screen updates when it arrives.',
      );
    const panel = element('div', undefined, 'address');
    panel.append(
      element(
        'small',
        'Gas wallet · ' +
          Number(s.balance).toLocaleString(undefined, { maximumFractionDigits: 6 }) +
          ' test ETH',
      ),
      element('code', s.operator),
    );
    const buttons = element('div', undefined, 'buttons');
    buttons.append(
      link('Open faucet ↗', 'https://www.alchemy.com/faucets/arbitrum-sepolia', 'button'),
      button(
        'Copy address',
        async (e) => {
          try {
            await navigator.clipboard.writeText(s.operator);
            e.target.textContent = 'Copied';
          } catch {
            $('message').textContent = 'Select the address above to copy it.';
          }
        },
        'light',
      ),
    );
    controls.append(panel, buttons);
    return;
  }
  if (!s.status) {
    const { includedBlock, finalizedThrough } = s.opening || {};
    if (includedBlock == null) {
      describe('Round creation', 'Waiting for Arbitrum Sepolia',
        'Your round transaction has been sent. Alice can lock her stake once the transaction is finalized and Canopy opens the escrow.');
    } else if (finalizedThrough == null || finalizedThrough < includedBlock) {
      const checkpoint = finalizedThrough == null ? '' : ' Arbitrum has finalized through block ' + finalizedThrough.toLocaleString() + '.';
      describe('EVM finality', 'Waiting for round finality',
        'Your round was included in Arbitrum block ' + includedBlock.toLocaleString() + '.' + checkpoint +
        ' Alice’s button unlocks automatically when Canopy opens the escrow.');
    } else {
      describe('Canopy escrow', 'Opening the escrow on Canopy',
        'Arbitrum finalized your round. Alice’s button unlocks when the escrow is confirmed on your local Canopy chain.');
    }
    const next = element('button', 'Lock 1 CNPY as Alice');
    next.type = 'button';
    next.disabled = true;
    next.setAttribute('aria-describedby', 'instruction');
    controls.append(next);
    return;
  }
  if (s.deposits !== 3) {
    const slot = s.deposits & 1 ? 1 : 0;
    describe(
      'Canopy escrow',
      'Lock ' + names[slot] + '’s stake',
      'Commit 1 test CNPY from ' +
        names[slot] +
        '’s local Canopy wallet. Bidding opens when both deposits are confirmed.',
    );
    controls.append(
      button('Lock 1 CNPY as ' + names[slot], () =>
        transaction(
          'join',
          () => ({ slot, contract: s.contract, roundId: s.roundId }),
          'Waiting for the Canopy deposit to commit…',
        ),
      ),
    );
    return;
  }
  if (!s.active) {
    describe(
      'Activating',
      'Both stakes are locked',
      'The operator is enabling encrypted bidding on the EVM contract.',
    );
    return;
  }
  if (!s.bids.every(Boolean)) {
    const slot = s.bids[0] ? 1 : 0;
    describe(
      'Private bids',
      'Bid as ' + names[slot],
      'Enter a whole-number score. A higher score wins the pot. The demo signer sends the encrypted bid from this player’s testnet wallet.',
    );
    controls.append(scoreForm(slot, s));
    return;
  }
  if (!s.published)
    describe(
      'CoFHE computation',
      'Comparing the sealed bids',
      'Fhenix computes the winner bit. The relayer requests its signed decryption and publishes it on Arbitrum Sepolia.',
    );
  else
    describe(
      'Settlement',
      'Waiting for the finalized winner',
      'Once the published result is final on Arbitrum Sepolia, the relayer submits it to Canopy for payout.',
    );
}
const cnpy = micro => {
  const value = BigInt(micro);
  const fraction = (value % 1000000n).toString().padStart(6, '0').replace(/0+$/, '');
  return (value / 1000000n).toString() + (fraction ? '.' + fraction : '');
};

function renderPayout(s) {
  const panel = $('payout');
  panel.replaceChildren();
  if (s.status !== 'SETTLED') return;
  const receiptURL = '/api/receipts/' + (s.roundId || s.contract);
  if (!s.payout) {
    panel.append(element('p', 'Reading the settlement transaction and balance snapshots…'),
      link('View settlement receipt ↗', receiptURL));
    return;
  }
  const receipt = s.payout, tx = receipt.canopy;
  const row = (label, value) => {
    const line = element('div', undefined, 'terms');
    line.append(element('span', label), element('strong', value));
    return line;
  };
  panel.append(element('h3', s.winner + '’s payout'),
    row('Before settlement', cnpy(tx.before.microCNPY) + ' CNPY'),
    row('After settlement', cnpy(tx.after.microCNPY) + ' CNPY'),
    row('Pot paid', cnpy(receipt.potMicroCNPY) + ' CNPY'),
    row('Settlement fee · paid by relayer', cnpy(tx.relayerFeeMicroCNPY) + ' CNPY'),
    link('Winner publication on Arbiscan ↗', explorer + '/tx/' + receipt.winnerPublicationHash),
    link('Canopy settlement · block ' + tx.blockHeight + ' ↗', receiptURL),
    element('code', tx.transactionHash, 'hash'));
}
function render(s) {
  control(s);
  const open = s.status === 'OPEN';
  $('amount').textContent = open ? String((s.deposits & 1) + ((s.deposits >> 1) & 1)) : '0';
  $('height').textContent = Number(s.height).toLocaleString();
  $('expiry').textContent = s.expiry ? Number(s.expiry).toLocaleString() : '—';
  $('people').replaceChildren(
    ...names.map((name, i) => {
      const row = element('div', undefined, 'player');
      const locked = !!(s.deposits & (1 << i));
      const status =
        s.status === 'SETTLED'
          ? name === s.winner
            ? 'Received the pot'
            : 'Round complete'
          : s.status === 'REFUNDED' && locked
            ? 'Stake returned'
            : s.bids[i]
              ? 'Bid sealed'
              : locked
                ? 'Stake locked'
                : 'Awaiting stake';
      row.append(element('strong', name), element('span', status));
      return row;
    }),
  );
  const links = [];
  if (s.roundId) links.push(element('small', 'Round ID'), element('code', s.roundId, 'hash'));
  links.push(link(s.contract && !s.roundId ? 'View auction contract ↗' : 'Shared auction contract ↗',
    explorer + '/address/' + (s.contract || s.sharedContract)));
  for (const [k, hash] of Object.entries(s.receipts).filter(([name]) => name !== 'publication' || !s.payout))
    links.push(
      link(
        { creation: 'Round creation', deployment: 'Deployment', bid0: 'Alice’s encrypted bid', bid1: 'Bob’s encrypted bid', publication: 'Winner publication on Arbiscan' }[k] +
          ' ↗',
        explorer + '/tx/' + hash,
      ),
    );
  if (s.finalizedBlock)
    links.push(link('Finalized result block ↗', explorer + '/block/' + s.finalizedBlock));
  $('links').replaceChildren(...links);
  renderPayout(s);
  $('preview-guide').querySelector('a').textContent = 'Go to Round Control · ' + $('title').textContent + ' ↑';
  $('previewButton').disabled = previewing;
  if (s.relayError && !pending) $('message').textContent = 'Relayer retrying · ' + s.relayError;
}
async function refresh() {
  if (polling) return;
  polling = true;
  try {
    current = await api('state');
    render(current);
  } catch (err) {
    current = null;
    viewKey = '';
    $('phase').textContent = 'Connection issue';
    $('title').textContent = 'Network connection interrupted';
    $('preview-guide').querySelector('a').textContent = 'Go to Round Control · Connection status ↑';
    $('instruction').textContent = err.message + ' · Retrying automatically.';
    $('controls').replaceChildren();
    $('previewButton').disabled = true;
  } finally {
    polling = false;
  }
}
$('preview').onsubmit = async (e) => {
  e.preventDefault();
  if (!current || previewing) return;
  const { players, previewContract } = current;
  previewing = true;
  $('previewButton').disabled = true;
  $('preview-guide').hidden = true;
  $('proof').textContent = 'Encrypting locally and contacting the Fhenix verifier…';
  try {
    const { encryptBid } = await import('/crypto/encrypt.js');
    const result = await encryptBid($('sample').value, players[0], previewContract);
    $('sample').value = '';
    $('proof').replaceChildren(
      element('small', 'Practice score encrypted'),
      element('code', result.handle, 'hash'),
      element('span', 'This handle is your preview result. You can leave it here. Your live bid is a separate submission in Round Control.'),
    );
    $('preview-guide').hidden = false;
  } catch (err) {
    $('proof').textContent = 'Encryption failed · ' + err.message;
  } finally {
    previewing = false;
    $('previewButton').disabled = !current;
  }
};
refresh();
setInterval(refresh, 6000);
