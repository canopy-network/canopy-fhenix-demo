// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

import {FHE, euint64, ebool, externalEuint64} from "@fhenixprotocol/cofhe-contracts/FHE.sol";

/// Permissionless round creation. Each creator operates only their own rounds.
contract SealedRounds {
    struct Round {
        address operator;
        address[2] bidders;
        bytes20[2] recipients;
        uint64 canopyNetwork;
        uint64 canopyChain;
        uint64 stake;
        uint64 expiry;
        bool active;
        bool[2] submitted;
        ebool secondWins;
        bytes20 winner;
    }

    mapping(bytes20 => Round) private rounds;
    mapping(bytes20 => euint64[2]) private bids;
    mapping(bytes32 => bool) private usedInputs;

    event RoundCreated(bytes20 indexed roundId, address indexed operator);
    event Activated(bytes20 indexed roundId);
    event Result(bytes20 indexed roundId, bytes20 indexed winner);

    // Canopy pairs this 20-byte source identifier with the EVM chain ID.
    function roundIdFor(address operator, bytes32 salt) public view returns (bytes20) {
        return bytes20(keccak256(abi.encode(address(this), operator, salt)));
    }

    function createRound(bytes32 salt, address[2] calldata wallets, bytes20[2] calldata players,
        uint64 network, uint64 chain, uint64 entryStake, uint64 refundHeight) external returns (bytes20 id) {
        id = roundIdFor(msg.sender, salt);
        Round storage r = rounds[id];
        require(id != 0 && r.operator == address(0), "round already exists");
        require(wallets[0] != address(0) && wallets[1] != address(0) && wallets[0] != wallets[1], "bidders");
        require(players[0] != 0 && players[1] != 0 && players[0] != players[1], "recipients");
        require(entryStake > 0 && entryStake <= type(uint64).max / 2 && refundHeight > 0, "terms");
        r.operator = msg.sender;
        r.bidders = wallets;
        r.recipients = players;
        r.canopyNetwork = network;
        r.canopyChain = chain;
        r.stake = entryStake;
        r.expiry = refundHeight;
        emit RoundCreated(id, msg.sender);
    }

    function getRound(bytes20 id) external view returns (Round memory) {
        return rounds[id];
    }

    function activate(bytes20 id) external {
        Round storage r = rounds[id];
        require(msg.sender == r.operator && !r.active, "activation");
        r.active = true;
        emit Activated(id);
    }

    function bid(bytes20 id, externalEuint64 handle, bytes calldata proof) external {
        Round storage r = rounds[id];
        require(r.active, "awaiting deposits");
        uint256 slot = msg.sender == r.bidders[0] ? 0 : 1;
        require(msg.sender == r.bidders[slot] && !r.submitted[slot], "ineligible");
        bytes32 input = externalEuint64.unwrap(handle);
        require(!usedInputs[input], "input already submitted");
        euint64 value = FHE.asEuint64(handle, proof);
        FHE.allowThis(value);
        usedInputs[input] = true;
        bids[id][slot] = value;
        r.submitted[slot] = true;
        if (r.submitted[1-slot]) {
            r.secondWins = FHE.gt(bids[id][1], bids[id][0]);
            FHE.allowThis(r.secondWins);
            FHE.allowPublic(r.secondWins);
        }
    }

    function publish(bytes20 id, bool second, bytes calldata signature) external {
        Round storage r = rounds[id];
        require(r.submitted[0] && r.submitted[1] && r.winner == 0, "no pending result");
        require(FHE.verifyDecryptResult(r.secondWins, second, signature), "invalid result");
        r.winner = r.recipients[second ? 1 : 0];
        emit Result(id, r.winner);
    }
}
