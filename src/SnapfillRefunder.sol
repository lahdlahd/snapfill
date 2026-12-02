// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import {AbstractReactive} from "@reactive/src/base/AbstractReactive.sol";
import {IReactive} from "@reactive/src/interfaces/IReactive.sol";
import {ISystemContract} from "@reactive/src/interfaces/ISystemContract.sol";
import {OrderLib} from "./libraries/OrderLib.sol";

/// @title SnapfillRefunder (Reactive Network)
/// @notice Refunds expired SNAPFILL orders without anyone having to send the refund.
///         It watches OriginSettler for orders opening and being refunded, DestinationSettler for fills
///         (a filled order is the solver's and is never refunded automatically; every settled order was
///         filled first, so Settled needs no subscription of its own), and wakes on
///         Reactive's Cron1000 tick (~17 min). On a tick, every tracked order whose deadline plus
///         grace has passed gets one callback to RefundRelay, which calls `OriginSettler.refund()`.
///
///         It adds no power over funds: `refund()` is already callable by anyone, checks the expiry
///         itself and always pays the order's own user. This contract only decides *when* to call it.
///         It is separate from SnapfillReactive, which is deployed, verified and left untouched.
contract SnapfillRefunder is AbstractReactive {
    enum State {
        None, // not tracked
        Pending, // open, waiting for its refund time
        Requested, // refund callback sent, waiting to see Refunded
        Closed // settled or refunded on the origin chain
    }

    struct Track {
        State state;
        uint32 refundableAt; // fillDeadline + grace, origin-chain unix seconds
        uint32 requestedAt; // when the last refund callback was requested
        uint8 attempts;
    }

    // topic0 values of the OriginSettler events this contract follows.
    uint256 public constant OPEN_TOPIC_0 = uint256(
        keccak256(
            "Open(bytes32,address,(uint256,address,address,uint256,address,uint256,uint256,address,address,uint256,address,uint32))"
        )
    );
    uint256 public constant SETTLED_TOPIC_0 =
        uint256(keccak256("Settled(bytes32,address,uint256,uint256,bytes32,uint256,uint64)"));
    uint256 public constant REFUNDED_TOPIC_0 = uint256(keccak256("Refunded(bytes32,address,uint256)"));
    /// @notice DestinationSettler's Filled. A filled order is the solver's to be repaid, never refunded
    ///         automatically, even if its settlement is slow (it can still be refunded by hand).
    uint256 public constant FILLED_TOPIC_0 =
        uint256(keccak256("Filled(bytes32,address,address,uint256,address,address,uint256)"));

    /// @notice Reactive's built-in timer: emitted by the legacy system address every 1000 Lasna blocks.
    address public constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint256 public constant CRON_TOPIC_0 = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4; // Cron1000

    /// @notice Wait this long past the refund time before asking, so Lasna's and the origin chain's
    ///         clocks cannot disagree about whether the order is refundable yet.
    uint256 public constant MARGIN = 60;
    /// @notice A refund request with no Refunded event after this long is asked again, at most
    ///         MAX_ATTEMPTS times in all (a callback can fail, e.g. if the relay is out of fee funds).
    uint256 public constant RETRY_AFTER = 30 minutes;
    uint8 public constant MAX_ATTEMPTS = 3;
    /// @notice At most this many refunds are requested per tick, so a tick's gas stays bounded.
    uint256 public constant MAX_PER_TICK = 10;
    /// @notice At most this many queued orders are examined per tick; a cursor carries on from there
    ///         next tick, so a long queue cannot make a tick's gas unbounded.
    uint256 public constant MAX_SCAN = 100;
    /// @notice Gas for the relay callback: refund() is ~60k; the proxy keeps ~150k for itself.
    uint64 public constant CALLBACK_GAS_LIMIT = 400_000;

    uint256 public immutable ORIGIN_CHAIN_ID;
    address public immutable ORIGIN_SETTLER;
    uint256 public immutable DEST_CHAIN_ID;
    address public immutable DEST_SETTLER;
    uint256 public immutable REFUND_GRACE;
    address public immutable OWNER;

    address public relay; // RefundRelay on the origin chain, set once
    bool public paused;

    mapping(bytes32 => Track) public tracks;
    bytes32[] internal _queue; // orders in Pending or Requested
    mapping(bytes32 => uint256) internal _slot; // index in _queue + 1; 0 = not queued
    uint256 internal _cursor; // where the next tick starts examining the queue

    event Configured(address relay);
    event Tracked(bytes32 indexed orderId, uint32 refundableAt);
    event Closed(bytes32 indexed orderId, uint256 topic0);
    event RefundRequested(bytes32 indexed orderId, uint8 attempt);
    event GaveUp(bytes32 indexed orderId);
    event Paused(bool paused);

    error NotOwner();
    error AlreadyConfigured();
    error ZeroAddress();
    error NotTracked();

    modifier onlyOwner() {
        _onlyOwner();
        _;
    }

    function _onlyOwner() internal view {
        if (msg.sender != OWNER) revert NotOwner();
    }

    constructor(
        uint256 originChainId_,
        address originSettler_,
        uint256 destChainId_,
        address destSettler_,
        uint256 refundGrace_
    ) payable {
        if (originSettler_ == address(0) || destSettler_ == address(0)) {
            revert ZeroAddress();
        }
        OWNER = msg.sender;
        ORIGIN_CHAIN_ID = originChainId_;
        ORIGIN_SETTLER = originSettler_;
        DEST_CHAIN_ID = destChainId_;
        DEST_SETTLER = destSettler_;
        REFUND_GRACE = refundGrace_;
    }

    /// @notice One-time setup: records the relay and subscribes. Done after deployment because the
    ///         relay needs this contract's address first.
    function configure(address relay_) external onlyOwner {
        if (relay != address(0)) revert AlreadyConfigured();
        if (relay_ == address(0)) revert ZeroAddress();
        relay = relay_;
        SYSTEM.subscribe(
            ORIGIN_CHAIN_ID, ORIGIN_SETTLER, OPEN_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        SYSTEM.subscribe(
            ORIGIN_CHAIN_ID,
            ORIGIN_SETTLER,
            REFUNDED_TOPIC_0,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE,
            REACTIVE_IGNORE
        );
        SYSTEM.subscribe(
            DEST_CHAIN_ID, DEST_SETTLER, FILLED_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        _subscribeCron();
        emit Configured(relay_);
    }

    /// @notice Stops the timer (every tick is billed, even with nothing to do). Orders keep being
    ///         tracked; nothing is lost. Refunds can still be sent by hand while paused.
    function pause() external onlyOwner {
        if (paused) return;
        paused = true;
        SYSTEM.unsubscribe(
            block.chainid, CRON_SOURCE, CRON_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
        emit Paused(true);
    }

    function resume() external onlyOwner {
        if (!paused) return;
        paused = false;
        _subscribeCron();
        emit Paused(false);
    }

    /// @notice Asks for one order's refund again, e.g. after topping up the relay. Harmless if the
    ///         order is not refundable: refund() reverts, the relay catches it and nothing moves.
    function retryRefund(bytes32 orderId) external onlyOwner {
        Track storage t = tracks[orderId];
        if (t.state != State.Pending && t.state != State.Requested) revert NotTracked();
        _request(orderId, t);
    }

    /// @notice Settles any outstanding debt to the system contract from this contract's balance.
    function coverDebt() external {
        _coverDebt();
    }

    function queueLength() external view returns (uint256) {
        return _queue.length;
    }

    /// @inheritdoc IReactive
    /// @dev Never reverts on unexpected logs: a revert is still billed.
    function react(LogRecord calldata log_) external onlySystem {
        if (
            log_.chainId == block.chainid && log_.contractAddress == CRON_SOURCE
                && log_.topic0 == CRON_TOPIC_0
        ) {
            _tick();
            return;
        }
        if (log_.opCode != 3) return;
        if (
            log_.chainId == DEST_CHAIN_ID && log_.contractAddress == DEST_SETTLER
                && log_.topic0 == FILLED_TOPIC_0
        ) {
            // Only fills of orders from our origin count; the order ID commits to the origin anyway.
            (, uint256 originChainId, address originSettler_,,) =
                abi.decode(log_.data, (address, uint256, address, address, uint256));
            if (originChainId == ORIGIN_CHAIN_ID && originSettler_ == ORIGIN_SETTLER) {
                _close(bytes32(log_.topic1), FILLED_TOPIC_0);
            }
            return;
        }
        if (log_.chainId != ORIGIN_CHAIN_ID || log_.contractAddress != ORIGIN_SETTLER) return;
        bytes32 orderId = bytes32(log_.topic1);
        if (log_.topic0 == OPEN_TOPIC_0) {
            _onOpen(orderId, log_.data);
        } else if (log_.topic0 == SETTLED_TOPIC_0 || log_.topic0 == REFUNDED_TOPIC_0) {
            _close(orderId, log_.topic0);
        }
    }

    function _onOpen(bytes32 orderId, bytes calldata data) internal {
        Track storage t = tracks[orderId];
        // A Settled/Refunded seen before its Open leaves the order Closed; a repeated Open is ignored.
        if (t.state != State.None) return;
        OrderLib.Order memory o = abi.decode(data, (OrderLib.Order));
        uint256 at = uint256(o.fillDeadline) + REFUND_GRACE;
        if (at > type(uint32).max) return; // cannot happen for a uint32 deadline and sane grace
        t.state = State.Pending;
        // forge-lint: disable-next-line(unsafe-typecast)
        t.refundableAt = uint32(at); // checked above
        _queue.push(orderId);
        _slot[orderId] = _queue.length;
        // forge-lint: disable-next-line(unsafe-typecast)
        emit Tracked(orderId, uint32(at));
    }

    function _close(bytes32 orderId, uint256 topic0) internal {
        Track storage t = tracks[orderId];
        if (t.state == State.Closed) return;
        t.state = State.Closed;
        _dequeue(orderId);
        emit Closed(orderId, topic0);
    }

    /// @dev Examines at most MAX_SCAN queued orders, starting where the last tick stopped, and acts on
    ///      at most MAX_PER_TICK of them. Due orders are collected first and acted on afterwards, so
    ///      removing an order from the queue never disturbs the scan.
    function _tick() internal {
        uint256 len = _queue.length;
        if (len == 0) return;
        uint256 n = len < MAX_SCAN ? len : MAX_SCAN;
        uint256 start = _cursor % len;
        bytes32[] memory due = new bytes32[](MAX_PER_TICK);
        uint256 d;
        uint256 scanned;
        while (scanned < n && d < MAX_PER_TICK) {
            bytes32 id = _queue[(start + scanned) % len];
            Track storage t = tracks[id];
            if (
                (t.state == State.Pending && block.timestamp > uint256(t.refundableAt) + MARGIN)
                    || (t.state == State.Requested && block.timestamp > uint256(t.requestedAt) + RETRY_AFTER)
            ) due[d++] = id;
            ++scanned;
        }
        _cursor = start + scanned;

        for (uint256 k; k < d; ++k) {
            bytes32 id = due[k];
            Track storage t = tracks[id];
            if (t.attempts >= MAX_ATTEMPTS) {
                // Leave it to a manual refund; stop paying for it every tick.
                t.state = State.Closed;
                _dequeue(id);
                emit GaveUp(id);
            } else {
                _request(id, t);
            }
        }
    }

    function _request(bytes32 orderId, Track storage t) internal {
        t.state = State.Requested;
        // forge-lint: disable-next-line(unsafe-typecast)
        t.requestedAt = uint32(block.timestamp); // fits until 2106
        ++t.attempts;
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: ORIGIN_CHAIN_ID,
                recipient: relay,
                gasLimit: CALLBACK_GAS_LIMIT,
                payload: abi.encodeWithSignature(
                    "refundExpired(address,bytes32)",
                    address(0), // replaced by Reactive Network with this contract's address
                    orderId
                )
            })
        );
        emit RefundRequested(orderId, t.attempts);
    }

    function _dequeue(bytes32 orderId) internal {
        uint256 s = _slot[orderId];
        if (s == 0) return;
        uint256 last = _queue.length;
        if (s != last) {
            bytes32 moved = _queue[last - 1];
            _queue[s - 1] = moved;
            _slot[moved] = s;
        }
        _queue.pop();
        delete _slot[orderId];
    }

    function _subscribeCron() internal {
        SYSTEM.subscribe(
            block.chainid, CRON_SOURCE, CRON_TOPIC_0, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE
        );
    }
}
