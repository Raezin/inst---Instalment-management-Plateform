// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC20Metadata} from "@openzeppelin/contracts/token/ERC20/extensions/IERC20Metadata.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";

import {TrustRegistry} from "./TrustRegistry.sol";
import {MerchantRegistry} from "./MerchantRegistry.sol";
import {LiquidityPool} from "./LiquidityPool.sol";
import {AgentRiskRegistry} from "./AgentRiskRegistry.sol";

/// @title InstallmentManager
/// @notice Pay-later for merchants, gated by trust.
///   - Merchants issue single-use invoices. The pool pays them (price - fee) immediately.
///   - Buyers pay in full (builds trust) or in installments (needs trust >= 40.00).
///   - Allowed plan length = min(tier limit, merchant's maxDays). Terms are locked at purchase.
///   - Contract trust decides WHETHER; the optional agent modifier decides how generously (max +1 tier).
contract InstallmentManager is Ownable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ------------------------------------------------------------------ wiring
    IERC20 public immutable token;
    uint256 public immutable U; // one whole token in raw units
    TrustRegistry public immutable trust;
    MerchantRegistry public immutable merchants;
    LiquidityPool public immutable pool;
    AgentRiskRegistry public agent; // optional (address(0) = disabled)
    uint256 public immutable DAY; // read from TrustRegistry so demo mode is a single immutable

    // ------------------------------------------------------------------ parameters
    uint256 public constant MIN_PRICE_DAYS_UNIT = 5; // min price = 5 whole tokens
    uint256 public constant FIRST_PLAN_MAX_FINANCED_UNITS = 30;
    uint16 public constant FIRST_PLAN_MIN_DEPOSIT_BPS = 4_000;
    uint16 public constant MAX_DEPOSIT_BPS = 9_000;
    uint256 public constant LONG_PLAN_DAYS = 180;

    uint16 public fullFeeBps = 100; // 1% on full-payment purchases
    uint16 public lateFeeBps = 500; // 5% of the installment, once per late installment
    uint16 public lateFeeCapBps = 1_000; // late fees per plan <= 10% of financed amount
    uint16 public slashBps = 1_000; // 10% of defaulted face slashed from merchant stake
    uint16 public merchantCapBps = 2_000; // exposure to one merchant <= 20% of pool assets
    uint16 public longCapBps = 3_000; // plans > 180 days <= 30% of pool assets
    uint16 public freshCapBps = 1_000; // wallets with <=1 plan <= 10% of pool assets
    bool public paused; // blocks NEW installment plans only

    // ------------------------------------------------------------------ data
    struct Tier {
        uint8 maxN;
        uint16 maxGapDays;
        uint16 maxTotalDays;
        uint16 depositBps;
        uint256 maxOutstanding;
        uint8 maxActive;
    }

    struct Invoice {
        address merchant;
        address buyer; // address(0) = any buyer
        uint256 price;
        uint40 expiry;
        uint16 maxDays; // snapshot of the merchant's maxDays at creation
        bool used;
    }

    enum Status {
        None,
        Active,
        Completed,
        Defaulted
    }

    struct Plan {
        address buyer;
        address merchant;
        Status status;
        bool isLong;
        bool isFresh;
        uint8 n;
        uint8 paid;
        uint8 lateCount;
        uint32 gap;
        uint40 start;
        uint16 weightBps;
        uint16 earlyGain;
        uint256 financed;
        uint256 base;
        uint256 remaining;
        uint256 lateFees;
    }

    mapping(uint256 => Invoice) public invoices;
    mapping(uint256 => Plan) public plans;
    uint256 public nextInvoiceId = 1;
    uint256 public nextPlanId = 1;

    mapping(address => uint256) public debt; // unpaid amount after default
    mapping(address => uint256) public outstanding; // remaining face of active plans
    mapping(address => uint8) public activePlans;
    uint256 public longExposure;
    uint256 public freshExposure;

    // ------------------------------------------------------------------ events
    event InvoiceCreated(uint256 indexed invoiceId, address indexed merchant, address buyer, uint256 price, uint40 expiry, uint16 maxDays);
    event InvoiceCancelled(uint256 indexed invoiceId);
    event FullPurchase(uint256 indexed invoiceId, address indexed buyer, address indexed merchant, uint256 price, uint256 fee, uint256 trustGain);
    event PlanCreated(
        uint256 indexed planId,
        uint256 indexed invoiceId,
        address indexed buyer,
        address merchant,
        uint256 price,
        uint256 deposit,
        uint256 financed,
        uint256 fee,
        uint8 n,
        uint32 gap
    );
    event InstallmentPaid(uint256 indexed planId, uint8 index, uint256 amount, uint256 lateFee, address payer);
    event CollectFailed(uint256 indexed planId, uint8 index);
    event PlanCompleted(uint256 indexed planId, address indexed buyer);
    event PlanDefaulted(uint256 indexed planId, address indexed buyer, uint256 debtAdded);
    event DebtRepaid(address indexed buyer, address indexed payer, uint256 amount, uint256 remaining);
    event AgentSet(address agent);
    event PausedSet(bool paused);

    constructor(address _token, address _trust, address _merchants, address _pool, address _agent) Ownable(msg.sender) {
        require(_token != address(0) && _trust != address(0) && _merchants != address(0) && _pool != address(0), "Mgr: zero addr");
        token = IERC20(_token);
        U = 10 ** IERC20Metadata(_token).decimals();
        trust = TrustRegistry(_trust);
        merchants = MerchantRegistry(_merchants);
        pool = LiquidityPool(_pool);
        agent = AgentRiskRegistry(_agent);
        DAY = TrustRegistry(_trust).DAY();
    }

    // ================================================================== admin (bounded)
    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit PausedSet(p);
    }

    /// @notice Owner can swap or remove (address(0)) the agent registry. Instant revocation.
    function setAgent(address a) external onlyOwner {
        agent = AgentRiskRegistry(a);
        emit AgentSet(a);
    }

    function setFees(uint16 _full, uint16 _late, uint16 _lateCap, uint16 _slash) external onlyOwner {
        require(_full <= 300 && _late <= 1_000 && _lateCap <= 2_000 && _slash <= 5_000, "Mgr: fee bounds");
        fullFeeBps = _full;
        lateFeeBps = _late;
        lateFeeCapBps = _lateCap;
        slashBps = _slash;
    }

    function setExposureCaps(uint16 _merchant, uint16 _long, uint16 _fresh) external onlyOwner {
        require(_merchant <= 5_000 && _long <= 6_000 && _fresh <= 3_000, "Mgr: cap bounds");
        merchantCapBps = _merchant;
        longCapBps = _long;
        freshCapBps = _fresh;
    }

    // ================================================================== views
    function minPrice() public view returns (uint256) {
        return MIN_PRICE_DAYS_UNIT * U;
    }

    function tierParams(uint8 t) public view returns (Tier memory) {
        if (t == 1) return Tier(3, 30, 90, 3_000, 50 * U, 1);
        if (t == 2) return Tier(6, 45, 180, 2_000, 150 * U, 2);
        if (t == 3) return Tier(12, 60, 365, 1_500, 400 * U, 3);
        if (t == 4) return Tier(24, 90, 730, 1_000, 1_000 * U, 3);
        return Tier(0, 0, 0, 0, 0, 0);
    }

    /// @notice Tier that actually applies, combining contract trust and the agent advisor.
    ///         0 = blocked. The agent can never unlock a blocked wallet and never lifts > 1 tier.
    function effectiveTier(address u) public view returns (uint8) {
        uint16 s = trust.scoreOf(u);
        uint8 ts = trust.tierOf(s);
        if (ts == 0) return 0;
        if (address(agent) == address(0)) return ts;
        int256 e = int256(uint256(s)) + int256(agent.modifierOf(u));
        if (e < 0) e = 0;
        if (e > int256(uint256(trust.MAX_SCORE()))) e = int256(uint256(trust.MAX_SCORE()));
        uint8 te = trust.tierOf(uint256(e));
        if (te > ts + 1) te = ts + 1;
        return te;
    }

    /// @notice Merchant fee for a plan of `totalSeconds`: 1% + 0.4% per started 30 days, capped at 12%.
    function installmentFeeBps(uint256 totalSeconds) public view returns (uint256) {
        uint256 period = 30 * DAY;
        uint256 months = (totalSeconds + period - 1) / period;
        uint256 f = 100 + 40 * months;
        return f > 1_200 ? 1_200 : f;
    }

    function previewPlan(uint256 price, uint8 n, uint32 gap, uint16 depositBps)
        external
        view
        returns (uint256 deposit, uint256 financed, uint256 fee, uint256 feeBps, uint256 installment)
    {
        deposit = (price * depositBps) / 10_000;
        financed = price - deposit;
        feeBps = installmentFeeBps(uint256(n) * gap);
        fee = (price * feeBps) / 10_000;
        installment = n == 0 ? 0 : financed / n;
    }

    /// @notice What the next payment on a plan costs right now. state: 0 early/on-time, 1 grace, 2 late, 3 defaultable.
    function nextDue(uint256 planId) public view returns (uint40 due, uint256 amount, uint256 lateFee, uint8 state) {
        Plan storage p = plans[planId];
        if (p.status != Status.Active) return (0, 0, 0, 3);
        due = uint40(uint256(p.start) + uint256(p.paid + 1) * p.gap);
        amount = (p.paid == p.n - 1) ? p.remaining : p.base;
        if (block.timestamp > uint256(due) + 7 * DAY) return (due, amount, 0, 3);
        if (block.timestamp > uint256(due) + DAY) {
            lateFee = _lateFeeFor(p, amount);
            state = 2;
        } else if (block.timestamp > due) {
            state = 1;
        }
    }

    // ================================================================== merchant: invoices
    function createInvoice(uint256 price, uint40 expiry, address buyer) external returns (uint256 id) {
        require(merchants.isActive(msg.sender), "Mgr: merchant inactive");
        require(price >= minPrice(), "Mgr: price too low");
        require(expiry > block.timestamp && expiry <= block.timestamp + 30 * DAY, "Mgr: bad expiry");
        uint16 md = merchants.maxDaysOf(msg.sender);
        id = nextInvoiceId++;
        invoices[id] = Invoice(msg.sender, buyer, price, expiry, md, false);
        emit InvoiceCreated(id, msg.sender, buyer, price, expiry, md);
    }

    function cancelInvoice(uint256 id) external {
        Invoice storage inv = invoices[id];
        require(inv.merchant == msg.sender && !inv.used, "Mgr: cannot cancel");
        inv.used = true;
        emit InvoiceCancelled(id);
    }

    // ================================================================== buyer: full payment
    /// @notice Always available (also when paused and when the wallet is blocked). Builds trust.
    function buyFull(uint256 invoiceId) external nonReentrant {
        Invoice storage inv = _useInvoice(invoiceId);
        address m = inv.merchant;
        address payout = merchants.payoutOf(m);
        require(merchants.isActive(m), "Mgr: merchant inactive");
        require(msg.sender != m && msg.sender != payout, "Mgr: self-dealing");

        uint256 price = inv.price;
        uint256 fee = (price * fullFeeBps) / 10_000;

        inv.used = true; // single-use invoice
        trust.notePurchase(msg.sender, m);
        uint256 gain;
        if (price >= minPrice()) {
            gain = trust.recordGain(msg.sender, m, 100, _weight(price), debt[msg.sender] == 0);
        }

        token.safeTransferFrom(msg.sender, payout, price - fee);
        if (fee > 0) token.safeTransferFrom(msg.sender, address(pool), fee);
        emit FullPurchase(invoiceId, msg.sender, m, price, fee, gain);
    }

    // ================================================================== buyer: installments
    function buyInstallments(uint256 invoiceId, uint8 n, uint32 gap, uint16 depositBps) external nonReentrant returns (uint256 planId) {
        require(!paused, "Mgr: paused");
        Invoice storage inv = _useInvoice(invoiceId);
        address m = inv.merchant;
        address payout = merchants.payoutOf(m);
        require(merchants.isActive(m), "Mgr: merchant inactive");
        require(msg.sender != m && msg.sender != payout, "Mgr: self-dealing");
        require(inv.maxDays > 0, "Mgr: merchant takes full payment only");
        require(debt[msg.sender] == 0, "Mgr: clear your debt first");
        require(trust.strikesOf(msg.sender) < 2, "Mgr: permanently blocked");

        uint8 t = effectiveTier(msg.sender);
        require(t > 0, "Mgr: trust too low for installments");
        Tier memory T = tierParams(t);

        uint256 total = uint256(n) * gap;
        _checkTerms(T, inv.maxDays, n, gap, total);

        bool first = trust.plansStartedOf(msg.sender) == 0;
        uint256 minDep = T.depositBps;
        if (first && minDep < FIRST_PLAN_MIN_DEPOSIT_BPS) minDep = FIRST_PLAN_MIN_DEPOSIT_BPS;
        require(depositBps >= minDep && depositBps <= MAX_DEPOSIT_BPS, "Mgr: deposit out of range");

        uint256 deposit = (inv.price * depositBps) / 10_000;
        uint256 financed = inv.price - deposit;
        if (first) require(financed <= FIRST_PLAN_MAX_FINANCED_UNITS * U, "Mgr: first plan too large");
        require(outstanding[msg.sender] + financed <= T.maxOutstanding, "Mgr: over your limit");
        require(activePlans[msg.sender] < T.maxActive, "Mgr: too many active plans");

        uint256 fee = (inv.price * installmentFeeBps(total)) / 10_000;
        require(fee < financed, "Mgr: fee exceeds financed amount");

        planId = _openPlan(inv, n, gap, total, financed);

        // ---- interactions (state is already final; nonReentrant)
        token.safeTransferFrom(msg.sender, payout, deposit);
        pool.fund(payout, financed - fee, financed);
        emit PlanCreated(planId, invoiceId, msg.sender, m, inv.price, deposit, financed, fee, n, gap);
    }

    function _checkTerms(Tier memory T, uint16 merchantMaxDays, uint8 n, uint32 gap, uint256 total) private view {
        require(n >= 2 && n <= T.maxN, "Mgr: too many installments");
        require(gap >= DAY && gap <= uint256(T.maxGapDays) * DAY, "Mgr: gap out of range");
        uint256 allowedDays = T.maxTotalDays < merchantMaxDays ? T.maxTotalDays : merchantMaxDays;
        require(total <= allowedDays * DAY, "Mgr: plan too long");
    }

    function _openPlan(Invoice storage inv, uint8 n, uint32 gap, uint256 total, uint256 financed)
        private
        returns (uint256 planId)
    {
        address m = inv.merchant;
        uint32 started = trust.plansStartedOf(msg.sender);

        // exposure caps
        merchants.addExposure(m, financed); // <= 10x stake
        uint256 ta = pool.totalAssets();
        require(merchants.exposureOf(m) <= (ta * merchantCapBps) / 10_000, "Mgr: merchant exposure cap");

        bool isLong = total > LONG_PLAN_DAYS * DAY;
        if (isLong) {
            longExposure += financed;
            require(longExposure <= (ta * longCapBps) / 10_000, "Mgr: long-plan cap");
        }
        bool isFresh = started <= 1;
        if (isFresh) {
            freshExposure += financed;
            require(freshExposure <= (ta * freshCapBps) / 10_000, "Mgr: new-wallet cap");
        }

        trust.incPlans(msg.sender);
        trust.notePurchase(msg.sender, m);
        inv.used = true;

        outstanding[msg.sender] += financed;
        activePlans[msg.sender] += 1;

        planId = nextPlanId++;
        Plan storage p = plans[planId];
        p.buyer = msg.sender;
        p.merchant = m;
        p.status = Status.Active;
        p.isLong = isLong;
        p.isFresh = isFresh;
        p.n = n;
        p.gap = gap;
        p.start = uint40(block.timestamp);
        p.weightBps = uint16(_weight(financed));
        p.financed = financed;
        p.base = financed / n;
        p.remaining = financed;
    }

    // ================================================================== repayment
    /// @notice Pay the next installment yourself. Always allowed, even when paused.
    function payInstallment(uint256 planId) external nonReentrant {
        Plan storage p = plans[planId];
        require(p.status == Status.Active, "Mgr: plan not active");
        (uint40 due, uint256 amount, uint256 lateFee, uint8 state) = nextDue(planId);
        require(state != 3, "Mgr: overdue too long, plan is defaultable");
        token.safeTransferFrom(msg.sender, address(pool), amount + lateFee);
        _settle(planId, p, due, amount, lateFee, msg.sender);
    }

    /// @notice Anyone (a keeper) may pull the scheduled installment from the buyer's allowance.
    ///         Pulls only the scheduled amount, only from the due time, and only before default.
    ///         A failed pull does not revert: it emits CollectFailed and the late clock keeps running.
    function collect(uint256 planId) external nonReentrant returns (bool) {
        Plan storage p = plans[planId];
        require(p.status == Status.Active, "Mgr: plan not active");
        (uint40 due, uint256 amount, uint256 lateFee, uint8 state) = nextDue(planId);
        require(state != 3, "Mgr: overdue too long, plan is defaultable");
        require(block.timestamp >= due, "Mgr: not due yet");

        (bool ok, bytes memory ret) =
            address(token).call(abi.encodeCall(IERC20.transferFrom, (p.buyer, address(pool), amount + lateFee)));
        bool success = ok && (ret.length == 0 || abi.decode(ret, (bool)));
        if (!success) {
            emit CollectFailed(planId, p.paid);
            return false;
        }
        _settle(planId, p, due, amount, lateFee, p.buyer);
        return true;
    }

    function _settle(uint256 planId, Plan storage p, uint40 due, uint256 amount, uint256 lateFee, address payer) private {
        address b = p.buyer;
        address m = p.merchant;
        uint8 index = p.paid;

        p.paid += 1;
        p.remaining -= amount;
        p.lateFees += lateFee;
        outstanding[b] -= amount;
        merchants.subExposure(m, amount);
        if (p.isLong) longExposure -= amount;
        if (p.isFresh) freshExposure -= amount;
        pool.reduceReceivables(amount); // tokens (amount + lateFee) are already in the pool

        bool debtFree = debt[b] == 0;
        if (block.timestamp <= due) {
            uint256 gain = 100; // on time +1.00
            if (block.timestamp + DAY <= due && block.timestamp >= uint256(p.start) + 3 * DAY) {
                gain = 200; // early +2.00, needs plan >= 3 days old
                uint256 room = 800 > p.earlyGain ? 800 - p.earlyGain : 0; // per-plan early cap +8.00
                if (gain > room) gain = room;
                p.earlyGain += uint16(gain);
            }
            if (gain > 0) trust.recordGain(b, m, gain, p.weightBps, debtFree);
        } else if (block.timestamp > uint256(due) + DAY) {
            p.lateCount += 1;
            uint256 daysLate = (block.timestamp - due) / DAY;
            if (daysLate > 5) daysLate = 5;
            trust.recordPenalty(b, ((300 + daysLate * 100) * p.weightBps) / 10_000);
        } // within grace: neutral

        emit InstallmentPaid(planId, index, amount, lateFee, payer);

        if (p.paid == p.n) {
            p.status = Status.Completed;
            activePlans[b] -= 1;
            if (p.lateCount == 0) trust.recordGain(b, m, 500, p.weightBps, debtFree); // completion bonus
            emit PlanCompleted(planId, b);
        }
    }

    // ================================================================== default and recovery
    /// @notice Anyone can mark a plan defaulted once the current installment is > 7 days overdue.
    function markDefault(uint256 planId) external nonReentrant {
        Plan storage p = plans[planId];
        require(p.status == Status.Active, "Mgr: plan not active");
        (uint40 due, uint256 amount,, uint8 state) = nextDue(planId);
        require(state == 3, "Mgr: not defaultable yet");
        due; // silence unused

        address b = p.buyer;
        address m = p.merchant;
        uint256 rem = p.remaining;
        uint256 lf = _lateFeeFor(p, amount);
        uint256 added = rem + lf;

        p.status = Status.Defaulted;
        p.remaining = 0;
        p.lateFees += lf;
        debt[b] += added;
        outstanding[b] -= rem;
        activePlans[b] -= 1;
        merchants.subExposure(m, rem);
        if (p.isLong) longExposure -= rem;
        if (p.isFresh) freshExposure -= rem;

        pool.reduceReceivables(rem); // write-down: share price drops
        trust.recordPenalty(b, 3_000);
        trust.addStrike(b);
        merchants.slash(m, (rem * slashBps) / 10_000, address(pool));
        emit PlanDefaulted(planId, b, added);
    }

    /// @notice Anyone may repay a wallet's debt. Repayments go to the pool as profit. Always allowed.
    function repayDebt(address buyer, uint256 amount) external nonReentrant {
        uint256 d = debt[buyer];
        require(d > 0 && amount > 0, "Mgr: nothing to repay");
        if (amount > d) amount = d;
        debt[buyer] = d - amount;
        token.safeTransferFrom(msg.sender, address(pool), amount);
        emit DebtRepaid(buyer, msg.sender, amount, d - amount);
    }

    // ================================================================== internals
    function _useInvoice(uint256 id) private view returns (Invoice storage inv) {
        inv = invoices[id];
        require(inv.merchant != address(0), "Mgr: no such invoice");
        require(!inv.used, "Mgr: invoice used or cancelled");
        require(block.timestamp <= inv.expiry, "Mgr: invoice expired");
        require(inv.buyer == address(0) || inv.buyer == msg.sender, "Mgr: invoice is for someone else");
    }

    /// @dev weight = clamp(amount / 50 tokens, 0.5x, 2.0x) in bps
    function _weight(uint256 amount) private view returns (uint256 w) {
        w = (amount * 10_000) / (50 * U);
        if (w < 5_000) w = 5_000;
        if (w > 20_000) w = 20_000;
    }

    function _lateFeeFor(Plan storage p, uint256 amount) private view returns (uint256) {
        uint256 cap = (p.financed * lateFeeCapBps) / 10_000;
        uint256 room = cap > p.lateFees ? cap - p.lateFees : 0;
        uint256 f = (amount * lateFeeBps) / 10_000;
        return f > room ? room : f;
    }
}
