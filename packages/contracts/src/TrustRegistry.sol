// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title TrustRegistry
/// @notice Contract-side trust: the AUTHORITY on who may buy on installments.
///         Scores are in centi-points (0..10000 == 0.00..100.00). Only the
///         InstallmentManager can change anything, so users cannot edit their own score.
contract TrustRegistry is Ownable {
    // ---------------------------------------------------------------- constants
    uint16 public constant MAX_SCORE = 10_000;
    uint16 public constant START_SCORE = 5_000;
    uint16 public constant THRESHOLD = 4_000; // below this: full payment only
    uint16 public constant RECOVERY_BPS = 5_000; // gains x50% when recovering
    uint256 public constant MERCHANT_WINDOW_DAYS = 30;

    /// @notice Time unit. 1 day on a real deployment; 30 seconds in demo mode.
    ///         Immutable: the owner cannot flip it after deployment.
    bool public immutable DEMO;
    uint256 public immutable DAY;

    // ---------------------------------------------------------------- state
    address public manager;
    uint16 public dailyGainCap = 300; // max +3.00 trust gained per wallet per DAY

    struct Profile {
        bool init;
        uint16 score;
        uint8 strikes;
        uint32 plansStarted;
        uint32 gainDay;
        uint16 gainToday;
    }

    struct Window {
        uint40 start;
        uint16 count;
    }

    mapping(address => Profile) private _p;
    // buyer => merchant => purchases counted in the current 30-day window
    mapping(address => mapping(address => Window)) private _w;

    event ManagerSet(address manager);
    event TrustGain(address indexed user, uint256 applied, uint16 newScore);
    event TrustPenalty(address indexed user, uint256 amount, uint16 newScore);
    event StrikeAdded(address indexed user, uint8 strikes);

    modifier onlyManager() {
        require(msg.sender == manager, "Trust: only manager");
        _;
    }

    constructor(bool demo) Ownable(msg.sender) {
        DEMO = demo;
        DAY = demo ? 30 seconds : 1 days;
    }

    /// @notice One-time wiring. Cannot be changed afterwards.
    function setManager(address m) external onlyOwner {
        require(manager == address(0) && m != address(0), "Trust: manager set");
        manager = m;
        emit ManagerSet(m);
    }

    function setDailyGainCap(uint16 cap) external onlyOwner {
        require(cap > 0 && cap <= 1_000, "Trust: bad cap");
        dailyGainCap = cap;
    }

    // ---------------------------------------------------------------- views
    function scoreOf(address u) public view returns (uint16) {
        Profile storage p = _p[u];
        return p.init ? p.score : START_SCORE;
    }

    function strikesOf(address u) external view returns (uint8) {
        return _p[u].strikes;
    }

    function plansStartedOf(address u) external view returns (uint32) {
        return _p[u].plansStarted;
    }

    function isRecovering(address u) public view returns (bool) {
        return _p[u].strikes > 0 || scoreOf(u) < THRESHOLD;
    }

    /// @notice 0 = blocked (full payment only), 1..4 = installment tiers.
    function tierOf(uint256 score) public pure returns (uint8) {
        if (score < THRESHOLD) return 0;
        if (score < 5_500) return 1;
        if (score < 7_000) return 2;
        if (score < 8_500) return 3;
        return 4;
    }

    // ---------------------------------------------------------------- manager-only writes
    function incPlans(address u) external onlyManager {
        _init(u);
        _p[u].plansStarted += 1;
    }

    /// @notice Registers a purchase from `merchant` for diminishing-returns accounting.
    function notePurchase(address buyer, address merchant) external onlyManager {
        Window storage w = _w[buyer][merchant];
        if (w.count == 0 || block.timestamp > uint256(w.start) + MERCHANT_WINDOW_DAYS * DAY) {
            w.start = uint40(block.timestamp);
            w.count = 0;
        }
        w.count += 1;
    }

    /// @notice Credit trust. `base` is in centi-points, `weightBps` scales it by plan size.
    ///         Applies: debt-free requirement, recovery multiplier, same-merchant
    ///         diminishing returns (floor 25%) and the per-wallet daily cap.
    function recordGain(address u, address merchant, uint256 base, uint256 weightBps, bool debtFree)
        external
        onlyManager
        returns (uint256 applied)
    {
        if (!debtFree) return 0;
        _init(u);
        Profile storage p = _p[u];

        uint256 g = (base * weightBps) / 10_000;
        if (p.strikes > 0 || p.score < THRESHOLD) g = (g * RECOVERY_BPS) / 10_000;

        // same-merchant diminishing returns
        Window storage w = _w[u][merchant];
        uint256 k = 0;
        if (w.count > 0 && block.timestamp <= uint256(w.start) + MERCHANT_WINDOW_DAYS * DAY) k = w.count - 1;
        uint256 diminished = g / (1 + k);
        uint256 floorG = g / 4;
        g = diminished > floorG ? diminished : floorG;

        // per-wallet daily cap
        uint32 day = uint32(block.timestamp / DAY);
        if (p.gainDay != day) {
            p.gainDay = day;
            p.gainToday = 0;
        }
        uint256 room = dailyGainCap > p.gainToday ? dailyGainCap - p.gainToday : 0;
        if (g > room) g = room;

        uint256 ns = uint256(p.score) + g;
        if (ns > MAX_SCORE) {
            g = MAX_SCORE - p.score;
            ns = MAX_SCORE;
        }
        p.gainToday += uint16(g);
        p.score = uint16(ns);
        applied = g;
        emit TrustGain(u, g, p.score);
    }

    /// @notice Penalties bypass every cap.
    function recordPenalty(address u, uint256 amount) external onlyManager {
        _init(u);
        Profile storage p = _p[u];
        p.score = amount >= p.score ? 0 : uint16(p.score - amount);
        emit TrustPenalty(u, amount, p.score);
    }

    function addStrike(address u) external onlyManager {
        _init(u);
        Profile storage p = _p[u];
        if (p.strikes < 255) p.strikes += 1;
        emit StrikeAdded(u, p.strikes);
    }

    function _init(address u) private {
        Profile storage p = _p[u];
        if (!p.init) {
            p.init = true;
            p.score = START_SCORE;
        }
    }
}
