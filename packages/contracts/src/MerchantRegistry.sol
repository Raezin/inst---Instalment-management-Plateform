// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title MerchantRegistry
/// @notice Merchants lock a stake, choose a payout address and set the MAXIMUM number of days
///         a buyer may take to pay in installments (0 = full payment only; protocol max 730).
///         Exposure to a merchant is capped at EXPOSURE_MULT x stake, and stake is slashed
///         when plans sold by that merchant default.
contract MerchantRegistry is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint16 public constant PROTOCOL_MAX_DAYS = 730;
    uint256 public constant EXPOSURE_MULT = 10;

    IERC20 public immutable token;
    uint256 public immutable MIN_STAKE;
    address public manager;

    struct Merchant {
        bool registered;
        address payout;
        uint16 maxDays;
        uint256 stake;
        uint256 exposure; // financed face value currently outstanding
    }

    mapping(address => Merchant) private _m;

    event ManagerSet(address manager);
    event Registered(address indexed merchant, address payout, uint16 maxDays, uint256 stake);
    event MaxDaysSet(address indexed merchant, uint16 maxDays);
    event PayoutSet(address indexed merchant, address payout);
    event StakeAdded(address indexed merchant, uint256 amount);
    event Deregistered(address indexed merchant, uint256 stakeReturned);
    event Slashed(address indexed merchant, uint256 amount, address to);

    modifier onlyManager() {
        require(msg.sender == manager, "Merchant: only manager");
        _;
    }

    constructor(address _token) Ownable(msg.sender) {
        require(_token != address(0), "Merchant: zero token");
        token = IERC20(_token);
        MIN_STAKE = 100 * (10 ** IERC20Metadata(_token).decimals());
    }

    function setManager(address m) external onlyOwner {
        require(manager == address(0) && m != address(0), "Merchant: manager set");
        manager = m;
        emit ManagerSet(m);
    }

    // ---------------------------------------------------------------- merchant actions
    function register(address payout, uint16 maxDays) external nonReentrant {
        Merchant storage m = _m[msg.sender];
        require(!m.registered, "Merchant: already registered");
        require(payout != address(0), "Merchant: zero payout");
        require(maxDays <= PROTOCOL_MAX_DAYS, "Merchant: maxDays too high");
        m.registered = true;
        m.payout = payout;
        m.maxDays = maxDays;
        m.stake = MIN_STAKE;
        token.safeTransferFrom(msg.sender, address(this), MIN_STAKE);
        emit Registered(msg.sender, payout, maxDays, MIN_STAKE);
    }

    function setMaxDays(uint16 maxDays) external {
        require(_m[msg.sender].registered, "Merchant: not registered");
        require(maxDays <= PROTOCOL_MAX_DAYS, "Merchant: maxDays too high");
        _m[msg.sender].maxDays = maxDays; // affects NEW invoices only (invoices snapshot it)
        emit MaxDaysSet(msg.sender, maxDays);
    }

    function setPayout(address payout) external {
        require(_m[msg.sender].registered && payout != address(0), "Merchant: bad payout");
        _m[msg.sender].payout = payout;
        emit PayoutSet(msg.sender, payout);
    }

    function addStake(uint256 amount) external nonReentrant {
        require(_m[msg.sender].registered && amount > 0, "Merchant: bad stake");
        _m[msg.sender].stake += amount;
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit StakeAdded(msg.sender, amount);
    }

    /// @notice Only possible when no financed plans are outstanding.
    function deregister() external nonReentrant {
        Merchant storage m = _m[msg.sender];
        require(m.registered && m.exposure == 0, "Merchant: has exposure");
        uint256 s = m.stake;
        delete _m[msg.sender];
        if (s > 0) token.safeTransfer(msg.sender, s);
        emit Deregistered(msg.sender, s);
    }

    // ---------------------------------------------------------------- manager hooks
    function addExposure(address merchant, uint256 amount) external onlyManager {
        Merchant storage m = _m[merchant];
        m.exposure += amount;
        require(m.exposure <= m.stake * EXPOSURE_MULT, "Merchant: exposure > stake cap");
    }

    function subExposure(address merchant, uint256 amount) external onlyManager {
        Merchant storage m = _m[merchant];
        m.exposure = amount >= m.exposure ? 0 : m.exposure - amount;
    }

    function slash(address merchant, uint256 amount, address to) external onlyManager returns (uint256 taken) {
        Merchant storage m = _m[merchant];
        taken = amount > m.stake ? m.stake : amount;
        if (taken == 0) return 0;
        m.stake -= taken;
        token.safeTransfer(to, taken);
        emit Slashed(merchant, taken, to);
    }

    // ---------------------------------------------------------------- views
    function isActive(address merchant) external view returns (bool) {
        Merchant storage m = _m[merchant];
        return m.registered && m.stake >= MIN_STAKE;
    }

    function payoutOf(address merchant) external view returns (address) {
        return _m[merchant].payout;
    }

    function maxDaysOf(address merchant) external view returns (uint16) {
        return _m[merchant].maxDays;
    }

    function exposureOf(address merchant) external view returns (uint256) {
        return _m[merchant].exposure;
    }

    function stakeOf(address merchant) external view returns (uint256) {
        return _m[merchant].stake;
    }
}
