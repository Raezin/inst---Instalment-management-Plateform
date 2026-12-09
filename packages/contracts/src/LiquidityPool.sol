// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

/// @title LiquidityPool
/// @notice Lenders deposit the stablecoin and receive shares. The pool funds merchants up-front
///         and is repaid by buyers. totalAssets = idle cash + receivables (at face value).
///         Defaults write receivables down, which lowers the share price.
///         Virtual shares/assets defend against first-depositor inflation; rounding favours the pool.
///         Withdrawals are limited to idle cash.
contract LiquidityPool is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    IERC20 public immutable token;
    uint256 public immutable VIRTUAL; // virtual shares and assets (1 whole token)

    address public manager;
    bool public paused;
    uint256 public maxUtilBps = 8_000; // receivables <= 80% of assets

    uint256 public totalShares;
    uint256 public receivables;
    mapping(address => uint256) public sharesOf;

    event ManagerSet(address manager);
    event Paused(bool paused);
    event Deposited(address indexed lender, uint256 amount, uint256 shares);
    event Withdrawn(address indexed lender, uint256 amount, uint256 shares);
    event Funded(address indexed to, uint256 cashOut, uint256 faceAdded);
    event ReceivablesReduced(uint256 face);

    modifier onlyManager() {
        require(msg.sender == manager, "Pool: only manager");
        _;
    }

    constructor(address _token) Ownable(msg.sender) {
        require(_token != address(0), "Pool: zero token");
        token = IERC20(_token);
        VIRTUAL = 10 ** IERC20Metadata(_token).decimals();
    }

    function setManager(address m) external onlyOwner {
        require(manager == address(0) && m != address(0), "Pool: manager set");
        manager = m;
        emit ManagerSet(m);
    }

    /// @notice Pausing blocks new deposits only. Withdrawals and repayments always work.
    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit Paused(p);
    }

    function setMaxUtilBps(uint256 bps) external onlyOwner {
        require(bps >= 1_000 && bps <= 9_000, "Pool: bad util");
        maxUtilBps = bps;
    }

    // ---------------------------------------------------------------- views
    function idle() public view returns (uint256) {
        return token.balanceOf(address(this));
    }

    function totalAssets() public view returns (uint256) {
        return idle() + receivables;
    }

    function previewDeposit(uint256 amount) public view returns (uint256) {
        return (amount * (totalShares + VIRTUAL)) / (totalAssets() + VIRTUAL);
    }

    function previewWithdraw(uint256 shares) public view returns (uint256) {
        return (shares * (totalAssets() + VIRTUAL)) / (totalShares + VIRTUAL);
    }

    function utilizationBps() external view returns (uint256) {
        uint256 ta = totalAssets();
        return ta == 0 ? 0 : (receivables * 10_000) / ta;
    }

    // ---------------------------------------------------------------- lenders
    function deposit(uint256 amount) external nonReentrant returns (uint256 shares) {
        require(!paused, "Pool: paused");
        require(amount > 0, "Pool: zero amount");
        shares = previewDeposit(amount); // computed BEFORE tokens arrive
        require(shares > 0, "Pool: zero shares");
        totalShares += shares;
        sharesOf[msg.sender] += shares;
        token.safeTransferFrom(msg.sender, address(this), amount);
        emit Deposited(msg.sender, amount, shares);
    }

    function withdraw(uint256 shares) external nonReentrant returns (uint256 amount) {
        require(shares > 0 && shares <= sharesOf[msg.sender], "Pool: bad shares");
        amount = previewWithdraw(shares);
        require(amount > 0, "Pool: zero amount");
        require(amount <= idle(), "Pool: insufficient idle cash");
        sharesOf[msg.sender] -= shares;
        totalShares -= shares;
        token.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount, shares);
    }

    // ---------------------------------------------------------------- manager hooks
    /// @notice Pay a merchant `cashOut` now and book `face` as a receivable.
    function fund(address to, uint256 cashOut, uint256 face) external onlyManager nonReentrant {
        uint256 bal = idle();
        require(cashOut <= bal, "Pool: insufficient idle cash");
        uint256 newRec = receivables + face;
        uint256 assetsAfter = (bal - cashOut) + newRec;
        require(newRec * 10_000 <= assetsAfter * maxUtilBps, "Pool: utilization cap");
        receivables = newRec;
        token.safeTransfer(to, cashOut);
        emit Funded(to, cashOut, face);
    }

    /// @notice Called after a repayment (tokens already sent to this pool) or a default write-down.
    function reduceReceivables(uint256 face) external onlyManager {
        require(face <= receivables, "Pool: face > receivables");
        receivables -= face;
        emit ReceivablesReduced(face);
    }
}
