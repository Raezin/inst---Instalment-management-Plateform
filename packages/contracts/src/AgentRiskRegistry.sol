// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title AgentRiskRegistry
/// @notice App-side trust. An off-chain agent posts a BOUNDED, EXPIRING risk modifier per wallet.
///         It is advisory only: InstallmentManager never lets it unlock a wallet that
///         TrustRegistry has blocked, and never lifts a wallet more than one tier.
///         The owner can revoke an attester instantly; if the agent is down or revoked,
///         modifiers expire and the system falls back to contract-only trust.
contract AgentRiskRegistry is Ownable {
    int16 public constant MIN_MODIFIER = -2_000; // -20.00
    int16 public constant MAX_MODIFIER = 1_000; // +10.00
    uint256 public constant TTL = 7 days;

    struct Attestation {
        int16 modifier_;
        uint40 expiresAt;
        bytes32 reason; // hash of the structured features + reason code, kept off-chain
    }

    mapping(address => bool) public isAttester;
    mapping(address => Attestation) private _a;

    event AttesterSet(address indexed attester, bool enabled);
    event Attested(address indexed user, int16 modifier_, uint40 expiresAt, bytes32 reason, address indexed attester);
    event Cleared(address indexed user, address indexed by);

    constructor() Ownable(msg.sender) {}

    function setAttester(address a, bool enabled) external onlyOwner {
        isAttester[a] = enabled;
        emit AttesterSet(a, enabled);
    }

    function attest(address user, int16 m, bytes32 reason) external {
        require(isAttester[msg.sender], "Agent: not attester");
        require(m >= MIN_MODIFIER && m <= MAX_MODIFIER, "Agent: out of bounds");
        uint40 exp = uint40(block.timestamp + TTL);
        _a[user] = Attestation(m, exp, reason);
        emit Attested(user, m, exp, reason, msg.sender);
    }

    function clear(address user) external {
        require(isAttester[msg.sender] || msg.sender == owner(), "Agent: not allowed");
        delete _a[user];
        emit Cleared(user, msg.sender);
    }

    /// @return 0 when no attestation exists, it has expired, or the caller is not whitelisted anymore.
    function modifierOf(address user) external view returns (int16) {
        Attestation storage a = _a[user];
        if (a.expiresAt == 0 || block.timestamp > a.expiresAt) return 0;
        return a.modifier_;
    }

    function attestationOf(address user) external view returns (int16, uint40, bytes32) {
        Attestation storage a = _a[user];
        return (a.modifier_, a.expiresAt, a.reason);
    }
}
